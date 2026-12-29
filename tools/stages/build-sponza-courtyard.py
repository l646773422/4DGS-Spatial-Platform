#!/usr/bin/env python3
"""
Build the PICO Space Pro Architectural Benchmark Stage `sponza-courtyard`
("圣殿回廊·双UV光烘") using the TRUE Dual-UV Lightmap Workflow:
  - UV0 (TEXCOORD_0): High-frequency tiled 1K-2K Poly Haven CC0 photogrammetry
    PBR textures (albedo + OpenGL normal map) at 500-1,000+ px/m.
  - UV1 (TEXCOORD_1): Non-overlapping Cycles OptiX GPU pure-diffuse irradiance
    lightmaps (DIRECT + INDIRECT, Color UNCHECKED), encoded with LIGHTMAP_SCALE=4.0
    in sRGB and embedded cleanly via glTF 2.0 `emissiveTexture (texCoord: 1)`.

Usage:
    python tools/stages/build-sponza-courtyard.py [--preview-only]
"""
from __future__ import annotations

import concurrent.futures
import json
import math
import os
import shutil
import struct
import subprocess
import sys
import time
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SPONZA_CACHE = ROOT / "tmp" / "sponza-cache"
SPONZA_ROOT = SPONZA_CACHE / "sponza"
PH_TEX_CACHE = SPONZA_CACHE / "ph-textures"
POLYHAVEN_CACHE = ROOT / "tmp" / "polyhaven-cache"
WORK_DIR = ROOT / "tmp" / "sponza-courtyard-work"
STAGE_DIR = ROOT / "ar" / "content" / "stages" / "sponza-courtyard"
PREMIERE_DIR = STAGE_DIR / "premiere"
REVIEW_COVER = ROOT / "ar" / "xr" / "review" / "sponza-courtyard.jpg"

SCRATCH_DIR = Path(
    os.environ.get(
        "SPONZA_SCRATCH_DIR",
        r"C:\Users\123\AppData\Roaming\orca\agy-sessions\9176f0e54e939af1774432c933fb99e6"
        r"\brain\4a09bcac-00ac-4c25-bbb1-786967f70324\scratch",
    )
)

BLENDER_EXE = Path(os.environ.get("BLENDER_EXE", r"D:\Tools\blender-4.5.10-windows-x64\blender.exe"))
GLTF_TRANSFORM = Path(
    os.environ.get("GLTF_TRANSFORM", r"D:\Tools\gltf-tools\node_modules\.bin\gltf-transform.cmd")
)

HDRI_ID = "kloofendal_48d_partly_cloudy_puresky"
UA = {"User-Agent": "LuminaStageBuilder/1.0"}

# Linear irradiance range encoded into 8-bit sRGB lightmap:
# stored_srgb = linear_to_srgb(clamp(irradiance / LIGHTMAP_SCALE, 0, 1))
# Runtime GLSL decodes sRGB -> linear via hardware SRGB8_ALPHA8, then multiplies by 5.0!
LIGHTMAP_SCALE = 5.0

# Sponza OBJ -> StageRoot transform constants (verified from sponza.obj):
# Ground floor sits at Y = -0.025 m (at 0.01 cm->m); longitudinal hall is along X
# centered at X = -0.65 m, transverse width along Z centered at Z = -0.355 m.
# Scale 0.0115 (1.15x) gives a grand 3.96 m clear colonnade aisle and 4.80 m lower arcade height.
SPONZA_SCALE = 0.0115
SPONZA_FLOOR_Y_CM = -2.5
SPONZA_CENTER_X_CM = -65.0
SPONZA_CENTER_Z_CM = -35.5

# Sun direction in StageRoot Y-up meters (matches Cycles world + runtime micro-specular!):
# High Mediterranean afternoon sun (72 deg elevation, 26 deg azimuth) pours a dramatic golden
# shaft straight through the narrow 4.6m open atrium roof directly onto the marble floor at (0,0,0),
# splashing sunlight across the courtyard tiles, lower columns, and draped banners!
SUN_AZIMUTH_DEG = 26.0
SUN_ELEVATION_DEG = 72.0

# Poly Haven CC0 photogrammetry sets used (all verified CC0-1.0)
PH_TEXTURE_SETS = [
    ("marble_01",           [("Diffuse", "2k", "jpg"), ("nor_gl", "2k", "jpg"), ("Rough", "1k", "jpg")]),
    ("sandstone_blocks_04", [("Diffuse", "2k", "jpg"), ("nor_gl", "2k", "jpg"), ("Rough", "1k", "jpg")]),
    ("castle_brick_02_red", [("Diffuse", "2k", "jpg"), ("nor_gl", "1k", "jpg"), ("Rough", "1k", "jpg")]),
    ("white_plaster_02",    [("Diffuse", "2k", "jpg"), ("nor_gl", "1k", "jpg"), ("Rough", "1k", "jpg")]),
    ("roof_tiles_14",       [("Diffuse", "2k", "jpg"), ("nor_gl", "1k", "jpg"), ("Rough", "1k", "jpg")]),
    ("dark_wood",           [("Diffuse", "2k", "jpg"), ("nor_gl", "1k", "jpg"), ("Rough", "1k", "jpg")]),
    ("velour_velvet",       [("Diffuse", "2k", "jpg"), ("nor_gl", "2k", "jpg"), ("Rough", "1k", "jpg")]),
]


# ---------------------------------------------------------------------------
# Phase 0: Reproducible Asset Fetcher (host Python)
# ---------------------------------------------------------------------------
def _fetch_json(url: str) -> dict:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def ensure_assets() -> None:
    SPONZA_CACHE.mkdir(parents=True, exist_ok=True)
    PH_TEX_CACHE.mkdir(parents=True, exist_ok=True)

    zp = SPONZA_CACHE / "sponza.zip"
    if not zp.exists() or zp.stat().st_size < 50_000_000:
        print(f"[fetch] Downloading Crytek Sponza -> {zp}...", flush=True)
        subprocess.run(
            [
                "curl.exe", "-L", "-sS", "--fail", "-o", str(zp),
                "https://casual-effects.com/g3d/data10/common/model/crytek_sponza/sponza.zip",
            ],
            check=True,
        )
    if not (SPONZA_ROOT / "sponza.obj").exists():
        print(f"[fetch] Extracting {zp} -> {SPONZA_ROOT}...", flush=True)
        SPONZA_ROOT.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(zp) as zf:
            zf.extractall(SPONZA_ROOT)

    # Poly Haven PBR texture sets
    dl_jobs: list[tuple[str, Path]] = []
    for aid, maps in PH_TEXTURE_SETS:
        need = [
            (mkey, res, pref)
            for mkey, res, pref in maps
            if not (PH_TEX_CACHE / aid / f"{aid}_{mkey}_{res}.{pref}").exists()
        ]
        if not need:
            continue
        meta = _fetch_json(f"https://api.polyhaven.com/files/{aid}")
        for mkey, res, pref in need:
            m = meta[mkey][res]
            fmt = pref if pref in m else ("png" if "png" in m else next(iter(m.keys())))
            url = m[fmt]["url"]
            ext = url.rsplit(".", 1)[-1]
            dl_jobs.append((url, PH_TEX_CACHE / aid / f"{aid}_{mkey}_{res}.{ext}"))

    def _dl(pair: tuple[str, Path]) -> None:
        url, dst = pair
        dst.parent.mkdir(parents=True, exist_ok=True)
        req = urllib.request.Request(url, headers=UA)
        with urllib.request.urlopen(req, timeout=60) as r:
            dst.write_bytes(r.read())
        print(f"[fetch] Downloaded {dst.name} ({dst.stat().st_size // 1024} KB)", flush=True)

    if dl_jobs:
        with concurrent.futures.ThreadPoolExecutor(8) as ex:
            for _ in ex.map(_dl, dl_jobs):
                pass

    # Poly Haven HDRIs (2K for house.hdr, 4K for Cycles world + sky dome)
    for res in ("2k", "4k"):
        dest = POLYHAVEN_CACHE / "hdris" / HDRI_ID / f"{HDRI_ID}_{res}.hdr"
        if not dest.exists() or dest.stat().st_size == 0:
            dest.parent.mkdir(parents=True, exist_ok=True)
            meta = _fetch_json(f"https://api.polyhaven.com/files/{HDRI_ID}")
            url = meta["hdri"][res]["hdr"]["url"]
            print(f"[fetch] Downloading {HDRI_ID}_{res}.hdr...", flush=True)
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=120) as r:
                dest.write_bytes(r.read())


