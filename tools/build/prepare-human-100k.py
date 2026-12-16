"""Build the 100k-splat standing human static 3DGS asset for WebXR and Mobile AR.

Uses only the Python standard library for asset generation (and optional Pillow
for alignment preview overlays in test-results/mobile-3dgs/human_100k.png).
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
from struct import Struct

ROOT = Path(__file__).resolve().parents[2]

ASSET_ID = "human_100k"
ASSET_NAME = "人物 · 10万点"
DISPLAY_SIZE = 1.7
RAW_HEIGHT = 1.762
SCALE = DISPLAY_SIZE / RAW_HEIGHT
PIVOT = (0.035, -0.881, 0.175)
SOURCE_RIGHT = (1.0, 0.0, 0.0)
SOURCE_UP = (0.0, -1.0, 0.0)
SOURCE_FRONT = (0.0, 0.0, -1.0)
AXES = (SOURCE_RIGHT, SOURCE_UP, SOURCE_FRONT)

Y_MIN_FILTER = -1.9
Y_MAX_FILTER = 0.01

RING_SEGMENTS = 12
HULL_SPEC = (
    ((-0.850, 0.14, 0.12), (-0.464, 0.12, 0.11)),
    ((-0.464, 0.18, 0.14), (-0.078, 0.19, 0.14)),
    ((-0.078, 0.20, 0.14), (0.356, 0.21, 0.15)),
    ((0.356, 0.22, 0.14), (0.616, 0.16, 0.12)),
    ((0.616, 0.09, 0.10), (0.850, 0.07, 0.08)),
)


def sha256_bytes(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def filter_ply(source, output):
    raw = source.read_bytes()
    marker = b"end_header\n"
    idx = raw.find(marker)
    if idx < 0:
        marker = b"end_header\r\n"
        idx = raw.find(marker)
    if idx < 0:
        raise ValueError(f"Missing end_header in {source}")
    header_bytes = raw[:idx]
    body = raw[idx + len(marker):]
    lines = [line.strip() for line in header_bytes.decode("ascii").splitlines()]
    if lines[:2] != ["ply", "format binary_little_endian 1.0"]:
        raise ValueError(f"Unsupported PLY header in {source}")
    vertex_line = next((l for l in lines if l.startswith("element vertex ")), None)
    if not vertex_line:
        raise ValueError(f"Missing element vertex in {source}")
    count = int(vertex_line.split()[-1])
    fields = [l.split()[-1] for l in lines if l.startswith("property ")]
    unpacker = Struct("<" + "f" * len(fields))
    if len(body) != unpacker.size * count:
        raise ValueError(f"Unexpected PLY payload size in {source}")

    drop_normals = {"nx", "ny", "nz"}
    output_fields = [f for f in fields if f not in drop_normals]
    out_indices = [fields.index(f) for f in output_fields]
    iy = fields.index("y")
    ix, iz = fields.index("x"), fields.index("z")
    iopa = fields.index("opacity")
    idc = [fields.index(f"f_dc_{k}") for k in range(3)]

    packer = Struct("<" + "f" * len(out_indices))
    kept_rows = []
    preview_pts = []
    preview_cols = []
    for row in unpacker.iter_unpack(body):
        y = row[iy]
        if y <= Y_MIN_FILTER or y > Y_MAX_FILTER:
            continue
        kept_rows.append(packer.pack(*(row[i] for i in out_indices)))
        opa = 1.0 / (1.0 + math.exp(-max(-50.0, min(50.0, row[iopa]))))
        if opa > 0.15:
            preview_pts.append((row[ix], row[iy], row[iz]))
            preview_cols.append(tuple(
                max(0, min(255, int((0.5 + 0.28209479 * row[c]) * 255)))
                for c in idc
            ))

    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("wb") as stream:
        stream.write(f"ply\nformat binary_little_endian 1.0\nelement vertex {len(kept_rows)}\n".encode("ascii"))
        for name in output_fields:
            stream.write(f"property float {name}\n".encode("ascii"))
        stream.write(b"end_header\n")
        for packed in kept_rows:
            stream.write(packed)

    return count, len(kept_rows), preview_pts, preview_cols


def ring_vertices(y, rx, rz, segments=RING_SEGMENTS):
    verts = []
    for i in range(segments):
        # Clockwise/counter-clockwise around +Y: angle increases from +X toward -Z
        # so ring[i] -> ring[i+1] goes counter-clockwise when viewed from +Y.
        theta = 2.0 * math.pi * i / segments
        x = rx * math.cos(theta)
        z = -rz * math.sin(theta)
        verts.append((round(x, 7), round(y, 7), round(z, 7)))
    return verts


def build_proxy_geometry():
    hulls = []
    rings = []
    for bottom, top in HULL_SPEC:
        r0 = ring_vertices(*bottom)
        r1 = ring_vertices(*top)
        rings.append(r0)
        rings.append(r1)
        flat = []
        for vx, vy, vz in r0 + r1:
            flat.extend((vx, vy, vz))
        hulls.append(flat)

    # Single closed watertight triangulated lofted mesh across all 10 rings.
    vertices = []
    for ring in rings:
        vertices.extend(ring)
    n_rings = len(rings)
    faces = []
    for r in range(n_rings - 1):
        b0 = r * RING_SEGMENTS
        b1 = (r + 1) * RING_SEGMENTS
        for i in range(RING_SEGMENTS):
            ni = (i + 1) % RING_SEGMENTS
            v00 = b0 + i
            v01 = b0 + ni
            v10 = b1 + i
            v11 = b1 + ni
            faces.append((v00, v01, v11))
            faces.append((v00, v11, v10))

    # Bottom cap (y = -0.850, outward normal -Y -> clockwise from +Y)
    bot_center_idx = len(vertices)
    vertices.append((0.0, HULL_SPEC[0][0][0], 0.0))
    for i in range(RING_SEGMENTS):
        ni = (i + 1) % RING_SEGMENTS
        faces.append((bot_center_idx, ni, i))

    # Top cap (y = +0.850, outward normal +Y -> counter-clockwise from +Y)
    top_center_idx = len(vertices)
    vertices.append((0.0, HULL_SPEC[-1][1][0], 0.0))
    top_base = (n_rings - 1) * RING_SEGMENTS
    for i in range(RING_SEGMENTS):
        ni = (i + 1) % RING_SEGMENTS
        faces.append((top_center_idx, top_base + i, top_base + ni))

    return hulls, vertices, faces


def cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def mesh_mass_properties(vertices, faces, com):
    # Compute exact volume and inertia around com via signed tetrahedra.
    cx, cy, cz = com
    shifted = [(x - cx, y - cy, z - cz) for x, y, z in vertices]
    volume6 = 0.0
    ixx60 = iyy60 = izz60 = 0.0
    for i0, i1, i2 in faces:
        a, b, c = shifted[i0], shifted[i1], shifted[i2]
        det = dot(a, cross(b, c))
        volume6 += det
        # For tetrahedron (0, a, b, c) with uniform density, int(x^2 dV) = det / 60 * ...
        sx = a[0] ** 2 + b[0] ** 2 + c[0] ** 2 + a[0] * b[0] + b[0] * c[0] + c[0] * a[0]
        sy = a[1] ** 2 + b[1] ** 2 + c[1] ** 2 + a[1] * b[1] + b[1] * c[1] + c[1] * a[1]
        sz = a[2] ** 2 + b[2] ** 2 + c[2] ** 2 + a[2] * b[2] + b[2] * c[2] + c[2] * a[2]
        ixx60 += det * (sy + sz)
        iyy60 += det * (sx + sz)
        izz60 += det * (sx + sy)

    volume = volume6 / 6.0
    if volume <= 0:
        raise ValueError(f"Expected outward-oriented mesh with positive volume, got {volume}")
    mass = max(0.025, volume * 650.0)
    # Match Rapier's internal f32 mass storage so JS/WASM roundtrips stay exact.
    f32 = Struct("<f")
    mass = f32.unpack(f32.pack(mass))[0]
    density = mass / volume
    inertia = [density * ixx60 / 60.0, density * iyy60 / 60.0, density * izz60 / 60.0]
    return volume, mass, inertia


def write_obj(path, vertices, faces, comment):
    lines = [f"# {comment}"]
    for x, y, z in vertices:
        lines.append(f"v {x:.7f} {y:.7f} {z:.7f}")
    for a, b, c in faces:
        lines.append(f"f {a + 1} {b + 1} {c + 1}")
    path.write_text("\n".join(lines) + "\n", encoding="ascii")


def to_source_space(p_local):
    # p_local = SCALE * AXES @ (p_src - PIVOT) => p_src = PIVOT + (AXES.T @ p_local) / SCALE
    return tuple(
        PIVOT[k] + (AXES[0][k] * p_local[0] + AXES[1][k] * p_local[1] + AXES[2][k] * p_local[2]) / SCALE
        for k in range(3)
    )


def to_local_space(p_src):
    delta = tuple(p_src[k] - PIVOT[k] for k in range(3))
    return tuple(SCALE * dot(AXES[row], delta) for row in range(3))


def save_overlay(path, preview_pts, preview_cols, hulls):
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        return False

    path.parent.mkdir(parents=True, exist_ok=True)
    w, h = 860, 460
    image = Image.new("RGB", (w, h), "#15201e")
    draw = ImageDraw.Draw(image)
    draw.text((18, 10), f"{ASSET_ID}  |  left: calibrated PLY centers  |  right: convex hulls", fill="white")

    local_pts = [to_local_space(p) for p in preview_pts]
    inks = ["#c4ed94", "#eeb87a", "#86d7ff", "#f7a4af", "#cfadff"]
    scale_px = 190.0 / DISPLAY_SIZE

    for row, (title, horiz, depth, flip_h) in enumerate([("front (+Z)", 0, 2, 1.0), ("side (+X)", 2, 0, -1.0)]):
        def pixel(pt, col):
            return (215 + 430 * col + flip_h * pt[horiz] * scale_px, 138 + 210 * row - pt[1] * scale_px)

        draw.text((18, 34 + row * 210), title, fill="white")
        order = sorted(range(len(local_pts)), key=lambda i: local_pts[i][depth])
        for i in order:
            px, py = pixel(local_pts[i], 0)
            draw.ellipse((px - 1, py - 1, px + 1, py + 1), fill=preview_cols[i])
        for hi, hull in enumerate(hulls):
            ink = inks[hi % len(inks)]
            ring0 = [pixel(hull[k:k + 3], 1) for k in range(0, RING_SEGMENTS * 3, 3)]
            ring1 = [pixel(hull[k:k + 3], 1) for k in range(RING_SEGMENTS * 3, len(hull), 3)]
            draw.line(ring0 + ring0[:1], fill=ink)
            draw.line(ring1 + ring1[:1], fill=ink)
            for k in range(RING_SEGMENTS):
                draw.line([ring0[k], ring1[k]], fill=ink)

    image.save(path)
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT / "dist/frame000000.ply")
    parser.add_argument("--target", type=Path, default=ROOT / "ar/content/objects")
    parser.add_argument("--reports", type=Path, default=ROOT / "test-results/mobile-3dgs")
    args = parser.parse_args()

    dest = args.target / ASSET_ID
    dest.mkdir(parents=True, exist_ok=True)
    ply_path = dest / f"{ASSET_ID}.ply"
    obj_path = dest / f"{ASSET_ID}.obj"
    physics_path = dest / "physics.obj"
    collider_path = dest / "collider.json"

    raw_count, kept_count, preview_pts, preview_cols = filter_ply(args.source, ply_path)
    hulls, local_verts, faces = build_proxy_geometry()
    com = [0.0, -0.10, 0.0]
    volume, mass, inertia = mesh_mass_properties(local_verts, faces, com)

    write_obj(physics_path, local_verts, faces, f"{ASSET_ID} calibrated physics mesh (1.70 m)")
    source_verts = [to_source_space(v) for v in local_verts]
    write_obj(obj_path, source_verts, faces, f"{ASSET_ID} source-space proxy mesh")

    collider = {
        "hulls": hulls,
        "mass": mass,
        "com": com,
        "inertia": inertia,
        "inertiaFrame": [0.0, 0.0, 0.0, 1.0],
    }
    collider_path.write_text(json.dumps(collider, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")

    resources = {
        key: {
            "path": f"{ASSET_ID}/{filename}",
            "sha256": sha256_bytes(dest / filename),
        }
        for key, filename in [
            ("ply", ply_path.name),
            ("obj", obj_path.name),
            ("physics", "physics.obj"),
            ("collider", "collider.json"),
        ]
    }
    item = {
        "id": ASSET_ID,
        "name": ASSET_NAME,
        "size": DISPLAY_SIZE,
        "scale": SCALE,
        "pivot": list(PIVOT),
        "sourceRight": list(SOURCE_RIGHT),
        "sourceUp": list(SOURCE_UP),
        "sourceFront": list(SOURCE_FRONT),
        "resources": resources,
    }

    catalog_path = args.target / "catalog.json"
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    items = [entry for entry in catalog.get("items", []) if entry.get("id") != ASSET_ID]
    items.append(item)
    catalog["items"] = items
    catalog_path.write_text(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")

    overlay_saved = save_overlay(args.reports / f"{ASSET_ID}.png", preview_pts, preview_cols, hulls)
    print(
        f"{ASSET_ID}: {raw_count} -> {kept_count} splats, "
        f"ply={ply_path.stat().st_size} bytes, volume={volume:.4f} m^3, "
        f"mass={mass:.2f} kg, inertia={[round(v, 3) for v in inertia]}, "
        f"overlay={'saved' if overlay_saved else 'skipped (no PIL)'}"
    )


if __name__ == "__main__":
    main()
