#!/usr/bin/env python3
"""
Build the PICO Space Pro native "夏塔" quality Dual-UV 4-Layer Nature Stage
`xiata-valley` ("夏塔雪谷·双UV分层") using Blender 4.5.10 LTS + RTX OptiX GPU
raytracing and Poly Haven CC0 photogrammetry assets.

Architecture:
  - Layer 1 (0..42m): Dual-UV 4-Layer Vertex-Blended Tiled 2K PBR Terrain (UV0 = 1.2m
    repeat -> 1,707 px/m micro-detail, COLOR_0 = RGBA linear splat weights,
    UV1 = 2048x2048 Cycles OptiX GI Lightmap with LIGHTMAP_SCALE = 4.0 sRGB).
  - Layer 2 (4..22m): Dual-UV Hero Photogrammetry Boulders, Mossy Rocks, Stumps & Logs
    (UV0 = sharp original 2K/1K photogrammetry diffuse + 1K normal,
     UV1 = 2048x2048 Cycles OptiX GI Lightmap via emissiveTexture texCoord 1).
  - Layer 3 (15..41m): Organic Irregular Dark Alpine Spruce Forest Ring with wide
    -Z mountain-valley vista window & Cycles linear FLOAT_COLOR canopy shading.
  - Layer 4 (>80m): Loaded at runtime by `ar/xr/objects/stage/xiata-valley.js` as
    FULL NATIVE 4096x4096x6 real-photography `alps-peak` cubemap (zero downsampling).

Usage:
    python tools/stages/build-xiata-valley.py
"""
from __future__ import annotations

import importlib.util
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
POLY_CACHE = ROOT / "tmp" / "polyhaven-cache"
XIATA_CACHE = ROOT / "tmp" / "xiata-cache"
WORK_DIR = ROOT / "tmp" / "xiata-valley-work"
STAGE_DIR = ROOT / "ar" / "content" / "stages" / "xiata-valley"
PREMIERE_DIR = STAGE_DIR / "premiere"

BLENDER_EXE = Path(os.environ.get("BLENDER_EXE", r"D:\Tools\blender-4.5.10-windows-x64\blender.exe"))
GLTF_TRANSFORM = Path(os.environ.get(
    "GLTF_TRANSFORM", r"D:\Tools\gltf-tools\node_modules\.bin\gltf-transform.cmd"
))

UA = {"User-Agent": "LuminaStageBuilder/1.0"}

# Lightmap linear irradiance range [0, LIGHTMAP_SCALE] encoded as sRGB in JPEG.
LIGHTMAP_SCALE = 4.0
# Terrain UV0 repeat in meters (2048 / 1.20 = 1,707 px/m).
TERRAIN_TILE_METERS = 1.20
# Matching alps-peak cubemap rotated by yawOffset = +1.62 rad (+92.8 deg):
# Sun in alps-peak is at yaw=+36.2 deg, el=43.6 deg -> stage yaw = -56.6 deg (front-left high).
# Blender Z-up (+Y forward = Three.js -Z): sun direction pointing TOWARD sun.
SUN_DIR_BLENDER = (-0.6046, 0.3987, 0.6896)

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
# 4 Terrain PBR layers (R, G, B, A):
# R: leafy_grass (cached in polyhaven-cache) - dark alpine clover & meadow grass
# G: brown_mud_leaves_01 (xiata-cache)       - rich dark forest soil, clover & wildflowers
# B: forrest_ground_03 (xiata-cache)         - sunlit mossy pine-needle forest turf
# A: forest_ground_04 (cached in polyhaven)  - alpine gravel, shale & mossy pebbles
TERRAIN_TEX_SPECS = [
    ("leafy_grass", POLY_CACHE, "4k", ["Diffuse", "nor_gl", "Rough"]),
    ("brown_mud_leaves_01", XIATA_CACHE, "2k", ["Diffuse", "nor_gl", "Rough"]),
    ("forrest_ground_03", XIATA_CACHE, "2k", ["Diffuse", "nor_gl", "Rough"]),
    ("forest_ground_04", POLY_CACHE, "4k", ["Diffuse", "nor_gl", "Rough"]),
]
HDRI_SPECS = [
    ("kloofendal_48d_partly_cloudy_puresky", "4k"),
    ("kloofendal_48d_partly_cloudy_puresky", "2k"),
]


# ---------------------------------------------------------------------------
# Phase 0: Poly Haven CC0 Asset Fetcher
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
            return f"dl {len(data) // 1024}KB {dest.parent.name}/{dest.name}"
        except Exception:
            if attempt == 3:
                raise
            time.sleep(2 ** attempt)
    return f"ok {dest.name}"


def ensure_assets() -> None:
    POLY_CACHE.mkdir(parents=True, exist_ok=True)
    XIATA_CACHE.mkdir(parents=True, exist_ok=True)
    jobs: list[tuple[str, Path, int | None]] = []

    for aid, res in MODEL_SPECS:
        base = POLY_CACHE / "models" / aid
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
    bark_base = POLY_CACHE / "models" / bark_id
    if not all((bark_base / rel).exists() for rel in bark_rels):
        f = _fetch_json(f"https://api.polyhaven.com/files/{bark_id}")
        inc_map = f["gltf"][bark_res]["gltf"].get("include", {})
        for rel in bark_rels:
            if rel in inc_map:
                jobs.append((inc_map[rel]["url"], bark_base / rel, inc_map[rel].get("size")))

    for aid, cache_root, res, maps in TERRAIN_TEX_SPECS:
        base = cache_root / "textures" / aid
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
        dest = POLY_CACHE / "hdris" / aid / f"{aid}_{res}.hdr"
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