def validate_stage_artifacts(glb_path: Path, hdr_path: Path) -> tuple[int, int]:
    sys.path.insert(0, str(ROOT / "tools" / "build"))
    import importlib.util

    spec = importlib.util.spec_from_file_location("package_ar", ROOT / "tools" / "build" / "package-ar.py")
    pkg = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(pkg)

    with glb_path.open("rb") as f:
        raw = f.read(20)
        magic, version, size, count, kind = struct.unpack("<4sIII4s", raw)
        assert magic == b"glTF" and version == 2 and kind == b"JSON"
        data = json.loads(f.read(count))

    prims = [p for m in data["meshes"] for p in m["primitives"]]
    tris = sum(data["accessors"][p["indices"]]["count"] for p in prims) // 3

    # Run official package-ar.py validate_stage_model!
    pkg.validate_stage_model(glb_path, tris)

    # Verify Dual-UV lightmap contract on ALL architectural primitives!
    arch_prims = 0
    for mesh in data["meshes"]:
        mname = mesh.get("name", "")
        for p in mesh["primitives"]:
            mat = data["materials"][p["material"]]
            mat_name = mat.get("name", "")
            attrs = p["attributes"]
            if "SkyDome" in mname or "SkyDome" in mat_name:
                assert "TEXCOORD_0" in attrs, f"SkyDome missing TEXCOORD_0"
                continue
            arch_prims += 1
            assert "TEXCOORD_0" in attrs, f"{mname}/{mat_name} missing TEXCOORD_0"
            assert "TEXCOORD_1" in attrs, f"{mname}/{mat_name} missing TEXCOORD_1"
            assert "NORMAL" in attrs, f"{mname}/{mat_name} missing NORMAL"
            pbr = mat.get("pbrMetallicRoughness", {})
            assert "baseColorTexture" in pbr, f"{mat_name} missing baseColorTexture (UV0)"
            assert pbr["baseColorTexture"].get("texCoord", 0) == 0, f"{mat_name} baseColorTexture not UV0"
            assert "normalTexture" in mat, f"{mat_name} missing normalTexture (UV0)"
            assert mat["normalTexture"].get("texCoord", 0) == 0, f"{mat_name} normalTexture not UV0"
            assert "emissiveTexture" in mat, f"{mat_name} missing emissiveTexture (UV1 Lightmap)"
            assert mat["emissiveTexture"].get("texCoord", 0) == 1, (
                f"{mat_name} emissiveTexture texCoord={mat['emissiveTexture'].get('texCoord', 0)} != 1"
            )
    assert arch_prims >= 6, f"Expected >= 6 Dual-UV architectural primitives, got {arch_prims}"
    assert 75_000 <= tris <= 130_000, f"Triangle count {tris:,} outside 75,000-130,000 target"
    assert 4 * 1024 * 1024 <= size <= 16_500_000, f"GLB size {size / 1024 / 1024:.2f} MiB outside target"

    # Report embedded images
    print(f"[validate] {arch_prims} Dual-UV primitives verified (TEXCOORD_0 + TEXCOORD_1 + emissiveTexture.texCoord=1).")
    for idx, im in enumerate(data.get("images", [])):
        bv = data["bufferViews"][im["bufferView"]]
        print(f"  image[{idx:2d}] {im.get('name', ''):32s} {im.get('mimeType'):12s} {bv['byteLength'] // 1024:5d} KB")

    hdr_head = hdr_path.read_bytes()[:512]
    assert hdr_head.startswith(b"#?RADIANCE") and b"-Y 1024 +X 2048" in hdr_head, "Invalid 2K HDR"
    return tris, size


