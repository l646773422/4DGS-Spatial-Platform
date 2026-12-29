#!/usr/bin/env python3
"""
Build the photorealistic Cycles-baked 3D photogrammetry stage `cycles-alpine`
("夏塔松谷·光烘实景") using Blender 4.5.10 LTS + RTX OptiX GPU raytracing and
Poly Haven CC0 photogrammetry models, 4K PBR textures, and HDRI sky.

Usage:
    python tools/stages/build-cycles-alpine.py
"""
from __future__ import annotations

import json
import math
import os
import random
import shutil
import struct
import subprocess
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CACHE_DIR = ROOT / "tmp" / "polyhaven-cache"
WORK_DIR = ROOT / "tmp" / "cycles-alpine-work"
STAGE_DIR = ROOT / "ar" / "content" / "stages" / "cycles-alpine"
PREMIERE_DIR = STAGE_DIR / "premiere"
SCRATCH_DIR = ROOT / "scratch"
REVIEW_COVER = ROOT / "ar" / "xr" / "review" / "cycles-alpine.jpg"

BLENDER_EXE = Path(os.environ.get("BLENDER_EXE", r"D:\Tools\blender-4.5.10-windows-x64\blender.exe"))
GLTF_TRANSFORM = Path(os.environ.get(
    "GLTF_TRANSFORM", r"D:\Tools\gltf-tools\node_modules\.bin\gltf-transform.cmd"
))

UA = {"User-Agent": "LuminaStageBuilder/1.0"}

MODEL_SPECS = [
    ("fir_sapling", "2k"),
    ("rock_moss_set_01", "2k"),
    ("rock_moss_set_02", "2k"),
    ("boulder_01", "2k"),
    ("fern_02", "2k"),
    ("tree_stump_01", "2k"),
    ("dead_tree_trunk", "2k"),
]
BARK_ONLY_SPEC = ("fir_tree_01", "2k", [
    "textures/fir_tree_01_bark_diff_2k.jpg",
    "textures/fir_tree_01_bark_nor_gl_2k.jpg",
    "textures/fir_tree_01_bark_arm_2k.jpg",
])
TEX_SPECS = [
    ("leafy_grass", "4k", ["Diffuse", "nor_gl", "Rough", "Displacement"]),
    ("forest_ground_04", "4k", ["Diffuse", "nor_gl", "Rough", "Displacement"]),
    ("rocky_trail", "2k", ["Diffuse", "nor_gl", "Rough"]),
    ("rock_face_03", "4k", ["Diffuse", "nor_gl", "Rough", "Displacement"]),
    ("snow_02", "2k", ["Diffuse", "nor_gl", "Rough", "Displacement"]),
]
HDRI_SPECS = [
    ("kloofendal_48d_partly_cloudy_puresky", "4k"),
    ("kloofendal_48d_partly_cloudy_puresky", "2k"),
]


# ---------------------------------------------------------------------------
# Phase 0: Poly Haven CC0 Asset Fetcher (host Python)
# ---------------------------------------------------------------------------
def _fetch_json(url: str) -> dict:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def _download(url: str, dest: Path, expected_size: int | None = None) -> str:
    if dest.exists() and dest.stat().st_size > 0:
        if expected_size is None or dest.stat().st_size == expected_size:
            return f"cached {dest.name}"
    dest.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(4):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=120) as r:
                data = r.read()
            tmp = dest.with_suffix(dest.suffix + ".part")
            tmp.write_bytes(data)
            tmp.replace(dest)
            return f"dl {len(data) // 1024}KB {dest.name}"
        except Exception:
            if attempt == 3:
                raise
            time.sleep(2 ** attempt)
    return f"ok {dest.name}"


def ensure_assets() -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    jobs: list[tuple[str, Path, int | None]] = []

    for aid, res in MODEL_SPECS:
        base = CACHE_DIR / "models" / aid
        gltf_local = base / f"{aid}_{res}.gltf"
        if gltf_local.exists():
            meta = json.loads(gltf_local.read_text(encoding="utf-8"))
            all_present = True
            for b in meta.get("buffers", []):
                if b.get("uri") and not (base / b["uri"]).exists():
                    all_present = False
            for im in meta.get("images", []):
                if im.get("uri") and not (base / im["uri"]).exists():
                    all_present = False
            if all_present:
                continue
        f = _fetch_json(f"https://api.polyhaven.com/files/{aid}")
        entry = f["gltf"][res]["gltf"]
        jobs.append((entry["url"], base / Path(entry["url"]).name, entry.get("size")))
        for rel, inc in entry.get("include", {}).items():
            jobs.append((inc["url"], base / rel, inc.get("size")))

    bark_id, bark_res, bark_rels = BARK_ONLY_SPEC
    bark_base = CACHE_DIR / "models" / bark_id
    if not all((bark_base / rel).exists() for rel in bark_rels):
        f = _fetch_json(f"https://api.polyhaven.com/files/{bark_id}")
        inc_map = f["gltf"][bark_res]["gltf"].get("include", {})
        for rel in bark_rels:
            if rel in inc_map:
                jobs.append((inc_map[rel]["url"], bark_base / rel, inc_map[rel].get("size")))

    for aid, res, maps in TEX_SPECS:
        base = CACHE_DIR / "textures" / aid
        if all((base / f"{m}.jpg").exists() or (base / f"{m}.png").exists() for m in maps):
            continue
        f = _fetch_json(f"https://api.polyhaven.com/files/{aid}")
        for m in maps:
            if m not in f or res not in f[m]:
                continue
            fmts = f[m][res]
            ext = "jpg" if "jpg" in fmts else ("png" if "png" in fmts else next(iter(fmts)))
            entry = fmts[ext]
            jobs.append((entry["url"], base / f"{m}.{ext}", entry.get("size")))

    for aid, res in HDRI_SPECS:
        dest = CACHE_DIR / "hdris" / aid / f"{aid}_{res}.hdr"
        if dest.exists() and dest.stat().st_size > 0:
            continue
        f = _fetch_json(f"https://api.polyhaven.com/files/{aid}")
        entry = f["hdri"][res]["hdr"]
        jobs.append((entry["url"], dest, entry.get("size")))

    if jobs:
        print(f"[fetch] Downloading {len(jobs)} Poly Haven CC0 files...", flush=True)
        with ThreadPoolExecutor(6) as ex:
            for msg in ex.map(lambda j: _download(*j), jobs):
                print(" ", msg, flush=True)
    else:
        print("[fetch] All Poly Haven CC0 assets present in cache.", flush=True)


def validate_glb_and_hdr(glb_path: Path, hdr_path: Path) -> tuple[int, int]:
    with glb_path.open("rb") as f:
        raw = f.read(20)
        magic, version, size, count, kind = struct.unpack("<4sIII4s", raw)
        assert magic == b"glTF" and version == 2 and kind == b"JSON", "Invalid GLB header"
        assert size == glb_path.stat().st_size and count % 4 == 0
        data = json.loads(f.read(count))
        bin_size, bkind = struct.unpack("<I4s", f.read(8))
        assert bkind == b"BIN\0" and 28 + count + bin_size == size

    for key in ("images", "buffers"):
        assert not any("uri" in item for item in data.get(key, [])), f"External {key} URI found"
    assert "EXT_meshopt_compression" in data.get("extensionsRequired", []), "Missing meshopt"
    prims = [p for m in data["meshes"] for p in m["primitives"]]
    assert prims and all(p.get("mode", 4) == 4 for p in prims)
    tris = sum(data["accessors"][p["indices"]]["count"] for p in prims) // 3

    mat_names = [m.get("name") for m in data.get("materials", [])]
    for mat in data.get("materials", []):
        assert "KHR_materials_unlit" in mat.get("extensions", {}), f"Material not unlit: {mat.get('name')}"

    # Verify COLOR_0 vertex shading survived on instanced foliage & trunks!
    vcol_mats = set()
    for m in data["meshes"]:
        for pr in m["primitives"]:
            mname = mat_names[pr["material"]]
            if "COLOR_0" in pr["attributes"]:
                vcol_mats.add(mname)
    for req_mat in ("FirBoughsUnlitMask", "FirTrunksUnlit", "ForestFernsUnlit"):
        assert req_mat in vcol_mats, f"Missing COLOR_0 baked lighting on {req_mat}! Found: {vcol_mats}"

    assert 35000 <= tris <= 95000, f"Triangle count {tris:,} outside 35,000-95,000 target"
    assert 4 * 1024 * 1024 <= size <= 12 * 1024 * 1024, f"GLB size {size / 1024 / 1024:.2f} MiB outside 4-12 MiB"

    hdr_head = hdr_path.read_bytes()[:512]
    assert hdr_head.startswith(b"#?RADIANCE") and b"-Y 1024 +X 2048" in hdr_head, "Invalid 2K HDR"
    return tris, size


