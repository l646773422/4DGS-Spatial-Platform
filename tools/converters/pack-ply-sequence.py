#!/usr/bin/env python3
"""Pack a folder of sequential 3DGS .ply files into a single random-access .gsseq container."""

from __future__ import annotations

import argparse
import json
import re
import struct
import sys
from pathlib import Path

MAGIC = b"GSEQ"
FRAME_PATTERN = re.compile(r"frame[_-]?(\d+)", re.IGNORECASE)
NATURAL_SPLIT = re.compile(r"(\d+)")
VERTEX_PATTERN = re.compile(rb"^element vertex (\d+)\r?$", re.MULTILINE)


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
    for source_frame, _rel, path, byte_length in discovered:
        points = peek_ply_vertex_count(path)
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
    args = parser.parse_args(argv)

    if args.fps <= 0:
        parser.error("--fps must be positive")
    input_dir = args.input_dir.resolve()
    output_path = (args.output or input_dir.with_suffix(".gsseq")).resolve()
    summary = pack_sequence(input_dir, output_path, args.fps, args.name, args.min_frame, args.max_frame)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
