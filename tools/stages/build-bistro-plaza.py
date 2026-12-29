#!/usr/bin/env python3
"""
Build the AAA studio-authored Cycles-baked 3D stage `bistro-plaza`
("巴黎街景·AAA实景") from the Amazon Lumberyard Bistro Exterior (CC-BY 4.0)
using Blender 4.5.10 LTS + RTX OptiX GPU raytracing and Meshopt GLB packing.

Usage:
    python tools/stages/build-bistro-plaza.py [--preview-only]
"""
from __future__ import annotations

import concurrent.futures
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import time
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BISTRO_CACHE = ROOT / "tmp" / "bistro-cache"
BISTRO_ROOT = BISTRO_CACHE / "bistro"
POLYHAVEN_CACHE = ROOT / "tmp" / "polyhaven-cache"
WORK_DIR = ROOT / "tmp" / "bistro-plaza-work"
STAGE_DIR = ROOT / "ar" / "content" / "stages" / "bistro-plaza"
PREMIERE_DIR = STAGE_DIR / "premiere"
REVIEW_COVER = ROOT / "ar" / "xr" / "review" / "bistro-plaza.jpg"

SCRATCH_DIR = Path(
    os.environ.get(
        "BISTRO_SCRATCH_DIR",
        r"C:\Users\123\AppData\Roaming\orca\agy-sessions\9176f0e54e939af1774432c933fb99e6"
        r"\brain\4a09bcac-00ac-4c25-bbb1-786967f70324\scratch",
    )
)

BLENDER_EXE = Path(os.environ.get("BLENDER_EXE", r"D:\Tools\blender-4.5.10-windows-x64\blender.exe"))
GLTF_TRANSFORM = Path(
    os.environ.get("GLTF_TRANSFORM", r"D:\Tools\gltf-tools\node_modules\.bin\gltf-transform.cmd")
)

HDRI_ID = "qwantani_late_afternoon_puresky"
UA = {"User-Agent": "LuminaStageBuilder/1.0"}

# Framing in Bistro OBJ meters (Y-up in OBJ -> Blender Z-up via (x, -z, y)):
# Dancer stands in the wide open cobblestone intersection in front of "Le Petit Coin"
# looking diagonally toward the iconic Bistro corner, wrought-iron balcony, burgundy awnings,
# glowing streetlamps, overhead string lights, and monumental stone archway receding on the right!
DANCER_OBJ_XZ = (-9.1, -3.0)
AIM_OBJ_XZ = (-0.6, -0.3)

# ---------------------------------------------------------------------------
# Phase 0: Reproducible Asset Fetcher (host Python)
# ---------------------------------------------------------------------------
def _fetch_json(url: str) -> dict:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def ensure_assets() -> None:
    BISTRO_CACHE.mkdir(parents=True, exist_ok=True)
    BISTRO_ROOT.mkdir(parents=True, exist_ok=True)

    archives = [
        ("Exterior.zip", "Exterior.zip", "Exterior", 50_000_000),
        ("BuildingTextures", "BuildingTextures.zip", "BuildingTextures", 100_000_000),
        ("OtherTextures", "OtherTextures.zip", "OtherTextures", 100_000_000),
        ("PropTextures", "PropTextures.zip", "PropTextures", 100_000_000),
    ]

    def fetch_one(remote_name: str, local_zip: str, folder: str, min_bytes: int) -> None:
        zp = BISTRO_CACHE / local_zip
        url = f"https://casual-effects.com/g3d/data10/research/model/bistro/{remote_name}"
        if not zp.exists() or zp.stat().st_size < min_bytes:
            print(f"[fetch] Downloading {remote_name} -> {zp}...", flush=True)
            subprocess.run(["curl.exe", "-L", "-sS", "--fail", "-o", str(zp), url], check=True)
        target = BISTRO_ROOT / folder
        if not target.exists() or not any(target.iterdir()):
            print(f"[fetch] Extracting {local_zip} -> {target}...", flush=True)
            with zipfile.ZipFile(zp) as zf:
                names = zf.namelist()
                has_prefix = all(n.startswith(folder + "/") or n == folder for n in names[:20])
                dest = BISTRO_ROOT if has_prefix else target
                dest.mkdir(parents=True, exist_ok=True)
                zf.extractall(dest)

    with concurrent.futures.ThreadPoolExecutor(4) as ex:
        futs = [ex.submit(fetch_one, *a) for a in archives]
        for f in futs:
            f.result()

    # Poly Haven golden-hour sky HDRIs (2K for house.hdr, 4K for Cycles world + sky dome)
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

    for mat in data.get("materials", []):
        assert "KHR_materials_unlit" in mat.get("extensions", {}), f"Material not unlit: {mat.get('name')}"
    assert 75_000 <= tris <= 130_000, f"Triangle count {tris:,} outside 75,000-130,000 target"
    assert 4 * 1024 * 1024 <= size <= 16_500_000, f"GLB size {size / 1024 / 1024:.2f} MiB outside target"

    hdr_head = hdr_path.read_bytes()[:512]
    assert hdr_head.startswith(b"#?RADIANCE") and b"-Y 1024 +X 2048" in hdr_head, "Invalid 2K HDR"
    return tris, size


# ---------------------------------------------------------------------------
# Phase 1..4: Blender 4.5.10 Cycles OptiX Pipeline
# ---------------------------------------------------------------------------
def parse_mtl_textures(mtl_path: Path) -> dict[str, dict]:
    text = mtl_path.read_text(encoding="utf-8", errors="ignore")
    blocks = re.split(r"(?m)^newmtl\s+", text)[1:]
    ext_dir = mtl_path.parent
    result: dict[str, dict] = {}
    for blk in blocks:
        lines = blk.splitlines()
        name = lines[0].strip()
        info: dict = {"kd": (0.75, 0.75, 0.75), "ke": (0.0, 0.0, 0.0)}
        for line in lines[1:]:
            s = line.strip()
            if not s or s.startswith("#"):
                continue
            if s.startswith("Kd "):
                p = s.split()
                if len(p) >= 4:
                    info["kd"] = (float(p[1]), float(p[2]), float(p[3]))
            elif s.startswith("Ke "):
                p = s.split()
                if len(p) >= 4:
                    info["ke"] = (float(p[1]), float(p[2]), float(p[3]))
            else:
                m = re.match(r"^(map_Kd|map_Ks|map_bump|bump|map_d)\s+(.+)$", s, re.I)
                if m:
                    key = m.group(1).lower()
                    rel = m.group(2).strip().replace("\\", "/")
                    p = (ext_dir / rel).resolve()
                    if p.exists():
                        info[key] = p
        result[name] = info
    return result