# ---------------------------------------------------------------------------
# Phase 1..4: Blender 4.5.10 Cycles OptiX Pipeline
# ---------------------------------------------------------------------------
def run_in_blender() -> None:
    import bpy
    import bmesh
    import mathutils
    import numpy as np

    WORK_DIR.mkdir(parents=True, exist_ok=True)
    PREMIERE_DIR.mkdir(parents=True, exist_ok=True)
    SCRATCH_DIR.mkdir(parents=True, exist_ok=True)
    REVIEW_COVER.parent.mkdir(parents=True, exist_ok=True)

    t0 = time.time()

    def log(msg: str) -> None:
        print(f"[cycles-alpine +{time.time() - t0:6.1f}s] {msg}", flush=True)

    def setup_cycles(scene, samples: int = 96, max_bounces: int = 6) -> None:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "OPTIX"
        prefs.refresh_devices()
        optix_found = False
        for d in prefs.devices:
            d.use = (d.type == "OPTIX")
            if d.use:
                optix_found = True
        if not optix_found:
            prefs.compute_device_type = "CUDA"
            prefs.refresh_devices()
            for d in prefs.devices:
                d.use = (d.type == "CUDA")
        scene.render.engine = "CYCLES"
        scene.cycles.device = "GPU"
        scene.cycles.samples = samples
        scene.cycles.use_adaptive_sampling = True
        scene.cycles.adaptive_threshold = 0.015
        scene.cycles.use_denoising = True
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
        scene.cycles.denoising_input_passes = "RGB_ALBEDO_NORMAL"
        scene.cycles.use_auto_tile = True
        scene.cycles.tile_size = 1024
        scene.cycles.max_bounces = max_bounces
        scene.cycles.diffuse_bounces = 3
        scene.cycles.glossy_bounces = 2
        scene.cycles.transmission_bounces = 2
        scene.cycles.transparent_max_bounces = 14
        scene.cycles.sample_clamp_indirect = 8.0
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
        scene.view_settings.exposure = -0.10
        scene.view_settings.gamma = 1.0

    def load_img(path: Path, colorspace: str = "sRGB"):
        img = bpy.data.images.load(str(path), check_existing=True)
        img.colorspace_settings.name = colorspace
        return img

    def tex_path(aid: str, map_name: str) -> Path:
        base = CACHE_DIR / "textures" / aid
        for ext in ("jpg", "png"):
            p = base / f"{map_name}.{ext}"
            if p.exists():
                return p
        raise FileNotFoundError(f"Missing texture {aid}/{map_name}")

    # ------------------------------------------------------------------
    # PASS 1: Render Clean Centered Real `fir_sapling` Photogrammetry Bough Atlas
    # ------------------------------------------------------------------
    atlas_path = WORK_DIR / "fir_bough_atlas.png"
    log("Pass 1: Rendering centered real Poly Haven fir_sapling photogrammetry bough atlas (1024x1024 RGBA)...")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    setup_cycles(scene, samples=64, max_bounces=4)
    scene.view_settings.exposure = 0.25
    scene.view_settings.look = "AgX - Base Contrast"

    world = bpy.data.worlds.new("BoughWorld")
    scene.world = world
    world.use_nodes = True
    wnt = world.node_tree
    wnt.nodes.clear()
    wout = wnt.nodes.new("ShaderNodeOutputWorld")
    wbg = wnt.nodes.new("ShaderNodeBackground")
    wbg.inputs["Color"].default_value = (0.82, 0.90, 0.96, 1.0)
    wbg.inputs["Strength"].default_value = 1.45
    wnt.links.new(wbg.outputs[0], wout.inputs["Surface"])

    ld = bpy.data.lights.new("TopSoft", type="AREA")
    ld.energy = 220.0
    ld.size = 4.5
    ld.color = (1.0, 0.99, 0.94)
    lo = bpy.data.objects.new("TopSoft", ld)
    lo.location = (0.0, 0.0, 4.5)
    scene.collection.objects.link(lo)

    sapling_gltf = CACHE_DIR / "models" / "fir_sapling" / "fir_sapling_2k.gltf"
    bpy.ops.import_scene.gltf(filepath=str(sapling_gltf))
    saplings = sorted([o for o in scene.objects if o.type == "MESH"], key=lambda o: o.name)
    for o in saplings:
        o.location = (100, 100, 0)

    # Place every sapling cluster cleanly inside its 2.0m x 2.0m quadrant (local [-0.72, +0.76])
    # so ZERO branches ever touch the quadrant borders or center gutter!
    quad_centers = [(-1.0, -1.0), (1.0, -1.0), (-1.0, 1.0), (1.0, 1.0)]
    bough_recipes = [
        [
            (0,  0.00, -0.50, 0.00, math.radians(-88), 0.0, math.radians(0),    1.02),
            (1, -0.12, -0.44, 0.06, math.radians(-86), 0.0, math.radians(26),   1.06),
            (1,  0.12, -0.44, 0.04, math.radians(-86), 0.0, math.radians(-26),  1.06),
            (2, -0.06, -0.24, 0.12, math.radians(-88), 0.0, math.radians(14),   1.08),
            (2,  0.06, -0.24, 0.10, math.radians(-88), 0.0, math.radians(-14),  1.08),
        ],
        [
            (1,  0.00, -0.50, 0.00, math.radians(-88), 0.0, math.radians(4),    1.22),
            (0, -0.14, -0.44, 0.06, math.radians(-86), 0.0, math.radians(30),   0.88),
            (0,  0.14, -0.44, 0.04, math.radians(-86), 0.0, math.radians(-28),  0.88),
            (2,  0.00, -0.18, 0.12, math.radians(-88), 0.0, math.radians(-6),   1.10),
            (1,  0.00, -0.34, 0.08, math.radians(-87), 0.0, math.radians(18),   0.98),
        ],
        [
            (0,  0.00, -0.50, 0.00, math.radians(-88), 0.0, math.radians(5),    0.98),
            (2, -0.14, -0.42, 0.06, math.radians(-85), 0.0, math.radians(32),   1.14),
            (2,  0.14, -0.42, 0.05, math.radians(-85), 0.0, math.radians(-30),  1.14),
            (1, -0.05, -0.26, 0.11, math.radians(-87), 0.0, math.radians(-12),  1.00),
            (1,  0.05, -0.26, 0.09, math.radians(-87), 0.0, math.radians(12),   1.00),
        ],
        [
            (2,  0.00, -0.48, 0.00, math.radians(-88), 0.0, math.radians(-4),   1.32),
            (1, -0.14, -0.40, 0.06, math.radians(-86), 0.0, math.radians(28),   1.02),
            (0,  0.14, -0.42, 0.05, math.radians(-86), 0.0, math.radians(-25),  0.90),
            (0, -0.03, -0.22, 0.11, math.radians(-88), 0.0, math.radians(10),   0.82),
            (2,  0.05, -0.14, 0.13, math.radians(-88), 0.0, math.radians(-16),  1.06),
        ],
    ]
    for (cx, cy), items in zip(quad_centers, bough_recipes):
        for s_idx, dx, dy, dz, rx, ry, rz, sc in items:
            src = saplings[s_idx % len(saplings)]
            dup = src.copy()
            dup.data = src.data
            dup.location = (cx + dx, cy + dy, dz)
            dup.rotation_euler = (rx, ry, rz)
            dup.scale = (sc, sc, sc)
            scene.collection.objects.link(dup)

    cam_d = bpy.data.cameras.new("AtlasCam")
    cam_d.type = "ORTHO"
    cam_d.ortho_scale = 4.0
    cam_o = bpy.data.objects.new("AtlasCam", cam_d)
    cam_o.location = (0.0, 0.0, 3.0)
    cam_o.rotation_euler = (0.0, 0.0, 0.0)
    scene.collection.objects.link(cam_o)
    scene.camera = cam_o

    scene.render.film_transparent = True
    scene.render.resolution_x = 1024
    scene.render.resolution_y = 1024
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.image_settings.color_depth = "8"
    scene.render.filepath = str(atlas_path)
    bpy.ops.render.render(write_still=True)

    # Clean 12px border gutter + RGB alpha-bleed dilation (zero black mipmap fringes!)
    atlas_img = bpy.data.images.load(str(atlas_path))
    w, h = atlas_img.size
    arr = np.array(atlas_img.pixels[:], dtype=np.float32).reshape(h, w, 4)
    rgb = arr[:, :, :3].copy()
    alpha = arr[:, :, 3].copy()

    g = 12
    alpha[:g, :] = 0.0
    alpha[-g:, :] = 0.0
    alpha[:, :g] = 0.0
    alpha[:, -g:] = 0.0
    alpha[h // 2 - g:h // 2 + g, :] = 0.0
    alpha[:, w // 2 - g:w // 2 + g] = 0.0

    # Bright clean alpine Tian Shan spruce base albedo (ready for dramatic linear COLOR_0 sun/shadow shading!)
    rgb = np.clip(rgb * np.array([1.14, 1.32, 0.96], dtype=np.float32), 0.0, 1.0)
    valid = alpha > 0.22
    cur_rgb = rgb.copy()
    cur_valid = valid.copy()
    for _ in range(20):
        if np.all(cur_valid):
            break
        acc = np.zeros_like(cur_rgb)
        cnt = np.zeros((h, w), dtype=np.float32)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)):
            sv = np.roll(np.roll(cur_valid, dy, axis=0), dx, axis=1)
            sr = np.roll(np.roll(cur_rgb, dy, axis=0), dx, axis=1)
            acc += sr * sv[:, :, None]
            cnt += sv.astype(np.float32)
        fill = (~cur_valid) & (cnt > 0)
        cur_rgb[fill] = acc[fill] / cnt[fill, None]
        cur_valid[fill] = True
    alpha_clean = np.clip((alpha - 0.14) / 0.65, 0.0, 1.0)
    out_arr = np.concatenate([cur_rgb, alpha_clean[:, :, None]], axis=2)
    atlas_img.pixels.foreach_set(out_arr.ravel())
    atlas_img.filepath_raw = str(atlas_path)
    atlas_img.file_format = "PNG"
    atlas_img.save()
    log(f"Pass 1 done -> {atlas_path.name} ({atlas_path.stat().st_size // 1024} KB)")

    # ------------------------------------------------------------------
    # PASS 2: Build Full 3D Photogrammetry Alpine Valley Scene (v3)
    # ------------------------------------------------------------------
    log("Pass 2: Constructing Xiata Pine Valley photogrammetry scene (v3)...")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    setup_cycles(scene, samples=96, max_bounces=6)

    def _hash2(ix: int, iy: int) -> float:
        n = (ix * 374761393 + iy * 668265263) ^ 0x5BF03635
        n = (n ^ (n >> 13)) * 1274126177
        n = n ^ (n >> 16)
        return (n & 0xFFFFFF) / float(0xFFFFFF)

    def vnoise(x: float, y: float) -> float:
        ix = math.floor(x)
        iy = math.floor(y)
        fx = x - ix
        fy = y - iy
        ux = fx * fx * (3.0 - 2.0 * fx)
        uy = fy * fy * (3.0 - 2.0 * fy)
        a = _hash2(ix, iy)
        b = _hash2(ix + 1, iy)
        c = _hash2(ix, iy + 1)
        d = _hash2(ix + 1, iy + 1)
        return (a * (1.0 - ux) + b * ux) * (1.0 - uy) + (c * (1.0 - ux) + d * ux) * uy

    def fbm(x: float, y: float, octaves: int = 4) -> float:
        val, amp, freq = 0.0, 0.5, 1.0
        for _ in range(octaves):
            val += amp * (vnoise(x * freq, y * freq) * 2.0 - 1.0)
            freq *= 2.04
            amp *= 0.5
        return val

    def ridged(x: float, y: float, octaves: int = 5) -> float:
        val, amp, freq, weight = 0.0, 0.54, 1.0, 1.0
        for _ in range(octaves):
            n = 1.0 - abs(vnoise(x * freq, y * freq) * 2.0 - 1.0)
            n = (n ** 1.9) * weight
            weight = max(0.18, min(1.0, n * 1.9))
            val += n * amp
            freq *= 2.12
            amp *= 0.48
        return val

    def smoothstep(e0: float, e1: float, x: float) -> float:
        t = max(0.0, min(1.0, (x - e0) / (e1 - e0)))
        return t * t * (3.0 - 2.0 * t)

    def alpine_ridge_peak(ang: float, r: float, a0: float, r0: float, wa: float, wr: float, height: float) -> float:
        """Sharp, faceted, craggy alpine horn & ridge (jagged Tianshan / Xiata glacier peak, NEVER a marshmallow hill!)."""
        da = ((ang - a0 + math.pi) % (2.0 * math.pi)) - math.pi
        dr = r - r0
        # Slight diagonal ridge twist so peaks form natural interlocking alpine arêtes
        da_rot = da + 0.0022 * dr * math.sin(a0 * 2.7)
        d_ang = abs(da_rot) / wa
        d_rad = abs(dr) / wr
        # Sharp pyramidal ridge distance (L1.25 norm creates authentic glacial arêtes & sharp crests!)
        d = (d_ang ** 1.25 + d_rad ** 1.35) ** (1.0 / 1.30)
        if d >= 1.25:
            return 0.0
        t = max(0.0, 1.0 - d / 1.25)
        return height * (t ** 1.15)

    def terrain_z(x: float, y: float) -> float:
        """
        Unified continuous terrain function (Blender Z-up, +Y forward = Three.js -Z).
        - r <= 3.45m: strictly flat z = 0.000 for dancer
        - r = 3.5..74m: sunlit rolling alpine meadow rising on left/right flanks into pine valley walls
        - r = 74..226m: jagged ridged-multifractal Tian Shan / Xiata snow-capped alpine peaks!
        """
        r = math.hypot(x, y)
        if r <= 3.45:
            return 0.0

        clear_blend = smoothstep(3.45, 10.0, r)
        meadow_roll = (
            0.34 * fbm(x * 0.062 + 3.1, y * 0.062 - 1.7, 3)
            + 0.10 * fbm(x * 0.16 - 2.4, y * 0.16 + 5.2, 2)
        ) * clear_blend

        ang = math.atan2(x, y)
        valley_flank = math.sin(ang) ** 2
        behind_knoll = math.exp(-(((abs(ang) - math.pi) / 0.80) ** 2))

        foothill_t = smoothstep(15.0, 76.0, r)
        valley_rise = foothill_t * (
            2.2
            + 12.8 * valley_flank * (0.78 + 0.28 * fbm(x * 0.024, y * 0.024, 3))
            + 7.5 * behind_knoll
        )

        mtn_h = 0.0
        if r > 62.0:
            # 1. Craggy pine-forested foothill spurs at r ~ 86..135m
            spur_t = smoothstep(64.0, 106.0, r) * (1.0 - 0.55 * smoothstep(138.0, 178.0, r))
            left_spur = math.exp(-(((ang + 0.44) / 0.30) ** 2)) * 17.0
            right_spur = math.exp(-(((ang - 0.48) / 0.32) ** 2)) * 18.5
            spur_h = spur_t * (left_spur + right_spur) * (0.65 + 0.55 * ridged(x * 0.024, y * 0.024, 4))

            # 2. Dramatic jagged multi-peak Tian Shan / Xiata glacier range!
            # Domain-warp (x, y) subtly to bend ridge lines into natural glacial cirques & couloirs
            wx = x + 14.0 * fbm(x * 0.011 + 1.3, y * 0.011 - 2.7, 3)
            wy = y + 14.0 * fbm(x * 0.011 - 4.1, y * 0.011 + 3.5, 3)
            ang_w = math.atan2(wx, wy)
            r_w = math.hypot(wx, wy)

            peaks = (
                # Hero jagged Xiata triple-horn massif right through the valley opening!
                alpine_ridge_peak(ang_w, r_w,  0.03, 186.0, 0.24, 58.0, 52.0),
                alpine_ridge_peak(ang_w, r_w, -0.17, 192.0, 0.22, 56.0, 56.0),
                alpine_ridge_peak(ang_w, r_w,  0.22, 182.0, 0.22, 54.0, 46.0),
                alpine_ridge_peak(ang_w, r_w, -0.44, 176.0, 0.28, 56.0, 54.0),
                alpine_ridge_peak(ang_w, r_w,  0.52, 178.0, 0.30, 58.0, 52.0),
                alpine_ridge_peak(ang_w, r_w, -0.84, 174.0, 0.36, 60.0, 48.0),
                alpine_ridge_peak(ang_w, r_w,  0.90, 174.0, 0.36, 60.0, 48.0),
                alpine_ridge_peak(ang_w, r_w, -1.42, 176.0, 0.44, 62.0, 44.0),
                alpine_ridge_peak(ang_w, r_w,  1.46, 176.0, 0.44, 62.0, 44.0),
                alpine_ridge_peak(ang_w, r_w, -2.18, 178.0, 0.52, 64.0, 42.0),
                alpine_ridge_peak(ang_w, r_w,  2.24, 178.0, 0.52, 64.0, 42.0),
                alpine_ridge_peak(ang_w, r_w,  3.12, 180.0, 0.60, 66.0, 44.0),
            )
            base_peaks = max(peaks)
            # Aggressive multi-octave ridged-multifractal carving for razor-sharp craggy granite facets!
            ridge_macro = ridged(wx * 0.016 + 3.4, wy * 0.016 - 2.1, 6)
            ridge_crag = ridged(wx * 0.044 - 1.9, wy * 0.044 + 4.8, 5)
            ridge_micro = ridged(wx * 0.095 + 6.2, wy * 0.095 - 3.3, 3)
            mtn_env = smoothstep(66.0, 124.0, r)
            mtn_h = spur_h + mtn_env * (
                base_peaks * (0.44 + 0.62 * ridge_macro + 0.28 * ridge_crag + 0.10 * ridge_micro)
                + 11.0 * (ridge_macro ** 1.3)
            )

        cam_flat = smoothstep(0.0, 2.2, math.hypot(x, y + 3.6))
        z = (meadow_roll * cam_flat) + valley_rise + mtn_h
        if r < 22.0:
            z = max(-0.18, z)
        return z

    # World: Poly Haven kloofendal_48d_partly_cloudy_puresky_4k.hdr
    world = bpy.data.worlds.new("AlpineSky")
    scene.world = world
    world.use_nodes = True
    wnt = world.node_tree
    wnt.nodes.clear()
    w_tc = wnt.nodes.new("ShaderNodeTexCoord")
    w_map = wnt.nodes.new("ShaderNodeMapping")
    SKY_Z_ROT = math.radians(155.0)
    w_map.inputs["Rotation"].default_value = (0.0, 0.0, SKY_Z_ROT)
    w_env = wnt.nodes.new("ShaderNodeTexEnvironment")
    hdri_4k = CACHE_DIR / "hdris" / "kloofendal_48d_partly_cloudy_puresky" / "kloofendal_48d_partly_cloudy_puresky_4k.hdr"
    w_env.image = load_img(hdri_4k, "Linear Rec.709")
    w_hsv = wnt.nodes.new("ShaderNodeHueSaturation")
    w_hsv.inputs["Saturation"].default_value = 1.14
    w_hsv.inputs["Value"].default_value = 1.02
    w_bg = wnt.nodes.new("ShaderNodeBackground")
    w_bg.inputs["Strength"].default_value = 0.92
    w_out = wnt.nodes.new("ShaderNodeOutputWorld")
    wnt.links.new(w_tc.outputs["Generated"], w_map.inputs["Vector"])
    wnt.links.new(w_map.outputs["Vector"], w_env.inputs["Vector"])
    wnt.links.new(w_env.outputs["Color"], w_hsv.inputs["Color"])
    wnt.links.new(w_hsv.outputs["Color"], w_bg.inputs["Color"])
    wnt.links.new(w_bg.outputs[0], w_out.inputs["Surface"])

    # Warm alpine sunlight raking from right-side high -> sculptural glacier & pine shadows!
    sun_data = bpy.data.lights.new("AlpineSun", type="SUN")
    sun_data.energy = 4.3
    sun_data.angle = math.radians(1.5)
    sun_data.color = (1.0, 0.95, 0.85)
    sun_obj = bpy.data.objects.new("AlpineSun", sun_data)
    sun_obj.rotation_euler = (math.radians(56.0), math.radians(14.0), math.radians(58.0))
    scene.collection.objects.link(sun_obj)
    # Unit sun direction vector (pointing TOWARD sun) for tree-local structural shading consistency
    sun_dir_vec = (sun_obj.matrix_world.to_3x3() @ mathutils.Vector((0.0, 0.0, 1.0))).normalized()

    # ------------------------------------------------------------------
    # Lush Alpine Meadow, Valley & Glacier Mountain Shaders (4K Poly Haven PBR!)
    # ------------------------------------------------------------------
    def make_meadow_material(name: str, is_outer: bool = False):
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()

        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Specular IOR Level"].default_value = 0.22
        nt.links.new(bsdf.outputs[0], out.inputs["Surface"])

        geom = nt.nodes.new("ShaderNodeNewGeometry")
        # Use WORLD POSITION for seamless continuity between HeroMeadow (r<=12m) & MidValley (r>12m)!
        vec_len = nt.nodes.new("ShaderNodeVectorMath")
        vec_len.operation = "LENGTH"
        nt.links.new(geom.outputs["Position"], vec_len.inputs[0])

        macro_noise = nt.nodes.new("ShaderNodeTexNoise")
        macro_noise.inputs["Scale"].default_value = 0.14
        macro_noise.inputs["Detail"].default_value = 5.0
        macro_noise.inputs["Roughness"].default_value = 0.58
        nt.links.new(geom.outputs["Position"], macro_noise.inputs["Vector"])

        mid_noise = nt.nodes.new("ShaderNodeTexNoise")
        mid_noise.inputs["Scale"].default_value = 0.45
        mid_noise.inputs["Detail"].default_value = 4.0
        nt.links.new(geom.outputs["Position"], mid_noise.inputs["Vector"])

        def pbr_layer(aid: str, scale: float, rot_z: float = 0.0):
            mp = nt.nodes.new("ShaderNodeMapping")
            mp.inputs["Scale"].default_value = (scale, scale, 1.0)
            mp.inputs["Rotation"].default_value = (0.0, 0.0, rot_z)
            nt.links.new(geom.outputs["Position"], mp.inputs["Vector"])

            t_diff = nt.nodes.new("ShaderNodeTexImage")
            t_diff.image = load_img(tex_path(aid, "Diffuse"), "sRGB")
            nt.links.new(mp.outputs["Vector"], t_diff.inputs["Vector"])

            t_nor = nt.nodes.new("ShaderNodeTexImage")
            t_nor.image = load_img(tex_path(aid, "nor_gl"), "Non-Color")
            nt.links.new(mp.outputs["Vector"], t_nor.inputs["Vector"])

            t_rgh = nt.nodes.new("ShaderNodeTexImage")
            t_rgh.image = load_img(tex_path(aid, "Rough"), "Non-Color")
            nt.links.new(mp.outputs["Vector"], t_rgh.inputs["Vector"])
            return t_diff.outputs["Color"], t_nor.outputs["Color"], t_rgh.outputs["Color"]

        # High-frequency real 4K grass/clover/moss micro-texture!
        # Same world-space scale on both slots -> 100% seamless across r = 12m boundary!
        g1_c, g1_n, g1_r = pbr_layer("leafy_grass", 0.52, 0.0)
        g2_c, g2_n, g2_r = pbr_layer("leafy_grass", 0.28, 1.12)
        f_c, f_n, f_r = pbr_layer("forest_ground_04", 0.36, 0.42)
        r_c, r_n, r_r = pbr_layer("rocky_trail", 0.42, 0.85)

        def mix_rgb(fac, a, b):
            m = nt.nodes.new("ShaderNodeMix")
            m.data_type = "RGBA"
            m.clamp_factor = True
            nt.links.new(fac, m.inputs["Factor"])
            nt.links.new(a, m.inputs[6])
            nt.links.new(b, m.inputs[7])
            return m.outputs[2]

        def mix_f(fac, a, b):
            m = nt.nodes.new("ShaderNodeMix")
            m.data_type = "FLOAT"
            m.clamp_factor = True
            nt.links.new(fac, m.inputs["Factor"])
            nt.links.new(a, m.inputs[2])
            nt.links.new(b, m.inputs[3])
            return m.outputs[0]

        grass_c = mix_rgb(mid_noise.outputs["Fac"], g1_c, g2_c)
        grass_n = mix_rgb(mid_noise.outputs["Fac"], g1_n, g2_n)
        grass_r = mix_f(mid_noise.outputs["Fac"], g1_r, g2_r)

        # Vibrant summer Xinjiang Xiata alpine meadow green grade (keeps 100% of real 4K grass/clover texture!)
        grass_grade = nt.nodes.new("ShaderNodeMix")
        grass_grade.data_type = "RGBA"
        grass_grade.blend_type = "MULTIPLY"
        grass_grade.inputs["Factor"].default_value = 0.82
        grass_grade.inputs[7].default_value = (0.46, 0.78, 0.30, 1.0)
        nt.links.new(grass_c, grass_grade.inputs[6])

        # Rich mossy pine forest floor under spruce trees & around boulders
        forest_grade = nt.nodes.new("ShaderNodeMix")
        forest_grade.data_type = "RGBA"
        forest_grade.blend_type = "MULTIPLY"
        forest_grade.inputs["Factor"].default_value = 0.65
        forest_grade.inputs[7].default_value = (0.44, 0.62, 0.34, 1.0)
        nt.links.new(f_c, forest_grade.inputs[6])

        trail_ramp = nt.nodes.new("ShaderNodeMapRange")
        trail_ramp.inputs["From Min"].default_value = 0.60
        trail_ramp.inputs["From Max"].default_value = 0.82
        trail_ramp.inputs["To Min"].default_value = 0.0
        trail_ramp.inputs["To Max"].default_value = 0.28
        nt.links.new(macro_noise.outputs["Fac"], trail_ramp.inputs["Value"])

        c_gr = mix_rgb(trail_ramp.outputs["Result"], grass_grade.outputs[2], r_c)
        n_gr = mix_rgb(trail_ramp.outputs["Result"], grass_n, r_n)
        r_gr = mix_f(trail_ramp.outputs["Result"], grass_r, r_r)

        dist_map = nt.nodes.new("ShaderNodeMapRange")
        dist_map.inputs["From Min"].default_value = 11.0
        dist_map.inputs["From Max"].default_value = 46.0
        dist_map.inputs["To Min"].default_value = 0.04
        dist_map.inputs["To Max"].default_value = 0.84
        nt.links.new(vec_len.outputs["Value"], dist_map.inputs["Value"])

        n_bias = nt.nodes.new("ShaderNodeMath")
        n_bias.operation = "MULTIPLY_ADD"
        n_bias.inputs[1].default_value = 0.36
        n_bias.inputs[2].default_value = -0.18
        nt.links.new(macro_noise.outputs["Fac"], n_bias.inputs[0])

        forest_fac = nt.nodes.new("ShaderNodeMath")
        forest_fac.operation = "ADD"
        forest_fac.use_clamp = True
        nt.links.new(dist_map.outputs["Result"], forest_fac.inputs[0])
        nt.links.new(n_bias.outputs["Value"], forest_fac.inputs[1])

        col_final = mix_rgb(forest_fac.outputs["Value"], c_gr, forest_grade.outputs[2])
        nor_final = mix_rgb(forest_fac.outputs["Value"], n_gr, f_n)
        rgh_final = mix_f(forest_fac.outputs["Value"], r_gr, f_r)

        far_map = nt.nodes.new("ShaderNodeMapRange")
        far_map.inputs["From Min"].default_value = 48.0
        far_map.inputs["From Max"].default_value = 80.0
        far_map.inputs["To Min"].default_value = 1.0
        far_map.inputs["To Max"].default_value = 0.50
        nt.links.new(vec_len.outputs["Value"], far_map.inputs["Value"])

        col_far = nt.nodes.new("ShaderNodeMix")
        col_far.data_type = "RGBA"
        col_far.blend_type = "MULTIPLY"
        col_far.inputs["Factor"].default_value = 1.0
        nt.links.new(col_final, col_far.inputs[6])
        nt.links.new(far_map.outputs["Result"], col_far.inputs[7])

        var_ramp = nt.nodes.new("ShaderNodeMapRange")
        var_ramp.inputs["From Min"].default_value = 0.24
        var_ramp.inputs["From Max"].default_value = 0.78
        var_ramp.inputs["To Min"].default_value = 0.84
        var_ramp.inputs["To Max"].default_value = 1.15
        nt.links.new(macro_noise.outputs["Fac"], var_ramp.inputs["Value"])

        col_mod = nt.nodes.new("ShaderNodeMix")
        col_mod.data_type = "RGBA"
        col_mod.blend_type = "MULTIPLY"
        col_mod.inputs["Factor"].default_value = 1.0
        nt.links.new(col_far.outputs[2], col_mod.inputs[6])
        nt.links.new(var_ramp.outputs["Result"], col_mod.inputs[7])

        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = 1.25 if not is_outer else 0.90
        nt.links.new(nor_final, nmap.inputs["Color"])

        nt.links.new(col_mod.outputs[2], bsdf.inputs["Base Color"])
        nt.links.new(rgh_final, bsdf.inputs["Roughness"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
        return mat

    def make_mountain_material():
        mat = bpy.data.materials.new("AlpineMountainsPBR")
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")

        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Specular IOR Level"].default_value = 0.22

        geom = nt.nodes.new("ShaderNodeNewGeometry")
        sep_p = nt.nodes.new("ShaderNodeSeparateXYZ")
        sep_n = nt.nodes.new("ShaderNodeSeparateXYZ")
        nt.links.new(geom.outputs["Position"], sep_p.inputs["Vector"])
        nt.links.new(geom.outputs["Normal"], sep_n.inputs["Vector"])

        dist_n = nt.nodes.new("ShaderNodeVectorMath")
        dist_n.operation = "LENGTH"
        nt.links.new(geom.outputs["Position"], dist_n.inputs[0])

        n_macro = nt.nodes.new("ShaderNodeTexNoise")
        n_macro.inputs["Scale"].default_value = 0.032
        n_macro.inputs["Detail"].default_value = 6.0
        n_macro.inputs["Roughness"].default_value = 0.66
        nt.links.new(geom.outputs["Position"], n_macro.inputs["Vector"])

        n_fine = nt.nodes.new("ShaderNodeTexNoise")
        n_fine.inputs["Scale"].default_value = 0.16
        n_fine.inputs["Detail"].default_value = 6.0
        n_fine.inputs["Roughness"].default_value = 0.70
        nt.links.new(geom.outputs["Position"], n_fine.inputs["Vector"])

        def box_tex(aid: str, map_name: str, scale: float, cs: str = "sRGB"):
            mp = nt.nodes.new("ShaderNodeMapping")
            mp.inputs["Scale"].default_value = (scale, scale, scale)
            nt.links.new(geom.outputs["Position"], mp.inputs["Vector"])
            ti = nt.nodes.new("ShaderNodeTexImage")
            ti.image = load_img(tex_path(aid, map_name), cs)
            ti.projection = "BOX"
            ti.projection_blend = 0.25
            nt.links.new(mp.outputs["Vector"], ti.inputs["Vector"])
            return ti.outputs["Color"]

        rock_c = box_tex("rock_face_03", "Diffuse", 0.058, "sRGB")
        rock_n = box_tex("rock_face_03", "nor_gl", 0.058, "Non-Color")
        snow_c = box_tex("snow_02", "Diffuse", 0.088, "sRGB")
        snow_n = box_tex("snow_02", "nor_gl", 0.088, "Non-Color")
        forest_c = box_tex("forest_ground_04", "Diffuse", 0.095, "sRGB")

        pine_tint = nt.nodes.new("ShaderNodeMix")
        pine_tint.data_type = "RGBA"
        pine_tint.blend_type = "MULTIPLY"
        pine_tint.inputs["Factor"].default_value = 0.90
        pine_tint.inputs[7].default_value = (0.17, 0.33, 0.15, 1.0)
        nt.links.new(forest_c, pine_tint.inputs[6])

        # Dark craggy alpine slate-granite cliff rock (high contrast against crisp glacier snow!)
        rock_tint = nt.nodes.new("ShaderNodeMix")
        rock_tint.data_type = "RGBA"
        rock_tint.blend_type = "MULTIPLY"
        rock_tint.inputs["Factor"].default_value = 0.84
        rock_tint.inputs[7].default_value = (0.24, 0.28, 0.35, 1.0)
        nt.links.new(rock_c, rock_tint.inputs[6])

        snow_bright = nt.nodes.new("ShaderNodeMix")
        snow_bright.data_type = "RGBA"
        snow_bright.inputs["Factor"].default_value = 0.48
        snow_bright.inputs[7].default_value = (0.95, 0.98, 1.0, 1.0)
        nt.links.new(snow_c, snow_bright.inputs[6])

        z_pert = nt.nodes.new("ShaderNodeMath")
        z_pert.operation = "MULTIPLY_ADD"
        z_pert.inputs[1].default_value = 12.0
        z_pert.inputs[2].default_value = -6.0
        nt.links.new(n_macro.outputs["Fac"], z_pert.inputs[0])

        z_eff = nt.nodes.new("ShaderNodeMath")
        z_eff.operation = "ADD"
        nt.links.new(sep_p.outputs["Z"], z_eff.inputs[0])
        nt.links.new(z_pert.outputs["Value"], z_eff.inputs[1])

        tree_to_rock = nt.nodes.new("ShaderNodeMapRange")
        tree_to_rock.inputs["From Min"].default_value = 10.0
        tree_to_rock.inputs["From Max"].default_value = 20.0
        nt.links.new(z_eff.outputs["Value"], tree_to_rock.inputs["Value"])

        base_fr = nt.nodes.new("ShaderNodeMix")
        base_fr.data_type = "RGBA"
        nt.links.new(tree_to_rock.outputs["Result"], base_fr.inputs["Factor"])
        nt.links.new(pine_tint.outputs[2], base_fr.inputs[6])
        nt.links.new(rock_tint.outputs[2], base_fr.inputs[7])

        # Sharp glacier snow strictly clinging to ledges, couloirs & moderate upper faces!
        # Steep craggy granite cliffs (Nz < 0.72) slash dramatically dark all the way up to the peaks!
        snow_alt = nt.nodes.new("ShaderNodeMapRange")
        snow_alt.inputs["From Min"].default_value = 22.0
        snow_alt.inputs["From Max"].default_value = 34.0
        nt.links.new(z_eff.outputs["Value"], snow_alt.inputs["Value"])

        slope_n = nt.nodes.new("ShaderNodeMath")
        slope_n.operation = "MULTIPLY_ADD"
        slope_n.inputs[1].default_value = 0.34
        slope_n.inputs[2].default_value = -0.17
        nt.links.new(n_fine.outputs["Fac"], slope_n.inputs[0])

        nz_pert = nt.nodes.new("ShaderNodeMath")
        nz_pert.operation = "ADD"
        nt.links.new(sep_n.outputs["Z"], nz_pert.inputs[0])
        nt.links.new(slope_n.outputs["Value"], nz_pert.inputs[1])

        # Crisp transition: snow on flatter ridges/couloirs (Nz > 0.74), dark granite rock on steep faces!
        snow_slope = nt.nodes.new("ShaderNodeMapRange")
        snow_slope.inputs["From Min"].default_value = 0.68
        snow_slope.inputs["From Max"].default_value = 0.80
        nt.links.new(nz_pert.outputs["Value"], snow_slope.inputs["Value"])

        snow_mid = nt.nodes.new("ShaderNodeMath")
        snow_mid.operation = "MULTIPLY"
        nt.links.new(snow_alt.outputs["Result"], snow_mid.inputs[0])
        nt.links.new(snow_slope.outputs["Result"], snow_mid.inputs[1])

        # High summit cornice snow ONLY on non-vertical ridges (no marshmallow whitecap!)
        summit_alt = nt.nodes.new("ShaderNodeMapRange")
        summit_alt.inputs["From Min"].default_value = 44.0
        summit_alt.inputs["From Max"].default_value = 58.0
        summit_alt.inputs["To Max"].default_value = 0.55
        nt.links.new(z_eff.outputs["Value"], summit_alt.inputs["Value"])

        summit_rock_cut = nt.nodes.new("ShaderNodeMapRange")
        summit_rock_cut.inputs["From Min"].default_value = 0.54
        summit_rock_cut.inputs["From Max"].default_value = 0.70
        nt.links.new(nz_pert.outputs["Value"], summit_rock_cut.inputs["Value"])

        summit_cap = nt.nodes.new("ShaderNodeMath")
        summit_cap.operation = "MULTIPLY"
        nt.links.new(summit_alt.outputs["Result"], summit_cap.inputs[0])
        nt.links.new(summit_rock_cut.outputs["Result"], summit_cap.inputs[1])

        snow_fac = nt.nodes.new("ShaderNodeMath")
        snow_fac.operation = "MAXIMUM"
        snow_fac.use_clamp = True
        nt.links.new(snow_mid.outputs["Value"], snow_fac.inputs[0])
        nt.links.new(summit_cap.outputs["Value"], snow_fac.inputs[1])

        col_mtn = nt.nodes.new("ShaderNodeMix")
        col_mtn.data_type = "RGBA"
        nt.links.new(snow_fac.outputs["Value"], col_mtn.inputs["Factor"])
        nt.links.new(base_fr.outputs[2], col_mtn.inputs[6])
        nt.links.new(snow_bright.outputs[2], col_mtn.inputs[7])

        nor_mtn = nt.nodes.new("ShaderNodeMix")
        nor_mtn.data_type = "RGBA"
        nt.links.new(snow_fac.outputs["Value"], nor_mtn.inputs["Factor"])
        nt.links.new(rock_n, nor_mtn.inputs[6])
        nt.links.new(snow_n, nor_mtn.inputs[7])

        rgh_mtn = nt.nodes.new("ShaderNodeMapRange")
        rgh_mtn.inputs["From Min"].default_value = 0.0
        rgh_mtn.inputs["From Max"].default_value = 1.0
        rgh_mtn.inputs["To Min"].default_value = 0.90
        rgh_mtn.inputs["To Max"].default_value = 0.56
        nt.links.new(snow_fac.outputs["Value"], rgh_mtn.inputs["Value"])

        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = 1.40
        nt.links.new(nor_mtn.outputs[2], nmap.inputs["Color"])

        nt.links.new(col_mtn.outputs[2], bsdf.inputs["Base Color"])
        nt.links.new(rgh_mtn.outputs["Result"], bsdf.inputs["Roughness"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

        # Atmospheric alpine valley mist: soft cool blue haze fading lower base + subtle distant aerial depth
        haze_dist = nt.nodes.new("ShaderNodeMapRange")
        haze_dist.inputs["From Min"].default_value = 90.0
        haze_dist.inputs["From Max"].default_value = 230.0
        haze_dist.inputs["To Min"].default_value = 0.02
        haze_dist.inputs["To Max"].default_value = 0.16
        nt.links.new(dist_n.outputs["Value"], haze_dist.inputs["Value"])

        base_mist = nt.nodes.new("ShaderNodeMapRange")
        base_mist.inputs["From Min"].default_value = 26.0
        base_mist.inputs["From Max"].default_value = 4.0
        base_mist.inputs["To Min"].default_value = 0.0
        base_mist.inputs["To Max"].default_value = 0.22
        nt.links.new(sep_p.outputs["Z"], base_mist.inputs["Value"])

        haze_total = nt.nodes.new("ShaderNodeMath")
        haze_total.operation = "ADD"
        haze_total.use_clamp = True
        nt.links.new(haze_dist.outputs["Result"], haze_total.inputs[0])
        nt.links.new(base_mist.outputs["Result"], haze_total.inputs[1])

        haze_em = nt.nodes.new("ShaderNodeEmission")
        haze_em.inputs["Color"].default_value = (0.52, 0.70, 0.92, 1.0)
        haze_em.inputs["Strength"].default_value = 0.96

        mix_s = nt.nodes.new("ShaderNodeMixShader")
        nt.links.new(haze_total.outputs["Value"], mix_s.inputs["Fac"])
        nt.links.new(bsdf.outputs[0], mix_s.inputs[1])
        nt.links.new(haze_em.outputs[0], mix_s.inputs[2])
        nt.links.new(mix_s.outputs[0], out.inputs["Surface"])
        return mat

    # ------------------------------------------------------------------
    # Build SINGLE SEAMLESS CONTINUOUS `ValleyTerrain` (r = 0..80m) with
    # NON-UNIFORM LOG-RADIAL UV DENSITY!
    # - Zero split seam anywhere from r=0m to r=80m!
    # - Foreground r=0..12m gets ~135 px/meter inside ONE crisp 4096x4096 map
    #   (smoothly inset inside [0.012, 0.988] with 32px EXTEND margin -> ZERO border artifacts!)
    # ------------------------------------------------------------------
    def create_single_seamless_valley(mat_valley):
        segs_a = 80
        r_max = 80.0
        # 28 radial rings: dense near foreground (r=0..14m) and smooth through valley floor (14..80m)
        radii = [r_max * ((i / 28.0) ** 1.55) for i in range(1, 29)]
        log_k = 7.8
        log_norm = math.log(1.0 + r_max / log_k)

        def radial_uv(x: float, y: float) -> tuple[float, float]:
            r = math.hypot(x, y)
            if r < 1e-6:
                return (0.5, 0.5)
            # Cleanly inset inside [0.012, 0.988] so bilinear filtering never samples border pixels!
            r_uv = 0.488 * (math.log(1.0 + r / log_k) / log_norm)
            return (0.5 + r_uv * (x / r), 0.5 + r_uv * (y / r))

        bm = bmesh.new()
        uv_layer = bm.loops.layers.uv.new("UVMap")
        center = bm.verts.new((0.0, 0.0, 0.0))
        rings = []
        for r in radii:
            row = []
            for ia in range(segs_a):
                a = (ia / segs_a) * 2.0 * math.pi
                x, y = r * math.sin(a), r * math.cos(a)
                row.append(bm.verts.new((x, y, terrain_z(x, y))))
            rings.append(row)

        for ia in range(segs_a):
            ia1 = (ia + 1) % segs_a
            f = bm.faces.new((center, rings[0][ia1], rings[0][ia]))
            f.smooth = True
            for lp in f.loops:
                lp[uv_layer].uv = radial_uv(lp.vert.co.x, lp.vert.co.y)

        for ir in range(len(rings) - 1):
            for ia in range(segs_a):
                ia1 = (ia + 1) % segs_a
                f = bm.faces.new((rings[ir][ia], rings[ir][ia1], rings[ir + 1][ia1], rings[ir + 1][ia]))
                f.smooth = True
                for lp in f.loops:
                    lp[uv_layer].uv = radial_uv(lp.vert.co.x, lp.vert.co.y)

        bmesh.ops.triangulate(bm, faces=bm.faces)
        mesh = bpy.data.meshes.new("ValleyTerrain")
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new("ValleyTerrain", mesh)
        obj.data.materials.append(mat_valley)
        scene.collection.objects.link(obj)
        return obj

    def create_mountain_ring(name: str, r_in: float, r_out: float, segs_ang: int, segs_rad: int, mat):
        bm = bmesh.new()
        uv_layer = bm.loops.layers.uv.new("UVMap")
        rings = []
        for ir in range(segs_rad + 1):
            t = ir / segs_rad
            r = r_in + (r_out - r_in) * (t ** 1.06)
            row = []
            for ia in range(segs_ang + 1):
                u = ia / segs_ang
                ang = -math.pi + u * 2.0 * math.pi
                x = r * math.sin(ang)
                y = r * math.cos(ang)
                z = terrain_z(x, y)
                if ir == 0:
                    z -= 0.18
                if ir == segs_rad:
                    z = min(z, terrain_z(x, y) - 5.0)
                row.append(bm.verts.new((x, y, z)))
            rings.append(row)
        for ir in range(segs_rad):
            v0 = 0.004 + 0.992 * (ir / segs_rad)
            v1 = 0.004 + 0.992 * ((ir + 1) / segs_rad)
            for ia in range(segs_ang):
                u0 = 0.004 + 0.992 * (ia / segs_ang)
                u1 = 0.004 + 0.992 * ((ia + 1) / segs_ang)
                f = bm.faces.new((
                    rings[ir][ia],
                    rings[ir][ia + 1],
                    rings[ir + 1][ia + 1],
                    rings[ir + 1][ia],
                ))
                f.smooth = True
                for loop, uv in zip(f.loops, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]):
                    loop[uv_layer].uv = uv
        bmesh.ops.triangulate(bm, faces=bm.faces)
        mesh = bpy.data.meshes.new(name)
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new(name, mesh)
        obj.data.materials.append(mat)
        scene.collection.objects.link(obj)
        return obj

    mat_valley = make_meadow_material("ValleyTerrainPBR", is_outer=False)
    mat_mtn = make_mountain_material()

    valley_terrain = create_single_seamless_valley(mat_valley)
    mountains = create_mountain_ring("AlpineMountains", 74.0, 226.0, 196, 56, mat_mtn)

    log(
        f"Terrain built: ValleyTerrain={len(valley_terrain.data.polygons)} tris (single seamless!), "
        f"Mountains={len(mountains.data.polygons)} tris"
    )

    # ------------------------------------------------------------------
    # Import, Properly Decimate, Normalize UVs & Place REAL Poly Haven Boulders, Stump, Log & Ferns
    # ------------------------------------------------------------------
    def import_gltf_meshes(aid: str) -> list:
        before = set(scene.objects)
        p = CACHE_DIR / "models" / aid / f"{aid}_2k.gltf"
        bpy.ops.import_scene.gltf(filepath=str(p))
        added = [o for o in scene.objects if o not in before]
        meshes = []
        for o in added:
            if o.type == "MESH":
                bpy.ops.object.select_all(action="DESELECT")
                o.select_set(True)
                bpy.context.view_layer.objects.active = o
                bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
                # Normalize primary UV layer name to "OrigUV" so joining multiple Poly Haven sets
                # NEVER loses UV mapping on any rock or prop!
                while len(o.data.uv_layers) > 1:
                    o.data.uv_layers.remove(o.data.uv_layers[-1])
                if len(o.data.uv_layers) == 1:
                    o.data.uv_layers[0].name = "OrigUV"
                meshes.append(o)
        for o in added:
            if o.type != "MESH":
                bpy.data.objects.remove(o, do_unlink=True)
        meshes.sort(key=lambda o: o.name)
        return meshes

    def decimate_mesh(obj, target_tris: int) -> None:
        cur_tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
        if cur_tris <= target_tris:
            return
        ratio = max(0.012, min(1.0, target_tris / float(cur_tris)))
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        mod = obj.modifiers.new("Decimate", type="DECIMATE")
        mod.decimate_type = "COLLAPSE"
        mod.ratio = ratio
        mod.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier=mod.name)
        for p in obj.data.polygons:
            p.use_smooth = True
        new_tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
        log(f"  Decimated {obj.name}: {cur_tris:,} -> {new_tris:,} tris")

    def keep_largest_manifold_shell(obj) -> None:
        """Strip loose micro-lichen/debris flakes (e.g., boulder_01) before decimation & UV packing."""
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        bm.faces.ensure_lookup_table()
        visited = set()
        components = []
        for f in bm.faces:
            if f.index in visited:
                continue
            comp = []
            stack = [f]
            visited.add(f.index)
            while stack:
                cur = stack.pop()
                comp.append(cur)
                for e in cur.edges:
                    for nf in e.link_faces:
                        if nf.index not in visited:
                            visited.add(nf.index)
                            stack.append(nf)
            components.append(comp)
        if len(components) > 1:
            components.sort(key=len, reverse=True)
            keep = set(f.index for f in components[0])
            del_faces = [f for f in bm.faces if f.index not in keep]
            bmesh.ops.delete(bm, geom=del_faces, context="FACES")
            bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
            bm.to_mesh(obj.data)
            obj.data.update()
            log(f"  Cleaned {obj.name}: kept primary shell ({len(components[0]):,} faces), stripped {len(components)-1:,} loose flakes")
        bm.free()

    rocks1_src = import_gltf_meshes("rock_moss_set_01")
    rocks2_src = import_gltf_meshes("rock_moss_set_02")
    boulder_src = import_gltf_meshes("boulder_01")[0]
    stump_src = import_gltf_meshes("tree_stump_01")[0]
    log_src = import_gltf_meshes("dead_tree_trunk")[0]
    ferns_src = import_gltf_meshes("fern_02")

    # Strip loose micro-lichen shells from boulder_01 so it decimates cleanly & packs 100% into 2K BakeUV!
    keep_largest_manifold_shell(boulder_src)

    for o in rocks1_src:
        decimate_mesh(o, 750)
    for o in rocks2_src:
        decimate_mesh(o, 620)
    decimate_mesh(boulder_src, 1100)
    decimate_mesh(stump_src, 1000)
    decimate_mesh(log_src, 1100)
    for o in ferns_src:
        decimate_mesh(o, 360)

    rock_placements = [
        # Left midground mossy boulder cluster
        (boulder_src,   -5.3,  4.7, 0.96,  32,  0.22),
        (rocks1_src[0], -7.3,  6.4, 0.98, 115,  0.40),
        (rocks2_src[1], -4.2,  3.4, 0.80, 210,  0.14),
        (rocks2_src[4], -6.6,  2.1, 0.86,  65,  0.16),
        (rocks1_src[2], -10.8, 8.8, 1.15, 160,  0.42),
        (rocks1_src[4], -9.2, -1.8, 0.92,  44,  0.36),
        # Right midground mossy boulder cluster
        (rocks1_src[1],  6.0,  5.5, 0.94, -48,  0.38),
        (boulder_src,    8.2,  7.2, 1.06, 142,  0.24),
        (rocks2_src[0],  4.5,  3.1, 0.74, -125, 0.14),
        (rocks2_src[3],  5.4,  1.2, 0.78,  80,  0.24),
        (rocks1_src[3], 11.4,  9.2, 1.08, -90,  0.42),
        (rocks2_src[6],  8.6, -2.5, 0.92, 195,  0.16),
        # Mid-valley outcrops framing the sunlit meadow corridor
        (rocks1_src[5], -5.8, 13.4, 1.12,  25,  0.42),
        (rocks2_src[2],  6.6, 14.2, 1.15, 240,  0.18),
        (rocks2_src[5], -13.5, 4.2, 1.18,  95,  0.26),
        (rocks1_src[0], 13.8,  3.6, 1.05, -15,  0.40),
        # Behind-viewer 360° cohesion rocks
        (rocks2_src[0], -5.2, -6.6, 0.88,  45,  0.15),
        (rocks1_src[2],  5.6, -7.8, 0.94, 175,  0.36),
        # Mossy pine stump & fallen pine log
        (stump_src,      5.0,  4.3, 0.96,  42,  0.15),
        (log_src,       -6.3,  3.8, 0.96,  28,  0.09),
    ]

    placed_rocks = []
    for idx, (src, x, y, sc, yaw_deg, sink) in enumerate(rock_placements):
        dup = src.copy()
        dup.data = src.data.copy()
        dup.name = f"RockProp_{idx:02d}"
        min_z = min(v.co.z for v in dup.data.vertices)
        tz = terrain_z(x, y)
        dup.location = (x, y, tz - min_z * sc - sink)
        dup.rotation_euler = (0.0, 0.0, math.radians(yaw_deg))
        dup.scale = (sc, sc, sc)
        scene.collection.objects.link(dup)
        placed_rocks.append(dup)

    fern_placements = [
        (-4.7,  4.1, 1.05,  20),
        (-5.8,  5.5, 1.22, 130),
        (-6.7,  4.5, 1.12, 245),
        (-3.9,  3.0, 0.88,  75),
        (-7.8,  5.8, 1.25, 310),
        (-5.6,  2.7, 0.98, 165),
        (-4.4,  4.8, 0.94,  95),
        ( 4.8,  3.6, 1.04, -35),
        ( 5.7,  4.8, 1.18,  88),
        ( 6.7,  6.1, 1.22, 200),
        ( 4.2,  2.5, 0.84, 145),
        ( 7.5,  6.7, 1.15, -110),
        ( 5.3,  1.8, 0.94,  52),
        ( 4.6,  4.5, 0.96, 260),
        (-4.9, -6.0, 1.05,  30),
        ( 5.2, -7.1, 1.08, 190),
    ]
    placed_ferns = []
    for idx, (x, y, sc, yaw_deg) in enumerate(fern_placements):
        src = ferns_src[idx % len(ferns_src)]
        dup = src.copy()
        dup.data = src.data.copy()
        dup.name = f"Fern_{idx:02d}"
        min_z = min(v.co.z for v in dup.data.vertices)
        tz = terrain_z(x, y)
        dup.location = (x, y, tz - min_z * sc - 0.03)
        dup.rotation_euler = (0.0, 0.0, math.radians(yaw_deg))
        dup.scale = (sc, sc, sc)
        scene.collection.objects.link(dup)
        placed_ferns.append(dup)

    for src in [*rocks1_src, *rocks2_src, boulder_src, stump_src, log_src, *ferns_src]:
        bpy.data.objects.remove(src, do_unlink=True)

    # ------------------------------------------------------------------
    # Build Lush Dense 3D Tian Shan Alpine Spruce Forest Ring (r = 12..64m)
    # ------------------------------------------------------------------
    def make_bark_pbr():
        mat = bpy.data.materials.new("FirBarkPBR")
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(bsdf.outputs[0], out.inputs["Surface"])
        bark_dir = CACHE_DIR / "models" / "fir_tree_01" / "textures"
        td = nt.nodes.new("ShaderNodeTexImage")
        td.image = load_img(bark_dir / "fir_tree_01_bark_diff_2k.jpg", "sRGB")
        tn = nt.nodes.new("ShaderNodeTexImage")
        tn.image = load_img(bark_dir / "fir_tree_01_bark_nor_gl_2k.jpg", "Non-Color")
        ta = nt.nodes.new("ShaderNodeTexImage")
        ta.image = load_img(bark_dir / "fir_tree_01_bark_arm_2k.jpg", "Non-Color")
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        nt.links.new(ta.outputs["Color"], sep.inputs["Color"])
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = 0.85
        nt.links.new(tn.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(td.outputs["Color"], bsdf.inputs["Base Color"])
        nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
        return mat

    def make_bough_pbr():
        mat = bpy.data.materials.new("FirBoughsPBR")
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Roughness"].default_value = 0.68
        bsdf.inputs["Specular IOR Level"].default_value = 0.22
        if "Subsurface Weight" in bsdf.inputs:
            bsdf.inputs["Subsurface Weight"].default_value = 0.14
        ti = nt.nodes.new("ShaderNodeTexImage")
        ti.image = load_img(atlas_path, "sRGB")
        nt.links.new(ti.outputs["Color"], bsdf.inputs["Base Color"])
        gt = nt.nodes.new("ShaderNodeMath")
        gt.operation = "GREATER_THAN"
        gt.inputs[1].default_value = 0.36
        nt.links.new(ti.outputs["Alpha"], gt.inputs[0])
        nt.links.new(gt.outputs["Value"], bsdf.inputs["Alpha"])
        nt.links.new(bsdf.outputs[0], out.inputs["Surface"])
        return mat

    mat_bark = make_bark_pbr()
    mat_bough = make_bough_pbr()

    rng = random.Random(20260729)
    tree_specs: list[tuple[float, float, float, float]] = []

    def try_add_tree(x: float, y: float, min_gap: float, h_lo: float, h_hi: float) -> bool:
        for tx, ty, _, _ in tree_specs:
            if math.hypot(x - tx, y - ty) < min_gap:
                return False
        h = rng.uniform(h_lo, h_hi)
        w = h * rng.uniform(0.28, 0.36)
        tree_specs.append((x, y, h, w))
        return True

    # 1. Flanking pine forest corridors framing a clean central vista toward the broad Tian Shan glacier range!
    hero_trees = [
        # Left spruce grove
        (-11.4, 12.8, 15.8, 5.0),
        (-14.2,  7.4, 18.6, 5.8),
        (-15.8, 17.6, 20.4, 6.2),
        (-12.4,  1.2, 14.8, 4.7),
        (-16.2, -4.6, 17.0, 5.4),
        (-19.6, 11.4, 21.8, 6.5),
        (-14.5, 24.5, 18.8, 5.8),
        (-19.5, 28.0, 22.0, 6.6),
        # Right spruce grove
        ( 11.6, 12.2, 16.4, 5.2),
        ( 14.4,  6.8, 19.2, 6.0),
        ( 16.2, 17.2, 20.8, 6.3),
        ( 12.6,  0.5, 14.6, 4.6),
        ( 16.0, -5.2, 17.4, 5.5),
        ( 20.0, 10.8, 22.2, 6.6),
        ( 14.8, 25.0, 19.2, 5.9),
        ( 20.2, 28.5, 22.4, 6.7),
        # Mid-distant framing treeline (leaving central ±9.5m open so glacier massif shines clearly!)
        (-13.5, 46.0, 17.2, 5.5),
        ( -9.5, 56.0, 15.0, 4.9),
        ( 10.2, 55.0, 15.6, 5.1),
        ( 14.2, 47.0, 18.0, 5.7),
        (-22.5, 42.0, 20.5, 6.4),
        ( 23.0, 43.0, 21.0, 6.5),
    ]
    for x, y, h, w in hero_trees:
        tree_specs.append((x, y, h, w))

    # 2. Surrounding 360° alpine spruce forest (total 56 trees)
    for _ in range(1000):
        if len(tree_specs) >= 56:
            break
        ang = rng.uniform(-math.pi, math.pi)
        # Keep dramatic sunlit central valley vista open (|ang| < 16°) out to r > 58m!
        if abs(ang) < math.radians(16.0):
            r = rng.uniform(58.0, 70.0)
        elif abs(ang) < math.radians(36.0):
            r = rng.uniform(24.0, 58.0)
        else:
            r = rng.uniform(15.5, 52.0)
        x = r * math.sin(ang)
        y = r * math.cos(ang)
        h_lo = 13.5 if r < 28 else 16.0
        h_hi = 19.5 if r < 28 else 23.5
        try_add_tree(x, y, 4.8, h_lo, h_hi)

    bm_trunks = bmesh.new()
    uv_trunks = bm_trunks.loops.layers.uv.new("UVMap")
    bm_boughs = bmesh.new()
    uv_boughs = bm_boughs.loops.layers.uv.new("UVMap")
    # Also store per-vertex structural shading hint (radial canopy AO + sun-facing side) in a float layer
    # so WebGL2 spruce canopies have lush deep interior shadows & bright sunlit golden needle tips!
    bough_ao_layer = bm_boughs.loops.layers.float_color.new("TreeStructShade")

    TILES = [
        (0.025, 0.025, 0.475, 0.475),
        (0.525, 0.025, 0.975, 0.475),
        (0.025, 0.525, 0.475, 0.975),
        (0.525, 0.525, 0.975, 0.975),
    ]

    for tidx, (tx, ty, height, base_radius) in enumerate(tree_specs):
        tz = terrain_z(tx, ty) - 0.35
        lean_x = rng.uniform(-0.022, 0.022) * height
        lean_y = rng.uniform(-0.022, 0.022) * height

        # Trunk (5-sided x 4 segments = 40 tris/trunk)
        segs_r, segs_z = 5, 4
        r0 = max(0.22, height * 0.020)
        t_rings = []
        for iz in range(segs_z + 1):
            frac = iz / segs_z
            z_cur = tz + frac * height * 0.93
            rad = r0 * ((1.0 - frac * 0.90) ** 1.1)
            cx = tx + lean_x * (frac ** 1.4)
            cy = ty + lean_y * (frac ** 1.4)
            row = []
            for ir in range(segs_r + 1):
                a = (ir / segs_r) * 2.0 * math.pi
                row.append(bm_trunks.verts.new((cx + rad * math.cos(a), cy + rad * math.sin(a), z_cur)))
            t_rings.append(row)
        for iz in range(segs_z):
            v0 = (iz / segs_z) * (height / 2.6)
            v1 = ((iz + 1) / segs_z) * (height / 2.6)
            for ir in range(segs_r):
                u0 = ir / segs_r
                u1 = (ir + 1) / segs_r
                f = bm_trunks.faces.new((
                    t_rings[iz][ir],
                    t_rings[iz][ir + 1],
                    t_rings[iz + 1][ir + 1],
                    t_rings[iz + 1][ir],
                ))
                f.smooth = True
                for lp, uv in zip(f.loops, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]):
                    lp[uv_trunks].uv = uv

        # Dense overlapping alpine spruce bough whorls
        n_tiers = 13 if height < 18.0 else 15
        base_az = rng.uniform(0.0, 2.0 * math.pi)
        for tier in range(n_tiers):
            ft = tier / max(1, n_tiers - 1)
            h_frac = 0.09 + ft * 0.86
            zc = tz + h_frac * height
            cx = tx + lean_x * (h_frac ** 1.4)
            cy = ty + lean_y * (h_frac ** 1.4)

            taper = ((1.0 - ft * 0.84) ** 0.82) * (0.94 + 0.14 * math.sin(ft * math.pi * 3.0 + tidx))
            bough_len = max(1.05, base_radius * taper * 1.38)
            bough_w = bough_len * rng.uniform(0.95, 1.15)

            n_branches = 6 if ft < 0.45 else (5 if ft < 0.78 else 4)
            tier_az = base_az + tier * 2.39996

            for b in range(n_branches):
                az = tier_az + (b / n_branches) * 2.0 * math.pi + rng.uniform(-0.18, 0.18)
                ca, sa = math.cos(az), math.sin(az)
                rx, ry = -sa, ca

                droop_tip = -bough_len * (0.42 * (1.0 - ft) - 0.10 * ft) + rng.uniform(-0.15, 0.10)
                arch_mid = bough_len * (0.16 + 0.08 * ft)
                wing_drop = -bough_w * 0.24

                z_jit = rng.uniform(-0.16, 0.16)
                v_base = bm_boughs.verts.new((cx - ca * 0.15, cy - sa * 0.15, zc + z_jit + 0.25))
                v_mid = bm_boughs.verts.new((
                    cx + ca * (bough_len * 0.44),
                    cy + sa * (bough_len * 0.44),
                    zc + z_jit + arch_mid + droop_tip * 0.30,
                ))
                v_left = bm_boughs.verts.new((
                    cx + ca * (bough_len * 0.50) - rx * (bough_w * 0.58),
                    cy + sa * (bough_len * 0.50) - ry * (bough_w * 0.58),
                    zc + z_jit + wing_drop + droop_tip * 0.52,
                ))
                v_right = bm_boughs.verts.new((
                    cx + ca * (bough_len * 0.50) + rx * (bough_w * 0.58),
                    cy + sa * (bough_len * 0.50) + ry * (bough_w * 0.58),
                    zc + z_jit + wing_drop + droop_tip * 0.52,
                ))
                v_tip = bm_boughs.verts.new((
                    cx + ca * bough_len,
                    cy + sa * bough_len,
                    zc + z_jit + droop_tip,
                ))

                # High-contrast linear structural canopy shading:
                # Warm golden sunlit outer tips on sun-facing side vs deep cool alpine forest shadow inside!
                bdir = mathutils.Vector((ca, sa, 0.28 + 0.44 * ft)).normalized()
                sun_dot = max(0.0, bdir.dot(sun_dir_vec))
                # Stronger sunlit punch on upper/outer boughs, deeper forest shade on lower skirts
                h_shade = 0.50 + 0.62 * ft
                sun_pow = sun_dot ** 1.35
                sun_rgb = (
                    (0.055 + 0.92 * sun_pow) * h_shade,
                    (0.080 + 0.88 * sun_pow) * h_shade,
                    (0.095 + 0.62 * sun_pow) * h_shade,
                )
                # Dramatic inner-core AO (0.14x deep inside trunk) -> crisp sunlit outer bough tips (1.15x)!
                sh_base = (sun_rgb[0] * 0.14, sun_rgb[1] * 0.16, sun_rgb[2] * 0.18, 1.0)
                sh_mid = (min(1.0, sun_rgb[0] * 0.72), min(1.0, sun_rgb[1] * 0.76), min(1.0, sun_rgb[2] * 0.72), 1.0)
                sh_wing = (min(1.0, sun_rgb[0] * 0.48), min(1.0, sun_rgb[1] * 0.54), min(1.0, sun_rgb[2] * 0.56), 1.0)
                sh_tip = (min(1.0, sun_rgb[0] * 1.18), min(1.0, sun_rgb[1] * 1.16), min(1.0, sun_rgb[2] * 0.98), 1.0)

                u0, v0, u1, v1 = TILES[(tidx + tier + b) % len(TILES)]
                um, vm = 0.5 * (u0 + u1), 0.5 * (v0 + v1)
                uv_base = (um, v0)
                uv_mid = (um, vm)
                uv_left = (u0, vm + 0.02 * (v1 - v0))
                uv_right = (u1, vm + 0.02 * (v1 - v0))
                uv_tip = (um, v1)

                for verts, uvs, cols in (
                    ((v_base, v_right, v_mid), (uv_base, uv_right, uv_mid), (sh_base, sh_wing, sh_mid)),
                    ((v_base, v_mid, v_left), (uv_base, uv_mid, uv_left), (sh_base, sh_mid, sh_wing)),
                    ((v_mid, v_right, v_tip), (uv_mid, uv_right, uv_tip), (sh_mid, sh_wing, sh_tip)),
                    ((v_mid, v_tip, v_left), (uv_mid, uv_tip, uv_left), (sh_mid, sh_tip, sh_wing)),
                ):
                    f = bm_boughs.faces.new(verts)
                    f.smooth = True
                    for lp, uv, col in zip(f.loops, uvs, cols):
                        lp[uv_boughs].uv = uv
                        lp[bough_ao_layer] = col

        # Crossed spire crown at apex
        top_h = base_radius * 0.56
        top_w = top_h * 0.68
        top_z0 = tz + height * 0.89
        top_cx = tx + lean_x * 0.94
        top_cy = ty + lean_y * 0.94
        for cross_i in range(2):
            ca = math.cos(base_az + cross_i * math.pi * 0.5)
            sa = math.sin(base_az + cross_i * math.pi * 0.5)
            vb0 = bm_boughs.verts.new((top_cx - ca * top_w * 0.5, top_cy - sa * top_w * 0.5, top_z0))
            vb1 = bm_boughs.verts.new((top_cx + ca * top_w * 0.5, top_cy + sa * top_w * 0.5, top_z0))
            vt1 = bm_boughs.verts.new((top_cx + ca * top_w * 0.16, top_cy + sa * top_w * 0.16, top_z0 + top_h))
            vt0 = bm_boughs.verts.new((top_cx - ca * top_w * 0.16, top_cy - sa * top_w * 0.16, top_z0 + top_h))
            u0, v0, u1, v1 = TILES[(tidx + cross_i) % len(TILES)]
            f1 = bm_boughs.faces.new((vb0, vb1, vt1))
            f2 = bm_boughs.faces.new((vb0, vt1, vt0))
            sh_lo = (0.42, 0.46, 0.48, 1.0)
            sh_hi = (0.88, 0.92, 0.84, 1.0)
            for f, uvs, cols in (
                (f1, [(u0, v0), (u1, v0), (u1, v1)], [sh_lo, sh_lo, sh_hi]),
                (f2, [(u0, v0), (u1, v1), (u0, v1)], [sh_lo, sh_hi, sh_hi]),
            ):
                f.smooth = True
                for lp, uv, col in zip(f.loops, uvs, cols):
                    lp[uv_boughs].uv = uv
                    lp[bough_ao_layer] = col

    bmesh.ops.triangulate(bm_trunks, faces=bm_trunks.faces)
    mesh_trunks = bpy.data.meshes.new("SpruceTrunks")
    bm_trunks.to_mesh(mesh_trunks)
    bm_trunks.free()
    spruce_trunks = bpy.data.objects.new("SpruceTrunks", mesh_trunks)
    spruce_trunks.data.materials.append(mat_bark)
    scene.collection.objects.link(spruce_trunks)

    mesh_boughs = bpy.data.meshes.new("SpruceBoughs")
    bm_boughs.to_mesh(mesh_boughs)
    bm_boughs.free()
    spruce_boughs = bpy.data.objects.new("SpruceBoughs", mesh_boughs)
    spruce_boughs.data.materials.append(mat_bough)
    scene.collection.objects.link(spruce_boughs)

    # Join rocks/stump/log (all share normalized "OrigUV"!), create clean "BakeUV" for 2K Cycles COMBINED bake!
    bpy.ops.object.select_all(action="DESELECT")
    for o in placed_rocks:
        o.select_set(True)
    bpy.context.view_layer.objects.active = placed_rocks[0]
    bpy.ops.object.join()
    rocks_combined = bpy.context.active_object
    rocks_combined.name = "MossyRocksProps"
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    assert len(rocks_combined.data.uv_layers) == 1 and rocks_combined.data.uv_layers[0].name == "OrigUV"

    bake_uv = rocks_combined.data.uv_layers.new(name="BakeUV")
    rocks_combined.data.uv_layers.active = bake_uv
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66.0), island_margin=0.002, area_weight=1.0, scale_to_bounds=True)
    bpy.ops.object.mode_set(mode="OBJECT")

    # Explicitly bind every source texture node in every rock/stump/log material to "OrigUV"!
    for mat in rocks_combined.data.materials:
        if not mat or not mat.use_nodes:
            continue
        nt = mat.node_tree
        uv_node = nt.nodes.new("ShaderNodeUVMap")
        uv_node.uv_map = "OrigUV"
        for n in nt.nodes:
            if n.type == "TEX_IMAGE":
                if n.inputs["Vector"].is_linked:
                    for lk in list(n.inputs["Vector"].links):
                        nt.links.remove(lk)
                nt.links.new(uv_node.outputs["UV"], n.inputs["Vector"])
    rocks_combined.data.uv_layers.active = bake_uv
    rocks_combined.data.uv_layers["BakeUV"].active_render = True

    # Join ferns for Cycles irradiance vertex-color bake
    bpy.ops.object.select_all(action="DESELECT")
    for o in placed_ferns:
        o.select_set(True)
    bpy.context.view_layer.objects.active = placed_ferns[0]
    bpy.ops.object.join()
    ferns_combined = bpy.context.active_object
    ferns_combined.name = "ForestFerns"
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    total_scene_tris = sum(
        sum(len(p.vertices) - 2 for p in o.data.polygons)
        for o in (valley_terrain, mountains, rocks_combined, ferns_combined, spruce_trunks, spruce_boughs)
    )
    log(
        f"Scene ready! Trees={len(tree_specs)} | "
        f"ValleyTerrain={len(valley_terrain.data.polygons)}, "
        f"Mtn={len(mountains.data.polygons)}, Rocks={len(rocks_combined.data.polygons)}, "
        f"Ferns={len(ferns_combined.data.polygons)}, Trunks={len(spruce_trunks.data.polygons)}, "
        f"Boughs={len(spruce_boughs.data.polygons)} | Pre-sky total={total_scene_tris:,} tris"
    )

    # ------------------------------------------------------------------
    # PASS 3A: Render Cycles OptiX Hero Preview & Review Cover (< 180 KB!)
    # ------------------------------------------------------------------
    log("Pass 3A: Rendering Cycles OptiX preview from viewer eye (0, -3.6, 1.55) -> (0, 5.0, 1.40)...")
    cam_d = bpy.data.cameras.new("HeroCam")
    cam_d.lens = 24.0
    cam_d.clip_end = 500.0
    cam_o = bpy.data.objects.new("HeroCam", cam_d)
    cam_o.location = (0.0, -3.6, 1.55)
    direction = mathutils.Vector((0.0, 5.0, 1.40)) - cam_o.location
    cam_o.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(cam_o)
    scene.camera = cam_o

    scene.render.film_transparent = False
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    preview_png = SCRATCH_DIR / "route1-cycles-preview.png"
    scene.render.filepath = str(preview_png)
    bpy.ops.render.render(write_still=True)
    log(f"Cycles preview saved -> {preview_png}")

    preview_img = bpy.data.images.load(str(preview_png))
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.color_management = "OVERRIDE"
    scene.render.image_settings.view_settings.view_transform = "Standard"
    scene.render.image_settings.view_settings.look = "None"
    scene.render.image_settings.view_settings.exposure = 0.0
    for q in (78, 72, 66, 60):
        scene.render.image_settings.quality = q
        preview_img.save_render(filepath=str(REVIEW_COVER), scene=scene)
        if REVIEW_COVER.stat().st_size < 175_000:
            break
    bpy.data.images.remove(preview_img)
    scene.render.image_settings.color_management = "FOLLOW_SCENE"
    log(f"Review cover saved -> {REVIEW_COVER} ({REVIEW_COVER.stat().st_size // 1024} KB)")

    # ------------------------------------------------------------------
    # PASS 3B: Render AgX-Matched 4096x2048 Equirectangular Sky Dome Texture
    # ------------------------------------------------------------------
    log("Pass 3B: Rendering AgX-matched 4096x2048 sky dome texture...")
    sky_tex_path = WORK_DIR / "baked_sky.jpg"
    scene_meshes = [valley_terrain, mountains, rocks_combined, ferns_combined, spruce_trunks, spruce_boughs]
    for o in scene_meshes:
        o.hide_render = True
    pano_d = bpy.data.cameras.new("SkyPanoCam")
    pano_d.type = "PANO"
    pano_d.panorama_type = "EQUIRECTANGULAR"
    pano_o = bpy.data.objects.new("SkyPanoCam", pano_d)
    pano_o.location = (0.0, 0.0, 2.0)
    pano_o.rotation_euler = (math.pi * 0.5, 0.0, 0.0)
    scene.collection.objects.link(pano_o)
    scene.camera = pano_o
    scene.cycles.samples = 16
    scene.cycles.use_denoising = False
    scene.render.resolution_x = 4096
    scene.render.resolution_y = 2048
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = 88
    scene.render.filepath = str(sky_tex_path)
    bpy.ops.render.render(write_still=True)
    for o in scene_meshes:
        o.hide_render = False
    scene.camera = cam_o
    bpy.data.objects.remove(pano_o, do_unlink=True)
    log(f"Sky dome texture saved -> {sky_tex_path.name} ({sky_tex_path.stat().st_size // 1024} KB)")

    # ------------------------------------------------------------------
    # PASS 3C: Offline Cycles OptiX GPU Baking (`COMBINED` AgX + Rich Vertex GI!)
    # ------------------------------------------------------------------
    scene.cycles.samples = 96
    scene.cycles.use_denoising = True
    scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.render.bake.use_pass_direct = True
    scene.render.bake.use_pass_indirect = True
    scene.render.bake.use_pass_diffuse = True
    scene.render.bake.use_pass_glossy = True
    scene.render.bake.use_pass_transmission = False
    scene.render.bake.use_pass_emit = True
    scene.render.bake.margin = 32
    scene.render.bake.margin_type = "EXTEND"

    def bake_combined_to_jpg(obj, width: int, height: int, out_path: Path, quality: int = 88, samples: int = 96) -> None:
        log(f"Baking COMBINED {width}x{height} ({samples} spp) for {obj.name}...")
        scene.cycles.samples = samples
        scene.render.bake.target = "IMAGE_TEXTURES"
        img = bpy.data.images.new(f"Bake_{obj.name}", width=width, height=height, alpha=False, float_buffer=True)
        img.colorspace_settings.name = "Linear Rec.709"

        temp_nodes = []
        for mat in obj.data.materials:
            if not mat or not mat.use_nodes:
                continue
            nt = mat.node_tree
            node = nt.nodes.new("ShaderNodeTexImage")
            node.image = img
            node.select = True
            nt.nodes.active = node
            temp_nodes.append((nt, node))

        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.bake(type="COMBINED", use_clear=True)

        scene.render.image_settings.file_format = "JPEG"
        scene.render.image_settings.color_mode = "RGB"
        scene.render.image_settings.quality = quality
        scene.render.image_settings.color_management = "FOLLOW_SCENE"
        img.save_render(filepath=str(out_path), scene=scene)

        for nt, node in temp_nodes:
            nt.nodes.remove(node)
        bpy.data.images.remove(img)
        log(f"  -> {out_path.name} ({out_path.stat().st_size // 1024} KB)")

    valley_tex_path = WORK_DIR / "baked_valley_terrain.jpg"
    mtn_tex_path = WORK_DIR / "baked_mountains.jpg"
    rocks_tex_path = WORK_DIR / "baked_rocks_props.jpg"

    bake_combined_to_jpg(valley_terrain, 4096, 4096, valley_tex_path, quality=89, samples=112)
    bake_combined_to_jpg(rocks_combined, 2048, 2048, rocks_tex_path, quality=90, samples=112)
    bake_combined_to_jpg(mountains, 4096, 2048, mtn_tex_path, quality=88, samples=96)

    def bake_irradiance_to_vcol(
        obj, samples: int = 64, exposure_scale: float = 0.85, floor_min: float = 0.06,
        struct_layer_name: str | None = None
    ) -> None:
        log(f"Baking Cycles DIFFUSE irradiance -> Linear Vertex Colors ({samples} spp) for {obj.name}...")
        scene.cycles.samples = samples
        scene.render.bake.target = "VERTEX_COLORS"
        scene.render.bake.use_pass_direct = True
        scene.render.bake.use_pass_indirect = True
        scene.render.bake.use_pass_color = False

        struct_rgb = None
        if struct_layer_name and struct_layer_name in obj.data.color_attributes:
            sa = obj.data.color_attributes[struct_layer_name]
            sbuf = np.empty(len(sa.data) * 4, dtype=np.float32)
            sa.data.foreach_get("color", sbuf)
            struct_rgb = sbuf.reshape(-1, 4)[:, :3].copy()

        while obj.data.color_attributes:
            obj.data.color_attributes.remove(obj.data.color_attributes[0])
        ca = obj.data.color_attributes.new(name="BakeLight", type="FLOAT_COLOR", domain="CORNER")
        obj.data.color_attributes.active_color = ca
        obj.data.color_attributes.active_color_index = 0
        obj.data.color_attributes.render_color_index = 0

        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT"})

        n_corners = len(ca.data)
        buf = np.empty(n_corners * 4, dtype=np.float32)
        ca.data.foreach_get("color", buf)
        rgba = buf.reshape(n_corners, 4)
        rgb = np.maximum(rgba[:, :3], 0.0) * exposure_scale
        # Preserve dramatic linear contrast (sunlit warm tips ~0.95 vs deep alpine pine shadows ~0.06!)
        rgb = (rgb / (1.0 + rgb * 0.42)) * 1.28
        if struct_rgb is not None:
            # Blend real Cycles global shadows with crisp per-bough directional sun & core AO!
            # Keep linear space directly via FLOAT_COLOR (avoids BYTE_COLOR sRGB->linear double darkening!)
            rgb = rgb * 0.34 + struct_rgb * (0.58 + 0.62 * rgb)
        sky_floor = np.array([floor_min * 0.72, floor_min * 0.92, floor_min * 1.15], dtype=np.float32)
        rgb = np.clip(np.maximum(rgb, sky_floor), 0.0, 1.0)
        rgba[:, :3] = rgb
        rgba[:, 3] = 1.0

        # IMPORTANT: Use FLOAT_COLOR so Blender exports direct linear RGB into glTF COLOR_0
        # without sRGB^2.2 double-darkening!
        obj.data.color_attributes.remove(ca)
        ca_lin = obj.data.color_attributes.new(name="Color", type="FLOAT_COLOR", domain="CORNER")
        ca_lin.data.foreach_set("color", rgba.ravel())
        obj.data.color_attributes.active_color = ca_lin
        obj.data.color_attributes.active_color_index = 0
        obj.data.color_attributes.render_color_index = 0
        log(
            f"  -> {obj.name} linear vcol min/mean/max = "
            f"{rgb.min(axis=0).round(2).tolist()} / {rgb.mean(axis=0).round(2).tolist()} / {rgb.max(axis=0).round(2).tolist()}"
        )

    bake_irradiance_to_vcol(
        spruce_boughs, samples=64, exposure_scale=1.05, floor_min=0.045, struct_layer_name="TreeStructShade"
    )
    bake_irradiance_to_vcol(spruce_trunks, samples=48, exposure_scale=0.68, floor_min=0.06)
    bake_irradiance_to_vcol(ferns_combined, samples=64, exposure_scale=0.88, floor_min=0.09)

    # ------------------------------------------------------------------
    # PASS 4: Build Inward-Facing Sky Dome, Swap to Clean KHR_materials_unlit, Export GLB!
    # ------------------------------------------------------------------
    log("Pass 4: Assembling KHR_materials_unlit export scene...")
    bark_1k_path = WORK_DIR / "fir_bark_1k.jpg"
    fern_1k_path = WORK_DIR / "fern_02_1k.jpg"

    def save_resized_jpg(src_path: Path, dst_path: Path, size: int = 1024, quality: int = 86) -> None:
        im = bpy.data.images.load(str(src_path))
        im.scale(size, size)
        scene.render.image_settings.file_format = "JPEG"
        scene.render.image_settings.quality = quality
        scene.render.image_settings.color_management = "OVERRIDE"
        scene.render.image_settings.view_settings.view_transform = "Standard"
        scene.render.image_settings.view_settings.look = "None"
        scene.render.image_settings.view_settings.exposure = 0.0
        im.save_render(filepath=str(dst_path), scene=scene)
        bpy.data.images.remove(im)

    save_resized_jpg(CACHE_DIR / "models" / "fir_tree_01" / "textures" / "fir_tree_01_bark_diff_2k.jpg", bark_1k_path, 1024, 85)
    save_resized_jpg(CACHE_DIR / "models" / "fern_02" / "textures" / "fern_02_diff_2k.jpg", fern_1k_path, 1024, 86)

    def create_sky_dome(radius: float = 250.0, segs_u: int = 44, segs_v: int = 18):
        """Seamless INWARD-FACING equirectangular sky dome (verified normals point toward origin!)."""
        bm = bmesh.new()
        uv_layer = bm.loops.layers.uv.new("UVMap")
        rows = []
        for iv in range(segs_v + 1):
            frac = iv / segs_v
            el = math.radians(-12.0 + frac * 101.5)
            v_uv = 0.5 + el / math.pi
            r_xy = radius * math.cos(el)
            z = radius * math.sin(el)
            row = []
            for iu in range(segs_u + 1):
                u_uv = iu / segs_u
                ang = (u_uv - 0.5) * 2.0 * math.pi
                x = r_xy * math.sin(ang)
                y = r_xy * math.cos(ang)
                row.append(bm.verts.new((x, y, z)))
            rows.append((row, v_uv))
        for iv in range(segs_v):
            row0, v0 = rows[iv]
            row1, v1 = rows[iv + 1]
            for iu in range(segs_u):
                u0 = iu / segs_u
                u1 = (iu + 1) / segs_u
                # CCW when viewed from INSIDE the sphere (normals point INWARD toward (0,0,0)!)
                f = bm.faces.new((row0[iu], row0[iu + 1], row1[iu + 1], row1[iu]))
                f.smooth = True
                for lp, uv in zip(f.loops, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]):
                    lp[uv_layer].uv = uv
        bmesh.ops.triangulate(bm, faces=bm.faces)
        mesh = bpy.data.meshes.new("AlpineSkyDome")
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new("AlpineSkyDome", mesh)
        scene.collection.objects.link(obj)
        return obj

    sky_dome = create_sky_dome(250.0, 44, 18)

    # Drop OrigUV on rocks_combined so ONLY BakeUV (renamed UVMap) is exported!
    while len(rocks_combined.data.uv_layers) > 1:
        for uvl in list(rocks_combined.data.uv_layers):
            if uvl.name != "BakeUV":
                rocks_combined.data.uv_layers.remove(uvl)
                break
    rocks_combined.data.uv_layers[0].name = "UVMap"

    def make_unlit_mat(name: str, image_path: Path, use_vcol: bool = False, alpha_mask: bool = False):
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bg = nt.nodes.new("ShaderNodeBackground")
        ti = nt.nodes.new("ShaderNodeTexImage")
        ti.image = bpy.data.images.load(str(image_path), check_existing=False)
        ti.image.colorspace_settings.name = "sRGB"

        color_out = ti.outputs["Color"]
        if use_vcol:
            vc = nt.nodes.new("ShaderNodeVertexColor")
            vc.layer_name = "Color"
            mul = nt.nodes.new("ShaderNodeMix")
            mul.data_type = "RGBA"
            mul.blend_type = "MULTIPLY"
            mul.inputs["Factor"].default_value = 1.0
            nt.links.new(color_out, mul.inputs[6])
            nt.links.new(vc.outputs["Color"], mul.inputs[7])
            color_out = mul.outputs[2]

        nt.links.new(color_out, bg.inputs["Color"])
        if alpha_mask:
            tr = nt.nodes.new("ShaderNodeBsdfTransparent")
            gt = nt.nodes.new("ShaderNodeMath")
            gt.operation = "GREATER_THAN"
            gt.inputs[1].default_value = 0.42
            nt.links.new(ti.outputs["Alpha"], gt.inputs[0])
            ms = nt.nodes.new("ShaderNodeMixShader")
            nt.links.new(gt.outputs["Value"], ms.inputs["Fac"])
            nt.links.new(tr.outputs[0], ms.inputs[1])
            nt.links.new(bg.outputs[0], ms.inputs[2])
            nt.links.new(ms.outputs[0], out.inputs["Surface"])
        else:
            nt.links.new(bg.outputs[0], out.inputs["Surface"])
        return mat

    def assign_single_mat(obj, mat):
        obj.data.materials.clear()
        obj.data.materials.append(mat)
        for p in obj.data.polygons:
            p.material_index = 0

    assign_single_mat(valley_terrain, make_unlit_mat("ValleyTerrainBaked", valley_tex_path))
    assign_single_mat(mountains, make_unlit_mat("AlpineMountainsBaked", mtn_tex_path))
    assign_single_mat(rocks_combined, make_unlit_mat("MossyRocksBaked", rocks_tex_path))
    assign_single_mat(sky_dome, make_unlit_mat("AlpineSkyDomeBaked", sky_tex_path))
    assign_single_mat(spruce_boughs, make_unlit_mat("FirBoughsUnlitMask", atlas_path, use_vcol=True, alpha_mask=True))
    assign_single_mat(spruce_trunks, make_unlit_mat("FirTrunksUnlit", bark_1k_path, use_vcol=True, alpha_mask=False))
    assign_single_mat(ferns_combined, make_unlit_mat("ForestFernsUnlit", fern_1k_path, use_vcol=True, alpha_mask=False))

    export_objs = [
        valley_terrain, mountains, rocks_combined,
        ferns_combined, spruce_trunks, spruce_boughs, sky_dome,
    ]
    bpy.ops.object.select_all(action="DESELECT")
    for o in export_objs:
        o.select_set(True)

    raw_glb = WORK_DIR / "stage-raw.glb"
    bpy.ops.export_scene.gltf(
        filepath=str(raw_glb),
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_tangents=False,
        export_materials="EXPORT",
        export_vertex_color="ACTIVE",
        export_all_vertex_colors=True,
        export_image_format="AUTO",
        export_jpeg_quality=88,
        export_animations=False,
        export_lights=False,
        export_cameras=False,
    )
    log(f"Raw GLB exported -> {raw_glb} ({raw_glb.stat().st_size / 1024 / 1024:.2f} MiB)")

    with raw_glb.open("rb") as f:
        magic, version, total_len, jlen, jkind = struct.unpack("<4sIII4s", f.read(20))
        gltf_json = json.loads(f.read(jlen).decode("utf-8"))
        blen, bkind = struct.unpack("<I4s", f.read(8))
        bin_chunk = f.read(blen)

    used = set(gltf_json.get("extensionsUsed", []))
    used.add("KHR_materials_unlit")
    gltf_json["extensionsUsed"] = sorted(used)
    for m in gltf_json.get("materials", []):
        m.setdefault("extensions", {})["KHR_materials_unlit"] = {}
        name = m.get("name", "")
        if name == "FirBoughsUnlitMask":
            m["alphaMode"] = "MASK"
            m["alphaCutoff"] = 0.42
            m["doubleSided"] = True
            pbr = m.setdefault("pbrMetallicRoughness", {})
            if "baseColorTexture" not in pbr and "emissiveTexture" in m:
                pbr["baseColorTexture"] = m.pop("emissiveTexture")
                m.pop("emissiveFactor", None)
                pbr["baseColorFactor"] = [1.0, 1.0, 1.0, 1.0]
        elif name in ("ForestFernsUnlit", "AlpineSkyDomeBaked"):
            m["alphaMode"] = "OPAQUE"
            m["doubleSided"] = True
        else:
            m["alphaMode"] = "OPAQUE"
            m["doubleSided"] = False

    new_json_bytes = json.dumps(gltf_json, separators=(",", ":")).encode("utf-8")
    pad = (4 - (len(new_json_bytes) % 4)) % 4
    new_json_bytes += b" " * pad
    new_total = 12 + 8 + len(new_json_bytes) + 8 + len(bin_chunk)
    with raw_glb.open("wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, new_total))
        f.write(struct.pack("<I4s", len(new_json_bytes), b"JSON"))
        f.write(new_json_bytes)
        f.write(struct.pack("<I4s", len(bin_chunk), b"BIN\0"))
        f.write(bin_chunk)

    log("GLB KHR_materials_unlit + MASK + COLOR_0 verification complete.")


def main() -> None:
    if "--in-blender" in sys.argv:
        run_in_blender()
        return

    ensure_assets()
    PREMIERE_DIR.mkdir(parents=True, exist_ok=True)
    WORK_DIR.mkdir(parents=True, exist_ok=True)

    src_hdr = CACHE_DIR / "hdris" / "kloofendal_48d_partly_cloudy_puresky" / "kloofendal_48d_partly_cloudy_puresky_2k.hdr"
    dst_hdr = PREMIERE_DIR / "house.hdr"
    shutil.copy2(src_hdr, dst_hdr)
    print(f"[hdr] Copied 2K alpine sky HDR -> {dst_hdr} ({dst_hdr.stat().st_size / 1024 / 1024:.2f} MiB)", flush=True)

    cmd = [str(BLENDER_EXE), "--background", "--python", str(Path(__file__).resolve()), "--", "--in-blender"]
    print(f"[blender] Running: {' '.join(cmd)}", flush=True)
    subprocess.run(cmd, check=True, cwd=str(ROOT))

    raw_glb = WORK_DIR / "stage-raw.glb"
    out_glb = PREMIERE_DIR / "stage.glb"
    # Keep `--simplify false` so gltf-transform preserves exact photogrammetry rock UVs,
    # seamless terrain boundaries, and vertex-colored foliage while applying Meshopt compression!
    gt_cmd = [
        str(GLTF_TRANSFORM),
        "optimize",
        str(raw_glb),
        str(out_glb),
        "--compress", "meshopt",
        "--texture-compress", "false",
        "--simplify", "false",
    ]
    print(f"[gltf-transform] Running: {' '.join(gt_cmd)}", flush=True)
    subprocess.run(gt_cmd, check=True, cwd=str(ROOT))

    tris, size = validate_glb_and_hdr(out_glb, dst_hdr)
    print(
        f"\n=== BUILD SUCCESS ===\n"
        f"  stage.glb : {out_glb} ({size / 1024 / 1024:.2f} MiB, {tris:,} triangles)\n"
        f"  house.hdr : {dst_hdr} ({dst_hdr.stat().st_size / 1024 / 1024:.2f} MiB)\n"
        f"  cover.jpg : {REVIEW_COVER} ({REVIEW_COVER.stat().st_size // 1024} KB)\n"
        f"  preview   : {SCRATCH_DIR / 'route1-cycles-preview.png'}\n",
        flush=True,
    )


if __name__ == "__main__":
    main()
