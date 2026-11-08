"""FTC1 upload validation and estimated AR calibration (standard library only)."""
import gzip
import io
import json
import math
from pathlib import Path
import struct
import zlib

MAX_UPLOAD_BYTES = 256 * 1024 * 1024
MAX_RAW_BYTES = 512 * 1024 * 1024
UPLOAD_ID = r"ftc-[a-f0-9]{32}"
CHANNELS = {"means": 3, "scales": 3, "velocity_model": 3, "times": 1,
            "durations": 1, "opacities": 1, "sh_0": 3, "quats": 4, "marginal_gates": 1}
SAMPLE_FIELDS = {"means", "velocity_model", "times", "durations", "opacities", "marginal_gates"}


def number(value):
    try:
        return type(value) in (int, float) and math.isfinite(value)
    except OverflowError:
        return False


def integer(value, low, high):
    return type(value) is int and low <= value <= high


def require(condition, message):
    if not condition:
        raise ValueError(message)


def reject_json_constant(value):
    raise ValueError(f"JSON 中不能使用 {value}。")


def read_header(stream, start, end):
    stream.seek(start)
    prefix = stream.read(8)
    require(len(prefix) == 8 and prefix[:4] == b"FTC1", "文件不是 FTC1，或分段头部已损坏。")
    size = struct.unpack_from("<I", prefix, 4)[0]
    require(0 < size <= 1048576 and size % 4 == 0 and start + 8 + size <= end, "FTC 头部长度不合法。")
    try:
        header = json.loads(stream.read(size), parse_constant=reject_json_constant)
    except (ValueError, UnicodeError, RecursionError) as error:
        raise ValueError("FTC 头部不是有效的 JSON。") from error
    require(isinstance(header, dict) and number(header.get("version")) and header["version"] == 1
            and header.get("codec") == "ftc1-chunk-gzip", "暂不支持这个 FTC 版本或编码。")
    require(integer(header.get("count"), 1, 1000000) and header.get("chunk") == 256,
            "FTC 点数或量化分块不受支持（每段最多 100 万点）。")
    require(integer(header.get("shDegree"), 0, 3), "FTC SH 阶数不受支持。")
    require(header.get("maxDurationInf") is True or (number(header.get("maxDuration"))
            and header["maxDuration"] > 0), "FTC 时间参数不合法。")
    blocks = header.get("blocks")
    require(isinstance(blocks, list) and 9 <= len(blocks) <= 10, "FTC 数据字段不完整。")
    expected = {**CHANNELS, "sh_n": 3 * ((header["shDegree"] + 1) ** 2 - 1)}
    names = set()
    for block in blocks:
        require(isinstance(block, dict), "FTC 数据块不合法。")
        name = block.get("name")
        require(isinstance(name, str) and name in expected and name not in names, "FTC 数据字段缺失、重复或未知。")
        names.add(name)
        channels = expected[name]
        require(channels > 0 and block.get("channels") == channels, "FTC 数据通道数不合法。")
        kind, count = block.get("kind"), header["count"]
        if kind == "chunk":
            bits = block.get("bits")
            require(isinstance(bits, list) and len(bits) == channels
                    and all(integer(b, 1, 16) for b in bits), "FTC 量化位数不合法。")
            raw_size = math.ceil(count / 256) * channels * 4 + math.ceil(count * sum(bits) / 8)
            require(block.get("space") in ((None, "sigmoid") if name == "opacities" else
                    (None, "gate") if name == "marginal_gates" else (None, "rgb") if name == "sh_0" else (None,)),
                    "FTC 字段的数值空间不受支持。")
        elif kind == "quat" and name == "quats":
            require(block.get("codeBits", 10) == 10, "FTC 四元数量化格式不受支持。")
            raw_size = count * 4
        elif kind == "f16" and name == "sh_n":
            raw_size = count * channels * 2
        else:
            raise ValueError("FTC 数据块编码不受支持。")
        require(integer(block.get("rawBytes"), 1, MAX_RAW_BYTES) and block["rawBytes"] == raw_size,
                "FTC 数据块解压长度与点数不匹配。")
        require(integer(block.get("compressedBytes"), 1, MAX_UPLOAD_BYTES), "FTC 压缩数据长度不合法。")
    require(CHANNELS.keys() <= names and (header["shDegree"] == 0 or "sh_n" in names), "FTC 必需的数据字段缺失。")
    return header, start + 8 + size