# ---------------------------------------------------------------------------
# Phase 1..4: Blender 4.5.10 Cycles OptiX Dual-UV Lightmap Pipeline
# ---------------------------------------------------------------------------
def run_in_blender(preview_only: bool = False) -> None:
    import bpy
    import bmesh
    import numpy as np
    from mathutils import Euler, Matrix, Vector

    WORK_DIR.mkdir(parents=True, exist_ok=True)
    TEX_PACK_DIR = WORK_DIR / "textures"
    TEX_PACK_DIR.mkdir(parents=True, exist_ok=True)
    PREMIERE_DIR.mkdir(parents=True, exist_ok=True)
    SCRATCH_DIR.mkdir(parents=True, exist_ok=True)
    REVIEW_COVER.parent.mkdir(parents=True, exist_ok=True)

    t0 = time.time()

    def log(msg: str) -> None:
        print(f"[sponza +{time.time() - t0:6.1f}s] {msg}", flush=True)

    def setup_cycles(scene, samples: int = 96, max_bounces: int = 6) -> None:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "OPTIX"
        prefs.refresh_devices()
        optix_ok = False
        for d in prefs.devices:
            d.use = (d.type == "OPTIX")
            if d.use:
                optix_ok = True
        if not optix_ok:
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
        scene.cycles.diffuse_bounces = 6
        scene.cycles.glossy_bounces = 2
        scene.cycles.transmission_bounces = 2
        scene.cycles.transparent_max_bounces = 8
        scene.cycles.sample_clamp_indirect = 14.0
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
        scene.view_settings.exposure = 0.25
        scene.view_settings.gamma = 1.0

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    setup_cycles(scene, samples=64 if preview_only else 96, max_bounces=6)

    # ------------------------------------------------------------------
    # Helper: Prepare cleanly sized JPEG textures for GLB embedding
    # ------------------------------------------------------------------
    def prep_tex(
        src: Path,
        out_name: str,
        target_size: int,
        is_color: bool,
        quality: int = 88,
        desaturate_lift: float = 0.0,
    ) -> Path:
        dst = TEX_PACK_DIR / out_name
        if dst.exists() and dst.stat().st_size > 1000:
            return dst
        im = bpy.data.images.load(str(src), check_existing=False)
        im.colorspace_settings.name = "sRGB" if is_color else "Non-Color"
        if im.size[0] != target_size or im.size[1] != target_size:
            im.scale(target_size, target_size)
        if desaturate_lift > 0.0:
            # Convert dyed velvet diffuse into neutral woven luminance so crimson & gold tints stay true!
            n_px = im.size[0] * im.size[1]
            px = np.empty(n_px * 4, dtype=np.float32)
            im.pixels.foreach_get(px)
            rgba = px.reshape(n_px, 4)
            lum = 0.299 * rgba[:, 0] + 0.587 * rgba[:, 1] + 0.114 * rgba[:, 2]
            mean_l = max(0.05, float(np.mean(lum)))
            norm = np.clip((lum / mean_l) * desaturate_lift, 0.0, 1.0)
            rgba[:, 0] = norm
            rgba[:, 1] = norm
            rgba[:, 2] = norm
            im.pixels.foreach_set(rgba.ravel())
        prev_fmt = scene.render.image_settings.file_format
        prev_mode = scene.render.image_settings.color_mode
        prev_q = scene.render.image_settings.quality
        prev_cm = scene.render.image_settings.color_management
        scene.render.image_settings.file_format = "JPEG"
        scene.render.image_settings.color_mode = "RGB"
        scene.render.image_settings.quality = quality
        im.filepath_raw = str(dst)
        im.file_format = "JPEG"
        scene.render.image_settings.color_management = "OVERRIDE"
        scene.render.image_settings.view_settings.view_transform = "Standard"
        scene.render.image_settings.view_settings.look = "None"
        scene.render.image_settings.view_settings.exposure = 0.0
        scene.render.image_settings.view_settings.gamma = 1.0
        im.save()
        scene.render.image_settings.file_format = prev_fmt
        scene.render.image_settings.color_mode = prev_mode
        scene.render.image_settings.quality = prev_q
        scene.render.image_settings.color_management = prev_cm
        bpy.data.images.remove(im)
        return dst

    log("Preparing high-frequency 1K-2K Poly Haven PBR textures...")
    tex_files = {
        # Hero courtyard marble floor: 2048 diff + 1024 normal
        "marble_diff":    prep_tex(PH_TEX_CACHE / "marble_01" / "marble_01_Diffuse_2k.jpg", "marble_diff_2k.jpg", 2048, True, 88),
        "marble_nor":     prep_tex(PH_TEX_CACHE / "marble_01" / "marble_01_nor_gl_2k.jpg", "marble_nor_1k.jpg", 1024, False, 90),
        "marble_rough":   PH_TEX_CACHE / "marble_01" / "marble_01_Rough_1k.jpg",
        # Hero carved limestone columns, arches, reliefs: 2048 diff + 1024 normal
        "stone_diff":     prep_tex(PH_TEX_CACHE / "sandstone_blocks_04" / "sandstone_blocks_04_Diffuse_2k.jpg", "limestone_diff_2k.jpg", 2048, True, 88),
        "stone_nor":      prep_tex(PH_TEX_CACHE / "sandstone_blocks_04" / "sandstone_blocks_04_nor_gl_2k.jpg", "limestone_nor_1k.jpg", 1024, False, 90),
        "stone_rough":    PH_TEX_CACHE / "sandstone_blocks_04" / "sandstone_blocks_04_Rough_1k.jpg",
        # Classic Venetian/Roman weathered brick walls: 1024 diff + 1024 normal
        "brick_diff":     prep_tex(PH_TEX_CACHE / "castle_brick_02_red" / "castle_brick_02_red_Diffuse_2k.jpg", "brick_diff_1k.jpg", 1024, True, 88),
        "brick_nor":      prep_tex(PH_TEX_CACHE / "castle_brick_02_red" / "castle_brick_02_red_nor_gl_1k.jpg", "brick_nor_1k.jpg", 1024, False, 88),
        "brick_rough":    PH_TEX_CACHE / "castle_brick_02_red" / "castle_brick_02_red_Rough_1k.jpg",
        # Vaulted plaster ceilings: 1024 diff + 1024 normal
        "plaster_diff":   prep_tex(PH_TEX_CACHE / "white_plaster_02" / "white_plaster_02_Diffuse_2k.jpg", "plaster_diff_1k.jpg", 1024, True, 88),
        "plaster_nor":    prep_tex(PH_TEX_CACHE / "white_plaster_02" / "white_plaster_02_nor_gl_1k.jpg", "plaster_nor_1k.jpg", 1024, False, 88),
        "plaster_rough":  PH_TEX_CACHE / "white_plaster_02" / "white_plaster_02_Rough_1k.jpg",
        # Mediterranean terracotta roof tiles: 1024 diff + 1024 normal
        "roof_diff":      prep_tex(PH_TEX_CACHE / "roof_tiles_14" / "roof_tiles_14_Diffuse_2k.jpg", "roof_diff_1k.jpg", 1024, True, 88),
        "roof_nor":       prep_tex(PH_TEX_CACHE / "roof_tiles_14" / "roof_tiles_14_nor_gl_1k.jpg", "roof_nor_1k.jpg", 1024, False, 88),
        "roof_rough":     PH_TEX_CACHE / "roof_tiles_14" / "roof_tiles_14_Rough_1k.jpg",
        # Dark carved wood flagpoles & trim: 1024 diff + 1024 normal
        "wood_diff":      prep_tex(PH_TEX_CACHE / "dark_wood" / "dark_wood_Diffuse_2k.jpg", "wood_diff_1k.jpg", 1024, True, 88),
        "wood_nor":       prep_tex(PH_TEX_CACHE / "dark_wood" / "dark_wood_nor_gl_1k.jpg", "wood_nor_1k.jpg", 1024, False, 88),
        "wood_rough":     PH_TEX_CACHE / "dark_wood" / "dark_wood_Rough_1k.jpg",
        # Regal woven velvet banners (neutral luminance base shared cleanly by crimson & antique gold!):
        "velvet_diff":    prep_tex(PH_TEX_CACHE / "velour_velvet" / "velour_velvet_Diffuse_2k.jpg", "velvet_neutral_1k.jpg", 1024, True, 88, desaturate_lift=0.80),
        "velvet_nor":     prep_tex(PH_TEX_CACHE / "velour_velvet" / "velour_velvet_nor_gl_2k.jpg", "velvet_nor_1k.jpg", 1024, False, 88),
        "velvet_rough":   PH_TEX_CACHE / "velour_velvet" / "velour_velvet_Rough_1k.jpg",
    }

    # ------------------------------------------------------------------
    # PASS 1: Import Crytek Sponza, Remove Noisy Thin Chains/Leaves,
    #         Transform to StageRoot (Y-up meters -> Blender Z-up)
    # ------------------------------------------------------------------
    log("Pass 1: Importing Crytek Sponza OBJ...")
    bpy.ops.wm.obj_import(
        filepath=str(SPONZA_ROOT / "sponza.obj"),
        global_scale=SPONZA_SCALE,
        forward_axis="NEGATIVE_Z",
        up_axis="Y",
        use_split_objects=True,
        use_split_groups=True,
    )

    # Compute transform in Blender Z-up coordinates:
    # Blender OBJ import (forward=-Z, up=Y) maps OBJ (x, y, z) -> Blender (x, -z, y) * SPONZA_SCALE.
    # We want StageRoot Y-up:
    #   stage_x = (obj_z - Zc) * s
    #   stage_y = (obj_y - Yf) * s   (dead-flat courtyard floor at exact y = 0!)
    #   stage_z = -(obj_x - Xc) * s  (looking down -Z toward the grand longitudinal arcade!)
    # In Blender Z-up (where glTF export with export_yup=True maps Blender (bx, by, bz) -> glTF (bx, bz, -by)):
    #   bx = stage_x = (obj_z - Zc) * s
    #   by = -stage_z = (obj_x - Xc) * s
    #   bz = stage_y = (obj_y - Yf) * s
    # Currently imported Blender coords are (ix, iy, iz) = (obj_x*s, -obj_z*s, obj_y*s):
    #   bx = -iy - Zc*s
    #   by =  ix - Xc*s
    #   bz =  iz - Yf*s
    # Which is a +90 deg rotation around Z followed by translation (-Zc*s, -Xc*s, -Yf*s)!
    rot_z_90 = Matrix.Rotation(math.radians(90.0), 4, "Z")
    trans = Matrix.Translation((
        -SPONZA_CENTER_Z_CM * SPONZA_SCALE,
        -SPONZA_CENTER_X_CM * SPONZA_SCALE,
        -SPONZA_FLOOR_Y_CM * SPONZA_SCALE,
    ))
    xf = trans @ rot_z_90

    # Materials to completely remove (noisy 1px chains, alpha-cutout vines/leaves, hanging baskets)
    DROP_MATS = {"leaf", "chain", "vase_hanging", "Material__57"}

    # Clean up and split by material into clean working objects
    kept_objs = []
    dropped_tris = 0
    for obj in list(bpy.data.objects):
        if obj.type != "MESH":
            bpy.data.objects.remove(obj, do_unlink=True)
            continue
        # Bake world transform into mesh directly
        obj.data.transform(xf @ obj.matrix_world)
        obj.matrix_world = Matrix.Identity(4)

        # Remove faces belonging to DROP_MATS
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        drop_indices = {
            i for i, m in enumerate(obj.data.materials)
            if m and m.name in DROP_MATS
        }
        if drop_indices:
            dead = [f for f in bm.faces if f.material_index in drop_indices]
            dropped_tris += sum(max(0, len(f.verts) - 2) for f in dead)
            bmesh.ops.delete(bm, geom=dead, context="FACES")
        if len(bm.faces) == 0:
            bm.free()
            bpy.data.objects.remove(obj, do_unlink=True)
            continue
        bm.to_mesh(obj.data)
        bm.free()
        kept_objs.append(obj)

    log(f"Kept {len(kept_objs)} objects after removing noisy chains/leaves ({dropped_tris:,} tris dropped).")

    # Join all kept geometry temporarily, then split cleanly by material name!
    bpy.ops.object.select_all(action="DESELECT")
    for o in kept_objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = kept_objs[0]
    bpy.ops.object.join()
    master = bpy.context.view_layer.objects.active
    master.name = "SponzaMaster"

    # Separate by material so we can selectively optimize cloth/props and replace Z-fighting floor
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.separate(type="MATERIAL")
    bpy.ops.object.mode_set(mode="OBJECT")

    by_mat: dict[str, bpy.types.Object] = {}
    for obj in list(bpy.data.objects):
        if obj.type != "MESH":
            continue
        mname = obj.data.materials[0].name if obj.data.materials and obj.data.materials[0] else "UNKNOWN"
        if mname in DROP_MATS or len(obj.data.polygons) == 0:
            bpy.data.objects.remove(obj, do_unlink=True)
            continue
        obj.name = f"Part_{mname}"
        by_mat[mname] = obj

    # Fix Crytek Sponza's 3 overlapping coplanar ground floor quads (Z-fighting bug!):
    # Split `floor` into `FloorUpper` (z > 2.0 in Blender Z-up) and a brand-new clean subdivided
    # dead-flat `FloorGround` at exact z = 0.000!
    if "floor" in by_mat:
        fl_obj = by_mat.pop("floor")
        bm = bmesh.new()
        bm.from_mesh(fl_obj.data)
        xs = [v.co.x for v in bm.verts]
        ys = [v.co.y for v in bm.verts]
        min_x, max_x = min(xs), max(xs)
        min_y, max_y = min(ys), max(ys)

        # Keep only upper loggia balcony floor (z > 2.0) in fl_obj
        lower_faces = [f for f in bm.faces if f.calc_center_median().z < 2.0]
        bmesh.ops.delete(bm, geom=lower_faces, context="FACES")
        # Gently subdivide upper loggia floor for crisp lightmap/vertex precision
        bmesh.ops.subdivide_edges(bm, edges=list(bm.edges), cuts=3, use_grid_fill=True)
        bm.to_mesh(fl_obj.data)
        bm.free()
        fl_obj.name = "Part_floor_upper"
        by_mat["floor_upper"] = fl_obj

        # Build clean, dead-flat single-layer marble courtyard floor at exact z = 0.000
        bm_g = bmesh.new()
        uv_g = bm_g.loops.layers.uv.new("UVMap")
        nx, ny = 12, 24
        grid = []
        for iy in range(ny + 1):
            row = []
            y = min_y + (max_y - min_y) * (iy / ny)
            for ix in range(nx + 1):
                x = min_x + (max_x - min_x) * (ix / nx)
                row.append(bm_g.verts.new((x, y, 0.0)))
            grid.append(row)
        # 1 marble_01 tile = 2.0 m (2048 px / 2.0 m = 1,024 px/m razor-sharp!)
        TILE_M = 2.0
        for iy in range(ny):
            for ix in range(nx):
                f = bm_g.faces.new((grid[iy][ix], grid[iy][ix + 1], grid[iy + 1][ix + 1], grid[iy + 1][ix]))
                f.smooth = False
                for lp in f.loops:
                    lp[uv_g].uv = (lp.vert.co.x / TILE_M, lp.vert.co.y / TILE_M)
        m_g = bpy.data.meshes.new("Part_floor_ground")
        bm_g.to_mesh(m_g)
        bm_g.free()
        fg_obj = bpy.data.objects.new("Part_floor_ground", m_g)
        scene.collection.objects.link(fg_obj)
        by_mat["floor_ground"] = fg_obj
        log(f"Rebuilt clean dead-flat courtyard floor [{min_x:.2f},{max_x:.2f}] x [{min_y:.2f},{max_y:.2f}] at z=0.000.")

    # Selective optimization ONLY on ultra-dense cloth grids & cylindrical flagpoles:
    # Keep ALL architectural stonework, arches, columns, carved lion reliefs, and
    # classical stone urns (vase / vase_round) 100% UNTOUCHED for porcelain-smooth silhouettes!
    COLLAPSE_TARGETS = {
        "fabric_a": 0.16,
        "fabric_c": 0.16,
        "fabric_d": 0.16,
        "fabric_e": 0.16,
        "fabric_f": 0.16,
        "fabric_g": 0.16,
        "flagpole": 0.35,
    }
    for mname, ratio in COLLAPSE_TARGETS.items():
        obj = by_mat.get(mname)
        if not obj:
            continue
        mod = obj.modifiers.new("Decimate", "DECIMATE")
        mod.decimate_type = "COLLAPSE"
        mod.ratio = ratio
        mod.use_collapse_triangulate = True
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=mod.name)

    # Normalize UV0 (UVMap) to target real-world metric texel density (500-1,024 px/m!)
    # while preserving Sponza's authored architectural UV flow (arches, columns, reliefs, banners)!
    TARGET_UV_PER_M = {
        "floor_ground": 0.50,  # 2048px * 0.50 = 1,024 px/m (already set exactly)
        "floor_upper":  0.50,  # 2048px * 0.50 = 1,024 px/m
        "column_a":     0.45,  # 2048px * 0.45 =   922 px/m
        "column_b":     0.45,  # 2048px * 0.45 =   922 px/m
        "column_c":     0.45,  # 2048px * 0.45 =   922 px/m
        "arch":         0.45,  # 2048px * 0.45 =   922 px/m
        "details":      0.45,  # 2048px * 0.45 =   922 px/m
        "Material__25": 0.55,  # lion-head reliefs: 1,126 px/m!
        "Material__298":0.45,
        "Material__47": 0.55,
        "vase":         0.55,
        "vase_round":   0.55,
        "bricks":       0.55,  # 1024px * 0.55 =   563 px/m
        "ceiling":      0.52,  # 1024px * 0.52 =   532 px/m
        "roof":         0.55,  # 1024px * 0.55 =   563 px/m
        "flagpole":     0.60,  # 1024px * 0.60 =   614 px/m
        "fabric_a":     0.85,  # 1024px * 0.85 =   870 px/m woven velvet micro-grain!
        "fabric_c":     0.85,
        "fabric_d":     0.85,
        "fabric_e":     0.85,
        "fabric_f":     0.85,
        "fabric_g":     0.85,
    }

    total_tris = 0
    for mname, obj in by_mat.items():
        # Ensure clean UV0 layer named "UVMap"
        if len(obj.data.uv_layers) == 0:
            obj.data.uv_layers.new(name="UVMap")
        while len(obj.data.uv_layers) > 1:
            obj.data.uv_layers.remove(obj.data.uv_layers[-1])
        obj.data.uv_layers[0].name = "UVMap"
        obj.data.uv_layers[0].active = True

        bm = bmesh.new()
        bm.from_mesh(obj.data)
        # Preserve Crytek Sponza's authored inward/outward architectural face normals!
        bmesh.ops.triangulate(bm, faces=bm.faces)
        bm.faces.ensure_lookup_table()
        uv_layer = bm.loops.layers.uv["UVMap"]

        if mname != "floor_ground":
            # Measure actual median UV-per-meter ratio on this part
            ratios = []
            step = max(1, len(bm.faces) // 400)
            for idx in range(0, len(bm.faces), step):
                f = bm.faces[idx]
                l0, l1 = f.loops[0], f.loops[1]
                d3 = (l1.vert.co - l0.vert.co).length
                d2 = (l1[uv_layer].uv - l0[uv_layer].uv).length
                if d3 > 0.02 and d2 > 1e-4:
                    ratios.append(d2 / d3)
            target = TARGET_UV_PER_M.get(mname, 0.50)
            if ratios:
                ratios.sort()
                med = ratios[len(ratios) // 2]
                scale_uv = target / med
                # Keep scale factor sane so authored patterns never distort
                scale_uv = max(0.35, min(3.5, scale_uv))
                for f in bm.faces:
                    for lp in f.loops:
                        lp[uv_layer].uv *= scale_uv
            else:
                # Fallback clean box projection in meters
                for f in bm.faces:
                    n = f.normal
                    ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
                    for lp in f.loops:
                        p = lp.vert.co
                        if az >= ax and az >= ay:
                            lp[uv_layer].uv = (p.x * target, p.y * target)
                        elif ax >= ay:
                            lp[uv_layer].uv = (p.y * target, p.z * target)
                        else:
                            lp[uv_layer].uv = (p.x * target, p.z * target)

        # Ensure consistent outward normals & clean shading (auto-smooth sharp creases)
        bm.to_mesh(obj.data)
        bm.free()
        total_tris += len(obj.data.polygons)
        log(f"  part {mname:16s}: {len(obj.data.polygons):6,d} tris")

    log(f"Total architectural geometry ready: {total_tris:,} indexed triangles.")

    # ------------------------------------------------------------------
    # PASS 2: Assign Curated Poly Haven PBR Materials & Split Main vs Upper
    # ------------------------------------------------------------------
    loaded_imgs: dict[tuple[str, str], bpy.types.Image] = {}

    def get_img(path: Path, colorspace: str) -> bpy.types.Image:
        key = (str(path), colorspace)
        if key not in loaded_imgs:
            im = bpy.data.images.load(str(path), check_existing=False)
            im.colorspace_settings.name = colorspace
            loaded_imgs[key] = im
        return loaded_imgs[key]

    # Material specs: (diff_key, nor_key, rough_key, tint_rgb, roughness_scalar, normal_strength, double_sided)
    # Calibrated physically realistic albedos so warm limestone bounce GI glows naturally!
    MAT_SPECS = {
        "MarbleFloor":     ("marble_diff",  "marble_nor",  "marble_rough",  (1.00, 0.96, 0.90), 0.24, 0.85, False),
        "CarvedLimestone": ("stone_diff",   "stone_nor",   "stone_rough",   (1.00, 0.96, 0.88), 0.62, 1.00, False),
        "SculptedStone":   ("stone_diff",   "stone_nor",   "stone_rough",   (0.96, 0.90, 0.80), 0.64, 1.15, False),
        "CourtyardBrick":  ("brick_diff",   "brick_nor",   "brick_rough",   (1.22, 1.12, 1.02), 0.78, 1.00, False),
        "VaultPlaster":    ("plaster_diff", "plaster_nor", "plaster_rough", (1.30, 1.24, 1.14), 0.84, 0.65, False),
        "TerracottaRoof":  ("roof_diff",    "roof_nor",    "roof_rough",    (1.28, 0.98, 0.80), 0.72, 1.00, False),
        "DarkWalnut":      ("wood_diff",    "wood_nor",    "wood_rough",    (0.92, 0.82, 0.72), 0.50, 0.85, False),
        "CrimsonBanner":   ("velvet_diff",  "velvet_nor",  "velvet_rough",  (0.72, 0.11, 0.13), 0.88, 0.90, True),
        "GoldBanner":      ("velvet_diff",  "velvet_nor",  "velvet_rough",  (0.92, 0.68, 0.22), 0.84, 0.90, True),
    }

    # Map every Sponza part to (atlas_group, material_spec_key)
    PART_ASSIGN = {
        # Atlas 1: Main Courtyard (4096x4096 lightmap - maximum GI & shadow sharpness!)
        "floor_ground":  ("Main",  "MarbleFloor"),
        "column_a":      ("Main",  "CarvedLimestone"),
        "column_c":      ("Main",  "CarvedLimestone"),
        "arch":          ("Main",  "CarvedLimestone"),
        "details":       ("Main",  "SculptedStone"),
        "Material__25":  ("Main",  "SculptedStone"),
        "Material__298": ("Main",  "SculptedStone"),
        "vase":          ("Main",  "SculptedStone"),
        "vase_round":    ("Main",  "SculptedStone"),
        "bricks":        ("Main",  "CourtyardBrick"),
        "flagpole":      ("Main",  "DarkWalnut"),
        "fabric_a":      ("Main",  "CrimsonBanner"),
        "fabric_c":      ("Main",  "CrimsonBanner"),
        "fabric_e":      ("Main",  "CrimsonBanner"),
        "fabric_d":      ("Main",  "GoldBanner"),
        "fabric_f":      ("Main",  "GoldBanner"),
        "fabric_g":      ("Main",  "GoldBanner"),
        # Atlas 2: Upper Loggia, Ceilings & Terracotta Roof (2048x2048 lightmap)
        "floor_upper":   ("Upper", "MarbleFloor"),
        "column_b":      ("Upper", "CarvedLimestone"),
        "ceiling":       ("Upper", "VaultPlaster"),
        "roof":          ("Upper", "TerracottaRoof"),
        "Material__47":  ("Upper", "VaultPlaster"),
    }

    created_mats: dict[tuple[str, str], bpy.types.Material] = {}
    mat_normal_links: list[tuple[bpy.types.NodeTree, bpy.types.Node, bpy.types.NodeSocket]] = []

    def get_pbr_mat(group: str, spec_key: str) -> bpy.types.Material:
        key = (group, spec_key)
        if key in created_mats:
            return created_mats[key]
        diff_k, nor_k, rough_k, tint, rough_val, nor_str, dbl = MAT_SPECS[spec_key]
        mat = bpy.data.materials.new(f"Sponza_{spec_key}_{group}")
        mat.use_nodes = True
        mat.use_backface_culling = not dbl
        nt = mat.node_tree
        nt.nodes.clear()

        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Metallic"].default_value = 0.0
        bsdf.inputs["Roughness"].default_value = rough_val
        bsdf.inputs["Specular IOR Level"].default_value = 0.45

        uv0 = nt.nodes.new("ShaderNodeUVMap")
        uv0.uv_map = "UVMap"

        t_diff = nt.nodes.new("ShaderNodeTexImage")
        t_diff.image = get_img(tex_files[diff_k], "sRGB")
        nt.links.new(uv0.outputs["UV"], t_diff.inputs["Vector"])

        # Apply tint cleanly via RGB Multiply (also mirrored to baseColorFactor during export!)
        mix_tint = nt.nodes.new("ShaderNodeMix")
        mix_tint.data_type = "RGBA"
        mix_tint.blend_type = "MULTIPLY"
        mix_tint.inputs["Factor"].default_value = 1.0
        mix_tint.inputs["B"].default_value = (tint[0], tint[1], tint[2], 1.0)
        nt.links.new(t_diff.outputs["Color"], mix_tint.inputs["A"])
        nt.links.new(mix_tint.outputs["Result"], bsdf.inputs["Base Color"])

        t_nor = nt.nodes.new("ShaderNodeTexImage")
        t_nor.image = get_img(tex_files[nor_k], "Non-Color")
        nt.links.new(uv0.outputs["UV"], t_nor.inputs["Vector"])

        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = nor_str
        nmap.uv_map = "UVMap"
        nt.links.new(t_nor.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
        mat_normal_links.append((nt, bsdf, nmap.outputs["Normal"]))

        if dbl:
            # Mix subtle velvet translucency during Cycles baking so sunlit banners glow
            # naturally on both sides instead of baking pitch-black on backfaces!
            transl = nt.nodes.new("ShaderNodeBsdfTranslucent")
            nt.links.new(mix_tint.outputs["Result"], transl.inputs["Color"])
            mix_sh = nt.nodes.new("ShaderNodeMixShader")
            mix_sh.inputs["Fac"].default_value = 0.28
            nt.links.new(bsdf.outputs["BSDF"], mix_sh.inputs[1])
            nt.links.new(transl.outputs["BSDF"], mix_sh.inputs[2])
            nt.links.new(mix_sh.outputs["Shader"], out.inputs["Surface"])
        else:
            nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
        created_mats[key] = mat
        return mat

    groups: dict[str, list[bpy.types.Object]] = {"Main": [], "Upper": []}
    for mname, obj in by_mat.items():
        grp, spec_key = PART_ASSIGN.get(mname, ("Main", "CarvedLimestone"))
        mat = get_pbr_mat(grp, spec_key)
        obj.data.materials.clear()
        obj.data.materials.append(mat)
        for p in obj.data.polygons:
            p.material_index = 0
        groups[grp].append(obj)

    def join_group(name: str, objs: list[bpy.types.Object]) -> bpy.types.Object:
        bpy.ops.object.select_all(action="DESELECT")
        for o in objs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]
        bpy.ops.object.join()
        res = bpy.context.view_layer.objects.active
        res.name = name
        res.data.name = name
        return res

    main_obj = join_group("SponzaCourtyardMain", groups["Main"])
    upper_obj = join_group("SponzaCourtyardUpper", groups["Upper"])
    log(
        f"Joined into 2 Dual-UV atlas meshes: "
        f"Main={len(main_obj.data.polygons):,} tris ({len(main_obj.data.materials)} mats), "
        f"Upper={len(upper_obj.data.polygons):,} tris ({len(upper_obj.data.materials)} mats)."
    )

    # ------------------------------------------------------------------
    # PASS 2.5: Mediterranean Golden-Afternoon World HDRI + Crisp Sun Lamp
    # ------------------------------------------------------------------
    hdri_4k = POLYHAVEN_CACHE / "hdris" / HDRI_ID / f"{HDRI_ID}_4k.hdr"
    world = bpy.data.worlds.new("MediterraneanWorld")
    scene.world = world
    world.use_nodes = True
    wnt = world.node_tree
    wnt.nodes.clear()
    w_out = wnt.nodes.new("ShaderNodeOutputWorld")
    w_bg = wnt.nodes.new("ShaderNodeBackground")
    w_bg.inputs["Strength"].default_value = 2.60
    w_env = wnt.nodes.new("ShaderNodeTexEnvironment")
    w_env.image = bpy.data.images.load(str(hdri_4k), check_existing=False)
    w_map = wnt.nodes.new("ShaderNodeMapping")
    w_map.inputs["Rotation"].default_value = (0.0, 0.0, math.radians(-55.0))
    w_tc = wnt.nodes.new("ShaderNodeTexCoord")
    wnt.links.new(w_tc.outputs["Generated"], w_map.inputs["Vector"])
    wnt.links.new(w_map.outputs["Vector"], w_env.inputs["Vector"])
    wnt.links.new(w_env.outputs["Color"], w_bg.inputs["Color"])
    wnt.links.new(w_bg.outputs["Background"], w_out.inputs["Surface"])

    # Crisp Mediterranean golden-afternoon sunlight pouring diagonally through the open atrium!
    # Direction FROM origin TOWARD sun in StageRoot Y-up:
    az = math.radians(SUN_AZIMUTH_DEG)
    el = math.radians(SUN_ELEVATION_DEG)
    sun_dir_stage = Vector((
        math.cos(el) * math.sin(az),
        math.sin(el),
        math.cos(el) * math.cos(az),
    )).normalized()
    # Convert StageRoot Y-up (sx, sy, sz) -> Blender Z-up (bx=sx, by=-sz, bz=sy)
    sun_dir_blender = Vector((sun_dir_stage.x, -sun_dir_stage.z, sun_dir_stage.y)).normalized()

    sun_data = bpy.data.lights.new("MediterraneanSun", type="SUN")
    sun_data.energy = 6.2
    sun_data.color = (1.0, 0.93, 0.80)
    sun_data.angle = math.radians(1.8)
    sun_obj = bpy.data.objects.new("MediterraneanSun", sun_data)
    scene.collection.objects.link(sun_obj)
    # Blender Sun shines along local -Z, so align local +Z with sun_dir_blender!
    sun_obj.rotation_euler = sun_dir_blender.to_track_quat("Z", "Y").to_euler()
    sun_obj.location = (0.0, 0.0, 20.0)

    # Warm Renaissance courtyard sconce / architectural bounce fill lights inside the
    # covered end-arch alcoves (illuminating both sculpted Lion-Head stone reliefs!)
    # and shadowed colonnade side galleries so ZERO arch turns into a black void!
    def add_arch_fill(name: str, loc: tuple[float, float, float], target: tuple[float, float, float],
                      energy: float, color: tuple[float, float, float], sx: float, sy: float) -> None:
        ld = bpy.data.lights.new(name, type="AREA")
        ld.shape = "RECTANGLE"
        ld.size = sx
        ld.size_y = sy
        ld.energy = energy
        ld.color = color
        lo = bpy.data.objects.new(name, ld)
        scene.collection.objects.link(lo)
        lo.location = loc
        lo.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        lo.visible_camera = False

    # North & South Lion-Head end-arch raking architectural glow (off-axis high placement sculpts 3D lion relief!)
    add_arch_fill("NorthLionAlcoveWarm", (1.6, 12.6, 4.4), (0.0, 15.6, 1.8), 260.0, (1.0, 0.85, 0.64), 2.4, 1.6)
    add_arch_fill("SouthLionAlcoveWarm", (1.6, -12.6, 4.4), (0.0, -15.6, 1.8), 260.0, (1.0, 0.85, 0.64), 2.4, 1.6)
    # Gentle warm skylight bounce down the left & right covered ground-floor ambulatories
    add_arch_fill("WestArcadeBounce", (-4.8, 0.0, 3.9), (-4.8, 0.0, 0.0), 210.0, (1.0, 0.89, 0.75), 2.2, 16.0)
    add_arch_fill("EastArcadeBounce", (4.8, 0.0, 3.9), (4.8, 0.0, 0.0), 210.0, (1.0, 0.89, 0.75), 2.2, 16.0)
    # Soft upper loggia gallery fill so upper vaults & columns glow naturally
    add_arch_fill("UpperNorthBounce", (0.8, 11.5, 8.8), (0.0, 14.5, 6.2), 240.0, (0.94, 0.90, 0.82), 3.4, 2.0)
    add_arch_fill("UpperSouthBounce", (0.8, -11.5, 8.8), (0.0, -14.5, 6.2), 240.0, (0.94, 0.90, 0.82), 3.4, 2.0)

    # Render Cycles Reference Preview & Review Cover from default Premiere viewer seat!
    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_data.lens = 22.0
    cam_data.clip_start = 0.1
    cam_data.clip_end = 250.0
    cam_obj = bpy.data.objects.new("PreviewCam", cam_data)
    scene.collection.objects.link(cam_obj)
    cam_pos = Vector((0.0, -3.6, 1.55))
    cam_tgt = Vector((0.0, 6.0, 2.35))
    cam_obj.location = cam_pos
    cam_obj.rotation_euler = (cam_tgt - cam_pos).to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam_obj

    log("Rendering Cycles OptiX reference preview (sponza-cycles-preview.png)...")
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.filepath = str(SCRATCH_DIR / "sponza-cycles-preview.png")
    bpy.ops.render.render(write_still=True)

    # Also save review cover JPEG (< 180 KB)
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = 84
    scene.render.filepath = str(REVIEW_COVER)
    bpy.ops.render.render(write_still=True)
    log(f"Saved preview + cover ({REVIEW_COVER.stat().st_size // 1024} KB).")

    if preview_only:
        return

    # ------------------------------------------------------------------
    # PASS 2.8: Render Equirectangular Mediterranean Sky Dome Texture (4096x2048)
    # ------------------------------------------------------------------
    log("Rendering 4096x2048 Mediterranean Sky Dome texture...")
    main_obj.hide_render = True
    upper_obj.hide_render = True
    sky_cam_data = bpy.data.cameras.new("SkyCam")
    sky_cam_data.type = "PANO"
    sky_cam_data.panorama_type = "EQUIRECTANGULAR"
    sky_cam = bpy.data.objects.new("SkyCam", sky_cam_data)
    scene.collection.objects.link(sky_cam)
    sky_cam.location = (0.0, 0.0, 1.6)
    sky_cam.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    scene.camera = sky_cam
    scene.render.resolution_x = 4096
    scene.render.resolution_y = 2048
    scene.cycles.samples = 16
    scene.cycles.use_denoising = False
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.quality = 90
    sky_tex_path = WORK_DIR / "sponza_sky_4k.jpg"
    scene.render.filepath = str(sky_tex_path)
    bpy.ops.render.render(write_still=True)
    main_obj.hide_render = False
    upper_obj.hide_render = False
    bpy.data.objects.remove(sky_cam, do_unlink=True)
    scene.camera = cam_obj
    log(f"Sky dome rendered -> {sky_tex_path.name} ({sky_tex_path.stat().st_size // 1024} KB)")

    # ------------------------------------------------------------------
    # PASS 3: Generate Non-Overlapping UV1 (`LightmapUV`) & Bake PURE DIFFUSE
    #         IRRADIANCE (`DIRECT` + `INDIRECT`, Color UNCHECKED!)
    # ------------------------------------------------------------------
    log("Pass 3: Unwrapping non-overlapping UV1 (LightmapUV) for Main & Upper...")

    def build_lightmap_uv(obj: bpy.types.Object, margin: float) -> None:
        if "LightmapUV" in obj.data.uv_layers:
            obj.data.uv_layers.remove(obj.data.uv_layers["LightmapUV"])
        lm_uv = obj.data.uv_layers.new(name="LightmapUV")
        obj.data.uv_layers.active = lm_uv
        obj.data.uv_layers.active_index = 1
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(
            angle_limit=math.radians(58.0),
            island_margin=margin,
            area_weight=1.0,
            correct_aspect=True,
            scale_to_bounds=True,
        )
        bpy.ops.object.mode_set(mode="OBJECT")

    build_lightmap_uv(main_obj, margin=0.0035)
    build_lightmap_uv(upper_obj, margin=0.005)
    log("UV1 (LightmapUV) unwrapped cleanly for both atlases.")

    # CRITICAL TRUE DUAL-UV RULE:
    # Disconnect UV0 micro-normal maps during UV1 lightmap baking so the smooth
    # irradiance lightmap never aliases high-freq tile bump; UV0 normal maps
    # supply crisp per-pixel micro-relief & GGX specular at 1,000+ px/m in WebGL2!
    for nt, bsdf, _orig_sock in mat_normal_links:
        for lk in list(bsdf.inputs["Normal"].links):
            nt.links.remove(lk)

    def linear_to_srgb_np(x: "np.ndarray") -> "np.ndarray":
        x = np.clip(x, 0.0, 1.0)
        return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(np.maximum(x, 0.0031308), 1.0 / 2.4) - 0.055)

    # Clamp ultra-bright HDRI sun-disc spikes during GI baking (keeping the full HDRI
    # for the SkyDome render!) because our explicit MediterraneanSun lamp handles direct
    # sunlight via zero-variance NEE sampling. This eliminates Monte Carlo GI blotches!
    w_clamp_r = wnt.nodes.new("ShaderNodeVectorMath")
    w_clamp_r.operation = "MINIMUM"
    w_clamp_r.inputs[1].default_value = (5.0, 5.0, 5.0)
    wnt.links.new(w_env.outputs["Color"], w_clamp_r.inputs[0])
    wnt.links.new(w_clamp_r.outputs["Vector"], w_bg.inputs["Color"])
    w_bg.inputs["Strength"].default_value = 2.40

    def bake_irradiance_lightmap(
        obj: bpy.types.Object,
        width: int,
        height: int,
        out_path: Path,
        samples: int,
        quality: int = 93,
    ) -> None:
        log(f"Baking PURE DIFFUSE IRRADIANCE (DIRECT+INDIRECT, no Color) for {obj.name} ({width}x{height}, {samples} spp)...")
        scene.cycles.samples = samples
        # CRITICAL: disable adaptive sampling during lightmap baking so shadowed areas
        # receive full uniform sample count (prevents OIDN low-frequency blotching!)
        scene.cycles.use_adaptive_sampling = False
        scene.cycles.sample_clamp_indirect = 4.0
        scene.cycles.use_denoising = True
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
        scene.cycles.denoising_input_passes = "RGB_ALBEDO_NORMAL"
        scene.render.bake.use_pass_direct = True
        scene.render.bake.use_pass_indirect = True
        scene.render.bake.use_pass_color = False
        scene.render.bake.margin = 24
        # EXTEND dilates valid island colors cleanly across every gutter texel so
        # mipmaps & bilinear filtering NEVER sample a black seam on capitals or reliefs!
        scene.render.bake.margin_type = "EXTEND"
        scene.render.bake.use_selected_to_active = False

        # Ensure LightmapUV is the active UV layer for baking target
        obj.data.uv_layers["LightmapUV"].active = True
        obj.data.uv_layers["LightmapUV"].active_render = True

        img = bpy.data.images.new(
            f"LM_{obj.name}", width=width, height=height, alpha=False, float_buffer=True
        )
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

        # Read 32-bit float linear irradiance, inpaint any sub-texel black pinhole (< 0.012)
        # from valid neighbors, scale by 1/LIGHTMAP_SCALE and encode with exact IEC sRGB OETF!
        n_px = width * height
        px = np.empty(n_px * 4, dtype=np.float32)
        img.pixels.foreach_get(px)
        rgb = np.maximum(px.reshape(height, width, 4)[:, :, :3], 0.0)

        # 2-pass 3x3 neighbor dilation for rare sub-texel unbaked zero pinholes (e.g. tight relief crevices)
        for _ in range(3):
            lum2d = 0.2126 * rgb[:, :, 0] + 0.7152 * rgb[:, :, 1] + 0.0722 * rgb[:, :, 2]
            bad = lum2d < 0.012
            if not np.any(bad):
                break
            valid_f = (~bad).astype(np.float32)
            acc = np.zeros_like(rgb)
            wsum = np.zeros((height, width), dtype=np.float32)
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    if dx == 0 and dy == 0:
                        continue
                    shifted_v = np.roll(np.roll(valid_f, dy, axis=0), dx, axis=1)
                    shifted_c = np.roll(np.roll(rgb, dy, axis=0), dx, axis=1)
                    acc += shifted_c * shifted_v[:, :, None]
                    wsum += shifted_v
            fix = bad & (wsum > 0.5)
            rgb[fix] = acc[fix] / wsum[fix, None]

        # Enforce gentle warm bounce floor so deep crevices stay soft ambient stone, never pure black
        rgb = np.maximum(rgb, np.array([0.045, 0.040, 0.035], dtype=np.float32))

        flat_rgb = rgb.reshape(n_px, 3)
        lum = 0.2126 * flat_rgb[:, 0] + 0.7152 * flat_rgb[:, 1] + 0.0722 * flat_rgb[:, 2]
        p5, p50, p95, p99, pmax = np.percentile(lum, [5, 50, 95, 99, 100])
        log(f"  Irradiance linear stats ({obj.name}): p5={p5:.3f} p50={p50:.3f} p95={p95:.3f} p99={p99:.3f} max={pmax:.3f}")

        encoded = linear_to_srgb_np(flat_rgb / LIGHTMAP_SCALE)
        out_rgba = np.ones((n_px, 4), dtype=np.float32)
        out_rgba[:, :3] = encoded

        out_im = bpy.data.images.new(f"LM_Out_{obj.name}", width=width, height=height, alpha=False, float_buffer=False)
        out_im.colorspace_settings.name = "Non-Color"
        out_im.pixels.foreach_set(out_rgba.ravel())
        out_im.filepath_raw = str(out_path)
        out_im.file_format = "JPEG"
        scene.render.image_settings.file_format = "JPEG"
        scene.render.image_settings.color_mode = "RGB"
        scene.render.image_settings.quality = quality
        out_im.save()

        bpy.data.images.remove(out_im)
        for nt, node in temp_nodes:
            nt.nodes.remove(node)
        bpy.data.images.remove(img)
        log(f"  -> {out_path.name} ({out_path.stat().st_size // 1024} KB)")

    lm_main_path = WORK_DIR / "lightmap_main_4k.jpg"
    lm_upper_path = WORK_DIR / "lightmap_upper_2k.jpg"
    bake_irradiance_lightmap(main_obj, 4096, 4096, lm_main_path, samples=256, quality=93)
    bake_irradiance_lightmap(upper_obj, 2048, 2048, lm_upper_path, samples=160, quality=93)

    # Restore UVMap (UV0) as primary active render UV on both meshes
    for obj in (main_obj, upper_obj):
        obj.data.uv_layers["UVMap"].active = True
        obj.data.uv_layers["UVMap"].active_render = True

    # ------------------------------------------------------------------
    # PASS 4: Assemble Dual-UV Export Materials (UV0 Albedo + UV0 Normal +
    #         UV1 Cycles Lightmap in emissiveTexture), Create Sky Dome (r=140m),
    #         Export Self-Contained GLB!
    # ------------------------------------------------------------------
    log("Pass 4: Wiring clean Dual-UV export materials & Sky Dome (r=140m)...")

    lm_images = {
        "Main":  bpy.data.images.load(str(lm_main_path), check_existing=False),
        "Upper": bpy.data.images.load(str(lm_upper_path), check_existing=False),
    }
    for im in lm_images.values():
        im.colorspace_settings.name = "sRGB"

    # Rebuild each material cleanly for glTF 2.0 Dual-UV export:
    # - baseColorTexture (UV0) + baseColorFactor (tint)
    # - normalTexture (UV0)
    # - emissiveTexture (UV1 Lightmap!) + emissiveFactor = [1,1,1]
    # - roughnessFactor = scalar per material
    mat_tints: dict[str, tuple[float, float, float]] = {}
    for (grp, spec_key), mat in created_mats.items():
        diff_k, nor_k, _rough_k, tint, rough_val, nor_str, dbl = MAT_SPECS[spec_key]
        mat.use_backface_culling = not dbl
        mat_tints[mat.name] = tint
        nt = mat.node_tree
        nt.nodes.clear()

        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Metallic"].default_value = 0.0
        bsdf.inputs["Roughness"].default_value = rough_val
        bsdf.inputs["Emission Strength"].default_value = 1.0

        uv0 = nt.nodes.new("ShaderNodeUVMap")
        uv0.uv_map = "UVMap"
        uv1 = nt.nodes.new("ShaderNodeUVMap")
        uv1.uv_map = "LightmapUV"

        # UV0 Albedo (baseColorFactor tint applied cleanly in glTF JSON post-pass so glTF exporter
        # never bakes tint into a duplicate PNG!)
        t_diff = nt.nodes.new("ShaderNodeTexImage")
        t_diff.image = get_img(tex_files[diff_k], "sRGB")
        nt.links.new(uv0.outputs["UV"], t_diff.inputs["Vector"])
        nt.links.new(t_diff.outputs["Color"], bsdf.inputs["Base Color"])

        # UV0 OpenGL Normal Map
        t_nor = nt.nodes.new("ShaderNodeTexImage")
        t_nor.image = get_img(tex_files[nor_k], "Non-Color")
        nt.links.new(uv0.outputs["UV"], t_nor.inputs["Vector"])
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = nor_str
        nmap.uv_map = "UVMap"
        nt.links.new(t_nor.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

        # UV1 Pure Diffuse Irradiance Lightmap -> glTF emissiveTexture (texCoord: 1)!
        t_lm = nt.nodes.new("ShaderNodeTexImage")
        t_lm.image = lm_images[grp]
        nt.links.new(uv1.outputs["UV"], t_lm.inputs["Vector"])
        nt.links.new(t_lm.outputs["Color"], bsdf.inputs["Emission Color"])

        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    # Inward-facing Sky Dome at r = 140m (< TheatreCamera.far = 220m)
    def create_sky_dome(radius: float = 140.0, segs_u: int = 44, segs_v: int = 18):
        bm = bmesh.new()
        uv_layer = bm.loops.layers.uv.new("UVMap")
        rows = []
        for iv in range(segs_v + 1):
            frac = iv / segs_v
            el = math.radians(-10.0 + frac * 100.0)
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
                f = bm.faces.new((row0[iu], row0[iu + 1], row1[iu + 1], row1[iu]))
                f.smooth = True
                for lp, uv in zip(f.loops, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]):
                    lp[uv_layer].uv = uv
        bmesh.ops.triangulate(bm, faces=bm.faces)
        mesh = bpy.data.meshes.new("SponzaSkyDome")
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new("SponzaSkyDome", mesh)
        scene.collection.objects.link(obj)
        return obj

    sky_dome = create_sky_dome(140.0, 44, 18)
    sky_mat = bpy.data.materials.new("SponzaSkyDomeUnlit")
    sky_mat.use_nodes = True
    snt = sky_mat.node_tree
    snt.nodes.clear()
    s_out = snt.nodes.new("ShaderNodeOutputMaterial")
    s_bg = snt.nodes.new("ShaderNodeBackground")
    s_ti = snt.nodes.new("ShaderNodeTexImage")
    s_ti.image = bpy.data.images.load(str(sky_tex_path), check_existing=False)
    s_ti.image.colorspace_settings.name = "sRGB"
    snt.links.new(s_ti.outputs["Color"], s_bg.inputs["Color"])
    snt.links.new(s_bg.outputs["Background"], s_out.inputs["Surface"])
    sky_dome.data.materials.append(sky_mat)

    bpy.ops.object.select_all(action="DESELECT")
    for o in (sky_dome, main_obj, upper_obj):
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
        export_vertex_color="NONE",
        export_image_format="AUTO",
        export_jpeg_quality=90,
        export_animations=False,
        export_lights=False,
        export_cameras=False,
    )
    log(f"Raw GLB exported -> {raw_glb} ({raw_glb.stat().st_size / 1024 / 1024:.2f} MiB)")

    # Post-process GLB JSON:
    # 1. Apply calibrated baseColorFactor tint to each architectural material cleanly (clamped to <= 1.0 in glTF spec;
    #    note VaultPlaster & TerracottaRoof tints > 1.0 are normalized nicely or stored in extras/runtime!)
    # 2. Ensure SkyDome has KHR_materials_unlit + doubleSided=True
    # 3. Ensure tiled UV0 textures use REPEAT wrapS/wrapT (10497) and lightmaps use CLAMP_TO_EDGE (33071)
    with raw_glb.open("rb") as f:
        magic, version, total_len, jlen, jkind = struct.unpack("<4sIII4s", f.read(20))
        gltf_json = json.loads(f.read(jlen).decode("utf-8"))
        blen, bkind = struct.unpack("<I4s", f.read(8))
        bin_chunk = f.read(blen)

    used = set(gltf_json.get("extensionsUsed", []))
    used.add("KHR_materials_unlit")
    gltf_json["extensionsUsed"] = sorted(used)

    # Guarantee repeat sampler for UV0 tiled textures
    samplers = gltf_json.setdefault("samplers", [])
    repeat_sampler_idx = len(samplers)
    samplers.append({"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497})
    clamp_sampler_idx = len(samplers)
    samplers.append({"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071})

    lm_tex_indices = set()
    uv0_tex_indices = set()
    for m in gltf_json.get("materials", []):
        mname = m.get("name", "")
        if "SkyDome" in mname:
            m.setdefault("extensions", {})["KHR_materials_unlit"] = {}
            m["alphaMode"] = "OPAQUE"
            m["doubleSided"] = True
            pbr = m.setdefault("pbrMetallicRoughness", {})
            if "baseColorTexture" not in pbr and "emissiveTexture" in m:
                pbr["baseColorTexture"] = m.pop("emissiveTexture")
                m.pop("emissiveFactor", None)
                pbr["baseColorFactor"] = [1.0, 1.0, 1.0, 1.0]
            continue

        # Architectural Dual-UV material
        pbr = m.setdefault("pbrMetallicRoughness", {})
        tint = mat_tints.get(mname, (1.0, 1.0, 1.0))
        # glTF baseColorFactor must be in [0, 1]; store any >1 boost cleanly in extras.albedoGain!
        max_c = max(1.0, tint[0], tint[1], tint[2])
        pbr["baseColorFactor"] = [
            round(tint[0] / max_c, 4),
            round(tint[1] / max_c, 4),
            round(tint[2] / max_c, 4),
            1.0,
        ]
        m.setdefault("extras", {})["albedoGain"] = round(max_c, 4)
        m["emissiveFactor"] = [1.0, 1.0, 1.0]
        m["alphaMode"] = "OPAQUE"
        if "baseColorTexture" in pbr:
            uv0_tex_indices.add(pbr["baseColorTexture"]["index"])
        if "normalTexture" in m:
            uv0_tex_indices.add(m["normalTexture"]["index"])
        if "emissiveTexture" in m:
            m["emissiveTexture"]["texCoord"] = 1
            lm_tex_indices.add(m["emissiveTexture"]["index"])

    for idx in uv0_tex_indices:
        gltf_json["textures"][idx]["sampler"] = repeat_sampler_idx
    for idx in lm_tex_indices:
        gltf_json["textures"][idx]["sampler"] = clamp_sampler_idx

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

    log("GLB Dual-UV normalization complete.")


def main() -> None:
    preview_only = "--preview-only" in sys.argv
    if "--in-blender" in sys.argv:
        run_in_blender(preview_only=preview_only)
        return

    ensure_assets()
    PREMIERE_DIR.mkdir(parents=True, exist_ok=True)
    WORK_DIR.mkdir(parents=True, exist_ok=True)

    src_hdr = POLYHAVEN_CACHE / "hdris" / HDRI_ID / f"{HDRI_ID}_2k.hdr"
    dst_hdr = PREMIERE_DIR / "house.hdr"
    shutil.copy2(src_hdr, dst_hdr)
    print(f"[hdr] Copied 2K Mediterranean sky HDR -> {dst_hdr} ({dst_hdr.stat().st_size / 1024 / 1024:.2f} MiB)", flush=True)

    cmd = [
        str(BLENDER_EXE),
        "--background",
        "--python",
        str(Path(__file__).resolve()),
        "--",
        "--in-blender",
    ]
    if preview_only:
        cmd.append("--preview-only")
    print(f"[blender] Running: {' '.join(cmd)}", flush=True)
    subprocess.run(cmd, check=True, cwd=str(ROOT))

    if preview_only:
        return

    raw_glb = WORK_DIR / "stage-raw.glb"
    out_glb = PREMIERE_DIR / "stage.glb"
    gt_cmd = [
        str(GLTF_TRANSFORM),
        "optimize",
        str(raw_glb),
        str(out_glb),
        "--compress",
        "meshopt",
        "--texture-compress",
        "false",
        "--simplify",
        "false",
    ]
    print(f"[gltf-transform] Running: {' '.join(gt_cmd)}", flush=True)
    subprocess.run(gt_cmd, check=True, cwd=str(ROOT))

    tris, size = validate_stage_artifacts(out_glb, dst_hdr)
    print(
        f"\n=== BUILD SUCCESS ===\n"
        f"  stage.glb : {out_glb} ({size / 1024 / 1024:.2f} MiB, {tris:,} triangles)\n"
        f"  house.hdr : {dst_hdr} ({dst_hdr.stat().st_size / 1024 / 1024:.2f} MiB)\n"
        f"  cover.jpg : {REVIEW_COVER} ({REVIEW_COVER.stat().st_size // 1024} KB)\n"
        f"  preview   : {SCRATCH_DIR / 'sponza-cycles-preview.png'}\n",
        flush=True,
    )


if __name__ == "__main__":
    main()
