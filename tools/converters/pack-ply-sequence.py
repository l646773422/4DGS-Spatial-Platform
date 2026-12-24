#!/usr/bin/env python3
"""Pack a folder of sequential 3DGS .ply files into a single random-access .gsseq container."""

from __future__ import annotations

import argparse
import heapq
import json
import math
import re
import struct
import sys
from pathlib import Path

MAGIC = b"GSEQ"
FRAME_PATTERN = re.compile(r"frame[_-]?(\d+)", re.IGNORECASE)
NATURAL_SPLIT = re.compile(r"(\d+)")
VERTEX_PATTERN = re.compile(rb"^element vertex (\d+)\r?$", re.MULTILINE)
PLY_FMT = {
    "char": ("b", 1), "int8": ("b", 1),
    "uchar": ("B", 1), "uint8": ("B", 1),
    "short": ("h", 2), "int16": ("h", 2),
    "ushort": ("H", 2), "uint16": ("H", 2),
    "int": ("i", 4), "int32": ("i", 4),
    "uint": ("I", 4), "uint32": ("I", 4),
    "float": ("f", 4), "float32": ("f", 4),
    "double": ("d", 8), "float64": ("d", 8),
}


def prune_ply_bytes_to_budget(raw: bytes, max_points: int) -> tuple[bytes, int]:
    """Budget-driven visual-contribution pruning matching tools/converters/prune-gaussians.cjs."""
    nl = raw.find(b"end_header\n")
    crlf = raw.find(b"end_header\r\n")
    end_idx = nl if (nl >= 0 and (crlf < 0 or nl < crlf)) else crlf
    if end_idx < 0:
        raise ValueError("Invalid PLY header")
    data_start = end_idx + (11 if end_idx == nl else 12)
    header_raw = raw[:data_start]
    lines = raw[:end_idx].decode("ascii").splitlines()
    count = 0
    in_vertex = False
    offset = 0
    props: dict[str, tuple[int, str]] = {}
    for line in lines:
        t = line.strip()
        if t.startswith("element "):
            parts = t.split()
            in_vertex = len(parts) >= 3 and parts[1] == "vertex"
            if in_vertex:
                count = int(parts[2])
        elif in_vertex and t.startswith("property "):
            parts = t.split()
            if parts[1] not in PLY_FMT:
                raise ValueError(f"Unsupported PLY property type: {parts[1]}")
            fmt_c, sz = PLY_FMT[parts[1]]
            props[parts[2]] = (offset, "<" + fmt_c)
            offset += sz
    if max_points <= 0 or count <= max_points:
        return raw, count
    stride = offset
    need = ("x", "y", "z", "scale_0", "scale_1", "scale_2", "opacity")
    for k in need:
        if k not in props:
            raise ValueError(f"PLY missing required property for pruning: {k}")

    mv = memoryview(raw)[data_start:]
    u_x, u_y, u_z = (struct.Struct(props[k][1]).unpack_from for k in ("x", "y", "z"))
    ox, oy, oz = props["x"][0], props["y"][0], props["z"][0]
    u_s0, u_s1, u_s2 = (struct.Struct(props[k][1]).unpack_from for k in ("scale_0", "scale_1", "scale_2"))
    os0, os1, os2 = props["scale_0"][0], props["scale_1"][0], props["scale_2"][0]
    u_op, oop = struct.Struct(props["opacity"][1]).unpack_from, props["opacity"][0]

    def sigmoid(v: float) -> float:
        if v >= 0.0:
            return 1.0 / (1.0 + math.exp(-v))
        e = math.exp(v)
        return e / (1.0 + e)

    sample_step = max(1, (count + 8191) // 8192)
    xs, ys, zs = [], [], []
    for i in range(0, count, sample_step):
        base = i * stride
        if sigmoid(u_op(mv, base + oop)[0]) < 0.15:
            continue
        xs.append(u_x(mv, base + ox)[0])
        ys.append(u_y(mv, base + oy)[0])
        zs.append(u_z(mv, base + oz)[0])
    span = 0.0
    if len(xs) >= 16:
        xs.sort(); ys.sort(); zs.sort()
        q = lambda arr, p: arr[int((len(arr) - 1) * p)]
        span = max(q(xs, 0.995) - q(xs, 0.005), q(ys, 0.995) - q(ys, 0.005), q(zs, 0.995) - q(zs, 0.005))

    floater_max = span * 0.14 if span > 1e-4 else math.inf
    hard_max = span * 0.30 if span > 1e-4 else math.inf
    r_cap = span * 0.05 if span > 1e-4 else math.inf
    min_vis = 1.0 / 255.0

    scored: list[tuple[float, int]] = []
    for i in range(count):
        base = i * stride
        a = sigmoid(u_op(mv, base + oop)[0])
        if not (a >= min_vis):
            continue
        sx = math.exp(u_s0(mv, base + os0)[0])
        sy = math.exp(u_s1(mv, base + os1)[0])
        sz = math.exp(u_s2(mv, base + os2)[0])
        s_max = max(sx, sy, sz)
        if s_max > hard_max or (s_max > floater_max and a < 0.35):
            continue
        r_eff = math.sqrt(max(0.0, (sx * sy + sy * sz + sz * sx) / 3.0))
        score = a * math.sqrt(min(r_eff, r_cap))
        if score > 0.0:
            scored.append((score, i))

    if len(scored) > max_points:
        top = heapq.nlargest(max_points, scored, key=lambda item: item[0])
        kept_indices = sorted(idx for _, idx in top)
    else:
        kept_indices = sorted(idx for _, idx in scored)

    kept_count = len(kept_indices)
    new_header = VERTEX_PATTERN.sub(f"element vertex {kept_count}".encode("ascii"), header_raw, count=1)
    out = bytearray(len(new_header) + kept_count * stride)
    out[:len(new_header)] = new_header
    pos = len(new_header)
    for idx in kept_indices:
        src_off = idx * stride
        out[pos:pos + stride] = mv[src_off:src_off + stride]
        pos += stride
    return bytes(out), kept_count


def natural_key(text: str) -> list[int | str]:
    return [int(part) if part.isdigit() else part.lower() for part in NATURAL_SPLIT.split(text)]


def extract_frame_number(rel_path: str) -> int | None:
    """Extract integer frame number from a relative PLY path, supporting skipped frame indices."""
    norm = rel_path.replace("\\", "/")
    frame_matches = FRAME_PATTERN.findall(norm)
    if frame_matches:
        return int(frame_matches[-1])
    path = Path(norm)
    stem_nums = re.findall(r"\d+", path.stem)
    if stem_nums:
        return int(stem_nums[-1])
    for part in reversed(path.parent.parts):
        part_nums = re.findall(r"\d+", part)
        if part_nums:
            return int(part_nums[-1])
    return None


def peek_ply_vertex_count(path: Path) -> int:
    """Read the PLY header prefix to obtain vertex count without loading the full file."""
    with path.open("rb") as stream:
        head = stream.read(16384)
    end = head.find(b"end_header\n")
    if end < 0:
        end = head.find(b"end_header\r\n")
    if end < 0 or not head.startswith(b"ply"):
        raise ValueError(f"{path} is not a valid PLY file")
    match = VERTEX_PATTERN.search(head[:end])
    if not match:
        raise ValueError(f"{path} is missing 'element vertex'")
    return int(match.group(1))


def discover_ply_files(input_dir: Path) -> list[tuple[int, str, Path, int]]:
    """Find and numerically sort all non-empty .ply files under input_dir."""
    entries: list[tuple[int, list[int | str], str, Path, int]] = []
    for index, path in enumerate(sorted(input_dir.rglob("*.ply"))):
        if not path.is_file() or path.stat().st_size <= 32:
            continue
        rel = path.relative_to(input_dir).as_posix()
        extracted = extract_frame_number(rel)
        frame_num = extracted if extracted is not None else index
        entries.append((frame_num, natural_key(rel), rel, path, path.stat().st_size))
    entries.sort(key=lambda item: (item[0], item[1]))
    return [(item[0], item[2], item[3], item[4]) for item in entries]


def align8(value: int) -> int:
    return (value + 7) & ~7


def pack_sequence(
    input_dir: Path,
    output_path: Path,
    fps: float,
    name: str | None,
    min_frame: int | None = None,
    max_frame: int | None = None,
    max_points: int = 0,
) -> dict:
    if not input_dir.is_dir():
        raise FileNotFoundError(f"Input directory not found: {input_dir}")
    discovered = discover_ply_files(input_dir)
    if min_frame is not None:
        discovered = [item for item in discovered if item[0] >= min_frame]
    if max_frame is not None:
        discovered = [item for item in discovered if item[0] <= max_frame]
    if not discovered:
        raise ValueError(f"No valid .ply files found under {input_dir}")

    seq_name = name or input_dir.name
    frame_meta: list[dict] = []
    pruned_buffers: dict[int, bytes] = {}
    for idx, (source_frame, _rel, path, byte_length) in enumerate(discovered):
        points = peek_ply_vertex_count(path)
        if max_points > 0 and points > max_points:
            pruned_raw, kept = prune_ply_bytes_to_budget(path.read_bytes(), max_points)
            pruned_buffers[idx] = pruned_raw
            byte_length = len(pruned_raw)
            points = kept
        frame_meta.append({
            "sourceFrame": source_frame,
            "offset": 0,
            "byteLength": byte_length,
            "points": points,
        })

    # Compute deterministic 8-byte-aligned header length and offsets using a fixed-point pass.
    def build_header_bytes(frames_list: list[dict]) -> bytes:
        payload = {
            "version": 1,
            "codec": "ply",
            "name": seq_name,
            "fps": fps,
            "frameCount": len(frames_list),
            "frames": frames_list,
        }
        raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        padded_len = align8(8 + len(raw)) - 8
        if padded_len > len(raw):
            raw += b" " * (padded_len - len(raw))
        return raw

    header_len = len(build_header_bytes(frame_meta))
    for _ in range(4):
        cursor = align8(8 + header_len)
        for item in frame_meta:
            item["offset"] = cursor
            cursor = align8(cursor + item["byteLength"])
        new_header_len = len(build_header_bytes(frame_meta))
        if new_header_len <= header_len:
            break
        header_len = new_header_len

    # Recompute final offsets and pad header cleanly to exact header_len if needed.
    header_bytes = build_header_bytes(frame_meta)
    if len(header_bytes) < header_len:
        header_bytes += b" " * (header_len - len(header_bytes))
    cursor = align8(8 + len(header_bytes))
    for item in frame_meta:
        item["offset"] = cursor
        cursor = align8(cursor + item["byteLength"])
    header_bytes = build_header_bytes(frame_meta)
    assert len(header_bytes) == (align8(8 + len(header_bytes)) - 8)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = output_path.with_suffix(output_path.suffix + ".tmp")
    chunk_size = 4 * 1024 * 1024
    try:
        with tmp_path.open("wb") as out:
            out.write(MAGIC)
            out.write(struct.pack("<I", len(header_bytes)))
            out.write(header_bytes)
            for idx, (_sf, _rel, path, byte_length) in enumerate(discovered):
                target_offset = frame_meta[idx]["offset"]
                pos = out.tell()
                if pos < target_offset:
                    out.write(b"\x00" * (target_offset - pos))
                elif pos > target_offset:
                    raise RuntimeError(f"Offset mismatch at frame {idx}: {pos} > {target_offset}")
                if idx in pruned_buffers:
                    out.write(pruned_buffers[idx])
                    del pruned_buffers[idx]
                else:
                    copied = 0
                    with path.open("rb") as src:
                        while True:
                            buf = src.read(chunk_size)
                            if not buf:
                                break
                            out.write(buf)
                            copied += len(buf)
                    if copied != byte_length:
                        raise IOError(f"Size changed while reading {path}: {copied} != {byte_length}")
        tmp_path.replace(output_path)
    finally:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)

    return {
        "name": seq_name,
        "fps": fps,
        "frameCount": len(frame_meta),
        "sourceFrames": [m["sourceFrame"] for m in frame_meta],
        "output": str(output_path),
        "totalBytes": output_path.stat().st_size,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input_dir", type=Path, help="Folder containing sequential .ply frames")
    parser.add_argument("-o", "--output", type=Path, default=None, help="Output .gsseq file path")
    parser.add_argument("--fps", type=float, default=25.0, help="Playback framerate (default: 25)")
    parser.add_argument("--name", type=str, default=None, help="Display name stored in header")
    parser.add_argument("--min-frame", type=int, default=None, help="Minimum inclusive source frame number")
    parser.add_argument("--max-frame", type=int, default=None, help="Maximum inclusive source frame number")
    parser.add_argument("--max-points", type=int, default=0, help="Optional per-frame point budget cap (0 = unlimited)")
    args = parser.parse_args(argv)

    if args.fps <= 0:
        parser.error("--fps must be positive")
    if args.max_points < 0:
        parser.error("--max-points must be >= 0")
    input_dir = args.input_dir.resolve()
    output_path = (args.output or input_dir.with_suffix(".gsseq")).resolve()
    summary = pack_sequence(input_dir, output_path, args.fps, args.name, args.min_frame, args.max_frame, args.max_points)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