def _load_package_ar():
    spec = importlib.util.spec_from_file_location("package_ar", ROOT / "tools" / "build" / "package-ar.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def validate_glb_and_hdr(glb_path: Path, hdr_path: Path) -> tuple[int, int]:
    with glb_path.open("rb") as f:
        raw = f.read(20)
        magic, version, size, count, kind = struct.unpack("<4sIII4s", raw)
        assert magic == b"glTF" and version == 2 and kind == b"JSON", "Invalid GLB header"
        assert size == glb_path.stat().st_size and count % 4 == 0
        data = json.loads(f.read(count))
        bin_size, bkind = struct.unpack("<I4s", f.read(8))
        assert bkind == b"BIN\0" and 28 + count + bin_size == size

    prims = [p for m in data["meshes"] for p in m["primitives"]]
    tris = sum(data["accessors"][p["indices"]]["count"] for p in prims) // 3

    # Run official package-ar.py validate_stage_model!
    pkg = _load_package_ar()
    pkg.validate_stage_model(glb_path, tris)

    mats = {m.get("name"): m for m in data.get("materials", [])}
    mat_list = data.get("materials", [])

    # Verify Terrain Dual-UV + 4-channel COLOR_0 survived optimization!
    terrain_ok = False
    rocks_dual_uv = 0
    carrier_mats = set()
    vcol_mats = set()
    for mesh in data["meshes"]:
        for pr in mesh["primitives"]:
            attrs = pr["attributes"]
            mname = mat_list[pr["material"]].get("name", "")
            if "COLOR_0" in attrs:
                vcol_mats.add(mname)
            if mname == "XiataTerrainDualUV":
                assert "TEXCOORD_0" in attrs and "TEXCOORD_1" in attrs, f"Terrain missing Dual-UV: {attrs}"
                assert "COLOR_0" in attrs, f"Terrain missing COLOR_0 splat weights: {attrs}"
                col_acc = data["accessors"][attrs["COLOR_0"]]
                assert col_acc["type"] == "VEC4", f"Terrain COLOR_0 must be VEC4, got {col_acc['type']}"
                mobj = mat_list[pr["material"]]
                assert mobj.get("emissiveTexture", {}).get("texCoord") == 1, f"Terrain lightmap not on UV1: {mobj}"
                terrain_ok = True
            elif mname.startswith("HeroProp_"):
                assert "TEXCOORD_0" in attrs and "TEXCOORD_1" in attrs, f"{mname} missing Dual-UV: {attrs}"
                mobj = mat_list[pr["material"]]
                assert mobj.get("pbrMetallicRoughness", {}).get("baseColorTexture", {}).get("texCoord", 0) == 0
                assert mobj.get("normalTexture", {}).get("texCoord", 0) == 0
                assert mobj.get("emissiveTexture", {}).get("texCoord") == 1, f"{mname} lightmap not on UV1"
                rocks_dual_uv += 1
            elif mname.startswith("XiataLayer"):
                mobj = mat_list[pr["material"]]
                assert "baseColorTexture" in mobj.get("pbrMetallicRoughness", {}), f"{mname} missing albedo"
                assert "normalTexture" in mobj, f"{mname} missing normal"
                carrier_mats.add(mname)

    assert terrain_ok, "Missing XiataTerrainDualUV Dual-UV + COLOR_0 mesh!"
    assert rocks_dual_uv == 5, f"Expected 5 Dual-UV hero photogrammetry prop materials, found {rocks_dual_uv}"
    assert carrier_mats == {"XiataLayer0", "XiataLayer1", "XiataLayer2", "XiataLayer3"}, (
        f"Missing terrain texture carrier materials: {carrier_mats}"
    )
    for req_mat in ("FirBoughsUnlitMask", "FirTrunksUnlit", "ForestFernsUnlit"):
        assert req_mat in vcol_mats, f"Missing COLOR_0 baked lighting on {req_mat}! Found: {vcol_mats}"

    assert 45_000 <= tris <= 95_000, f"Triangle count {tris:,} outside 45,000-95,000 target"
    assert 6 * 1024 * 1024 <= size <= 15_728_640, f"GLB size {size / 1024 / 1024:.2f} MiB outside 6-15 MiB target"

    hdr_head = hdr_path.read_bytes()[:512]
    assert hdr_head.startswith(b"#?RADIANCE") and b"-Y 1024 +X 2048" in hdr_head, "Invalid 2K HDR"
    print(
        f"[validate] OK: {tris:,} tris, {size / 1024 / 1024:.2f} MiB, "
        f"{len(data.get('images', []))} embedded images, 4 terrain layers + 5 Dual-UV hero props verified.",
        flush=True,
    )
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

    t0 = time.time()

    def log(msg: str) -> None:
        print(f"[xiata-valley +{time.time() - t0:6.1f}s] {msg}", flush=True)

    def setup_cycles(scene, samples: int = 128, max_bounces: int = 6) -> None:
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
        scene.cycles.adaptive_threshold = 0.012
        scene.cycles.use_denoising = True
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
        scene.cycles.denoising_input_passes = "RGB_ALBEDO_NORMAL"
        scene.cycles.use_auto_tile = True
        scene.cycles.tile_size = 1024
        scene.cycles.max_bounces = max_bounces
        scene.cycles.diffuse_bounces = 3
        scene.cycles.glossy_bounces = 2
        scene.cycles.transmission_bounces = 1
        scene.cycles.transparent_max_bounces = 14
        scene.cycles.sample_clamp_indirect = 8.0
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
        scene.view_settings.exposure = 0.0
        scene.view_settings.gamma = 1.0

    def load_img(path: Path, colorspace: str = "sRGB"):
        img = bpy.data.images.load(str(path), check_existing=True)
        img.colorspace_settings.name = colorspace
        return img

    def tex_path(aid: str, cache_root: Path, map_name: str) -> Path:
        base = cache_root / "textures" / aid
        for ext in ("jpg", "png"):
            p = base / f"{map_name}.{ext}"
            if p.exists():
                return p
        raise FileNotFoundError(f"Missing texture {aid}/{map_name} in {base}")

    def lin_to_srgb_np(lin: np.ndarray) -> np.ndarray:
        x = np.clip(lin, 0.0, 1.0)
        return np.where(x <= 0.0031308, x * 12.92, 1.055 * (np.maximum(x, 1e-12) ** (1.0 / 2.4)) - 0.055)

    def srgb_to_lin_np(srgb: np.ndarray) -> np.ndarray:
        x = np.clip(srgb, 0.0, 1.0)
        return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)

    def save_raw_srgb_jpg(scene, rgba_srgb: np.ndarray, dst_path: Path, quality: int = 86) -> None:
        """Write exact 0..1 sRGB pixels into a JPEG without extra Blender tone-mapping."""
        h, w, _ = rgba_srgb.shape
        im = bpy.data.images.new(f"TmpSave_{dst_path.stem}", width=w, height=h, alpha=False, float_buffer=False)
        im.colorspace_settings.name = "Non-Color"
        buf = np.ones((h, w, 4), dtype=np.float32)
        buf[:, :, :3] = np.clip(rgba_srgb[:, :, :3], 0.0, 1.0)
        im.pixels.foreach_set(buf.ravel())
        scene.render.image_settings.file_format = "JPEG"
        scene.render.image_settings.color_mode = "RGB"
        scene.render.image_settings.quality = quality
        scene.render.image_settings.color_management = "OVERRIDE"
        scene.render.image_settings.view_settings.view_transform = "Raw"
        scene.render.image_settings.view_settings.look = "None"
        scene.render.image_settings.view_settings.exposure = 0.0
        scene.render.image_settings.view_settings.gamma = 1.0
        im.save_render(filepath=str(dst_path), scene=scene)
        bpy.data.images.remove(im)
        scene.render.image_settings.color_management = "FOLLOW_SCENE"

    def prepare_resized_graded_jpg(
        scene, src_path: Path, dst_path: Path, size: int, quality: int,
        is_normal: bool = False, rgb_mul=(1.0, 1.0, 1.0), sat: float = 1.0, contrast: float = 1.0
    ) -> None:
        im = bpy.data.images.load(str(src_path), check_existing=False)
        im.colorspace_settings.name = "Non-Color"
        if im.size[0] != size or im.size[1] != size:
            im.scale(size, size)
        w, h = im.size
        buf = np.empty(w * h * 4, dtype=np.float32)
        im.pixels.foreach_get(buf)
        bpy.data.images.remove(im)
        arr = buf.reshape(h, w, 4)
        if not is_normal:
            lin = srgb_to_lin_np(arr[:, :, :3])
            # Apply gentle linear color grading so all 4 terrain textures harmonize with alps-peak meadow
            lin *= np.array(rgb_mul, dtype=np.float32)
            if abs(sat - 1.0) > 1e-3:
                lum = (lin[:, :, 0:1] * 0.2126 + lin[:, :, 1:2] * 0.7152 + lin[:, :, 2:3] * 0.0722)
                lin = lum + (lin - lum) * sat
            if abs(contrast - 1.0) > 1e-3:
                mean_l = np.mean(lin, axis=(0, 1), keepdims=True)
                lin = mean_l + (lin - mean_l) * contrast
            arr[:, :, :3] = lin_to_srgb_np(lin)
        save_raw_srgb_jpg(scene, arr, dst_path, quality=quality)

    # ------------------------------------------------------------------
    # PASS 0: Prepare Crisp Embedded 2K Albedos & 1K Normals for Terrain + Hero Props
    # ------------------------------------------------------------------
    log("Pass 0: Preparing crisp 2K terrain PBR albedos, 1K normals & photogrammetry prop maps...")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene

    # Color-grade our 4 2K Poly Haven terrain textures to match alps-peak's REAL alpine meadow
    # luminance & cool dark humic alpine soil palette (ZERO bright yellow or terracotta mud!)
    terrain_layer_defs = [
        # (layer_idx, asset_id, cache_root, albedo_rgb_mul, sat, contrast)
        # R: Dark alpine clover & meadow grass (exact natural olive-emerald matching alps-peak!)
        (0, "leafy_grass", POLY_CACHE, (0.31, 0.39, 0.22), 0.94, 1.10),
        # G: Rich dark humic alpine soil with clover & wildflowers (cool dark forest earth!)
        (1, "brown_mud_leaves_01", XIATA_CACHE, (0.28, 0.35, 0.27), 0.88, 1.14),
        # B: Sunlit mossy pine-needle forest turf (warm dark alpine pine needles & moss)
        (2, "forrest_ground_03", XIATA_CACHE, (0.36, 0.40, 0.26), 0.96, 1.10),
        # A: Alpine gravel, slate stones & mossy pebbles (clustered around boulder bases)
        (3, "forest_ground_04", POLY_CACHE, (0.46, 0.48, 0.47), 0.86, 1.14),
    ]
    terrain_albedo_paths: list[Path] = []
    terrain_normal_paths: list[Path] = []
    for idx, aid, croot, mul, sat, con in terrain_layer_defs:
        a_out = WORK_DIR / f"terrain_albedo_{idx}.jpg"
        n_out = WORK_DIR / f"terrain_normal_{idx}.jpg"
        prepare_resized_graded_jpg(
            scene, tex_path(aid, croot, "Diffuse"), a_out,
            size=2048, quality=74, is_normal=False, rgb_mul=mul, sat=sat, contrast=con
        )
        prepare_resized_graded_jpg(
            scene, tex_path(aid, croot, "nor_gl"), n_out,
            size=1024, quality=72, is_normal=True
        )
        terrain_albedo_paths.append(a_out)
        terrain_normal_paths.append(n_out)
        log(
            f"  Terrain Layer {idx} ({aid}): albedo 2K={a_out.stat().st_size // 1024}KB, "
            f"normal 1K={n_out.stat().st_size // 1024}KB"
        )

    # Prepare sharp 2K/1K original photogrammetry Diffuse + 1K Normal maps for all 5 hero props!
    prop_tex_specs = {
        "boulder_01": (
            POLY_CACHE / "models/boulder_01/textures/boulder_01_diff_2k.jpg",
            POLY_CACHE / "models/boulder_01/textures/boulder_01_nor_gl_2k.jpg",
            2048, 76, (0.94, 0.98, 0.92), 1.06,
        ),
        "rock_moss_set_01": (
            POLY_CACHE / "models/rock_moss_set_01/textures/rock_moss_set_01_diff_2k.jpg",
            POLY_CACHE / "models/rock_moss_set_01/textures/rock_moss_set_01_nor_gl_2k.jpg",
            2048, 76, (0.94, 1.02, 0.90), 1.08,
        ),
        "rock_moss_set_02": (
            POLY_CACHE / "models/rock_moss_set_02/textures/rock_moss_set_02_diff_2k.jpg",
            POLY_CACHE / "models/rock_moss_set_02/textures/rock_moss_set_02_nor_gl_2k.jpg",
            2048, 76, (0.94, 1.02, 0.90), 1.08,
        ),
        "tree_stump_01": (
            POLY_CACHE / "models/tree_stump_01/textures/tree_stump_01_diff_2k.jpg",
            POLY_CACHE / "models/tree_stump_01/textures/tree_stump_01_nor_gl_2k.jpg",
            1024, 78, (0.96, 0.98, 0.92), 1.04,
        ),
        "dead_tree_trunk": (
            POLY_CACHE / "models/dead_tree_trunk/textures/dead_tree_trunk_diff_2k.jpg",
            POLY_CACHE / "models/dead_tree_trunk/textures/dead_tree_trunk_nor_gl_2k.jpg",
            1024, 78, (0.96, 0.98, 0.92), 1.04,
        ),
    }
    prop_prepared: dict[str, tuple[Path, Path]] = {}
    for pid, (d_src, n_src, d_size, d_q, mul, sat) in prop_tex_specs.items():
        d_out = WORK_DIR / f"prop_{pid}_diff.jpg"
        n_out = WORK_DIR / f"prop_{pid}_nor.jpg"
        prepare_resized_graded_jpg(scene, d_src, d_out, size=d_size, quality=d_q, is_normal=False, rgb_mul=mul, sat=sat)
        prepare_resized_graded_jpg(scene, n_src, n_out, size=1024, quality=72, is_normal=True)
        prop_prepared[pid] = (d_out, n_out)
        log(f"  Hero Prop {pid}: diff {d_size}={d_out.stat().st_size // 1024}KB, nor 1K={n_out.stat().st_size // 1024}KB")

    bark_1k_path = WORK_DIR / "fir_bark_1k.jpg"
    fern_1k_path = WORK_DIR / "fern_02_1k.jpg"
    prepare_resized_graded_jpg(
        scene, POLY_CACHE / "models/fir_tree_01/textures/fir_tree_01_bark_diff_2k.jpg",
        bark_1k_path, size=1024, quality=84, rgb_mul=(0.86, 0.84, 0.82)
    )
    prepare_resized_graded_jpg(
        scene, POLY_CACHE / "models/fern_02/textures/fern_02_diff_2k.jpg",
        fern_1k_path, size=1024, quality=84, rgb_mul=(0.78, 0.94, 0.68), sat=1.08
    )

    # ------------------------------------------------------------------
    # PASS 1: Render Clean Centered Real `fir_sapling` Photogrammetry Bough Atlas
    # ------------------------------------------------------------------
    atlas_path = WORK_DIR / "fir_bough_atlas.png"
    log("Pass 1: Rendering dark alpine Tian Shan spruce bough atlas (1024x1024 RGBA)...")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    setup_cycles(scene, samples=64, max_bounces=4)
    scene.view_settings.exposure = 0.22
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

    sapling_gltf = POLY_CACHE / "models" / "fir_sapling" / "fir_sapling_2k.gltf"
    bpy.ops.import_scene.gltf(filepath=str(sapling_gltf))
    saplings = sorted([o for o in scene.objects if o.type == "MESH"], key=lambda o: o.name)
    for o in saplings:
        o.location = (100, 100, 0)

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

    # Deep, natural dark alpine spruce conifer tone matching real alps-peak mountain forests (ZERO neon green!)
    rgb = np.clip(rgb * np.array([0.74, 0.88, 0.64], dtype=np.float32), 0.0, 1.0)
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
    # PASS 2: Build Dual-UV 4-Layer Xiata Alpine Valley Scene
    # ------------------------------------------------------------------
    log("Pass 2: Constructing Dual-UV 4-Layer Xiata Alpine Valley scene...")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    setup_cycles(scene, samples=128, max_bounces=6)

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

    def smoothstep(e0: float, e1: float, x: float) -> float:
        t = max(0.0, min(1.0, (x - e0) / (e1 - e0)))
        return t * t * (3.0 - 2.0 * t)

    def terrain_z(x: float, y: float) -> float:
        """
        Undulating alpine meadow terrain (Blender Z-up, +Y forward = Three.js -Z):
        - r <= 4.0m: dead-flat clearing (z = 0.000) for the 4DGS dancer!
        - r = 4.5..30m: organic rolling alpine meadow mounds & gentle forested flank slopes
        - r = 30..42m: smoothly levels toward the photographic valley floor so the 4096x6
          alps-peak cubemap dissolves seamlessly behind the meadow with zero cliff edge!
        """
        r = math.hypot(x, y)
        if r <= 4.0:
            return 0.0

        clear_t = smoothstep(4.0, 9.5, r)
        outer_taper = 1.0 - 0.72 * smoothstep(28.0, 41.5, r)

        # Organic rolling alpine mounds
        mounds = (
            0.42 * fbm(x * 0.085 + 2.3, y * 0.085 - 1.4, 4)
            + 0.14 * fbm(x * 0.22 - 4.1, y * 0.22 + 3.7, 3)
        ) * clear_t * outer_taper

        # Subtle shallow alpine melt-stream/depression curving near (-6..+7, +6..+15)
        stream_y = 9.5 + 3.2 * math.sin(x * 0.16 + 0.6)
        stream_d = abs(y - stream_y)
        stream_dip = -0.16 * math.exp(-((stream_d / 2.2) ** 2)) * smoothstep(4.5, 7.5, r) * (1.0 - smoothstep(24.0, 34.0, r))

        # Gentle valley flank rise on left & right forested sides (low along central +Y vista!)
        ang = math.atan2(x, y)
        flank = (math.sin(ang) ** 2) * smoothstep(11.0, 28.0, r) * (1.0 - 0.55 * smoothstep(32.0, 42.0, r))
        flank_rise = flank * (1.85 + 0.55 * fbm(x * 0.05, y * 0.05, 3))

        # Keep camera area near (0, -3.6) flat and clean
        cam_flat = smoothstep(0.0, 2.2, math.hypot(x, y + 3.6))
        z = (mounds + stream_dip) * cam_flat + flank_rise
        if r < 24.0:
            z = max(-0.22, z)
        return z

    # World: Crisp Alpine Daylight Sky matching alps-peak's clear blue sky & meadow bounce
    world = bpy.data.worlds.new("XiataSky")
    scene.world = world
    world.use_nodes = True
    wnt = world.node_tree
    wnt.nodes.clear()
    w_tc = wnt.nodes.new("ShaderNodeTexCoord")
    w_map = wnt.nodes.new("ShaderNodeMapping")
    w_map.inputs["Rotation"].default_value = (0.0, 0.0, math.radians(140.0))
    w_env = wnt.nodes.new("ShaderNodeTexEnvironment")
    hdri_4k = POLY_CACHE / "hdris" / "kloofendal_48d_partly_cloudy_puresky" / "kloofendal_48d_partly_cloudy_puresky_4k.hdr"
    w_env.image = load_img(hdri_4k, "Linear Rec.709")
    w_hsv = wnt.nodes.new("ShaderNodeHueSaturation")
    w_hsv.inputs["Saturation"].default_value = 1.08
    w_hsv.inputs["Value"].default_value = 1.05
    w_bg = wnt.nodes.new("ShaderNodeBackground")
    w_bg.inputs["Strength"].default_value = 0.88
    w_out = wnt.nodes.new("ShaderNodeOutputWorld")
    wnt.links.new(w_tc.outputs["Generated"], w_map.inputs["Vector"])
    wnt.links.new(w_map.outputs["Vector"], w_env.inputs["Vector"])
    wnt.links.new(w_env.outputs["Color"], w_hsv.inputs["Color"])
    wnt.links.new(w_hsv.outputs["Color"], w_bg.inputs["Color"])
    wnt.links.new(w_bg.outputs[0], w_out.inputs["Surface"])

    # Sun aligned EXACTLY with alps-peak's real sun at yawOffset = +1.36 rad (+78 deg)!
    sun_dir_vec = mathutils.Vector(SUN_DIR_BLENDER).normalized()
    sun_data = bpy.data.lights.new("XiataAlpineSun", type="SUN")
    sun_data.energy = 3.25
    sun_data.angle = math.radians(2.0)  # natural soft alpine shadow penumbra
    sun_data.color = (1.0, 0.96, 0.88)
    sun_obj = bpy.data.objects.new("XiataAlpineSun", sun_data)
    sun_obj.rotation_euler = sun_dir_vec.to_track_quat("Z", "Y").to_euler()
    scene.collection.objects.link(sun_obj)

    # ------------------------------------------------------------------
    # Plan Hero Photogrammetry Prop Placements FIRST (so terrain vertex splat
    # weights cluster alpine gravel & pebbles organically around EVERY rock!)
    # ------------------------------------------------------------------
    # (asset_family, variant_idx, x, y, scale, yaw_deg, sink)
    rock_placement_plan = [
        # Foreground-Left Hero Mossy Boulder & Rock Cluster (featured in hero wide + 1.2m closeup!)
        ("boulder_01",       0,  -4.6,  3.8, 0.98,  28, 0.22),
        ("rock_moss_set_01", 0,  -6.8,  5.6, 1.02, 118, 0.38),
        ("rock_moss_set_02", 1,  -3.7,  2.5, 0.72, 205, 0.14),
        ("rock_moss_set_02", 4,  -6.0,  1.6, 0.82,  62, 0.16),
        ("rock_moss_set_01", 2, -10.2,  8.4, 1.18, 155, 0.42),
        ("rock_moss_set_01", 4,  -8.8, -2.2, 0.94,  44, 0.36),
        # Foreground-Right Hero Mossy Boulder & Pine Stump Cluster
        ("rock_moss_set_01", 1,   5.4,  4.8, 0.96, -46, 0.36),
        ("boulder_01",       0,   7.8,  6.8, 1.08, 142, 0.24),
        ("rock_moss_set_02", 0,   4.1,  2.7, 0.72, -125, 0.14),
        ("rock_moss_set_02", 3,   5.2,  0.8, 0.78,  80, 0.22),
        ("rock_moss_set_01", 3,  10.8,  8.8, 1.12, -90, 0.42),
        ("rock_moss_set_02", 6,   8.2, -2.6, 0.92, 195, 0.16),
        # Mid-valley outcrops framing the sunlit alpine meadow corridor
        ("rock_moss_set_01", 5,  -5.6, 13.0, 1.15,  25, 0.42),
        ("rock_moss_set_02", 2,   6.4, 13.8, 1.16, 240, 0.18),
        ("boulder_01",       0, -12.6,  4.0, 1.12,  95, 0.28),
        ("rock_moss_set_01", 0,  12.8,  3.4, 1.06, -15, 0.40),
        ("rock_moss_set_02", 5,  -8.2, 16.5, 1.10, 130, 0.24),
        ("rock_moss_set_02", 1,   8.8, 17.2, 1.12, -75, 0.22),
        # Behind-viewer 360° cohesion rocks
        ("rock_moss_set_02", 0,  -5.0, -6.2, 0.88,  45, 0.15),
        ("rock_moss_set_01", 2,   5.4, -7.2, 0.96, 175, 0.36),
        # Weathered Mossy Pine Stump & Fallen Logs
        ("tree_stump_01",    0,   4.7,  3.9, 0.96,  42, 0.14),
        ("dead_tree_trunk",  0,  -5.9,  3.1, 0.94,  24, 0.08),
    ]

    # Plan Organic Irregular Dark Alpine Spruce Forest Ring (r = 15..39.5m, all grounded on 0..42m terrain!)
    rng = random.Random(20261229)
    tree_specs: list[tuple[float, float, float, float]] = []

    def try_add_tree(x: float, y: float, min_gap: float, h_lo: float, h_hi: float) -> bool:
        if math.hypot(x, y) > 39.2:
            return False
        for tx, ty, _, _ in tree_specs:
            if math.hypot(x - tx, y - ty) < min_gap:
                return False
        h = rng.uniform(h_lo, h_hi)
        w = h * rng.uniform(0.28, 0.37)
        tree_specs.append((x, y, h, w))
        return True

    # Hand-sculpted organic framing spruce groves:
    # - Dramatic WIDE valley vista window open straight ahead (+Y, |ang| < 23 deg)
    #   framing the gleaming snow-capped alpine peak cleanly dead-center!
    # - Dense irregular right-flank dark spruce wall (+23..+65 deg) naturally hiding
    #   the tiny distant village roofs in alps-peak (+115..+135 deg -> stage +22..+42 deg)!
    hero_trees = [
        # Left spruce grove (staggered heights for natural irregular alpine silhouette)
        (-13.2, 14.5, 17.5, 5.5),
        (-15.4,  8.6, 19.6, 6.2),
        (-17.4, 19.8, 21.8, 6.6),
        (-14.6, 25.5, 16.4, 5.2),
        (-14.2,  1.8, 16.2, 5.2),
        (-17.8, -4.4, 17.8, 5.6),
        (-21.2, 12.6, 22.8, 6.9),
        (-19.5, 29.0, 20.4, 6.2),
        (-24.5, 22.0, 22.0, 6.6),
        (-17.8, 33.5, 17.6, 5.6),
        # Right spruce grove (lush multi-row organic wall masking right-flank horizon buildings!)
        ( 13.0, 14.2, 17.6, 5.6),
        ( 15.0,  8.2, 20.0, 6.3),
        ( 17.2, 19.5, 22.0, 6.7),
        ( 14.8, 25.8, 17.2, 5.5),
        ( 13.8,  2.2, 16.8, 5.3),
        ( 17.2, -3.8, 18.4, 5.8),
        ( 20.5, 11.8, 23.2, 7.0),
        ( 19.2, 28.2, 21.0, 6.4),
        ( 23.8, 20.8, 22.6, 6.8),
        ( 17.5, 33.2, 18.2, 5.8),
        ( 22.4,  5.6, 20.6, 6.3),
        ( 25.6, 13.5, 22.2, 6.7),
        ( 26.8, 24.5, 20.2, 6.1),
        ( 21.5, 32.5, 19.2, 6.0),
    ]
    for x, y, h, w in hero_trees:
        tree_specs.append((x, y, h, w))

    # Fill organic 360° irregular perimeter ring (total 58 trees inside r <= 39.2m)
    for _ in range(1200):
        if len(tree_specs) >= 58:
            break
        ang = rng.uniform(-math.pi, math.pi)
        # Keep dramatic wide alpine snow-peak valley vista open along +Y (|ang| < 23 deg)!
        if abs(ang) < math.radians(23.0):
            continue
        elif abs(ang) < math.radians(38.0):
            r = rng.uniform(22.5, 38.8)
        else:
            r = rng.uniform(16.0, 38.5)
        x = r * math.sin(ang)
        y = r * math.cos(ang)
        h_lo = 11.5 if r < 24 else 14.5
        h_hi = 18.5 if r < 24 else 23.0
        try_add_tree(x, y, 4.5, h_lo, h_hi)

    # ------------------------------------------------------------------
    # Build Layer 1: Dual-UV + 4-Channel Linear COLOR_0 `XiataTerrain` (0..42m)
    # ------------------------------------------------------------------
    def compute_splat_weights(x: float, y: float) -> tuple[float, float, float, float]:
        """
        Compute organic 4-channel linear RGBA vertex splat weights:
          R: Dark alpine clover & meadow grass (`leafy_grass`)
          G: Rich dark forest soil & wild clover (`brown_mud_leaves_01`)
          B: Sunlit mossy pine-needle forest turf (`forrest_ground_03`)
          A: Alpine gravel & mossy pebbles (`forest_ground_04`)
        """
        r = math.hypot(x, y)

        # Multi-scale organic noise fields
        n_soil = fbm(x * 0.24 + 4.2, y * 0.24 - 2.9, 4) * 0.5 + 0.5
        n_soil_fine = fbm(x * 0.58 - 1.7, y * 0.58 + 5.1, 3) * 0.5 + 0.5
        n_moss = fbm(x * 0.16 - 6.3, y * 0.16 + 3.4, 4) * 0.5 + 0.5
        n_grav = fbm(x * 0.32 + 8.1, y * 0.32 + 1.9, 3) * 0.5 + 0.5

        # A: Alpine gravel & mossy pebbles organically clustered around EVERY boulder/stump/log
        # plus gentle stream-edge depression!
        rock_grav = 0.0
        for _, _, rx, ry, sc, _, _ in rock_placement_plan:
            d = math.hypot(x - rx, y - ry)
            rad = 2.0 * sc + 0.85
            if d < rad * 1.9:
                rock_grav = max(rock_grav, math.exp(-((d / rad) ** 2)))
        stream_y = 9.5 + 3.2 * math.sin(x * 0.16 + 0.6)
        stream_grav = math.exp(-((abs(y - stream_y) / 1.9) ** 2)) * smoothstep(4.2, 7.0, r) * (1.0 - smoothstep(22.0, 32.0, r))
        # Subtle worn stony patches right near foreground edges (r ~ 2.5..10m)
        wA = max(rock_grav * (0.62 + 0.38 * n_grav), stream_grav * (0.58 + 0.35 * n_grav))
        wA = min(0.88, wA)

        # B: Sunlit mossy pine-needle turf under spruce forest ring + organic tongues into meadow
        tree_prox = 0.0
        for tx, ty, _, tw in tree_specs:
            d = math.hypot(x - tx, y - ty)
            if d < tw * 2.2:
                tree_prox = max(tree_prox, math.exp(-((d / (tw * 1.35)) ** 2)))
        forest_ring = smoothstep(12.5, 25.0, r) * (0.45 + 0.55 * n_moss)
        meadow_moss = smoothstep(0.56, 0.80, n_moss) * 0.42
        wB = min(0.82, max(tree_prox * 0.78, forest_ring * 0.72, meadow_moss))

        # G: Rich dark alpine soil & wild clover breaking up uniform green across the clearing!
        soil_field = 0.60 * n_soil + 0.40 * n_soil_fine
        # Prominent organic earthy patches right in the hero foreground clearing (r = 0..20m),
        # matching PICO Space Pro's native Xiata close-up meadow soil/clover mix!
        wG = smoothstep(0.36, 0.68, soil_field) * (0.82 - 0.16 * smoothstep(20.0, 34.0, r))
        # Also blend earthy transition halo right next to rocks
        wG = max(wG, rock_grav * 0.48)

        # R: Dominant dark alpine clover/meadow grass filling the lush clearing & sunlit slopes
        rem = max(0.12, 1.0 - wA * 0.85 - wB * 0.62 - wG * 0.78)
        wR = rem + (1.0 - smoothstep(0.42, 0.72, soil_field)) * 0.30

        total = wR + wG + wB + wA
        if total < 1e-6:
            return (1.0, 0.0, 0.0, 0.0)
        return (wR / total, wG / total, wB / total, wA / total)

    def create_dual_uv_terrain():
        segs_a = 96
        r_max = 42.0
        # 46 radial rings: ultra-dense in near clearing (r=0..16m) for organic boulder/soil splat detail!
        radii = [r_max * ((i / 46.0) ** 1.48) for i in range(1, 47)]
        log_k = 10.5
        log_norm = math.log(1.0 + r_max / log_k)

        def lm_uv(x: float, y: float) -> tuple[float, float]:
            r = math.hypot(x, y)
            if r < 1e-6:
                return (0.5, 0.5)
            r_uv = 0.482 * (math.log(1.0 + r / log_k) / log_norm)
            return (0.5 + r_uv * (x / r), 0.5 + r_uv * (y / r))

        def tile_uv(x: float, y: float) -> tuple[float, float]:
            return (x / TERRAIN_TILE_METERS, y / TERRAIN_TILE_METERS)

        bm = bmesh.new()
        uv0_layer = bm.loops.layers.uv.new("UVMap")
        uv1_layer = bm.loops.layers.uv.new("LightmapUV")
        splat_layer = bm.loops.layers.float_color.new("SplatWeights")

        center = bm.verts.new((0.0, 0.0, 0.0))
        rings = []
        for r in radii:
            row = []
            for ia in range(segs_a):
                a = (ia / segs_a) * 2.0 * math.pi
                x, y = r * math.sin(a), r * math.cos(a)
                row.append(bm.verts.new((x, y, terrain_z(x, y))))
            rings.append(row)

        def assign_face_attrs(f):
            f.smooth = True
            for lp in f.loops:
                vx, vy = lp.vert.co.x, lp.vert.co.y
                lp[uv0_layer].uv = tile_uv(vx, vy)
                lp[uv1_layer].uv = lm_uv(vx, vy)
                lp[splat_layer] = compute_splat_weights(vx, vy)

        for ia in range(segs_a):
            ia1 = (ia + 1) % segs_a
            f = bm.faces.new((center, rings[0][ia1], rings[0][ia]))
            assign_face_attrs(f)

        for ir in range(len(rings) - 1):
            for ia in range(segs_a):
                ia1 = (ia + 1) % segs_a
                f = bm.faces.new((rings[ir][ia], rings[ir][ia1], rings[ir + 1][ia1], rings[ir + 1][ia]))
                assign_face_attrs(f)

        bmesh.ops.triangulate(bm, faces=bm.faces)
        mesh = bpy.data.meshes.new("XiataTerrain")
        bm.to_mesh(mesh)
        bm.free()

        obj = bpy.data.objects.new("XiataTerrain", mesh)
        scene.collection.objects.link(obj)
        return obj

    def make_terrain_cycles_pbr():
        """4-layer splat PBR material used during Cycles GI Lightmap baking (realistic bounce!)."""
        mat = bpy.data.materials.new("XiataTerrainCyclesPBR")
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Roughness"].default_value = 0.88
        bsdf.inputs["Specular IOR Level"].default_value = 0.22
        nt.links.new(bsdf.outputs[0], out.inputs["Surface"])

        uv0 = nt.nodes.new("ShaderNodeUVMap")
        uv0.uv_map = "UVMap"

        attr = nt.nodes.new("ShaderNodeAttribute")
        attr.attribute_name = "SplatWeights"
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        nt.links.new(attr.outputs["Color"], sep.inputs["Color"])

        cols = []
        nors = []
        for idx in range(4):
            td = nt.nodes.new("ShaderNodeTexImage")
            td.image = load_img(terrain_albedo_paths[idx], "sRGB")
            nt.links.new(uv0.outputs["UV"], td.inputs["Vector"])
            cols.append(td.outputs["Color"])

            tn = nt.nodes.new("ShaderNodeTexImage")
            tn.image = load_img(terrain_normal_paths[idx], "Non-Color")
            nt.links.new(uv0.outputs["UV"], tn.inputs["Vector"])
            nors.append(tn.outputs["Color"])

        def weighted_sum(socks, weights):
            # Accumulate w0*s0 + w1*s1 + w2*s2 + w3*s3 using VectorMath
            acc = None
            for s, w in zip(socks, weights):
                mul = nt.nodes.new("ShaderNodeVectorMath")
                mul.operation = "SCALE"
                nt.links.new(s, mul.inputs[0])
                nt.links.new(w, mul.inputs["Scale"])
                if acc is None:
                    acc = mul.outputs["Vector"]
                else:
                    add = nt.nodes.new("ShaderNodeVectorMath")
                    add.operation = "ADD"
                    nt.links.new(acc, add.inputs[0])
                    nt.links.new(mul.outputs["Vector"], add.inputs[1])
                    acc = add.outputs["Vector"]
            return acc

        w_socks = [sep.outputs["Red"], sep.outputs["Green"], sep.outputs["Blue"], attr.outputs["Alpha"]]
        col_sum = weighted_sum(cols, w_socks)
        nor_sum = weighted_sum(nors, w_socks)

        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = 0.9
        nt.links.new(nor_sum, nmap.inputs["Color"])
        nt.links.new(col_sum, bsdf.inputs["Base Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
        return mat

    terrain_obj = create_dual_uv_terrain()
    terrain_obj.data.materials.append(make_terrain_cycles_pbr())
    log(f"Terrain built: {len(terrain_obj.data.polygons):,} tris (Dual-UV + 4-ch linear COLOR_0)")

    # ------------------------------------------------------------------
    # Build Layer 2: Dual-UV Hero Photogrammetry Rocks, Stumps, Logs & Ferns
    # ------------------------------------------------------------------
    def import_gltf_meshes(aid: str) -> list:
        before = set(scene.objects)
        p = POLY_CACHE / "models" / aid / f"{aid}_2k.gltf"
        bpy.ops.import_scene.gltf(filepath=str(p))
        added = [o for o in scene.objects if o not in before]
        meshes = []
        for o in added:
            if o.type == "MESH":
                bpy.ops.object.select_all(action="DESELECT")
                o.select_set(True)
                bpy.context.view_layer.objects.active = o
                bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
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

    def weld_keeping_uvs(obj, dist: float = 0.0005) -> None:
        """Weld coincident UV-seam vertices into a clean manifold shell while keeping loop UVs intact."""
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=dist)
        bm.to_mesh(obj.data)
        bm.free()
        obj.data.update()

    def decimate_mesh(obj, target_tris: int) -> None:
        cur_tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
        if cur_tris <= target_tris:
            return
        ratio = max(0.015, min(1.0, target_tris / float(cur_tris)))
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

    def make_prop_cycles_pbr(pid: str):
        mat = bpy.data.materials.new(f"HeroProp_{pid}")
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Roughness"].default_value = 0.84
        bsdf.inputs["Specular IOR Level"].default_value = 0.25
        nt.links.new(bsdf.outputs[0], out.inputs["Surface"])

        uv0 = nt.nodes.new("ShaderNodeUVMap")
        uv0.uv_map = "OrigUV"
        d_path, n_path = prop_prepared[pid]
        td = nt.nodes.new("ShaderNodeTexImage")
        td.image = load_img(d_path, "sRGB")
        nt.links.new(uv0.outputs["UV"], td.inputs["Vector"])
        tn = nt.nodes.new("ShaderNodeTexImage")
        tn.image = load_img(n_path, "Non-Color")
        nt.links.new(uv0.outputs["UV"], tn.inputs["Vector"])
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = 1.0
        nt.links.new(tn.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(td.outputs["Color"], bsdf.inputs["Base Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
        return mat

    prop_sources = {
        "rock_moss_set_01": import_gltf_meshes("rock_moss_set_01"),
        "rock_moss_set_02": import_gltf_meshes("rock_moss_set_02"),
        "boulder_01": import_gltf_meshes("boulder_01"),
        "tree_stump_01": import_gltf_meshes("tree_stump_01"),
        "dead_tree_trunk": import_gltf_meshes("dead_tree_trunk"),
    }
    ferns_src = import_gltf_meshes("fern_02")

    target_map = {
        "boulder_01": 1800,
        "rock_moss_set_01": 950,
        "rock_moss_set_02": 760,
        "tree_stump_01": 1200,
        "dead_tree_trunk": 1200,
    }
    prop_mats = {}
    for pid, objs in prop_sources.items():
        pmat = make_prop_cycles_pbr(pid)
        prop_mats[pid] = pmat
        for o in objs:
            weld_keeping_uvs(o, 0.0005)
            decimate_mesh(o, target_map[pid])
            o.data.materials.clear()
            o.data.materials.append(pmat)
            for poly in o.data.polygons:
                poly.material_index = 0
    for o in ferns_src:
        decimate_mesh(o, 340)

    placed_rocks = []
    for idx, (pid, var_idx, x, y, sc, yaw_deg, sink) in enumerate(rock_placement_plan):
        src_list = prop_sources[pid]
        src = src_list[var_idx % len(src_list)]
        dup = src.copy()
        dup.data = src.data.copy()
        dup.name = f"HeroRock_{idx:02d}_{pid}"
        min_z = min(v.co.z for v in dup.data.vertices)
        tz = terrain_z(x, y)
        dup.location = (x, y, tz - min_z * sc - sink)
        dup.rotation_euler = (0.0, 0.0, math.radians(yaw_deg))
        dup.scale = (sc, sc, sc)
        scene.collection.objects.link(dup)
        placed_rocks.append(dup)

    # Join all hero rocks/stumps/logs into ONE Dual-UV mesh with 5 separate sharp material slots!
    bpy.ops.object.select_all(action="DESELECT")
    for o in placed_rocks:
        o.select_set(True)
    bpy.context.view_layer.objects.active = placed_rocks[0]
    bpy.ops.object.join()
    hero_rocks = bpy.context.active_object
    hero_rocks.name = "HeroRocksDualUV"
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    assert len(hero_rocks.data.uv_layers) == 1 and hero_rocks.data.uv_layers[0].name == "OrigUV"

    # Generate dedicated non-overlapping UV1 ("LightmapUV") across all 22 photogrammetry props!
    lm_uv_rocks = hero_rocks.data.uv_layers.new(name="LightmapUV")
    hero_rocks.data.uv_layers.active = lm_uv_rocks
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(
        angle_limit=math.radians(78.0),
        island_margin=0.006,
        area_weight=1.0,
        scale_to_bounds=True,
    )
    bpy.ops.object.mode_set(mode="OBJECT")
    hero_rocks.data.uv_layers["OrigUV"].active = True
    hero_rocks.data.uv_layers["LightmapUV"].active_render = True

    fern_placements = [
        (-4.1,  3.2, 1.05,  22),
        (-5.2,  4.6, 1.24, 130),
        (-6.2,  3.8, 1.12, 245),
        (-3.5,  2.2, 0.86,  75),
        (-7.3,  5.2, 1.25, 310),
        (-5.3,  2.2, 0.98, 165),
        (-4.0,  4.2, 0.92,  95),
        ( 4.4,  3.2, 1.04, -35),
        ( 5.3,  4.3, 1.18,  88),
        ( 6.3,  5.6, 1.22, 200),
        ( 3.8,  2.2, 0.84, 145),
        ( 7.2,  6.2, 1.15, -110),
        ( 4.9,  1.4, 0.94,  52),
        ( 4.3,  4.1, 0.96, 260),
        (-4.7, -5.6, 1.05,  30),
        ( 5.0, -6.6, 1.08, 190),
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

    bpy.ops.object.select_all(action="DESELECT")
    for o in placed_ferns:
        o.select_set(True)
    bpy.context.view_layer.objects.active = placed_ferns[0]
    bpy.ops.object.join()
    ferns_combined = bpy.context.active_object
    ferns_combined.name = "ForestFerns"
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    for src_list in prop_sources.values():
        for src in src_list:
            bpy.data.objects.remove(src, do_unlink=True)
    for src in ferns_src:
        bpy.data.objects.remove(src, do_unlink=True)

    # ------------------------------------------------------------------
    # Build Layer 3: Organic Irregular Dark Alpine Spruce Forest Ring
    # ------------------------------------------------------------------
    def make_bark_pbr():
        mat = bpy.data.materials.new("FirBarkPBR")
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(bsdf.outputs[0], out.inputs["Surface"])
        bark_dir = POLY_CACHE / "models" / "fir_tree_01" / "textures"
        td = nt.nodes.new("ShaderNodeTexImage")
        td.image = load_img(bark_1k_path, "sRGB")
        tn = nt.nodes.new("ShaderNodeTexImage")
        tn.image = load_img(bark_dir / "fir_tree_01_bark_nor_gl_2k.jpg", "Non-Color")
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = 0.85
        nt.links.new(tn.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(td.outputs["Color"], bsdf.inputs["Base Color"])
        bsdf.inputs["Roughness"].default_value = 0.90
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
        return mat

    def make_bough_pbr():
        mat = bpy.data.materials.new("FirBoughsPBR")
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Roughness"].default_value = 0.72
        bsdf.inputs["Specular IOR Level"].default_value = 0.18
        if "Subsurface Weight" in bsdf.inputs:
            bsdf.inputs["Subsurface Weight"].default_value = 0.10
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

    bm_trunks = bmesh.new()
    uv_trunks = bm_trunks.loops.layers.uv.new("UVMap")
    bm_boughs = bmesh.new()
    uv_boughs = bm_boughs.loops.layers.uv.new("UVMap")
    bough_ao_layer = bm_boughs.loops.layers.float_color.new("TreeStructShade")

    TILES = [
        (0.025, 0.025, 0.475, 0.475),
        (0.525, 0.025, 0.975, 0.475),
        (0.025, 0.525, 0.475, 0.975),
        (0.525, 0.525, 0.975, 0.975),
    ]

    for tidx, (tx, ty, height, base_radius) in enumerate(tree_specs):
        tz = terrain_z(tx, ty) - 0.45
        lean_x = rng.uniform(-0.024, 0.024) * height
        lean_y = rng.uniform(-0.024, 0.024) * height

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

        # Dense overlapping alpine dark-spruce bough whorls (full lush silhouette, zero ladder gaps!)
        n_tiers = 15 if height < 18.0 else 17
        base_az = rng.uniform(0.0, 2.0 * math.pi)
        for tier in range(n_tiers):
            ft = tier / max(1, n_tiers - 1)
            h_frac = 0.05 + ft * 0.90
            zc = tz + h_frac * height
            cx = tx + lean_x * (h_frac ** 1.4)
            cy = ty + lean_y * (h_frac ** 1.4)

            taper = ((1.0 - ft * 0.84) ** 0.80) * (0.94 + 0.14 * math.sin(ft * math.pi * 3.0 + tidx))
            bough_len = max(1.12, base_radius * taper * 1.48)
            bough_w = bough_len * rng.uniform(1.02, 1.24)

            n_branches = 6 if ft < 0.55 else (5 if ft < 0.82 else 4)
            tier_az = base_az + tier * 2.39996

            for b in range(n_branches):
                az = tier_az + (b / n_branches) * 2.0 * math.pi + rng.uniform(-0.18, 0.18)
                ca, sa = math.cos(az), math.sin(az)
                rx, ry = -sa, ca

                droop_tip = -bough_len * (0.44 * (1.0 - ft) - 0.10 * ft) + rng.uniform(-0.15, 0.10)
                arch_mid = bough_len * (0.15 + 0.08 * ft)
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

                # Rich alpine dark spruce shading aligned with exact alps-peak sun vector:
                # Warm sunlit outer tips vs deep cool blue-green spruce shadow core!
                bdir = mathutils.Vector((ca, sa, 0.28 + 0.44 * ft)).normalized()
                sun_dot = max(0.0, bdir.dot(sun_dir_vec))
                h_shade = 0.56 + 0.54 * ft
                sun_pow = sun_dot ** 1.25
                sun_rgb = (
                    (0.18 + 0.80 * sun_pow) * h_shade,
                    (0.24 + 0.78 * sun_pow) * h_shade,
                    (0.28 + 0.58 * sun_pow) * h_shade,
                )
                sh_base = (sun_rgb[0] * 0.34, sun_rgb[1] * 0.38, sun_rgb[2] * 0.44, 1.0)
                sh_mid = (min(1.0, sun_rgb[0] * 0.78), min(1.0, sun_rgb[1] * 0.82), min(1.0, sun_rgb[2] * 0.80), 1.0)
                sh_wing = (min(1.0, sun_rgb[0] * 0.58), min(1.0, sun_rgb[1] * 0.64), min(1.0, sun_rgb[2] * 0.68), 1.0)
                sh_tip = (min(1.0, sun_rgb[0] * 1.15), min(1.0, sun_rgb[1] * 1.14), min(1.0, sun_rgb[2] * 0.98), 1.0)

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
        top_h = base_radius * 0.58
        top_w = top_h * 0.66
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
            sh_lo = (0.38, 0.44, 0.46, 1.0)
            sh_hi = (0.82, 0.86, 0.78, 1.0)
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

    total_tris = sum(
        sum(len(p.vertices) - 2 for p in o.data.polygons)
        for o in (terrain_obj, hero_rocks, ferns_combined, spruce_trunks, spruce_boughs)
    )
    log(
        f"Scene assembled! Trees={len(tree_specs)} | "
        f"Terrain={len(terrain_obj.data.polygons):,}, Rocks={len(hero_rocks.data.polygons):,}, "
        f"Ferns={len(ferns_combined.data.polygons):,}, Trunks={len(spruce_trunks.data.polygons):,}, "
        f"Boughs={len(spruce_boughs.data.polygons):,} | Total={total_tris:,} tris"
    )

    # ------------------------------------------------------------------
    # PASS 3: Cycles OptiX GI Lightmap Baking (`DIFFUSE DIRECT+INDIRECT`, LIGHTMAP_SCALE=4.0 sRGB!)
    # ------------------------------------------------------------------
    def bake_gi_lightmap_uv1(
        obj, uv_name: str, width: int, height: int, out_path: Path, samples: int = 128, quality: int = 90
    ) -> None:
        log(f"Baking Cycles OptiX GI Lightmap {width}x{height} ({samples} spp) on {obj.name}.{uv_name}...")
        scene.cycles.samples = samples
        scene.cycles.use_denoising = True
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
        scene.render.bake.target = "IMAGE_TEXTURES"
        scene.render.bake.use_pass_direct = True
        scene.render.bake.use_pass_indirect = True
        scene.render.bake.use_pass_color = False
        scene.render.bake.margin = 24
        scene.render.bake.margin_type = "EXTEND"

        # Activate target lightmap UV layer for baking (material nodes still sample UV0!)
        obj.data.uv_layers.active = obj.data.uv_layers[uv_name]
        obj.data.uv_layers[uv_name].active_render = True

        img = bpy.data.images.new(f"LM_{obj.name}", width=width, height=height, alpha=False, float_buffer=True)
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
        bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT"}, use_clear=True)

        buf = np.empty(width * height * 4, dtype=np.float32)
        img.pixels.foreach_get(buf)
        lin = np.maximum(buf.reshape(height, width, 4)[:, :, :3], 0.0)

        # Gentle blue-sky ambient floor so deep crevices stay rich & photographic, zero black crush!
        sky_floor = np.array([0.14, 0.18, 0.24], dtype=np.float32)
        lin = np.maximum(lin, sky_floor)

        p05 = np.percentile(lin, 5, axis=(0, 1))
        mean = lin.mean(axis=(0, 1))
        p95 = np.percentile(lin, 95, axis=(0, 1))
        log(
            f"  -> {obj.name} linear GI irradiance p05={p05.round(2).tolist()} "
            f"mean={mean.round(2).tolist()} p95={p95.round(2).tolist()} max={lin.max():.2f} (scale={LIGHTMAP_SCALE})"
        )

        # Encode [0..LIGHTMAP_SCALE] into exact sRGB JPEG!
        enc_srgb = lin_to_srgb_np(np.clip(lin / LIGHTMAP_SCALE, 0.0, 1.0))
        rgba_out = np.ones((height, width, 4), dtype=np.float32)
        rgba_out[:, :, :3] = enc_srgb
        save_raw_srgb_jpg(scene, rgba_out, out_path, quality=quality)

        for nt, node in temp_nodes:
            nt.nodes.remove(node)
        bpy.data.images.remove(img)
        log(f"  -> Saved {out_path.name} ({out_path.stat().st_size // 1024} KB)")

    terrain_lm_path = WORK_DIR / "baked_terrain_lightmap.jpg"
    rocks_lm_path = WORK_DIR / "baked_rocks_lightmap.jpg"

    bake_gi_lightmap_uv1(terrain_obj, "LightmapUV", 2048, 2048, terrain_lm_path, samples=128, quality=88)
    bake_gi_lightmap_uv1(hero_rocks, "LightmapUV", 2048, 2048, rocks_lm_path, samples=128, quality=88)

    # Bake Cycles linear vertex irradiance for instanced spruce foliage, trunks & ferns
    def bake_irradiance_to_vcol(
        obj, samples: int = 64, exposure_scale: float = 0.85, floor_min: float = 0.08,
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
        rgb = (rgb / (1.0 + rgb * 0.45)) * 1.24
        if struct_rgb is not None:
            rgb = rgb * 0.34 + struct_rgb * (0.58 + 0.56 * rgb)
        sky_floor = np.array([floor_min * 0.72, floor_min * 0.90, floor_min * 1.18], dtype=np.float32)
        rgb = np.clip(np.maximum(rgb, sky_floor), 0.0, 1.0)
        rgba[:, :3] = rgb
        rgba[:, 3] = 1.0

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
        spruce_boughs, samples=64, exposure_scale=1.15, floor_min=0.14, struct_layer_name="TreeStructShade"
    )
    bake_irradiance_to_vcol(spruce_trunks, samples=48, exposure_scale=0.95, floor_min=0.15)
    bake_irradiance_to_vcol(ferns_combined, samples=64, exposure_scale=1.05, floor_min=0.16)

    # ------------------------------------------------------------------
    # PASS 4: Assemble Self-Contained Dual-UV Export Materials & Texture Carrier -> GLB!
    # ------------------------------------------------------------------
    log("Pass 4: Assembling Dual-UV glTF materials & TextureCarrier...")

    def make_dual_uv_pbr_mat(
        name: str, diff_path: Path, norm_path: Path, lm_path: Path,
        uv0_name: str, uv1_name: str, vcol_name: str | None = None
    ):
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Roughness"].default_value = 0.85
        bsdf.inputs["Metallic"].default_value = 0.0
        bsdf.inputs["Emission Strength"].default_value = 1.0
        nt.links.new(bsdf.outputs[0], out.inputs["Surface"])

        uv0 = nt.nodes.new("ShaderNodeUVMap")
        uv0.uv_map = uv0_name
        uv1 = nt.nodes.new("ShaderNodeUVMap")
        uv1.uv_map = uv1_name

        td = nt.nodes.new("ShaderNodeTexImage")
        td.image = bpy.data.images.load(str(diff_path), check_existing=True)
        td.image.colorspace_settings.name = "sRGB"
        nt.links.new(uv0.outputs["UV"], td.inputs["Vector"])

        color_out = td.outputs["Color"]
        if vcol_name:
            vc = nt.nodes.new("ShaderNodeVertexColor")
            vc.layer_name = vcol_name
            mul = nt.nodes.new("ShaderNodeMix")
            mul.data_type = "RGBA"
            mul.blend_type = "MULTIPLY"
            mul.inputs["Factor"].default_value = 1.0
            nt.links.new(color_out, mul.inputs[6])
            nt.links.new(vc.outputs["Color"], mul.inputs[7])
            color_out = mul.outputs[2]
            # Link Alpha too so Blender exports full VEC4 RGBA COLOR_0 (forced OPAQUE in post-process)!
            nt.links.new(vc.outputs["Alpha"], bsdf.inputs["Alpha"])
        nt.links.new(color_out, bsdf.inputs["Base Color"])

        tn = nt.nodes.new("ShaderNodeTexImage")
        tn.image = bpy.data.images.load(str(norm_path), check_existing=True)
        tn.image.colorspace_settings.name = "Non-Color"
        nt.links.new(uv0.outputs["UV"], tn.inputs["Vector"])
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nt.links.new(tn.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

        tlm = nt.nodes.new("ShaderNodeTexImage")
        tlm.image = bpy.data.images.load(str(lm_path), check_existing=True)
        tlm.image.colorspace_settings.name = "sRGB"
        nt.links.new(uv1.outputs["UV"], tlm.inputs["Vector"])
        nt.links.new(tlm.outputs["Color"], bsdf.inputs["Emission Color"])
        return mat

    # Terrain Dual-UV export material (UV0=Layer0 albedo/normal, UV1=Terrain Lightmap, COLOR_0=SplatWeights!)
    terrain_obj.data.uv_layers.active = terrain_obj.data.uv_layers["UVMap"]
    terrain_obj.data.uv_layers["UVMap"].active_render = True
    terrain_obj.data.color_attributes.active_color = terrain_obj.data.color_attributes["SplatWeights"]
    terrain_obj.data.color_attributes.active_color_index = 0
    terrain_obj.data.color_attributes.render_color_index = 0
    terrain_export_mat = make_dual_uv_pbr_mat(
        "XiataTerrainDualUV",
        terrain_albedo_paths[0], terrain_normal_paths[0], terrain_lm_path,
        "UVMap", "LightmapUV", vcol_name="SplatWeights"
    )
    terrain_obj.data.materials.clear()
    terrain_obj.data.materials.append(terrain_export_mat)
    for poly in terrain_obj.data.polygons:
        poly.material_index = 0

    # Hero Photogrammetry Props Dual-UV export materials (each keeps its OWN sharp 2K/1K UV0 diffuse + 1K normal + UV1 Lightmap!)
    hero_rocks.data.uv_layers.active = hero_rocks.data.uv_layers["OrigUV"]
    hero_rocks.data.uv_layers["OrigUV"].active_render = True
    for slot_idx, old_mat in enumerate(list(hero_rocks.data.materials)):
        pid = old_mat.name.replace("HeroProp_", "")
        d_path, n_path = prop_prepared[pid]
        new_mat = make_dual_uv_pbr_mat(
            f"HeroProp_{pid}", d_path, n_path, rocks_lm_path,
            "OrigUV", "LightmapUV", vcol_name=None
        )
        hero_rocks.data.materials[slot_idx] = new_mat

    # Tiny hidden 4-triangle TextureCarrier embedding all 4 2K terrain albedos & 4 1K normals cleanly inside stage.glb!
    bm_car = bmesh.new()
    uv_car = bm_car.loops.layers.uv.new("UVMap")
    carrier_mats = []
    for idx in range(4):
        cmat = bpy.data.materials.new(f"XiataLayer{idx}")
        cmat.use_nodes = True
        nt = cmat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(bsdf.outputs[0], out.inputs["Surface"])
        td = nt.nodes.new("ShaderNodeTexImage")
        td.image = bpy.data.images.load(str(terrain_albedo_paths[idx]), check_existing=True)
        td.image.colorspace_settings.name = "sRGB"
        nt.links.new(td.outputs["Color"], bsdf.inputs["Base Color"])
        tn = nt.nodes.new("ShaderNodeTexImage")
        tn.image = bpy.data.images.load(str(terrain_normal_paths[idx]), check_existing=True)
        tn.image.colorspace_settings.name = "Non-Color"
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nt.links.new(tn.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
        carrier_mats.append(cmat)

        ox = idx * 0.05
        v0 = bm_car.verts.new((ox, 0.0, -48.0))
        v1 = bm_car.verts.new((ox + 0.02, 0.0, -48.0))
        v2 = bm_car.verts.new((ox, 0.02, -48.0))
        f = bm_car.faces.new((v0, v1, v2))
        f.material_index = idx
        for lp, uv in zip(f.loops, [(0.0, 0.0), (1.0, 0.0), (0.0, 1.0)]):
            lp[uv_car].uv = uv

    mesh_car = bpy.data.meshes.new("XiataTexCarrier")
    bm_car.to_mesh(mesh_car)
    bm_car.free()
    carrier_obj = bpy.data.objects.new("XiataTexCarrier", mesh_car)
    for cm in carrier_mats:
        carrier_obj.data.materials.append(cm)
    scene.collection.objects.link(carrier_obj)

    # Unlit vertex-colored materials for Spruce Boughs, Trunks & Ferns
    def make_unlit_vcol_mat(name: str, image_path: Path, alpha_mask: bool = False):
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bg = nt.nodes.new("ShaderNodeBackground")
        ti = nt.nodes.new("ShaderNodeTexImage")
        ti.image = bpy.data.images.load(str(image_path), check_existing=False)
        ti.image.colorspace_settings.name = "sRGB"

        vc = nt.nodes.new("ShaderNodeVertexColor")
        vc.layer_name = "Color"
        mul = nt.nodes.new("ShaderNodeMix")
        mul.data_type = "RGBA"
        mul.blend_type = "MULTIPLY"
        mul.inputs["Factor"].default_value = 1.0
        nt.links.new(ti.outputs["Color"], mul.inputs[6])
        nt.links.new(vc.outputs["Color"], mul.inputs[7])
        nt.links.new(mul.outputs[2], bg.inputs["Color"])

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

    assign_single_mat(spruce_boughs, make_unlit_vcol_mat("FirBoughsUnlitMask", atlas_path, alpha_mask=True))
    assign_single_mat(spruce_trunks, make_unlit_vcol_mat("FirTrunksUnlit", bark_1k_path, alpha_mask=False))
    assign_single_mat(ferns_combined, make_unlit_vcol_mat("ForestFernsUnlit", fern_1k_path, alpha_mask=False))

    export_objs = [
        terrain_obj,
        hero_rocks,
        ferns_combined,
        spruce_trunks,
        spruce_boughs,
        carrier_obj,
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
        export_jpeg_quality=85,
        export_animations=False,
        export_lights=False,
        export_cameras=False,
    )
    log(f"Raw GLB exported -> {raw_glb} ({raw_glb.stat().st_size / 1024 / 1024:.2f} MiB)")

    # Clean up glTF material flags (preserve Dual-UV emissiveTexture texCoord:1 on Terrain & HeroProps,
    # set KHR_materials_unlit + MASK on spruce/ferns, keep crisp Repeat wrap on Terrain layers!)
    with raw_glb.open("rb") as f:
        magic, version, total_len, jlen, jkind = struct.unpack("<4sIII4s", f.read(20))
        gltf_json = json.loads(f.read(jlen).decode("utf-8"))
        blen, bkind = struct.unpack("<I4s", f.read(8))
        bin_chunk = f.read(blen)

    used = set(gltf_json.get("extensionsUsed", []))
    used.add("KHR_materials_unlit")
    gltf_json["extensionsUsed"] = sorted(used)
    for m in gltf_json.get("materials", []):
        name = m.get("name", "")
        if name == "FirBoughsUnlitMask":
            m.setdefault("extensions", {})["KHR_materials_unlit"] = {}
            m["alphaMode"] = "MASK"
            m["alphaCutoff"] = 0.40
            m["doubleSided"] = True
            pbr = m.setdefault("pbrMetallicRoughness", {})
            if "baseColorTexture" not in pbr and "emissiveTexture" in m:
                pbr["baseColorTexture"] = m.pop("emissiveTexture")
                m.pop("emissiveFactor", None)
                pbr["baseColorFactor"] = [1.0, 1.0, 1.0, 1.0]
        elif name in ("FirTrunksUnlit", "ForestFernsUnlit"):
            m.setdefault("extensions", {})["KHR_materials_unlit"] = {}
            m["alphaMode"] = "OPAQUE"
            m["doubleSided"] = (name == "ForestFernsUnlit")
        else:
            # Dual-UV Terrain, Dual-UV HeroProps, and XiataLayer0..3 keep standard PBR slots
            # so gltf-transform NEVER strips normalTexture or emissiveTexture (UV1 Lightmap)!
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

    log("GLB Dual-UV + COLOR_0 + TextureCarrier post-process complete.")


def main() -> None:
    if "--in-blender" in sys.argv:
        run_in_blender()
        return

    ensure_assets()
    PREMIERE_DIR.mkdir(parents=True, exist_ok=True)
    WORK_DIR.mkdir(parents=True, exist_ok=True)

    src_hdr = POLY_CACHE / "hdris" / "kloofendal_48d_partly_cloudy_puresky" / "kloofendal_48d_partly_cloudy_puresky_2k.hdr"
    dst_hdr = PREMIERE_DIR / "house.hdr"
    shutil.copy2(src_hdr, dst_hdr)
    print(f"[hdr] Copied 2K alpine sky HDR -> {dst_hdr} ({dst_hdr.stat().st_size / 1024 / 1024:.2f} MiB)", flush=True)

    cmd = [str(BLENDER_EXE), "--background", "--python", str(Path(__file__).resolve()), "--", "--in-blender"]
    print(f"[blender] Running: {' '.join(cmd)}", flush=True)
    subprocess.run(cmd, check=True, cwd=str(ROOT))

    raw_glb = WORK_DIR / "stage-raw.glb"
    out_glb = PREMIERE_DIR / "stage.glb"
    # Meshopt compression while preserving Dual-UV, COLOR_0 RGBA splat weights, and embedded 2K textures!
    gt_cmd = [
        str(GLTF_TRANSFORM),
        "optimize",
        str(raw_glb),
        str(out_glb),
        "--compress", "meshopt",
        "--texture-compress", "false",
        "--simplify", "false",
        "--join", "false",
    ]
    print(f"[gltf-transform] Running: {' '.join(gt_cmd)}", flush=True)
    subprocess.run(gt_cmd, check=True, cwd=str(ROOT))

    tris, size = validate_glb_and_hdr(out_glb, dst_hdr)
    print(
        f"\n=== BUILD SUCCESS (xiata-valley) ===\n"
        f"  stage.glb : {out_glb} ({size / 1024 / 1024:.2f} MiB, {tris:,} triangles)\n"
        f"  house.hdr : {dst_hdr} ({dst_hdr.stat().st_size / 1024 / 1024:.2f} MiB)\n",
        flush=True,
    )


if __name__ == "__main__":
    main()