def run_in_blender(preview_only: bool = False) -> None:
    import bpy
    import bmesh
    import numpy as np
    from mathutils import Matrix, Vector

    WORK_DIR.mkdir(parents=True, exist_ok=True)
    PREMIERE_DIR.mkdir(parents=True, exist_ok=True)
    SCRATCH_DIR.mkdir(parents=True, exist_ok=True)
    REVIEW_COVER.parent.mkdir(parents=True, exist_ok=True)

    t0 = time.time()

    def log(msg: str) -> None:
        print(f"[bistro-plaza +{time.time() - t0:6.1f}s] {msg}", flush=True)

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
        scene.cycles.transparent_max_bounces = 12
        scene.cycles.sample_clamp_indirect = 10.0
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
        scene.view_settings.exposure = 0.25
        scene.view_settings.gamma = 1.0

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    setup_cycles(scene, samples=64 if preview_only else 96, max_bounces=6)

    # ------------------------------------------------------------------
    # PASS 1: Import Amazon Lumberyard Bistro Exterior & Transform to StageRoot
    # ------------------------------------------------------------------
    obj_path = BISTRO_ROOT / "Exterior" / "exterior.obj"
    mtl_path = BISTRO_ROOT / "Exterior" / "exterior.mtl"
    mtl_info = parse_mtl_textures(mtl_path)

    log("Importing Amazon Lumberyard Bistro Exterior (cm -> meters, split by groups)...")
    bpy.ops.wm.obj_import(
        filepath=str(obj_path),
        global_scale=0.01,
        forward_axis="NEGATIVE_Z",
        up_axis="Y",
        use_split_objects=True,
        use_split_groups=True,
    )
    all_objs = [o for o in bpy.data.objects if o.type == "MESH"]
    log(f"Imported {len(all_objs)} meshes, {len(bpy.data.materials)} materials.")

    # Transform entire Bistro so:
    # - DANCER_OBJ_XZ lands at (0, 0, 0) in Blender Z-up
    # - Aim vector (DANCER -> AIM) aligns with Blender +Y (which exports as glTF -Z!)
    d_bl = Vector((DANCER_OBJ_XZ[0], -DANCER_OBJ_XZ[1], 0.21))
    a_bl = Vector((AIM_OBJ_XZ[0], -AIM_OBJ_XZ[1], 0.21))
    fwd = Vector((a_bl.x - d_bl.x, a_bl.y - d_bl.y, 0.0)).normalized()
    # We want R_z(yaw) * fwd = (0, 1, 0)
    cur_ang = math.atan2(fwd.y, fwd.x)
    yaw = math.pi * 0.5 - cur_ang
    rot_m = Matrix.Rotation(yaw, 4, "Z")
    trans_m = rot_m @ Matrix.Translation(-d_bl)

    for o in all_objs:
        o.matrix_world = trans_m @ o.matrix_world

    # Raycast exact cobblestone ground Z right at (0, 0) so floor is DEAD-LEVEL at z = 0.000!
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    hit, loc, norm, idx, hit_obj, mat = scene.ray_cast(
        depsgraph, Vector((0.0, 0.0, 3.0)), Vector((0.0, 0.0, -1.0))
    )
    if hit and abs(loc.z) < 0.5:
        dz = -loc.z
        log(f"Ground raycast at (0,0): hit {hit_obj.name} at z={loc.z:.4f}m -> leveling by dz={dz:+.4f}m")
        z_shift = Matrix.Translation((0.0, 0.0, dz))
        for o in all_objs:
            o.matrix_world = z_shift @ o.matrix_world
    else:
        log(f"Ground raycast fallback (hit={hit}, loc={loc})")

    bpy.context.view_layer.update()

    # Record streetlamp bulb world positions BEFORE decimation/culling so we can place real Cycles lights!
    lamp_positions: list[Vector] = []
    for o in all_objs:
        if "streetlight" not in o.name.lower():
            continue
        has_bulb = any(
            m and ("streetlight_support_bulb" in m.name.lower() or "streetlight_glass" in m.name.lower())
            for m in o.data.materials
        )
        if not has_bulb:
            continue
        bb = [o.matrix_world @ Vector(c) for c in o.bound_box]
        cx = sum(v.x for v in bb) / 8.0
        cy = sum(v.y for v in bb) / 8.0
        maxz = max(v.z for v in bb)
        dist = math.hypot(cx, cy)
        if dist <= 28.0 and maxz > 2.5:
            # Avoid duplicates within 0.6m
            p = Vector((cx, cy, maxz - 0.55))
            if all((p - q).length > 0.8 for q in lamp_positions):
                lamp_positions.append(p)
    log(f"Located {len(lamp_positions)} streetlamps within 28m for practical Cycles amber lights.")

    # ------------------------------------------------------------------
    # PASS 2: Spatial Culling, Plaza Clearance & Smart Category-Aware Optimization
    # ------------------------------------------------------------------
    def get_bbox_world(obj):
        bb = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
        xs = [v.x for v in bb]
        ys = [v.y for v in bb]
        zs = [v.z for v in bb]
        return min(xs), max(xs), min(ys), max(ys), min(zs), max(zs)

    def dist_to_pt_xy(bbox, px: float, py: float) -> float:
        minx, maxx, miny, maxy, _, _ = bbox
        dx = max(minx - px, 0.0, px - maxx)
        dy = max(miny - py, 0.0, py - maxy)
        return math.hypot(dx, dy)

    def mat_names_of(obj) -> list[str]:
        return [m.name.lower() for m in obj.data.materials if m]

    # Step 2A: Cull out-of-sight geometry, rooftop antennas, micro-clutter, and dancer/viewer obstructions
    # Explicitly keep the exact far archway-vista landmarks (sunlit distant Haussmann facade + autumn tree + streetlamps)!
    ARCHWAY_VISTA_KEEP = (
        "paris_building_07_1__2_", "paris_building_07_11__2_", "paris_building_07_6__2_",
        "paris_building_07_5__2_", "paris_building_07_9__2_", "paris_building_07_2__2_",
        "paris_building_06_1__2_", "linde_tree_large", "paris_streetlight_01a__8_",
        "paris_streetlight_01a__9_", "bux_hedge_box_high",
    )

    to_delete = []
    for o in list(all_objs):
        nl = o.name.lower()
        mnames = mat_names_of(o)
        bbox = get_bbox_world(o)
        minx, maxx, miny, maxy, minz, maxz = bbox
        cx = 0.5 * (minx + maxx)
        cy = 0.5 * (miny + maxy)
        d_origin = dist_to_pt_xy(bbox, 0.0, 0.0)
        d_viewer = dist_to_pt_xy(bbox, 0.0, -3.6)
        is_vista = any(k in nl for k in ARCHWAY_VISTA_KEEP)

        # 1. Remove rooftop antennas & tiny micro tabletop clutter (ashtrays, napkin holders, distant bottles)
        if any(k in nl for k in ("aerial", "antenna", "ashtray", "napkinholder", "trashcan", "electricbox")):
            to_delete.append(o)
            continue
        if any("antenna" in m for m in mnames):
            to_delete.append(o)
            continue
        if "liquorbottle" in nl and d_origin > 12.0:
            to_delete.append(o)
            continue

        # 2. Spatial distance culling: keep tight 27m plaza enclosure (360 deg VR!) + archway vista!
        max_r = 40.0 if (cy > 4.0 and abs(cx) < 18.0) else 26.5
        if not is_vista and d_origin > max_r:
            to_delete.append(o)
            continue

        # 3. Remove dense distant flower baskets, cypress trees, & ivy so FoliageAndAlphaDecor
        #    stays ~9k tris (total scene ~117k tris inside 75k-130k PICO budget!).
        if not is_vista and ("cypress" in nl or "ivy" in nl) and d_origin > 7.5:
            to_delete.append(o)
            continue
        if not is_vista and "flowers" in nl and d_origin > 7.5:
            to_delete.append(o)
            continue
        if not is_vista and "bux" in nl and d_origin > 11.0:
            to_delete.append(o)
            continue

        # 4. Enforce ZERO obstruction near dancer (r < 2.5m) or viewer at (0, -3.6) (r < 2.2m)!
        is_ground = any("pavement" in m or "cobble" in m for m in mnames) and maxz < 0.45
        if not is_ground and minz < 3.0 and maxz > 0.30:
            is_movable_prop = any(
                k in nl for k in ("pivot", "barrier", "menusign", "bollard", "chair", "table", "vespa", "plantpot", "buxus", "streetlight")
            )
            if is_movable_prop and (d_origin < 2.55 or d_viewer < 2.15):
                log(f"  Removing plaza obstruction: {o.name} (d_dancer={d_origin:.2f}m, d_viewer={d_viewer:.2f}m)")
                to_delete.append(o)
                continue

    for o in to_delete:
        bpy.data.objects.remove(o, do_unlink=True)

    kept_objs = [o for o in bpy.data.objects if o.type == "MESH"]
    raw_kept_tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in kept_objs)
    log(f"After spatial/clutter culling: {len(kept_objs)} objects, {raw_kept_tris:,} tris (removed {len(to_delete)} objects).")

    # Step 2B: Apply world transform to mesh data & clip huge city-spanning ground meshes cleanly
    for o in kept_objs:
        o.data.transform(o.matrix_world)
        o.matrix_world = Matrix.Identity(4)

    clipped_faces = 0
    for o in kept_objs:
        if len(o.data.polygons) < 500 or any(k in o.name.lower() for k in ARCHWAY_VISTA_KEEP):
            continue
        bbox = get_bbox_world(o)
        if max(abs(bbox[0]), abs(bbox[1]), abs(bbox[2]), abs(bbox[3])) <= 42.0:
            continue
        bm = bmesh.new()
        bm.from_mesh(o.data)
        del_faces = []
        for f in bm.faces:
            c = f.calc_center_median()
            lim = 75.0 if (c.y > 4.0 and -4.0 <= c.x <= 28.0) else 28.5
            if math.hypot(c.x, c.y) > lim:
                del_faces.append(f)
        if del_faces:
            clipped_faces += len(del_faces)
            bmesh.ops.delete(bm, geom=del_faces, context="FACES")
            bm.to_mesh(o.data)
        bm.free()
    log(f"Clipped {clipped_faces:,} far-out polygons from city-spanning meshes.")

    # Remove any now-empty meshes
    for o in list(kept_objs):
        if len(o.data.polygons) == 0:
            bpy.data.objects.remove(o, do_unlink=True)
    kept_objs = [o for o in bpy.data.objects if o.type == "MESH"]

    # Step 2C: Categorize every kept mesh into our 6 high-res baked atlases!
    # Also separate alpha-masked polygons cleanly into `FoliageAndAlphaDecor` so opaque atlases stay 100% crisp!
    ALPHA_MAT_KEYS = (
        "foliage_bux", "foliage_leaves", "foliage_flowers", "foliage_paris_flowers",
        "foliage_linde_tree_large_orange", "foliage_linde_tree_large_green",
        "foliage_ivy_leaf", "master_side_letters", "master_forge_metal", "streetlight_chains",
    )

    def is_alpha_mat(mname: str) -> bool:
        ml = mname.lower()
        return any(k in ml for k in ALPHA_MAT_KEYS)

    # First, classify each object into one of the 6 atlas buckets AND assign smart target decimation ratios!
    def classify_object(o) -> tuple[str, str]:
        """Returns (atlas_bucket, decimate_tier)."""
        nl = o.name.lower()
        mnames = mat_names_of(o)
        bbox = get_bbox_world(o)
        cx = 0.5 * (bbox[0] + bbox[1])
        cy = 0.5 * (bbox[2] + bbox[3])
        maxz = bbox[5]
        d_orig = dist_to_pt_xy(bbox, 0.0, 0.0)

        # 1. Alpha-cutout foliage & lace decor
        if any(k in nl for k in ("flower", "cypress", "ivy", "bux", "foliage", "linde_tree")) or (
            mnames and all(is_alpha_mat(m) or "foliage" in m for m in mnames)
        ):
            # Keep foreground potted boxwood bushes beside the Bistro door lush & intact!
            if "bux" in nl and d_orig < 10.5:
                return "FoliageAndAlphaDecor", "hero_bux"
            return "FoliageAndAlphaDecor", "foliage"

        # 2. Ground / cobblestone plaza / curbstones
        if ("street_" in nl or (mnames and all("pavement" in m or "cobble" in m for m in mnames))) and maxz < 0.85:
            return "CobblestonePlaza", "ground"

        # 3. Hero Bistro corner facade ("Le Petit Coin", building_01, main balcony, front banner, bistro awnings)
        if any(k in nl for k in (
            "paris_building_01", "bistrofrontbanner", "mainbalcony", "bistroawning",
            "boulangerie", "bistro_bottom", "bistro_sign"
        )):
            tier = "hero_prop" if ("balcony" in nl or "banner" in nl or "awning" in nl) else "hero_arch"
            return "HeroBistroFacade", tier

        # 4. Street props, lamps, café furniture, Vespa, string lights, signs, planters
        if any(k in nl for k in (
            "streetlight", "chair", "table", "vespa", "pivot", "barrier", "menusign",
            "shopsign", "streetsign", "stringlight", "spotlight", "lantern", "plantpot",
            "liquor", "bottle"
        )):
            tier = "stringlight" if "stringlight" in nl else "prop"
            return "StreetPropsAndLamps", tier

        # 5. Remaining Parisian Haussmann architecture split by direction for ultra-high 4K texel density!
        if any(k in nl for k in ARCHWAY_VISTA_KEEP):
            return "ArchwayAndEastFacades", "vista_arch"
        if cy > 2.5 or (cy >= -4.0 and cx >= -2.0):
            tier = "hero_arch" if d_orig < 14.0 else ("mid_arch" if d_orig < 22.0 else "far_arch")
            return "ArchwayAndEastFacades", tier
        else:
            tier = "mid_arch" if d_orig < 15.0 else "far_arch"
            return "WestAndSouthFacades", tier

    # Apply smart per-object decimation BEFORE joining into the 6 atlases!
    # Preserves crisp flat architectural walls & sharp stone bevels while slashing bloated micro-props/foliage!
    def decimate_object(o, tier: str) -> None:
        n_tris = sum(len(p.vertices) - 2 for p in o.data.polygons)
        if n_tris <= 120:
            return

        # Step 1: Planar dissolve on flat architectural walls & cobblestone slabs (keeps sharp corners & UVs!)
        if tier in ("ground", "hero_arch", "mid_arch", "far_arch", "vista_arch"):
            mod_p = o.modifiers.new("PlanarDissolve", "DECIMATE")
            mod_p.decimate_type = "DISSOLVE"
            ang = 2.0 if tier == "hero_arch" else (2.5 if tier == "ground" else (3.5 if tier == "mid_arch" else 5.5))
            mod_p.angle_limit = math.radians(ang)
            mod_p.delimit = {"UV", "MATERIAL"}
            bpy.context.view_layer.objects.active = o
            bpy.ops.object.modifier_apply(modifier=mod_p.name)
            n_tris = sum(len(p.vertices) - 2 for p in o.data.polygons)

        # Target ratio by tier & mesh density (keep hero_arch, hero_bux & stringlight CRISP, crush vista/foliage/far!)
        ratio = 1.0
        if tier == "hero_bux":
            ratio = 0.16 if n_tris > 4000 else 0.35
        elif tier == "foliage":
            if n_tris > 15000:
                ratio = 0.018
            elif n_tris > 4000:
                ratio = 0.032
            elif n_tris > 800:
                ratio = 0.08
        elif tier == "stringlight":
            # Keep glowing string-light bulbs round (never collapse into sharp diamonds!)
            ratio = 0.42 if n_tris > 1500 else 0.70
        elif tier == "prop":
            if n_tris > 20000:
                ratio = 0.085
            elif n_tris > 6000:
                ratio = 0.095
            elif n_tris > 1500:
                ratio = 0.13
            elif n_tris > 400:
                ratio = 0.24
        elif tier == "hero_prop":
            if n_tris > 18000:
                ratio = 0.14
            elif n_tris > 4000:
                ratio = 0.22
            elif n_tris > 1000:
                ratio = 0.36
        elif tier == "ground":
            if n_tris > 8000:
                ratio = 0.16
            elif n_tris > 2000:
                ratio = 0.32
        elif tier == "hero_arch":
            # Keep foreground "Le Petit Coin", right-hand stone facade & archway SHARP!
            if n_tris > 18000:
                ratio = 0.42
            elif n_tris > 6000:
                ratio = 0.55
            elif n_tris > 2000:
                ratio = 0.68
        elif tier == "mid_arch":
            if n_tris > 20000:
                ratio = 0.16
            elif n_tris > 6000:
                ratio = 0.26
            elif n_tris > 1500:
                ratio = 0.38
        elif tier == "far_arch":
            if n_tris > 12000:
                ratio = 0.07
            elif n_tris > 3000:
                ratio = 0.12
            elif n_tris > 600:
                ratio = 0.22
        elif tier == "vista_arch":
            # Far sunlit archway backdrop (>55m away) — crisp silhouette in ~2,500 tris!
            if n_tris > 15000:
                ratio = 0.032
            elif n_tris > 1500:
                ratio = 0.12

        if ratio < 0.99:
            mod = o.modifiers.new("CollapseDecimate", "DECIMATE")
            mod.decimate_type = "COLLAPSE"
            mod.ratio = ratio
            mod.delimit = {"MATERIAL"}
            mod.use_collapse_triangulate = True
            bpy.context.view_layer.objects.active = o
            bpy.ops.object.modifier_apply(modifier=mod.name)

    buckets: dict[str, list] = {
        "CobblestonePlaza": [],
        "HeroBistroFacade": [],
        "ArchwayAndEastFacades": [],
        "WestAndSouthFacades": [],
        "StreetPropsAndLamps": [],
        "FoliageAndAlphaDecor": [],
    }

    bpy.ops.object.select_all(action="DESELECT")
    for o in kept_objs:
        bucket, tier = classify_object(o)
        decimate_object(o, tier)
        if len(o.data.polygons) > 0:
            buckets[bucket].append(o)

    # Check total triangles and fine-tune if outside [92k, 118k] so final GLB lands cleanly in [75k, 130k]!
    def count_bucket_tris():
        return {k: sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in v) for k, v in buckets.items()}

    btris = count_bucket_tris()
    total_tris = sum(btris.values())
    log(f"Post-decimation tris = {total_tris:,} | breakdown = {btris}")

    # Join each bucket into a single clean mesh object
    atlas_objs: dict[str, bpy.types.Object] = {}
    for bname, objs in buckets.items():
        if not objs:
            continue
        bpy.ops.object.select_all(action="DESELECT")
        for o in objs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]
        if len(objs) > 1:
            bpy.ops.object.join()
        joined = bpy.context.view_layer.objects.active
        joined.name = bname
        # Triangulate cleanly for exact triangle count & reliable UV packing
        bm = bmesh.new()
        bm.from_mesh(joined.data)
        bmesh.ops.triangulate(bm, faces=bm.faces)
        bm.to_mesh(joined.data)
        bm.free()
        atlas_objs[bname] = joined

    # If any alpha-masked faces accidentally landed in an opaque building bucket (e.g. MASTER_Side_Letters,
    # MASTER_Forge_Metal, Streetlight_Chains), keep them clean or leave them opaque only if tiny — actually
    # move faces with alpha-mask materials into FoliageAndAlphaDecor so alpha cutouts are 100% crisp!
    if "FoliageAndAlphaDecor" in atlas_objs:
        alpha_extra = []
        for bname, obj in list(atlas_objs.items()):
            if bname == "FoliageAndAlphaDecor":
                continue
            alpha_slot_idxs = {
                i for i, m in enumerate(obj.data.materials) if m and is_alpha_mat(m.name)
            }
            if not alpha_slot_idxs:
                continue
            has_alpha_face = any(p.material_index in alpha_slot_idxs for p in obj.data.polygons)
            if not has_alpha_face:
                continue
            bpy.ops.object.select_all(action="DESELECT")
            obj.select_set(True)
            bpy.context.view_layer.objects.active = obj
            for p in obj.data.polygons:
                p.select = (p.material_index in alpha_slot_idxs)
            bpy.ops.object.mode_set(mode="EDIT")
            bpy.ops.mesh.separate(type="SELECTED")
            bpy.ops.object.mode_set(mode="OBJECT")
            for sel in bpy.context.selected_objects:
                if sel != obj:
                    alpha_extra.append(sel)
        if alpha_extra:
            bpy.ops.object.select_all(action="DESELECT")
            target = atlas_objs["FoliageAndAlphaDecor"]
            target.select_set(True)
            for s in alpha_extra:
                s.select_set(True)
            bpy.context.view_layer.objects.active = target
            bpy.ops.object.join()
            log(f"Moved {len(alpha_extra)} alpha-cutout sub-meshes into FoliageAndAlphaDecor.")

    # Gentle per-bucket budget guard so total lands cleanly around ~116k tris (inside 75k-130k PICO budget!).
    # Cap foliage BEFORE merging alpha-cutout signs (`MASTER_Side_Letters`) or keep `FoliageAndAlphaDecor` <= 9,500 tris.
    bucket_caps = {
        "CobblestonePlaza": 11_500,
        "HeroBistroFacade": 34_000,
        "ArchwayAndEastFacades": 30_000,
        "WestAndSouthFacades": 10_500,
        "StreetPropsAndLamps": 19_000,
        "FoliageAndAlphaDecor": 9_500,
    }
    for bname, cap_tris in bucket_caps.items():
        if bname not in atlas_objs:
            continue
        o = atlas_objs[bname]
        cur_t = len(o.data.polygons)
        if cur_t > cap_tris:
            ratio = max(0.18, min(0.95, cap_tris / float(cur_t)))
            log(f"  Gentle cap on {bname}: {cur_t:,} -> ~{cap_tris:,} tris (ratio={ratio:.3f})")
            mod = o.modifiers.new("BudgetCap", "DECIMATE")
            mod.decimate_type = "COLLAPSE"
            mod.ratio = ratio
            mod.delimit = {"MATERIAL"}
            mod.use_collapse_triangulate = True
            bpy.context.view_layer.objects.active = o
            bpy.ops.object.modifier_apply(modifier=mod.name)

    # CRITICAL ORDERING FOR RAZOR-SHARP TEXTURES + ZERO DARK UV SEAM OUTLINES:
    # 1. Pack clean contiguous BakeUV islands FIRST while building wall vertices are still welded!
    # 2. Apply EdgeSplit (34 deg) AFTER BakeUV packing so carved stonework gets razor-sharp normals
    #    WITHOUT fracturing walls into 30,000 tiny disconnected single-triangle UV islands!
    def create_bake_uv(obj, margin: float = 0.0012) -> None:
        log(f"Smart-UV packing contiguous BakeUV for {obj.name} ({len(obj.data.polygons):,} tris)...")
        if len(obj.data.uv_layers) == 0:
            obj.data.uv_layers.new(name="OrigUV")
        orig_uv = obj.data.uv_layers[0]
        orig_uv.active_render = True
        bake_uv = obj.data.uv_layers.new(name="BakeUV")
        obj.data.uv_layers.active = bake_uv

        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(
            angle_limit=math.radians(66.0),
            margin_method="SCALED",
            island_margin=margin,
            area_weight=0.0,
            correct_aspect=True,
            scale_to_bounds=False,
        )
        bpy.ops.object.mode_set(mode="OBJECT")

    if not preview_only:
        for bname, obj in atlas_objs.items():
            create_bake_uv(obj, margin=0.0012 if bname != "FoliageAndAlphaDecor" else 0.0020)

    # Now restore RAZOR-SHARP architectural stone/wood normals on building buckets (preserves BakeUV islands!)
    for bname in ("CobblestonePlaza", "HeroBistroFacade", "ArchwayAndEastFacades", "WestAndSouthFacades"):
        if bname not in atlas_objs:
            continue
        o = atlas_objs[bname]
        for p in o.data.polygons:
            p.use_smooth = True
        es = o.modifiers.new("CrispArchEdges", "EDGE_SPLIT")
        es.use_edge_angle = True
        es.split_angle = math.radians(34.0)
        es.use_edge_sharp = True
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.modifier_apply(modifier=es.name)

    final_counts = {k: len(o.data.polygons) for k, o in atlas_objs.items()}
    log(f"FINAL MESH BUDGET: {sum(final_counts.values()):,} tris -> {final_counts}")

    # ------------------------------------------------------------------
    # PASS 3: AAA Material Reconstruction + Golden-Hour Parisian Lighting
    # ------------------------------------------------------------------
    img_cache: dict[str, bpy.types.Image] = {}

    def get_img(path: Path, colorspace: str = "sRGB"):
        key = f"{path}|{colorspace}"
        if key not in img_cache:
            im = bpy.data.images.load(str(path), check_existing=True)
            im.colorspace_settings.name = colorspace
            img_cache[key] = im
        return img_cache[key]

    log("Reconstructing all 132 Bistro materials with proper PBR BaseColor, Roughness, DirectX->GL Normal, Alpha, & Warm Café Glow...")
    for mat in bpy.data.materials:
        info = mtl_info.get(mat.name, {})
        ml = mat.name.lower()
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()

        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

        # Base color
        kd_path = info.get("map_kd")
        if kd_path and kd_path.exists():
            tex_c = nt.nodes.new("ShaderNodeTexImage")
            tex_c.image = get_img(kd_path, "sRGB")
            # Gently lift very dark stone/wood/foliage albedo so Cycles bounce light looks rich & filmic
            bc_node = nt.nodes.new("ShaderNodeBrightContrast")
            bc_node.inputs["Bright"].default_value = 0.09 if ("foliage" in ml or "bux" in ml) else 0.03
            bc_node.inputs["Contrast"].default_value = 0.04
            nt.links.new(tex_c.outputs["Color"], bc_node.inputs["Color"])
            nt.links.new(bc_node.outputs["Color"], bsdf.inputs["Base Color"])
        else:
            kd = info.get("kd", (0.7, 0.68, 0.65))
            bsdf.inputs["Base Color"].default_value = (kd[0], kd[1], kd[2], 1.0)

        # Metallic / Roughness
        is_metal = any(k in ml for k in ("metal", "chrome", "ornament", "vespa", "streetlight_metal", "banner_metal", "streetpivot", "barrier"))
        bsdf.inputs["Metallic"].default_value = 0.68 if is_metal else 0.0

        ks_path = info.get("map_ks")
        if ks_path and ks_path.exists():
            tex_s = nt.nodes.new("ShaderNodeTexImage")
            tex_s.image = get_img(ks_path, "Non-Color")
            mr = nt.nodes.new("ShaderNodeMapRange")
            mr.inputs["From Min"].default_value = 0.0
            mr.inputs["From Max"].default_value = 1.0
            # Invert specular -> roughness (higher spec = smoother cobblestone sheen!)
            mr.inputs["To Min"].default_value = 0.86 if not is_metal else 0.48
            mr.inputs["To Max"].default_value = 0.24 if ("wet" in ml or "cobble" in ml or is_metal) else 0.42
            nt.links.new(tex_s.outputs["Color"], mr.inputs["Value"])
            nt.links.new(mr.outputs["Result"], bsdf.inputs["Roughness"])
        else:
            bsdf.inputs["Roughness"].default_value = 0.34 if is_metal else 0.68

        # DirectX Normal Map (*_ddna.png -> flip G channel for OpenGL!)
        bump_path = info.get("map_bump") or info.get("bump")
        if bump_path and bump_path.exists():
            tex_n = nt.nodes.new("ShaderNodeTexImage")
            tex_n.image = get_img(bump_path, "Non-Color")
            if "ddna" in bump_path.name.lower() or "norm" in bump_path.name.lower():
                sep = nt.nodes.new("ShaderNodeSeparateColor")
                inv = nt.nodes.new("ShaderNodeMath")
                inv.operation = "SUBTRACT"
                inv.inputs[0].default_value = 1.0
                comb = nt.nodes.new("ShaderNodeCombineColor")
                comb.inputs["Blue"].default_value = 1.0
                nm = nt.nodes.new("ShaderNodeNormalMap")
                nm.inputs["Strength"].default_value = 0.65
                nt.links.new(tex_n.outputs["Color"], sep.inputs["Color"])
                nt.links.new(sep.outputs["Red"], comb.inputs["Red"])
                nt.links.new(sep.outputs["Green"], inv.inputs[1])
                nt.links.new(inv.outputs["Value"], comb.inputs["Green"])
                nt.links.new(comb.outputs["Color"], nm.inputs["Color"])
                nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
            else:
                bp = nt.nodes.new("ShaderNodeBump")
                bp.inputs["Strength"].default_value = 0.25
                nt.links.new(tex_n.outputs["Color"], bp.inputs["Height"])
                nt.links.new(bp.outputs["Normal"], bsdf.inputs["Normal"])

        # Alpha mask (*_mask.png)
        d_path = info.get("map_d")
        if d_path and d_path.exists() and is_alpha_mat(mat.name):
            tex_a = nt.nodes.new("ShaderNodeTexImage")
            tex_a.image = get_img(d_path, "Non-Color")
            nt.links.new(tex_a.outputs["Color"], bsdf.inputs["Alpha"])

        # Warm glowing practical lights, café windows & Parisian string lights!
        if any(k in ml for k in (
            "streetlight_glass", "streetlight_support_bulb", "spotlight_glass",
            "spotlight_emissive", "master_focus_glass", "lantern"
        )):
            bsdf.inputs["Emission Color"].default_value = (1.0, 0.78, 0.42, 1.0)
            bsdf.inputs["Emission Strength"].default_value = 14.0
        elif "master_light_bulb" in ml:
            bsdf.inputs["Base Color"].default_value = (1.0, 0.88, 0.68, 1.0)
            bsdf.inputs["Emission Color"].default_value = (1.0, 0.76, 0.40, 1.0)
            bsdf.inputs["Emission Strength"].default_value = 7.5
        elif "bistro_sign_letters" in ml:
            bsdf.inputs["Base Color"].default_value = (1.0, 0.92, 0.72, 1.0)
            bsdf.inputs["Emission Color"].default_value = (1.0, 0.84, 0.48, 1.0)
            bsdf.inputs["Emission Strength"].default_value = 4.8
        elif "paris_stringlights_01_" in ml:
            col_map = {
                "white": (1.0, 0.86, 0.60, 1.0),
                "orange": (1.0, 0.58, 0.16, 1.0),
                "red": (1.0, 0.24, 0.20, 1.0),
                "pink": (1.0, 0.44, 0.66, 1.0),
                "green": (0.42, 0.92, 0.56, 1.0),
                "blue": (0.46, 0.74, 1.0, 1.0),
            }
            ecol = (1.0, 0.84, 0.58, 1.0)
            for ck, cv in col_map.items():
                if ck in ml:
                    ecol = cv
                    break
            bsdf.inputs["Emission Color"].default_value = ecol
            bsdf.inputs["Emission Strength"].default_value = 9.0
        elif "master_curtains" in ml:
            # Keep textured curtains glowing softly with cozy warm amber interior café light!
            if kd_path and kd_path.exists():
                em_tint = nt.nodes.new("ShaderNodeMix")
                em_tint.data_type = "RGBA"
                em_tint.blend_type = "MULTIPLY"
                em_tint.inputs["Factor"].default_value = 1.0
                em_tint.inputs[7].default_value = (1.0, 0.68, 0.30, 1.0)
                nt.links.new(tex_c.outputs["Color"], em_tint.inputs[6])
                nt.links.new(em_tint.outputs[2], bsdf.inputs["Emission Color"])
            else:
                bsdf.inputs["Emission Color"].default_value = (0.95, 0.64, 0.30, 1.0)
            bsdf.inputs["Emission Strength"].default_value = 1.65
        elif "frosted_glass" in ml:
            bsdf.inputs["Base Color"].default_value = (0.88, 0.72, 0.48, 1.0)
            bsdf.inputs["Roughness"].default_value = 0.28
            bsdf.inputs["Emission Color"].default_value = (1.0, 0.68, 0.32, 1.0)
            bsdf.inputs["Emission Strength"].default_value = 1.35
        elif "menusign_02_glass" in ml:
            # Keep wall-mounted café menu boards legible (warm glass tint, NOT blown-out white!)
            bsdf.inputs["Base Color"].default_value = (0.42, 0.36, 0.28, 1.0)
            bsdf.inputs["Roughness"].default_value = 0.25
            bsdf.inputs["Emission Strength"].default_value = 0.0
        elif "glass" in ml and "wine" not in ml and "odometer" not in ml:
            # Realistic reflective Parisian apartment window glass (rich dark-blue/amber reflection, NOT flat white!)
            bsdf.inputs["Base Color"].default_value = (0.14, 0.16, 0.20, 1.0)
            bsdf.inputs["Roughness"].default_value = 0.09
            bsdf.inputs["Specular IOR Level"].default_value = 0.85
            bsdf.inputs["Emission Color"].default_value = (0.95, 0.64, 0.30, 1.0)
            bsdf.inputs["Emission Strength"].default_value = 0.22

    # World: Golden-Hour Late-Afternoon Parisian Pure Sky HDRI (rotated so warm sky glows over archway!)
    hdr_4k = POLYHAVEN_CACHE / "hdris" / HDRI_ID / f"{HDRI_ID}_4k.hdr"
    world = bpy.data.worlds.new("ParisianGoldenSky")
    scene.world = world
    world.use_nodes = True
    wnt = world.node_tree
    wnt.nodes.clear()
    wout = wnt.nodes.new("ShaderNodeOutputWorld")
    wbg = wnt.nodes.new("ShaderNodeBackground")
    wenv = wnt.nodes.new("ShaderNodeTexEnvironment")
    wmap = wnt.nodes.new("ShaderNodeMapping")
    wtc = wnt.nodes.new("ShaderNodeTexCoord")
    wenv.image = bpy.data.images.load(str(hdr_4k), check_existing=True)
    # Rotate sky so bright warm golden sun horizon shines diagonally down the street canyon!
    wmap.inputs["Rotation"].default_value = (0.0, 0.0, math.radians(115.0))
    wbg.inputs["Strength"].default_value = 1.45
    wnt.links.new(wtc.outputs["Generated"], wmap.inputs["Vector"])
    wnt.links.new(wmap.outputs["Vector"], wenv.inputs["Vector"])
    wnt.links.new(wenv.outputs["Color"], wbg.inputs["Color"])
    wnt.links.new(wbg.outputs["Background"], wout.inputs["Surface"])

    # Dramatic Golden-Hour Sun Lamp shining diagonally from upper-left/front onto Bistro facade & plaza!
    sun_d = bpy.data.lights.new("GoldenHourSun", type="SUN")
    sun_d.energy = 8.4
    sun_d.color = (1.0, 0.74, 0.42)
    sun_d.angle = math.radians(2.0)
    sun_o = bpy.data.objects.new("GoldenHourSun", sun_d)
    # Lower golden-hour elevation (~28 deg) raking right across "Le Petit Coin", balconies, archway & cobblestones!
    sun_dir = Vector((0.68, 0.56, -0.47)).normalized()
    sun_o.rotation_euler = sun_dir.to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(sun_o)

    # Real Practical Cycles Point Lights inside every streetlamp casting warm amber pools on cobblestones!
    for i, lp in enumerate(lamp_positions):
        ld = bpy.data.lights.new(f"StreetLampLight_{i}", type="POINT")
        ld.energy = 260.0
        ld.color = (1.0, 0.68, 0.30)
        ld.shadow_soft_size = 0.18
        lo = bpy.data.objects.new(f"StreetLampLight_{i}", ld)
        lo.location = lp
        scene.collection.objects.link(lo)

    # Warm café spill area lights just under the "Le Petit Coin" awnings onto the terrace tables & plaza
    cafe_spots = [
        (Vector((4.8, 7.0, 2.9)), 240.0),
        (Vector((0.8, 7.6, 2.9)), 220.0),
        (Vector((7.5, 4.2, 2.9)), 180.0),
    ]
    for i, (pos, watts) in enumerate(cafe_spots):
        ad = bpy.data.lights.new(f"CafeSpill_{i}", type="POINT")
        ad.energy = watts
        ad.color = (1.0, 0.66, 0.28)
        ad.shadow_soft_size = 0.55
        ao = bpy.data.objects.new(f"CafeSpill_{i}", ad)
        ao.location = pos
        scene.collection.objects.link(ao)

    # ------------------------------------------------------------------
    # PASS 3A: Render Hero Cycles Preview (`scratch/bistro-cycles-preview.png`) & Review Cover
    # ------------------------------------------------------------------
    cam_d = bpy.data.cameras.new("HeroCam")
    cam_d.lens = 24.0
    cam_d.clip_start = 0.1
    cam_d.clip_end = 300.0
    cam_o = bpy.data.objects.new("HeroCam", cam_d)
    # Theatre viewer at glTF (0, 1.55, 3.6) -> Blender (0, -3.6, 1.55) looking toward (0, +4.0, 1.45)
    cam_o.location = (0.0, -3.6, 1.55)
    cam_o.rotation_euler = (Vector((0.0, 4.0, 1.55)) - cam_o.location).to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(cam_o)
    scene.camera = cam_o

    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    preview_png = SCRATCH_DIR / "bistro-cycles-preview.png"
    scene.render.filepath = str(preview_png)
    log(f"Rendering 1280x720 Cycles OptiX hero preview -> {preview_png}...")
    bpy.ops.render.render(write_still=True)
    log(f"Hero Cycles preview saved ({preview_png.stat().st_size // 1024} KB).")

    # Save <180 KB 1280x720 review cover JPG
    p_img = bpy.data.images.load(str(preview_png))
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.color_management = "OVERRIDE"
    scene.render.image_settings.view_settings.view_transform = "Standard"
    scene.render.image_settings.view_settings.look = "None"
    scene.render.image_settings.view_settings.exposure = 0.0
    for q in (82, 76, 70, 64):
        scene.render.image_settings.quality = q
        p_img.save_render(filepath=str(REVIEW_COVER), scene=scene)
        if REVIEW_COVER.stat().st_size < 175_000:
            break
    bpy.data.images.remove(p_img)
    scene.render.image_settings.color_management = "FOLLOW_SCENE"
    log(f"Review cover saved -> {REVIEW_COVER} ({REVIEW_COVER.stat().st_size // 1024} KB)")

    if preview_only:
        log("--preview-only requested; stopping after preview render.")
        return

    # ------------------------------------------------------------------
    # PASS 3B: Render AgX-Matched 4096x2048 Equirectangular Sky Dome Texture
    # ------------------------------------------------------------------
    log("Rendering AgX-matched 4096x2048 Parisian sky dome texture...")
    sky_tex_path = WORK_DIR / "baked_sky.jpg"
    for o in atlas_objs.values():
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
    for o in atlas_objs.values():
        o.hide_render = False
    scene.camera = cam_o
    bpy.data.objects.remove(pano_o, do_unlink=True)
    log(f"Sky dome texture saved -> {sky_tex_path.name} ({sky_tex_path.stat().st_size // 1024} KB)")

    # ------------------------------------------------------------------
    # PASS 3C: Bake 6 High-Res Cycles OptiX Atlases onto Pre-Packed Contiguous BakeUVs!
    # ------------------------------------------------------------------
    scene.cycles.use_denoising = True
    scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.render.bake.target = "IMAGE_TEXTURES"
    scene.render.bake.use_pass_direct = True
    scene.render.bake.use_pass_indirect = True
    scene.render.bake.use_pass_diffuse = True
    scene.render.bake.use_pass_glossy = True
    scene.render.bake.use_pass_transmission = False
    scene.render.bake.use_pass_emit = True
    scene.render.bake.margin = 16
    scene.render.bake.margin_type = "EXTEND"
    scene.render.bake.view_from = "ABOVE_SURFACE"

    def bake_atlas(
        obj,
        width: int,
        height: int,
        out_path: Path,
        samples: int = 80,
        quality: int = 90,
        bake_alpha: bool = False,
    ) -> None:
        log(f"Baking COMBINED {width}x{height} ({samples} spp, alpha={bake_alpha}) for {obj.name}...")
        scene.cycles.samples = samples
        # Prevent dense overlapping alpha leaf cards from casting pitch-black self-shadows onto themselves!
        prev_shadow = obj.visible_shadow
        if bake_alpha:
            obj.visible_shadow = False

        img = bpy.data.images.new(
            f"Bake_{obj.name}", width=width, height=height, alpha=False, float_buffer=True
        )
        img.colorspace_settings.name = "Linear Rec.709"

        # Add active target ImageTexture node to every material on obj (referencing BakeUV implicitly via active UV!)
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
        if bake_alpha:
            obj.visible_shadow = prev_shadow

        if not bake_alpha:
            scene.render.image_settings.file_format = "JPEG"
            scene.render.image_settings.color_mode = "RGB"
            scene.render.image_settings.quality = quality
            scene.render.image_settings.color_management = "FOLLOW_SCENE"
            img.save_render(filepath=str(out_path), scene=scene)
        else:
            # Save display-referred AgX RGB PNG first, then bake crisp Alpha mask via EMIT!
            rgb_tmp = out_path.with_name(out_path.stem + "_rgb.png")
            scene.render.image_settings.file_format = "PNG"
            scene.render.image_settings.color_mode = "RGB"
            scene.render.image_settings.color_management = "FOLLOW_SCENE"
            img.save_render(filepath=str(rgb_tmp), scene=scene)

            # Bake alpha mask into a grayscale float image by temporarily routing Alpha -> Emission
            alpha_img = bpy.data.images.new(
                f"Alpha_{obj.name}", width=width, height=height, alpha=False, float_buffer=False
            )
            alpha_img.colorspace_settings.name = "Non-Color"
            saved_links = []
            for mat in obj.data.materials:
                if not mat or not mat.use_nodes:
                    continue
                nt = mat.node_tree
                out_n = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
                bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
                if not out_n or not bsdf:
                    continue
                # Save existing surface link
                orig_from = out_n.inputs["Surface"].links[0].from_socket if out_n.inputs["Surface"].links else None
                em = nt.nodes.new("ShaderNodeEmission")
                if bsdf.inputs["Alpha"].is_linked:
                    nt.links.new(bsdf.inputs["Alpha"].links[0].from_socket, em.inputs["Color"])
                else:
                    a = float(bsdf.inputs["Alpha"].default_value)
                    em.inputs["Color"].default_value = (a, a, a, 1.0)
                nt.links.new(em.outputs["Emission"], out_n.inputs["Surface"])
                # Switch active image texture node to alpha_img
                for m_nt, m_node in temp_nodes:
                    if m_nt == nt:
                        m_node.image = alpha_img
                saved_links.append((nt, out_n, orig_from, em))

            scene.cycles.samples = 4
            scene.cycles.use_denoising = False
            scene.render.bake.margin = 4
            bpy.ops.object.bake(type="EMIT", use_clear=True)
            scene.cycles.use_denoising = True
            scene.render.bake.margin = 16

            # Restore materials
            for nt, out_n, orig_from, em in saved_links:
                if orig_from:
                    nt.links.new(orig_from, out_n.inputs["Surface"])
                nt.nodes.remove(em)

            # Combine display-referred RGB + Alpha mask into final RGBA PNG!
            rgb_loaded = bpy.data.images.load(str(rgb_tmp), check_existing=False)
            n_px = width * height
            rgb_px = np.empty(n_px * 4, dtype=np.float32)
            alp_px = np.empty(n_px * 4, dtype=np.float32)
            rgb_loaded.pixels.foreach_get(rgb_px)
            alpha_img.pixels.foreach_get(alp_px)
            rgba = rgb_px.reshape(n_px, 4)
            rgba[:, 3] = np.clip(alp_px.reshape(n_px, 4)[:, 0], 0.0, 1.0)

            out_im = bpy.data.images.new(f"RGBA_{obj.name}", width=width, height=height, alpha=True)
            out_im.pixels.foreach_set(rgba.ravel())
            out_im.filepath_raw = str(out_path)
            out_im.file_format = "PNG"
            out_im.save()

            bpy.data.images.remove(out_im)
            bpy.data.images.remove(rgb_loaded)
            bpy.data.images.remove(alpha_img)
            rgb_tmp.unlink(missing_ok=True)

        for nt, node in temp_nodes:
            nt.nodes.remove(node)
        bpy.data.images.remove(img)
        log(f"  -> {out_path.name} ({out_path.stat().st_size // 1024} KB)")

    bake_specs = [
        ("CobblestonePlaza",      4096, 4096, WORK_DIR / "baked_cobblestone.jpg",  88, 89, False),
        ("HeroBistroFacade",      4096, 4096, WORK_DIR / "baked_hero_bistro.jpg",  96, 90, False),
        ("ArchwayAndEastFacades", 4096, 4096, WORK_DIR / "baked_archway_east.jpg", 80, 87, False),
        ("WestAndSouthFacades",   4096, 4096, WORK_DIR / "baked_west_south.jpg",   72, 85, False),
        ("StreetPropsAndLamps",   3072, 3072, WORK_DIR / "baked_street_props.jpg", 80, 88, False),
        ("FoliageAndAlphaDecor",  1536, 1536, WORK_DIR / "baked_foliage_alpha.png", 64, 90, True),
    ]

    baked_paths: dict[str, tuple[Path, bool]] = {}
    for bname, w, h, path, spp, q, is_alpha in bake_specs:
        if bname not in atlas_objs:
            continue
        bake_atlas(atlas_objs[bname], w, h, path, samples=spp, quality=q, bake_alpha=is_alpha)
        baked_paths[bname] = (path, is_alpha)

    # ------------------------------------------------------------------
    # PASS 4: Create Inward-Facing Sky Dome (r = 160m < camera.far = 220m),
    #         Swap to Clean KHR_materials_unlit, Export Raw GLB!
    # ------------------------------------------------------------------
    log("Pass 4: Assembling clean KHR_materials_unlit export scene...")

    def create_sky_dome(radius: float = 160.0, segs_u: int = 44, segs_v: int = 18):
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
                f = bm.faces.new((row0[iu], row0[iu + 1], row1[iu + 1], row1[iu]))
                f.smooth = True
                for lp, uv in zip(f.loops, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]):
                    lp[uv_layer].uv = uv
        bmesh.ops.triangulate(bm, faces=bm.faces)
        mesh = bpy.data.meshes.new("ParisianSkyDome")
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new("ParisianSkyDome", mesh)
        scene.collection.objects.link(obj)
        return obj

    sky_dome = create_sky_dome(160.0, 44, 18)

    def make_unlit_mat(name: str, image_path: Path, alpha_mask: bool = False):
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bg = nt.nodes.new("ShaderNodeBackground")
        ti = nt.nodes.new("ShaderNodeTexImage")
        ti.image = bpy.data.images.load(str(image_path), check_existing=False)
        ti.image.colorspace_settings.name = "sRGB"
        nt.links.new(ti.outputs["Color"], bg.inputs["Color"])
        if alpha_mask:
            tr = nt.nodes.new("ShaderNodeBsdfTransparent")
            gt = nt.nodes.new("ShaderNodeMath")
            gt.operation = "GREATER_THAN"
            gt.inputs[1].default_value = 0.45
            nt.links.new(ti.outputs["Alpha"], gt.inputs[0])
            ms = nt.nodes.new("ShaderNodeMixShader")
            nt.links.new(gt.outputs["Value"], ms.inputs["Fac"])
            nt.links.new(tr.outputs[0], ms.inputs[1])
            nt.links.new(bg.outputs[0], ms.inputs[2])
            nt.links.new(ms.outputs[0], out.inputs["Surface"])
        else:
            nt.links.new(bg.outputs[0], out.inputs["Surface"])
        return mat

    export_objs = [sky_dome]
    sky_mat = make_unlit_mat("ParisianSkyDomeBaked", sky_tex_path, alpha_mask=False)
    sky_dome.data.materials.clear()
    sky_dome.data.materials.append(sky_mat)

    for bname, obj in atlas_objs.items():
        tex_path, is_alpha = baked_paths[bname]
        # Drop source UVs so ONLY BakeUV (renamed UVMap) is exported cleanly!
        while len(obj.data.uv_layers) > 1:
            for uvl in list(obj.data.uv_layers):
                if uvl.name != "BakeUV":
                    obj.data.uv_layers.remove(uvl)
                    break
        obj.data.uv_layers[0].name = "UVMap"
        obj.data.uv_layers[0].active = True
        obj.data.uv_layers[0].active_render = True

        mat = make_unlit_mat(f"{bname}Baked", tex_path, alpha_mask=is_alpha)
        obj.data.materials.clear()
        obj.data.materials.append(mat)
        for p in obj.data.polygons:
            p.material_index = 0
        export_objs.append(obj)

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
        export_vertex_color="NONE",
        export_image_format="AUTO",
        export_jpeg_quality=89,
        export_animations=False,
        export_lights=False,
        export_cameras=False,
    )
    log(f"Raw GLB exported -> {raw_glb} ({raw_glb.stat().st_size / 1024 / 1024:.2f} MiB)")

    # Ensure every material has clean KHR_materials_unlit + proper alphaMode / doubleSided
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
        pbr = m.setdefault("pbrMetallicRoughness", {})
        if "baseColorTexture" not in pbr and "emissiveTexture" in m:
            pbr["baseColorTexture"] = m.pop("emissiveTexture")
            m.pop("emissiveFactor", None)
            pbr["baseColorFactor"] = [1.0, 1.0, 1.0, 1.0]
        if "FoliageAndAlphaDecor" in name:
            m["alphaMode"] = "MASK"
            m["alphaCutoff"] = 0.28
            m["doubleSided"] = True
        elif "ParisianSkyDome" in name:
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

    log("GLB KHR_materials_unlit normalization complete.")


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
    print(f"[hdr] Copied 2K golden-hour sky HDR -> {dst_hdr} ({dst_hdr.stat().st_size / 1024 / 1024:.2f} MiB)", flush=True)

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
        f"  preview   : {SCRATCH_DIR / 'bistro-cycles-preview.png'}\n",
        flush=True,
    )


if __name__ == "__main__":
    main()