def sample_chunk(raw, block, count):
    """Decode a bounded, evenly spaced sample using the browser codec's layout."""
    bits, channels = block["bits"], block["channels"]
    stride = max(1, math.ceil(count / 8192))
    meta_size = math.ceil(count / 256) * channels * 4
    values = []
    for index in range(0, count, stride):
        bit_offset = index * sum(bits)
        row = []
        for channel, width in enumerate(bits):
            low, high = struct.unpack_from("<ee", raw, ((index // 256) * channels + channel) * 4)
            byte_offset, shift = divmod(bit_offset, 8)
            packed = int.from_bytes(raw[meta_size + byte_offset:meta_size + byte_offset + 3], "little")
            code = (packed >> shift) & ((1 << width) - 1)
            row.append(low + (high - low) * code / ((1 << width) - 1))
            bit_offset += width
        require(all(math.isfinite(v) for v in row), "FTC 包含无效的数值。")
        values.append(row)
    return values


def unit(vector):
    length = math.hypot(*vector)
    require(length > 1e-8 and math.isfinite(length), "无法从 FTC 相机推断展示方向。")
    return [v / length for v in vector]


def cross(a, b):
    return [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]]


def dot(a, b):
    return sum(x*y for x, y in zip(a, b))


def vector(value):
    return isinstance(value, list) and len(value) == 3 and all(number(v) for v in value)


def estimate_basis(header):
    camera = header.get("camera") or {}
    require(isinstance(camera, dict), "FTC 相机信息不合法。")
    back = [0, 0, 1]
    if vector(camera.get("position")) and vector(camera.get("target")):
        back = unit([p-t for p, t in zip(camera["position"], camera["target"])])
    if vector(camera.get("up")):
        up = unit(camera["up"])
    else:
        roll = camera.get("roll", 0)
        require(number(roll), "FTC 相机旋转角度不合法。")
        right = unit(cross([0, 1, 0] if abs(back[1]) < .99 else [0, 0, 1], back))
        up = cross(back, right)
        radians = math.radians(roll)
        up = [u*math.cos(radians) + r*math.sin(radians) for u, r in zip(up, right)]
        # A display camera can be tilted. Infer the nearest source vertical axis.
        axis = max(range(3), key=lambda k: abs(up[k]))
        up = [math.copysign(1, up[k]) if k == axis else 0 for k in range(3)]
    front = [b-dot(back, up)*u for b, u in zip(back, up)]
    if math.hypot(*front) < 1e-6:
        front = cross([1, 0, 0] if abs(up[0]) < .9 else [0, 0, 1], up)
    front = unit(front)
    return unit(cross(up, front)), up, front


def sigmoid(value):
    return 1 / (1 + math.exp(-max(-80, min(80, value))))


def visible_bounds(samples, header, duration, basis):
    frames = []
    spaces = {b["name"]: b.get("space") for b in header["blocks"]}
    for time in (duration * .2, duration * .5, duration * .8):
        axes = [[], [], []]
        for index, mean in enumerate(samples["means"]):
            get = lambda name: samples[name][index][0]
            dt = time - get("times")
            sigma = (math.exp(max(-80, min(80, get("durations")))) if header.get("maxDurationInf")
                     else header["maxDuration"] / 6 * sigmoid(get("durations")))
            opacity = get("opacities")
            if spaces["opacities"] != "sigmoid":
                opacity = sigmoid(opacity)
            gate = get("marginal_gates")
            if spaces["marginal_gates"] != "gate":
                gate = sigmoid(20 * gate)
            pulse = math.exp(-.5 * min(1e6, abs(dt / max(sigma, 1e-30))) ** 2)
            if opacity * (gate + (1-gate)*pulse) < .15:
                continue
            position = [p+v*dt for p, v in zip(mean, samples["velocity_model"][index])]
            for axis, direction in zip(axes, basis):
                axis.append(dot(position, direction))
        require(len(axes[0]) >= 16, "FTC 没有足够的可见内容，无法生成展示配置。")
        for axis in axes:
            axis.sort()
        frames.append([[axis[int((len(axis)-1)*q)] for q in (.005, .5, .995)] for axis in axes])
    return frames


def validate_and_calibrate(path, sha256, on_progress=None):
    """Reject unsupported/truncated/corrupt assets before they enter the catalog."""
    size = Path(path).stat().st_size
    require(8 < size <= MAX_UPLOAD_BYTES, "FTC 文件为空或超过 256 MiB。")
    with open(path, "rb") as stream:
        first, base = read_header(stream, 0, size)
        sequence = first.get("sequence")
        require(isinstance(sequence, dict) and number(sequence.get("version")) and sequence["version"] == 1,
                "当前 AR 播放器只支持带分段时间轴的 FTC1 文件。")
        segments = sequence.get("segments")
        require(isinstance(segments, list) and 2 <= len(segments) <= 64, "FTC 分段数量不合法（需要 2～64 段）。")
        if on_progress:
            on_progress(0, len(segments))
        basis = estimate_basis(first)
        frames, next_byte, next_time, total_raw, total_points = [], 0, 0, 0, 0
        for index, segment in enumerate(segments):
            require(isinstance(segment, dict), "FTC 分段信息不合法。")
            offset, length = segment.get("offset"), segment.get("length")
            start, duration = segment.get("start"), segment.get("duration")
            require(integer(offset, 0, size) and offset == next_byte and integer(length, 1, size)
                    and base + offset + length <= size, "FTC 分段越界或文件被截断。")
            require(number(start) and abs(start-next_time) <= 1e-6 and number(duration) and 0 < duration <= 3600,
                    "FTC 分段时间轴不连续或时长不合法。")
            end = base + offset + length
            header, payload = (first, base) if index == 0 else read_header(stream, base+offset, end)
            require(index == 0 or "sequence" not in header, "FTC 不支持嵌套分段。")
            require(payload + sum(b["compressedBytes"] for b in header["blocks"]) == end, "FTC 分段长度与数据块不匹配。")
            total_raw += sum(b["rawBytes"] for b in header["blocks"])
            total_points += header["count"]
            require(total_raw <= MAX_RAW_BYTES and total_points <= 2000000, "FTC 解码后过大（最多 512 MiB、200 万点）。")
            stream.seek(payload)
            samples = {}
            for block in header["blocks"]:
                compressed = stream.read(block["compressedBytes"])
                try:
                    with gzip.GzipFile(fileobj=io.BytesIO(compressed)) as zipped:
                        raw = zipped.read(block["rawBytes"] + 1)
                except (OSError, EOFError, zlib.error) as error:
                    raise ValueError("FTC gzip 数据损坏或校验和不匹配。") from error
                require(len(raw) == block["rawBytes"], "FTC 解压后的数据长度不匹配。")
                if block["name"] in SAMPLE_FIELDS:
                    samples[block["name"]] = sample_chunk(raw, block, header["count"])
            frames.extend(visible_bounds(samples, header, duration, basis))
            if on_progress:
                on_progress(index+1, len(segments))
            next_byte, next_time = offset+length, start+duration
        require(base + next_byte == size and number(sequence.get("duration"))
                and abs(next_time-sequence["duration"]) <= 1e-6, "FTC 文件尾部或总时长不匹配。")
    median = lambda values: sorted(values)[len(values)//2]
    center = [median([f[k][1] for f in frames]) for k in range(3)]
    center[1] = median([f[1][0] for f in frames])
    height = max(f[1][2] for f in frames) - center[1]
    require(math.isfinite(height) and height > 1e-6, "FTC 内容的展示高度不合法。")
    return {"asset": "./model.ftc", "sha256": sha256, "sourceRight": basis[0],
            "sourceUp": basis[1], "sourceFront": basis[2],
            "pivot": [sum(center[k]*basis[k][j] for k in range(3)) for j in range(3)],
            "referenceHeight": height, "groundingTime": segments[0]["duration"]*.5,
            "calibration": "自动估算方向、可见点范围与脚底；非真实米制标定，可使用贴地校准。",
            "duration": next_time, "segmentCount": len(segments)}
