"""Reduce the scanned display table for WebXR. Uses only the Python standard library."""

import argparse
from math import exp, floor, log1p
from pathlib import Path
from struct import Struct


ROOT = Path(__file__).resolve().parents[2]
PIVOT = (1.60495903, -.54980926, 1.86433374)
AXES = (
    (-.76303862, .11264221, .63646193),
    (-.61204230, .19064118, -.76750255),
    (-.20778904, -.97517571, -.07652479),
)
SCALE = .294
CELL_METERS = .006


def reduce_table(source, output):
    header, separator, body = source.read_bytes().partition(b"end_header\n")
    lines = header.decode("ascii").splitlines()
    if not separator or lines[:2] != ["ply", "format binary_little_endian 1.0"]:
        raise ValueError("Expected a binary little-endian Gaussian PLY")
    fields = [line.removeprefix("property float ") for line in lines[3:]]
    if not lines[2].startswith("element vertex ") or any(" " in field for field in fields):
        raise ValueError("Expected only float vertex properties")
    unpacker = Struct("<" + "f" * len(fields))
    if len(body) != unpacker.size * int(lines[2].split()[-1]):
        raise ValueError("Unexpected PLY payload length")

    # The input stores spherical harmonics in separate red, green, and blue blocks.
    positions = [fields.index(name) for name in ("x", "y", "z")]
    opacity = fields.index("opacity")
    scales = [fields.index(f"scale_{i}") for i in range(3)]
    harmonics = [f"f_rest_{channel * 15 + i}" for channel in range(3) for i in range(3)]
    output_fields = ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", *harmonics,
                     "opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"]
    indices = [fields.index(name) for name in output_fields]
    output_fields[6:15] = [f"f_rest_{i}" for i in range(9)]

    voxels = {}
    for row in unpacker.iter_unpack(body):
        offset = tuple(row[i] - pivot for i, pivot in zip(positions, PIVOT))
        local = tuple(SCALE * sum(a * b for a, b in zip(offset, axis)) for axis in AXES)
        x, y, z = local
        if abs(x) > .318 or abs(z) > .257 or y < -.72 or y > .045 or row[opacity] < -3:
            continue
        key = tuple(floor(value / CELL_METERS) for value in local)
        # Prefer splats with enough opacity and coverage to represent their voxel.
        largest = max(row[i] for i in scales)
        score = -log1p(exp(-row[opacity])) + .5 * min(largest, -2.5)
        if key not in voxels or score > voxels[key][0]:
            voxels[key] = score, row

    packer = Struct("<" + "f" * len(indices))
    with output.open("wb") as stream:
        stream.write(f"ply\nformat binary_little_endian 1.0\nelement vertex {len(voxels)}\n".encode())
        for name in output_fields:
            stream.write(f"property float {name}\n".encode())
        stream.write(b"end_header\n")
        for _, row in voxels.values():
            stream.write(packer.pack(*(row[i] for i in indices)))
    print(f"{len(body) // unpacker.size} -> {len(voxels)} splats, {output.stat().st_size} bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT / "dist/outputs/bg_tmp.ply")
    parser.add_argument("--output", type=Path, default=ROOT / "ar/content/objects/display-table.ply")
    args = parser.parse_args()
    reduce_table(args.source, args.output)
