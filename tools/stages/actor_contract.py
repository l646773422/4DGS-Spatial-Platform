"""Inspect actor metadata, embed a local GSEQ calibration, or register an FTC actor."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import shutil
import struct
import tempfile

MAX_HEADER = 16 * 1024 * 1024
CODECS = {1: "ply", 2: "sog-quantized", 3: "i3dv-anchor", 4: "chunk-4dv"}


def finite_number(value):
    return type(value) in (int, float) and math.isfinite(value)


def validate_calibration(config, content_id):
    if not isinstance(config, dict):
        raise ValueError(f"Calibration must be an object: {content_id}")
    if not finite_number(config.get("referenceHeight")) or config["referenceHeight"] <= 0:
        raise ValueError(f"Invalid referenceHeight: {content_id}")
    for name in ("pivot", "sourceRight", "sourceUp", "sourceFront"):
        values = config.get(name)
        if not isinstance(values, list) or len(values) != 3 or not all(map(finite_number, values)):
            raise ValueError(f"Invalid {name}: {content_id}")
    axes = [config[name] for name in ("sourceRight", "sourceUp", "sourceFront")]
    dot = lambda a, b: sum(x * y for x, y in zip(a, b))
    for i in range(3):
        for j in range(i, 3):
            if abs(dot(axes[i], axes[j]) - (1 if i == j else 0)) > .001:
                raise ValueError(f"Calibration axes must be orthonormal: {content_id}")
    r, u, f = axes
    cross = [r[1]*u[2]-r[2]*u[1], r[2]*u[0]-r[0]*u[2], r[0]*u[1]-r[1]*u[0]]
    if dot(cross, f) < .999:
        raise ValueError(f"Calibration axes must be right-handed: {content_id}")
    if "groundingTime" in config and (not finite_number(config["groundingTime"]) or config["groundingTime"] < 0):
        raise ValueError(f"Invalid groundingTime: {content_id}")


def sha256(path, offset=0):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        stream.seek(offset)
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def span(value):
    return isinstance(value, list) and len(value) == 2 and all(map(finite_number, value)) and value[0] < value[1]


def validate_contract(config, info):
    """Artist-supplied source-space transforms and metric clip declarations."""
    validate_calibration(config, info["codec"])
    bounds = config.get("bounds")
    if (not isinstance(bounds, list) or len(bounds) != 3 or not all(map(span, bounds))
            or not all(lo <= p <= hi for p, (lo, hi) in zip(config["pivot"], bounds))):
        raise ValueError("Expected full-motion XYZ bounds containing the foot pivot")
    meta = config.get("actorContract")
    if (not isinstance(meta, dict) or type(meta.get("schemaVersion")) is not int or meta["schemaVersion"] != 1
            or type(meta.get("version")) is not int
            or meta.get("units") != "m" or meta.get("up") != "Y"
            or meta.get("transfer") not in ("sRGB", "Linear")
            or not all(finite_number(meta.get(k)) for k in ("exposureEV", "audioOffset", "fps"))
            or meta["fps"] <= 0):
        raise ValueError("Expected v1 metric Y-up actor, color and timing metadata")
    for key in ("codec", "version", "fps"):
        if meta.get(key) != info[key]:
            raise ValueError(f"{key} mismatch: expected {info[key]}")
    duration, loop = info["duration"], meta.get("loop")
    if not span(loop) or loop[0] < 0 or loop[1] > duration + 1e-6:
        raise ValueError("Invalid loop interval")
    if not finite_number(config.get("groundingTime")) or not 0 <= config["groundingTime"] < duration:
        raise ValueError("Invalid groundingTime")
    for key in ("peakAnchors", "peakSplats", "slots", "slotBytes"):
        if type(meta.get(key)) is not int or not int(key != "peakAnchors") <= meta[key] <= 2**53-1:
            raise ValueError(f"Missing or invalid {key}")
    for key in ("peakAnchors", "peakSplats"):
        if info[key] is not None and meta[key] < info[key]:
            raise ValueError(f"{key} below source peak {info[key]}")
    if "slotFloor" in info and meta["slotBytes"] < info["slotFloor"]:
        raise ValueError(f"Declared slotBytes below v3 texture floor {info['slotFloor']}")
    samples = config.get("sampledGeometry", [])
    if (not isinstance(samples, list) or len(samples) % 10 or len(samples) > 3072*10
            or not all(map(finite_number, samples))):
        raise ValueError("Expected at most 3072 packed 10-value geometry samples")
    keys = config.get("footContacts", [])
    if not isinstance(keys, list):
        raise ValueError("footContacts must be a list")
    prev = -1
    for key in keys:
        if (not isinstance(key, dict) or not finite_number(key.get("time"))
                or not 0 <= key["time"] <= duration or key["time"] <= prev
                or not ("left" in key or "right" in key)):
            raise ValueError("Expected increasing foot contact times")
        prev = key["time"]
        for side in ("left", "right"):
            if side not in key:
                continue
            foot = key[side]
            if (not isinstance(foot, dict) or not finite_number(foot.get("confidence"))
                    or not 0 <= foot["confidence"] <= 1 or not isinstance(foot.get("position"), list)
                    or len(foot["position"]) != 3 or not all(map(finite_number, foot["position"]))):
                raise ValueError(f"Invalid {side} sole position/confidence")


def header(stream, magic, limit):
    prefix = stream.read(8)
    length = int.from_bytes(prefix[4:], "little")
    if prefix[:4] != magic or not 4 <= length <= min(MAX_HEADER, limit - 8):
        raise ValueError("Invalid actor header or file size")
    if magic == b"FTC1" and (length % 4 or length > 1048576):
        raise ValueError("Invalid FTC header alignment or size")
    data = json.loads(stream.read(length))
    if not isinstance(data, dict):
        raise ValueError("Expected actor header object")
    return data, 8 + length


def ftc_info(path):
    size = path.stat().st_size
    with path.open("rb") as f:
        data, start = header(f, b"FTC1", size)
        seq = data.get("sequence", {})
        segments = seq.get("segments")
        if seq.get("version") != 1 or not isinstance(segments, list) or not 2 <= len(segments) <= 64:
            raise ValueError("Expected a segmented FTC1 recording")
        peak, end, elapsed = 0, 0, 0
        for segment in segments:
            offset, length = segment["offset"], segment["length"]
            if (type(offset) is not int or type(length) is not int or offset != end
                    or length < 8 or start + offset + length > size
                    or not finite_number(segment.get("start")) or abs(segment["start"] - elapsed) > 1e-6
                    or not finite_number(segment.get("duration")) or segment["duration"] <= 0):
                raise ValueError("Invalid FTC segment")
            end = offset + length
            elapsed = segment["start"] + segment["duration"]
            # The first segment shares the top-level header. Subsequent
            # segments carry their own FTC1 headers after the main header.
            if offset == 0:
                part, header_size = data, 0
            else:
                f.seek(start + offset)
                part, header_size = header(f, b"FTC1", length)
            if (part.get("codec") != "ftc1-chunk-gzip" or part.get("version") != 1
                    or sum(block["compressedBytes"] for block in part["blocks"]) != length - header_size
                    or type(part.get("count")) is not int or part["count"] <= 0):
                raise ValueError("Invalid FTC1 segment header")
            peak = max(peak, part["count"])
    duration = seq.get("duration")
    if not finite_number(duration) or abs(elapsed - duration) > 1e-6 or start + end != size:
        raise ValueError("Truncated FTC sequence or inconsistent duration")
    fps = data.get("fps")
    if not finite_number(fps) or fps <= 0:
        raise ValueError("Missing or invalid FTC timebase")
    return dict(version=data["version"], codec=data["codec"], duration=duration, fps=fps,
                peakAnchors=0, peakSplats=peak, segments=len(segments))


def verify_ftc(path, config):
    info = ftc_info(path)
    validate_contract(config, info)
    return info


def sequence_info(path):
    size = path.stat().st_size
    with path.open("rb") as f:
        data, start = header(f, b"GSEQ", size)
    version = data.get("version")
    frames, fps = data.get("frames"), data.get("fps", 25)
    if (type(version) is not int or version not in CODECS or data.get("codec") != CODECS[version]
            or data.get("compression", "none") != "none" or not isinstance(frames, list) or not frames
            or not finite_number(fps) or fps <= 0):
        raise ValueError("Unsupported GSEQ header, frame list or timebase")
    end = start
    for entry in frames:
        offset, length = entry["offset"], entry["byteLength"]
        if (type(offset) is not int or type(length) is not int or length <= 32
                or offset < end or offset + length > size):
            raise ValueError("Overlapping, truncated or out-of-order GSEQ frame")
        end = offset + length
        for key in ("anchors", "points"):
            if key in entry and (type(entry[key]) is not int or entry[key] < 0):
                raise ValueError(f"Invalid GSEQ {key}")
    peak = max(frame.get("anchors", 0) for frame in frames)
    info = dict(version=version, codec=data["codec"], fps=fps, frameCount=len(frames),
                duration=len(frames)/fps, peakAnchors=peak,
                peakSplats=max(frame.get("points", 0) for frame in frames) or None)
    if version == 3 and peak:
        # Raw v3 anchor position / features / crop / weight textures, before pool headroom.
        info["slotFloor"] = (16384*((peak+1023)//1024) + 8192*((peak+63)//64)
                             + 4096*((peak*10+1023)//1024) + 16*340*16)
    if "actorCalibration" in data:
        config = data["actorCalibration"]
        validate_contract(config, info)
        if config.get("digestScope") != "payload" or config.get("sha256") != sha256(path, start):
            raise ValueError("GSEQ payload SHA-256 mismatch")
    return data, start, info


def inspect(path):
    if path.suffix.lower() == ".ftc":
        info = ftc_info(path)
    else:
        data, _, info = sequence_info(path)
        info["calibrated"] = "actorCalibration" in data
    return {**info, "bytes": path.stat().st_size, "sha256": sha256(path)}


def embed(path, config, output):
    """Never overwrite a recording. Absolute frame offsets change with header length."""
    data, start, info = sequence_info(path)
    validate_contract(config, info)
    data["actorCalibration"] = {**config, "asset": "./frames", "digestScope": "payload", "sha256": sha256(path, start)}
    original = start
    offsets = [frame["offset"] - start for frame in data["frames"]]
    for _ in range(16):
        for frame, offset in zip(data["frames"], offsets):
            frame["offset"] = start + offset
        encoded = json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
        if len(encoded) > MAX_HEADER:
            raise ValueError("Embedded header exceeds GSEQ size limit")
        if start == 8 + len(encoded):
            break
        start = 8 + len(encoded)
    else:
        raise ValueError("Cannot stabilize GSEQ offsets")
    output.parent.mkdir(parents=True, exist_ok=True)
    out = output.open("xb")
    try:
        with out, path.open("rb") as src:
            out.write(struct.pack("<4sI", b"GSEQ", len(encoded)))
            out.write(encoded)
            src.seek(original)
            shutil.copyfileobj(src, out, 1024*1024)
        return inspect(output)
    except (ValueError, OSError):
        output.unlink(missing_ok=True)
        raise


def register(path, spec, catalog_path, actor_id, name):
    """Append a verified FTC actor to an explicit catalog. Keep existing IDs and default."""
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    if (catalog.get("schemaVersion") != 1 or not isinstance(catalog.get("items"), list)
            or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", actor_id) or not name.strip()
            or actor_id in {i["id"] for i in catalog["items"]}):
        raise ValueError("Invalid catalog, name or duplicate actor ID")
    info = verify_ftc(path, spec)
    digest = sha256(path)
    config = {**spec, "asset": "./model.ftc", "sha256": digest}
    catalog["items"].append(dict(id=actor_id, name=name.strip(), type="4dgs",
                                 config=f"./{actor_id}/config.json", defaultHeight=spec["referenceHeight"]))
    target = catalog_path.parent / actor_id
    if target.exists():
        raise FileExistsError(target)
    with tempfile.TemporaryDirectory(dir=catalog_path.parent) as staging:
        folder = Path(staging) / actor_id
        folder.mkdir()
        shutil.copyfile(path, folder / "model.ftc")
        if sha256(folder / "model.ftc") != digest:
            raise ValueError("Model changed while being copied")
        temporary = Path(staging) / "catalog.json"
        for filename, obj in [(folder / "config.json", config), (temporary, catalog)]:
            filename.write_text(json.dumps(obj, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")
        folder.rename(target)
        try:
            temporary.replace(catalog_path)
        except OSError:
            target.rename(folder)
            raise
    return {**info, "id": actor_id, "sha256": digest}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("inspect", "embed", "register"):
        cmd = commands.add_parser(name)
        cmd.add_argument("source", type=Path)
        if name != "inspect":
            cmd.add_argument("--spec", required=True, type=Path)
        if name == "embed":
            cmd.add_argument("--output", required=True, type=Path)
        if name == "register":
            cmd.add_argument("--catalog", required=True, type=Path)
            cmd.add_argument("--id", required=True)
            cmd.add_argument("--name", required=True)
    args = parser.parse_args()
    try:
        if args.command == "inspect":
            result = inspect(args.source)
        else:
            config = json.loads(args.spec.read_text(encoding="utf-8-sig"))
            if args.command == "embed":
                result = embed(args.source, config, args.output)
            else:
                result = register(args.source, config, args.catalog, args.id, args.name)
    except (OSError, KeyError, TypeError, ValueError) as error:
        parser.exit(1, f"Actor validation failed: {error}\n")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
