#!/usr/bin/env python3
"""Build Route 3 'cinema-dome' (雪峰镜湖·16K实景):
  1. Downloads & caches CC0 Poly Haven photogrammetry 3D rocks/conifers,
     4K PBR textures, and an 8K alpine Pure Sky HDRI into tmp/polyhaven-cache-r3/.
  2. Launches Blender 4.5.10 LTS (Cycles OptiX RTX GPU + OpenImageDenoise + AgX Punchy) to:
     - Construct an awe-inspiring, sun-drenched 360-degree alpine snow-peak & emerald-forest
       mirror-lake valley (inspired by PICO 夏塔雪峰 & 桂林山水).
     - Render all 6 native 4096x4096 cubemap faces (with 41px OIDN overscan) into
       ar/content/environments/cycles-vista/{px,nx,py,ny,pz,nz}.jpg.
     - Bake Cycles GI + shadows onto a real photogrammetry stone/moss lakeside terrace
       (r = 0..8.5m, dead-flat y = 0 central dance clearing r <= 3.0m, ZERO fake grass)
       with 6 photogrammetry 3D boulders along the lakeside rim -> KHR_materials_unlit GLB.
     - Render a matching 2048x1024 Radiance HDR -> ar/content/stages/cinema-dome/premiere/house.hdr.
  3. Post-processes cubemap faces via FFmpeg (exact 90-deg crop + Three.js hflip + 4:4:4 JPEG)
     and compresses the GLB via gltf-transform optimize --compress meshopt.

Usage:
  python tools/stages/build-cinema-dome.py            # Full 4096x4096x6 production build
  python tools/stages/build-cinema-dome.py --preview  # Fast 512x512 lookdev preview
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import math
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
CACHE_DIR = ROOT / "tmp" / "polyhaven-cache-r3"
WORK_DIR = CACHE_DIR / "work"
ENV_OUT_DIR = ROOT / "ar" / "content" / "environments" / "cycles-vista"
STAGE_OUT_DIR = ROOT / "ar" / "content" / "stages" / "cinema-dome"
PREMIERE_OUT_DIR = STAGE_OUT_DIR / "premiere"

BLENDER_EXE = Path(r"D:\Tools\blender-4.5.10-windows-x64\blender.exe")
GLTF_TRANSFORM_CMD = Path(r"D:\Tools\gltf-tools\node_modules\.bin\gltf-transform.cmd")
FFMPEG_EXE = Path(r"D:\Projects\i3DV\ffmpeg.exe")

USER_AGENT = "4DGS-CinemaDome-Builder/1.0"
FACES = ("px", "nx", "py", "ny", "pz", "nz")

# Curated CC0-1.0 Poly Haven assets for 雪峰镜湖·16K实景
HDRI_ASSET = ("drakensberg_solitary_mountain_puresky", "8k")

MODEL_ASSETS = {
    "boulder_01": "2k",
    "rock_moss_set_02": "2k",
    "rock_07": "2k",
    "fir_tree_01": "2k",
}

TEXTURE_ASSETS = {
    "slate_floor_02": "4k",
    "lichen_rock": "4k",
    "rock_pitted_mossy": "4k",
    "river_small_rocks": "4k",
    "snow_02": "4k",
    "rock_face_03": "4k",
    "aerial_grass_rock": "4k",
}


# =============================================================================
# PART 1: HOST PYTHON ASSET DOWNLOADER & POST-PROCESSING PIPELINE
# =============================================================================

def api_json(url: str) -> dict:
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=30) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception:
            if attempt == 4:
                raise
            time.sleep(0.8 * (attempt + 1))
    raise RuntimeError("unreachable")


def download_file(url: str, dest: Path, expected_size: int = 0) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.is_file() and (expected_size <= 0 or dest.stat().st_size == expected_size):
        return
    tmp = dest.with_suffix(dest.suffix + ".part")
    for attempt in range(5):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=120) as resp, tmp.open("wb") as out:
                shutil.copyfileobj(resp, out, 1 << 20)
            if expected_size > 0 and tmp.stat().st_size != expected_size:
                raise IOError(f"Size mismatch for {dest.name}: got {tmp.stat().st_size}, expected {expected_size}")
            tmp.replace(dest)
            return
        except Exception as exc:
            tmp.unlink(missing_ok=True)
            if attempt == 4:
                raise RuntimeError(f"Failed downloading {url}: {exc}") from exc
            time.sleep(1.0 * (attempt + 1))


def fetch_all_polyhaven_assets() -> dict:
    """Download/verify all CC0 Poly Haven assets in tmp/polyhaven-cache-r3/ and return a manifest dict."""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    manifest_path = CACHE_DIR / "manifest.json"

    if manifest_path.is_file():
        cached = json.loads(manifest_path.read_text(encoding="utf-8"))
        all_ok = Path(cached.get("hdri", {}).get("path", "")).is_file()
        for mid in MODEL_ASSETS:
            if not Path(cached.get("models", {}).get(mid, "")).is_file():
                all_ok = False
        for tid in TEXTURE_ASSETS:
            tmap = cached.get("textures", {}).get(tid, {})
            if not tmap or any(not Path(p).is_file() for p in tmap.values()):
                all_ok = False
        if all_ok and cached.get("attributions"):
            print(f"[1/5] Reusing cached Poly Haven CC0 assets in {CACHE_DIR}", flush=True)
            write_license_file(cached["attributions"])
            return cached

    tasks: list[tuple[str, Path, int]] = []
    attributions: list[dict] = []
    manifest: dict = {"hdri": {}, "models": {}, "textures": {}, "attributions": []}

    print("[1/5] Querying Poly Haven CC0 API...", flush=True)

    hdri_id, hdri_res = HDRI_ASSET
    info = api_json(f"https://api.polyhaven.com/info/{hdri_id}")
    files = api_json(f"https://api.polyhaven.com/files/{hdri_id}")
    entry = files["hdri"][hdri_res]["hdr"]
    hdri_path = CACHE_DIR / "hdris" / f"{hdri_id}_{hdri_res}.hdr"
    tasks.append((entry["url"], hdri_path, int(entry.get("size", 0))))
    manifest["hdri"] = {"id": hdri_id, "path": str(hdri_path)}
    attributions.append({
        "id": hdri_id,
        "authors": ", ".join(info.get("authors", {}).keys()) or "Poly Haven",
        "url": f"https://polyhaven.com/a/{hdri_id}",
    })

    for mid, mres in MODEL_ASSETS.items():
        info = api_json(f"https://api.polyhaven.com/info/{mid}")
        files = api_json(f"https://api.polyhaven.com/files/{mid}")
        g = files["gltf"][mres]["gltf"]
        mdir = CACHE_DIR / "models" / mid
        gltf_name = Path(g["url"]).name
        gltf_path = mdir / gltf_name
        tasks.append((g["url"], gltf_path, int(g.get("size", 0))))
        for rel, inc in g.get("include", {}).items():
            tasks.append((inc["url"], mdir / rel, int(inc.get("size", 0))))
        manifest["models"][mid] = str(gltf_path)
        attributions.append({
            "id": mid,
            "authors": ", ".join(info.get("authors", {}).keys()) or "Poly Haven",
            "url": f"https://polyhaven.com/a/{mid}",
        })

    for tid, tres in TEXTURE_ASSETS.items():
        info = api_json(f"https://api.polyhaven.com/info/{tid}")
        files = api_json(f"https://api.polyhaven.com/files/{tid}")
        tdir = CACHE_DIR / "textures" / tid
        tex_paths = {}
        for map_key, out_key in (("Diffuse", "diff"), ("nor_gl", "nor"), ("Rough", "rough")):
            if map_key not in files or tres not in files[map_key]:
                continue
            fmt_dict = files[map_key][tres]
            fmt = "jpg" if "jpg" in fmt_dict else ("png" if "png" in fmt_dict else next(iter(fmt_dict)))
            entry = fmt_dict[fmt]
            dest = tdir / f"{tid}_{out_key}_{tres}.{fmt}"
            tasks.append((entry["url"], dest, int(entry.get("size", 0))))
            tex_paths[out_key] = str(dest)
        manifest["textures"][tid] = tex_paths
        attributions.append({
            "id": tid,
            "authors": ", ".join(info.get("authors", {}).keys()) or "Poly Haven",
            "url": f"https://polyhaven.com/a/{tid}",
        })

    manifest["attributions"] = attributions
    pending = [(u, p, s) for (u, p, s) in tasks if not (p.is_file() and (s <= 0 or p.stat().st_size == s))]
    total_mb = sum(s for _, _, s in pending) / 1e6
    if pending:
        print(f"      Downloading {len(pending)}/{len(tasks)} files ({total_mb:.1f} MB) into {CACHE_DIR}...", flush=True)
        done = 0
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
            futs = {ex.submit(download_file, u, p, s): p for (u, p, s) in pending}
            for fut in concurrent.futures.as_completed(futs):
                fut.result()
                done += 1
                if done % 10 == 0 or done == len(pending):
                    print(f"      Downloaded {done}/{len(pending)} files", flush=True)

    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    write_license_file(attributions)
    return manifest


def write_license_file(attributions: list[dict]) -> None:
    STAGE_OUT_DIR.mkdir(parents=True, exist_ok=True)
    used_ids = {HDRI_ASSET[0], *MODEL_ASSETS.keys(), *TEXTURE_ASSETS.keys()}
    lines = [
        "cinema-dome",
        "",
        "Original staging, alpine terrain composition, 16K Cycles OptiX vista render,",
        "and baked photogrammetry lakeside terrace by LUMINA.",
        "This work incorporates the following CC0-1.0 assets from Poly Haven.",
        "https://polyhaven.com/license",
        "",
    ]
    for item in attributions:
        if item["id"] in used_ids:
            lines.append(f"{item['id']} by {item['authors']}  {item['url']}")
    (STAGE_OUT_DIR / "LICENSE.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")


def jpeg_dimensions(path: Path) -> tuple[int, int]:
    data = path.read_bytes()
    i = 2
    n = len(data)
    while i < n - 8:
        while i < n and data[i] == 0xFF:
            i += 1
        marker = data[i]
        i += 1
        if marker in (0xC0, 0xC1, 0xC2, 0xC3):
            h, w = struct.unpack(">HH", data[i + 3 : i + 7])
            return w, h
        seg_len = struct.unpack(">H", data[i : i + 2])[0]
        i += seg_len
    raise ValueError(f"Invalid JPEG: {path}")


def inspect_glb_triangles(glb_path: Path) -> int:
    data = glb_path.read_bytes()
    json_len = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20 : 20 + json_len].decode("utf-8"))
    accessors = doc.get("accessors", [])
    tris = 0
    for mesh in doc.get("meshes", []):
        for prim in mesh.get("primitives", []):
            if "indices" in prim:
                tris += accessors[prim["indices"]]["count"] // 3
            elif "POSITION" in prim.get("attributes", {}):
                tris += accessors[prim["attributes"]["POSITION"]]["count"] // 3
    return tris


def postprocess_cubemap(raw_dir: Path, out_dir: Path, face_size: int, overscan: int, quality: int = 2) -> None:
    """Crop OIDN overscan to exact 90-degree FOV, horizontally flip to match OpenGL/Three.js
    CubeTexture orientation, and encode crisp 4:4:4 JPEGs."""
    out_dir.mkdir(parents=True, exist_ok=True)
    for face in FACES:
        src = raw_dir / f"{face}.png"
        dst = out_dir / f"{face}.jpg"
        vf = f"crop={face_size}:{face_size}:{overscan}:{overscan},hflip"
        cmd = [
            str(FFMPEG_EXE), "-y", "-loglevel", "warning",
            "-i", str(src),
            "-vf", vf,
            "-frames:v", "1",
            "-update", "1",
            "-pix_fmt", "yuvj444p",
            "-q:v", str(quality),
            str(dst),
        ]
        subprocess.run(cmd, check=True)


def postprocess_glb(raw_glb: Path, out_glb: Path) -> None:
    out_glb.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        str(GLTF_TRANSFORM_CMD),
        "optimize",
        str(raw_glb),
        str(out_glb),
        "--compress", "meshopt",
        "--meshopt-level", "high",
        "--texture-size", "4096",
        "--texture-compress", "false",
        "--join-named", "false",
        "--simplify", "false",
    ]
    subprocess.run(cmd, check=True)


def run_host_pipeline(args: argparse.Namespace) -> None:
    t0 = time.time()
    fetch_all_polyhaven_assets()
    WORK_DIR.mkdir(parents=True, exist_ok=True)

    face_size = 512 if args.preview else args.face_size
    overscan = 16 if args.preview else 41
    vista_samples = 16 if args.preview else args.samples
    bake_size_ground = 1024 if args.preview else 4096
    bake_size_boulders = 1024 if args.preview else 2048
    bake_samples = 24 if args.preview else 64

    print(
        f"[2/5] Launching Blender 4.5 Cycles OptiX "
        f"({'PREVIEW' if args.preview else 'PRODUCTION'}: "
        f"6x {face_size}px @ {vista_samples} spp, ground bake {bake_size_ground}px)...",
        flush=True,
    )
    blender_cmd = [
        str(BLENDER_EXE),
        "--background",
        "--factory-startup",
        "--python", str(Path(__file__).resolve()),
        "--",
        "--in-blender",
        "--manifest", str(CACHE_DIR / "manifest.json"),
        "--work-dir", str(WORK_DIR),
        "--hdr-out", str(PREMIERE_OUT_DIR / "house.hdr"),
        "--face-size", str(face_size),
        "--overscan", str(overscan),
        "--vista-samples", str(vista_samples),
        "--bake-ground", str(bake_size_ground),
        "--bake-boulders", str(bake_size_boulders),
        "--bake-samples", str(bake_samples),
    ]
    if args.preview:
        blender_cmd.append("--preview")
    if args.skip_vista:
        blender_cmd.append("--skip-vista")
    if args.skip_bake:
        blender_cmd.append("--skip-bake")

    subprocess.run(blender_cmd, check=True)

    if not args.skip_vista:
        out_env = WORK_DIR / "preview-vista" if args.preview else ENV_OUT_DIR
        print(f"[3/5] Encoding 6 cubemap faces -> {out_env}...", flush=True)
        postprocess_cubemap(WORK_DIR / "raw_faces", out_env, face_size, overscan, quality=2)
        total_face_bytes = 0
        for face in FACES:
            p = out_env / f"{face}.jpg"
            w, h = jpeg_dimensions(p)
            b = p.stat().st_size
            total_face_bytes += b
            print(f"      {face}.jpg: {w}x{h}, {b / 1e6:.2f} MB", flush=True)
        print(f"      Total 6 faces: {total_face_bytes / 1e6:.2f} MB", flush=True)

    if not args.skip_bake:
        out_glb = WORK_DIR / "preview_stage.glb" if args.preview else PREMIERE_OUT_DIR / "stage.glb"
        print(f"[4/5] Compressing Cycles-baked GLB with meshopt -> {out_glb}...", flush=True)
        postprocess_glb(WORK_DIR / "stage_raw.glb", out_glb)
        tris = inspect_glb_triangles(out_glb)
        print(f"      stage.glb: {tris:,} triangles, {out_glb.stat().st_size / 1e6:.2f} MB", flush=True)

    hdr_path = PREMIERE_OUT_DIR / "house.hdr"
    if hdr_path.is_file():
        print(f"[5/5] house.hdr: {hdr_path.stat().st_size / 1e6:.2f} MB", flush=True)

    print(f"Done in {time.time() - t0:.1f}s!", flush=True)


# =============================================================================
# PART 2: BLENDER 4.5 CYCLES OPTIX SCENE, VISTA RENDER & FOREGROUND BAKE
# =============================================================================

def shore_radius_factor(angle_gl: float) -> float:
    """Exact match to SHORE_FADE_GLSL in ar/xr/objects/stage/cinema-dome.js."""
    return (
        1.0
        + 0.055 * math.sin(angle_gl * 3.0 + 0.4)
        + 0.038 * math.cos(angle_gl * 5.0 - 1.1)
        + 0.022 * math.sin(angle_gl * 7.0 + 2.0)
    )


def run_in_blender(argv: list[str]) -> None:
    import bpy
    import bmesh
    from mathutils import Matrix, Vector, noise

    parser = argparse.ArgumentParser()
    parser.add_argument("--in-blender", action="store_true")
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--work-dir", required=True)
    parser.add_argument("--hdr-out", required=True)
    parser.add_argument("--face-size", type=int, default=4096)
    parser.add_argument("--overscan", type=int, default=41)
    parser.add_argument("--vista-samples", type=int, default=72)
    parser.add_argument("--bake-ground", type=int, default=4096)
    parser.add_argument("--bake-boulders", type=int, default=2048)
    parser.add_argument("--bake-samples", type=int, default=64)
    parser.add_argument("--preview", action="store_true")
    parser.add_argument("--skip-vista", action="store_true")
    parser.add_argument("--skip-bake", action="store_true")
    args = parser.parse_args(argv)

    manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    work_dir = Path(args.work_dir)
    raw_faces_dir = work_dir / "raw_faces"
    raw_faces_dir.mkdir(parents=True, exist_ok=True)
    bake_dir = work_dir / "bakes"
    bake_dir.mkdir(parents=True, exist_ok=True)

    # -------------------------------------------------------------------------
    # Reset scene & configure Cycles OptiX GPU + AgX Punchy
    # -------------------------------------------------------------------------
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "GPU"

    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "OPTIX"
    prefs.get_devices()
    optix_found = False
    for dev in prefs.devices:
        use_dev = dev.type == "OPTIX"
        dev.use = use_dev
        if use_dev:
            optix_found = True
            print(f"  [Cycles] Using OptiX device: {dev.name}", flush=True)
    if not optix_found:
        prefs.compute_device_type = "CUDA"
        prefs.get_devices()
        for dev in prefs.devices:
            dev.use = dev.type == "CUDA"

    scene.cycles.use_denoising = True
    scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.cycles.denoising_input_passes = "RGB_ALBEDO_NORMAL"
    scene.cycles.use_auto_tile = True
    scene.cycles.tile_size = 1024
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.014
    scene.cycles.max_bounces = 8
    scene.cycles.diffuse_bounces = 4
    scene.cycles.glossy_bounces = 4
    scene.cycles.transmission_bounces = 6
    scene.cycles.transparent_max_bounces = 12
    scene.cycles.volume_bounces = 0
    scene.cycles.sample_clamp_direct = 18.0
    scene.cycles.sample_clamp_indirect = 8.0
    scene.cycles.seed = 42

    # Filmic AgX Punchy color management (shared identically by vista + bakes!)
    scene.view_settings.view_transform = "AgX"
    try:
        scene.view_settings.look = "AgX - Punchy"
    except Exception:
        scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.02
    scene.view_settings.gamma = 1.0

    vista_col = bpy.data.collections.new("VistaWorld")
    fg_col = bpy.data.collections.new("ForegroundStage")
    scene.collection.children.link(vista_col)
    scene.collection.children.link(fg_col)

    def link_only(obj, col):
        for c in list(obj.users_collection):
            c.objects.unlink(obj)
        col.objects.link(obj)

    def load_image(path_str: str, colorspace: str = "sRGB"):
        img = bpy.data.images.load(path_str, check_existing=True)
        img.colorspace_settings.name = colorspace
        return img

    # -------------------------------------------------------------------------
    # World Sky: 8K Poly Haven Pure Sky HDRI + Golden-Hour Alpine Sun
    # -------------------------------------------------------------------------
    world = bpy.data.worlds.new("AlpineSkyWorld")
    scene.world = world
    world.use_nodes = True
    wnodes = world.node_tree.nodes
    wlinks = world.node_tree.links
    wnodes.clear()

    n_out = wnodes.new("ShaderNodeOutputWorld")
    n_bg = wnodes.new("ShaderNodeBackground")
    n_bg.inputs["Strength"].default_value = 1.35
    n_env = wnodes.new("ShaderNodeTexEnvironment")
    n_env.image = load_image(manifest["hdri"]["path"], "Linear Rec.709")
    n_map = wnodes.new("ShaderNodeMapping")
    # Rotate sky so bright warm sky glow sits cleanly on the upper-right of the forward vista (+Y_b)
    n_map.inputs["Rotation"].default_value = (0.0, 0.0, math.radians(-145.0))
    n_tc = wnodes.new("ShaderNodeTexCoord")

    n_hsv = wnodes.new("ShaderNodeHueSaturation")
    n_hsv.inputs["Saturation"].default_value = 1.15
    n_hsv.inputs["Value"].default_value = 1.06

    wlinks.new(n_tc.outputs["Generated"], n_map.inputs["Vector"])
    wlinks.new(n_map.outputs["Vector"], n_env.inputs["Vector"])
    wlinks.new(n_env.outputs["Color"], n_hsv.inputs["Color"])
    wlinks.new(n_hsv.outputs["Color"], n_bg.inputs["Color"])
    wlinks.new(n_bg.outputs["Background"], n_out.inputs["Surface"])

    # Raking golden-hour alpine sun from front-right-side (+X, -Y, +Z in Blender)
    # Illuminates camera-facing slopes of the +Y_b snow peaks at a dramatic ~55° cross-angle
    # so sunlit arêtes gleam golden-white while glacial facets glow crisp cobalt-blue!
    sun_from = Vector((0.76, -0.40, 0.51)).normalized()
    sun_data = bpy.data.lights.new("AlpineSun", type="SUN")
    sun_data.energy = 5.4
    sun_data.color = (1.0, 0.90, 0.74)
    sun_data.angle = math.radians(0.70)
    sun_obj = bpy.data.objects.new("AlpineSun", sun_data)
    sun_obj.rotation_euler = (-sun_from).to_track_quat("-Z", "Y").to_euler()
    vista_col.objects.link(sun_obj)

    # -------------------------------------------------------------------------
    # Helper: Import Poly Haven glTF assets cleanly & normalize to exact height
    # -------------------------------------------------------------------------
    def import_gltf_meshes(gltf_path: str, prefix: str) -> list:
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=gltf_path)
        imported = [o for o in bpy.data.objects if o not in before]
        meshes = [o for o in imported if o.type == "MESH"]
        bpy.context.view_layer.update()
        for m in meshes:
            mw = m.matrix_world.copy()
            m.parent = None
            m.matrix_world = mw
            m.name = f"{prefix}_{m.name}"
            for poly in m.data.polygons:
                poly.use_smooth = True
        for o in imported:
            if o.type != "MESH":
                bpy.data.objects.remove(o, do_unlink=True)
        return meshes

    def normalize_mesh_unit_height(obj, target_height: float = 1.0):
        bpy.context.view_layer.update()
        bb = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
        cx = 0.5 * (min(p.x for p in bb) + max(p.x for p in bb))
        cy = 0.5 * (min(p.y for p in bb) + max(p.y for p in bb))
        min_z = min(p.z for p in bb)
        h_cur = max(0.01, max(p.z for p in bb) - min_z)
        sc = target_height / h_cur
        for v in obj.data.vertices:
            wp = obj.matrix_world @ v.co
            v.co = Vector(((wp.x - cx) * sc, (wp.y - cy) * sc, (wp.z - min_z) * sc))
        obj.location = (0.0, 0.0, 0.0)
        obj.rotation_euler = (0.0, 0.0, 0.0)
        obj.scale = (1.0, 1.0, 1.0)
        obj.data.update()

    # -------------------------------------------------------------------------
    # Razor-Sharp Glaciated Alpine Amphitheater & Crystal Mirror Lake Basin
    # -------------------------------------------------------------------------
    def fbm_ridged(x: float, y: float, octaves: int = 7, lac: float = 2.12, gain: float = 0.52) -> float:
        amp = 1.0
        freq = 1.0
        weight = 1.0
        total = 0.0
        norm = 0.0
        for _ in range(octaves):
            n = noise.noise(Vector((x * freq, y * freq, 2.13)))
            signal = 1.0 - abs(n)
            # Cubed ridge sharpness produces authentic glaciated alpine arêtes & cirques
            signal = (signal * signal * (0.45 + 0.55 * signal)) * weight
            weight = max(0.20, min(1.0, signal * 2.1))
            total += signal * amp
            norm += amp
            freq *= lac
            amp *= gain
        return total / max(norm, 1e-6)

    def fbm_standard(x: float, y: float, octaves: int = 4) -> float:
        amp = 1.0
        freq = 1.0
        total = 0.0
        norm = 0.0
        for _ in range(octaves):
            total += (0.5 + 0.5 * noise.noise(Vector((x * freq + 17.3, y * freq - 9.1, 4.2)))) * amp
            norm += amp
            freq *= 2.05
            amp *= 0.5
        return total / max(norm, 1e-6)

    def valley_height(x: float, y: float) -> float:
        r = math.hypot(x, y)
        if r < 24.0:
            return -0.8 - 0.08 * r

        theta = math.atan2(y, x)  # +pi/2 = straight ahead (+Y_b = -Z_gl)
        fwd_cos = math.sin(theta)
        side_abs = abs(math.cos(theta))

        # Expansive panoramic alpine mirror lake: ~195m long ahead, ~82m flanks, ~105m behind
        shore_r = (
            96.0
            + 98.0 * (max(0.0, fwd_cos) ** 1.45)
            - 18.0 * (side_abs ** 1.35)
            + 18.0 * math.sin(theta * 3.0 + 0.5)
            + 10.0 * math.cos(theta * 5.0 - 0.8)
        )
        shore_r = max(68.0, shore_r)

        if r < shore_r - 18.0:
            return -2.5 - 12.0 * min(1.0, (r - 24.0) / 90.0)

        t_land = max(0.0, (r - (shore_r - 18.0)) / 34.0)
        land_env = t_land * t_land / (1.0 + t_land * t_land)

        # Crisp glacial arêtes + secondary spur ridges + fine craggy strata
        ridge_macro = fbm_ridged(x * 0.0036 + 3.1, y * 0.0036 - 1.7, octaves=7)
        ridge_crag = fbm_ridged(x * 0.015 - 5.4, y * 0.015 + 8.2, octaves=5)
        rolling = fbm_standard(x * 0.0055, y * 0.0055, octaves=4)

        d_shore = max(0.0, r - shore_r)
        base_rise = (
            14.0 * (1.0 - math.exp(-d_shore / 52.0))
            + 0.14 * (d_shore ** 1.05)
        )

        # Sculpted pyramidal/ridged alpine horns (sharp glacial spires, NOT round blobs!)
        peaks = 0.0
        peak_specs = [
            # (cx, cy, height_m, rx, ry, ridge_angle_rad, anisotropy)
            # Hero grand central snow spire (Xia-Ta / Matterhorn-class glacial horn!)
            ( 24.0, 565.0, 232.0, 185.0, 130.0,  0.22, 1.35),
            # Left dramatic serrated snow horn
            (-195.0, 470.0, 212.0, 165.0, 125.0, -0.45, 1.30),
            # Right sunlit alpine peak catching golden cross-light
            ( 230.0, 445.0, 205.0, 160.0, 125.0,  0.48, 1.30),
            # Far left secondary snowy massif
            (-375.0, 275.0, 168.0, 170.0, 135.0, -0.75, 1.20),
            # Far right sunlit snowy massif
            ( 385.0, 255.0, 164.0, 170.0, 135.0,  0.80, 1.20),
            # Midground emerald Guilin-inspired lakeside rocky headlands (left & right!)
            (-138.0, 195.0,  62.0,  68.0,  54.0,  0.35, 1.25),
            ( 146.0, 182.0,  58.0,  66.0,  52.0, -0.30, 1.25),
            # Left & right pine-forested valley walls
            (-325.0, -35.0, 128.0, 155.0, 140.0,  1.25, 1.15),
            ( 335.0, -45.0, 124.0, 155.0, 140.0, -1.20, 1.15),
            # Rear sunlit alpine snow amphitheater (-Y_b)
            (-175.0, -400.0, 154.0, 175.0, 145.0,  0.40, 1.25),
            ( 170.0, -415.0, 158.0, 175.0, 145.0, -0.40, 1.25),
            (   0.0, -485.0, 176.0, 195.0, 150.0,  0.10, 1.30),
        ]
        for cx, cy, ph, rx, ry, ang, aniso in peak_specs:
            dx = x - cx
            dy = y - cy
            ca, sa = math.cos(ang), math.sin(ang)
            u = (dx * ca + dy * sa) / rx
            v = (-dx * sa + dy * ca) / ry
            # Star-like glacial arête distance metric (creates crisp ridge ribs radiating from summits!)
            dist_l2 = math.hypot(u, v)
            if dist_l2 < 2.2:
                # Subtle 3-ridge glacial spur modulation
                az = math.atan2(v, u)
                spur = 1.0 + 0.16 * abs(math.cos(az * 1.5)) + 0.10 * abs(math.sin(az * 2.5 + 0.7))
                d_eff = dist_l2 / spur
                # Sharp pyramidal horn profile instead of soft bell curve
                horn = max(0.0, 1.0 - 0.52 * d_eff) * math.exp(-0.68 * d_eff * d_eff)
                peaks += ph * (horn ** 1.15) * (0.58 + 0.65 * ridge_macro + 0.18 * ridge_crag)

        h_land = (
            base_rise * (0.46 + 0.85 * ridge_macro + 0.22 * ridge_crag)
            + peaks
            + 9.0 * rolling * min(1.0, d_shore / 45.0)
        )
        return -4.2 * (1.0 - land_env) + (h_land - 0.35) * land_env

    # -------------------------------------------------------------------------
    # Build High-Res Alpine Valley Terrain Mesh (480 x 200) + 4K PBR Shader
    # -------------------------------------------------------------------------
    print("  [Scene] Sculpting razor-sharp glaciated snow peaks & emerald lake valley...", flush=True)
    n_ang = 440 if not args.preview else 300
    n_rad = 190 if not args.preview else 140
    bm = bmesh.new()
    rings = []
    for ir in range(n_rad):
        u = ir / (n_rad - 1)
        r = 20.0 + 820.0 * (u ** 1.68)
        ring = []
        for ia in range(n_ang):
            a = (ia / n_ang) * math.tau
            x = r * math.cos(a)
            y = r * math.sin(a)
            z = valley_height(x, y)
            ring.append(bm.verts.new((x, y, z)))
        rings.append(ring)

    for ir in range(n_rad - 1):
        r0 = rings[ir]
        r1 = rings[ir + 1]
        for ia in range(n_ang):
            ia_next = (ia + 1) % n_ang
            bm.faces.new((r0[ia], r1[ia], r1[ia_next], r0[ia_next]))

    bm.normal_update()
    for f in bm.faces:
        if f.normal.z < 0.0:
            f.normal_flip()
    bm.normal_update()

    terrain_mesh = bpy.data.meshes.new("AlpineValleyMesh")
    bm.to_mesh(terrain_mesh)
    bm.free()
    for p in terrain_mesh.polygons:
        p.use_smooth = True

    terrain_obj = bpy.data.objects.new("AlpineValley", terrain_mesh)
    vista_col.objects.link(terrain_obj)

    # High-contrast 4K PBR Mountain Shader:
    #   - Lush deep alpine emerald-conifer meadows along lower lake slopes
    #   - Dramatic dark charcoal-slate granite cliffs slicing through upper ridges (N.z < 0.68)
    #   - Dazzling sunlit crisp alpine snowfields on upper ledges, summits & couloirs!
    mat_terrain = bpy.data.materials.new("AlpineTerrainMat")
    mat_terrain.use_nodes = True
    tn = mat_terrain.node_tree.nodes
    tl = mat_terrain.node_tree.links
    tn.clear()

    t_out = tn.new("ShaderNodeOutputMaterial")
    t_bsdf = tn.new("ShaderNodeBsdfPrincipled")
    t_bsdf.inputs["Specular IOR Level"].default_value = 0.35
    tl.new(t_bsdf.outputs["BSDF"], t_out.inputs["Surface"])

    t_geom = tn.new("ShaderNodeNewGeometry")
    t_sep_pos = tn.new("ShaderNodeSeparateXYZ")
    t_sep_nor = tn.new("ShaderNodeSeparateXYZ")
    tl.new(t_geom.outputs["Position"], t_sep_pos.inputs["Vector"])
    tl.new(t_geom.outputs["Normal"], t_sep_nor.inputs["Vector"])

    def add_box_pbr_layer(tex_id: str, scale: float, tint: tuple, rough_bias: float = 0.0):
        paths = manifest["textures"][tex_id]
        n_m = tn.new("ShaderNodeMapping")
        n_m.inputs["Scale"].default_value = (scale, scale, scale)
        tl.new(t_geom.outputs["Position"], n_m.inputs["Vector"])

        n_diff = tn.new("ShaderNodeTexImage")
        n_diff.image = load_image(paths["diff"], "sRGB")
        n_diff.projection = "BOX"
        n_diff.projection_blend = 0.25
        tl.new(n_m.outputs["Vector"], n_diff.inputs["Vector"])

        n_tint = tn.new("ShaderNodeMix")
        n_tint.data_type = "RGBA"
        n_tint.blend_type = "MULTIPLY"
        n_tint.inputs["Factor"].default_value = 1.0
        n_tint.inputs[7].default_value = (tint[0], tint[1], tint[2], 1.0)
        tl.new(n_diff.outputs["Color"], n_tint.inputs[6])

        n_rough = tn.new("ShaderNodeTexImage")
        n_rough.image = load_image(paths["rough"], "Non-Color")
        n_rough.projection = "BOX"
        n_rough.projection_blend = 0.25
        tl.new(n_m.outputs["Vector"], n_rough.inputs["Vector"])

        n_radd = tn.new("ShaderNodeMath")
        n_radd.operation = "ADD"
        n_radd.use_clamp = True
        n_radd.inputs[1].default_value = rough_bias
        tl.new(n_rough.outputs["Color"], n_radd.inputs[0])

        n_nor = tn.new("ShaderNodeTexImage")
        n_nor.image = load_image(paths["nor"], "Non-Color")
        n_nor.projection = "BOX"
        n_nor.projection_blend = 0.25
        tl.new(n_m.outputs["Vector"], n_nor.inputs["Vector"])

        return n_tint.outputs[2], n_radd.outputs[0], n_nor.outputs["Color"]

    # Rich deep alpine emerald meadow, dramatic dark alpine granite, dazzling crisp snow!
    meadow_col, meadow_r, meadow_n = add_box_pbr_layer("aerial_grass_rock", 0.036, (0.28, 0.58, 0.24), 0.16)
    rock_col, rock_r, rock_n = add_box_pbr_layer("rock_face_03", 0.018, (0.34, 0.38, 0.44), 0.10)
    snow_col, snow_r, snow_n = add_box_pbr_layer("snow_02", 0.024, (1.04, 1.06, 1.10), -0.14)

    # Multi-scale fractal rock strata noise to carve authentic geological veins & snow patches
    n_noise = tn.new("ShaderNodeTexNoise")
    n_noise.inputs["Scale"].default_value = 0.015
    n_noise.inputs["Detail"].default_value = 8.0
    n_noise.inputs["Roughness"].default_value = 0.66
    tl.new(t_geom.outputs["Position"], n_noise.inputs["Vector"])

    n_noff = tn.new("ShaderNodeMapRange")
    n_noff.inputs["From Min"].default_value = 0.25
    n_noff.inputs["From Max"].default_value = 0.75
    n_noff.inputs["To Min"].default_value = -26.0
    n_noff.inputs["To Max"].default_value = 26.0
    tl.new(n_noise.outputs["Fac"], n_noff.inputs["Value"])

    n_z_pert = tn.new("ShaderNodeMath")
    n_z_pert.operation = "ADD"
    tl.new(t_sep_pos.outputs["Z"], n_z_pert.inputs[0])
    tl.new(n_noff.outputs["Result"], n_z_pert.inputs[1])

    # Granite cliff rock on steeper slopes (N.z < 0.80) OR above treeline (z > 46m)
    n_steep = tn.new("ShaderNodeMapRange")
    n_steep.inputs["From Min"].default_value = 0.74
    n_steep.inputs["From Max"].default_value = 0.88
    n_steep.inputs["To Min"].default_value = 1.0
    n_steep.inputs["To Max"].default_value = 0.0
    tl.new(t_sep_nor.outputs["Z"], n_steep.inputs["Value"])

    n_hi_rock = tn.new("ShaderNodeMapRange")
    n_hi_rock.inputs["From Min"].default_value = 42.0
    n_hi_rock.inputs["From Max"].default_value = 72.0
    n_hi_rock.inputs["To Min"].default_value = 0.0
    n_hi_rock.inputs["To Max"].default_value = 1.0
    tl.new(n_z_pert.outputs["Value"], n_hi_rock.inputs["Value"])

    n_rock_mask = tn.new("ShaderNodeMath")
    n_rock_mask.operation = "MAXIMUM"
    n_rock_mask.use_clamp = True
    tl.new(n_steep.outputs["Result"], n_rock_mask.inputs[0])
    tl.new(n_hi_rock.outputs["Result"], n_rock_mask.inputs[1])

    # High-contrast alpine snowline:
    # Dazzling sunlit snow blankets the summits & upper ridges (z > 54m) while steep dark granite arêtes slice through!
    n_snow_z = tn.new("ShaderNodeMapRange")
    n_snow_z.inputs["From Min"].default_value = 52.0
    n_snow_z.inputs["From Max"].default_value = 90.0
    n_snow_z.inputs["To Min"].default_value = 0.0
    n_snow_z.inputs["To Max"].default_value = 1.0
    tl.new(n_z_pert.outputs["Value"], n_snow_z.inputs["Value"])

    # Perturb slope threshold slightly with fractal noise so granite ridges break organically through snow!
    n_sl_noise = tn.new("ShaderNodeMapRange")
    n_sl_noise.inputs["From Min"].default_value = 0.30
    n_sl_noise.inputs["From Max"].default_value = 0.70
    n_sl_noise.inputs["To Min"].default_value = -0.10
    n_sl_noise.inputs["To Max"].default_value = 0.10
    tl.new(n_noise.outputs["Fac"], n_sl_noise.inputs["Value"])

    n_nz_pert = tn.new("ShaderNodeMath")
    n_nz_pert.operation = "ADD"
    tl.new(t_sep_nor.outputs["Z"], n_nz_pert.inputs[0])
    tl.new(n_sl_noise.outputs["Result"], n_nz_pert.inputs[1])

    n_snow_slope = tn.new("ShaderNodeMapRange")
    n_snow_slope.inputs["From Min"].default_value = 0.44
    n_snow_slope.inputs["From Max"].default_value = 0.66
    n_snow_slope.inputs["To Min"].default_value = 0.0
    n_snow_slope.inputs["To Max"].default_value = 1.0
    tl.new(n_nz_pert.outputs["Value"], n_snow_slope.inputs["Value"])

    n_snow_mask = tn.new("ShaderNodeMath")
    n_snow_mask.operation = "MULTIPLY"
    n_snow_mask.use_clamp = True
    tl.new(n_snow_z.outputs["Result"], n_snow_mask.inputs[0])
    tl.new(n_snow_slope.outputs["Result"], n_snow_mask.inputs[1])

    def mix_rgba(fac_out, a_out, b_out):
        m = tn.new("ShaderNodeMix")
        m.data_type = "RGBA"
        tl.new(fac_out, m.inputs["Factor"])
        tl.new(a_out, m.inputs[6])
        tl.new(b_out, m.inputs[7])
        return m.outputs[2]

    def mix_float(fac_out, a_out, b_out):
        m = tn.new("ShaderNodeMix")
        m.data_type = "FLOAT"
        tl.new(fac_out, m.inputs["Factor"])
        tl.new(a_out, m.inputs[2])
        tl.new(b_out, m.inputs[3])
        return m.outputs[0]

    mr_col = mix_rgba(n_rock_mask.outputs["Value"], meadow_col, rock_col)
    final_col = mix_rgba(n_snow_mask.outputs["Value"], mr_col, snow_col)

    mr_r = mix_float(n_rock_mask.outputs["Value"], meadow_r, rock_r)
    final_r = mix_float(n_snow_mask.outputs["Value"], mr_r, snow_r)

    mr_n = mix_rgba(n_rock_mask.outputs["Value"], meadow_n, rock_n)
    final_n = mix_rgba(n_snow_mask.outputs["Value"], mr_n, snow_n)

    # Extra procedural rock crag bump layered on top of 4K normal map for razor-sharp 16K mountain texture!
    n_nmap = tn.new("ShaderNodeNormalMap")
    n_nmap.inputs["Strength"].default_value = 1.15
    tl.new(final_n, n_nmap.inputs["Color"])

    n_crag_tex = tn.new("ShaderNodeTexNoise")
    n_crag_tex.inputs["Scale"].default_value = 0.09
    n_crag_tex.inputs["Detail"].default_value = 10.0
    n_crag_tex.inputs["Roughness"].default_value = 0.68
    tl.new(t_geom.outputs["Position"], n_crag_tex.inputs["Vector"])

    n_crag_bump = tn.new("ShaderNodeBump")
    n_crag_bump.inputs["Strength"].default_value = 0.45
    n_crag_bump.inputs["Distance"].default_value = 1.8
    tl.new(n_crag_tex.outputs["Fac"], n_crag_bump.inputs["Height"])
    tl.new(n_nmap.outputs["Normal"], n_crag_bump.inputs["Normal"])

    # Gentle alpine atmospheric blue-depth lift on far ranges (> 320m)
    n_len = tn.new("ShaderNodeVectorMath")
    n_len.operation = "LENGTH"
    tl.new(t_geom.outputs["Position"], n_len.inputs[0])

    n_aerial = tn.new("ShaderNodeMapRange")
    n_aerial.inputs["From Min"].default_value = 320.0
    n_aerial.inputs["From Max"].default_value = 840.0
    n_aerial.inputs["To Min"].default_value = 0.0
    n_aerial.inputs["To Max"].default_value = 0.20
    tl.new(n_len.outputs["Value"], n_aerial.inputs["Value"])

    n_haze_mix = tn.new("ShaderNodeMix")
    n_haze_mix.data_type = "RGBA"
    n_haze_mix.inputs[7].default_value = (0.56, 0.74, 0.96, 1.0)
    tl.new(n_aerial.outputs["Result"], n_haze_mix.inputs["Factor"])
    tl.new(final_col, n_haze_mix.inputs[6])

    tl.new(n_haze_mix.outputs[2], t_bsdf.inputs["Base Color"])
    tl.new(final_r, t_bsdf.inputs["Roughness"])
    tl.new(n_crag_bump.outputs["Normal"], t_bsdf.inputs["Normal"])
    terrain_obj.data.materials.append(mat_terrain)

    # -------------------------------------------------------------------------
    # Crystal-Clear Alpine Mirror Lake (z_b = -0.08m) + Shallow Pebble Lakebed
    # -------------------------------------------------------------------------
    bm_bed = bmesh.new()
    bed_rings = []
    for ir in range(20):
        u = ir / 19.0
        r = 0.5 + 88.0 * (u ** 1.35)
        z = -0.14 - 4.4 * (u ** 1.45)
        ring = [bm_bed.verts.new((r * math.cos(ia / 64 * math.tau), r * math.sin(ia / 64 * math.tau), z)) for ia in range(64)]
        bed_rings.append(ring)
    center_v = bm_bed.verts.new((0.0, 0.0, -0.14))
    for ia in range(64):
        bm_bed.faces.new((center_v, bed_rings[0][ia], bed_rings[0][(ia + 1) % 64]))
    for ir in range(19):
        for ia in range(64):
            ia2 = (ia + 1) % 64
            bm_bed.faces.new((bed_rings[ir][ia], bed_rings[ir + 1][ia], bed_rings[ir + 1][ia2], bed_rings[ir][ia2]))
    bm_bed.normal_update()
    for f in bm_bed.faces:
        if f.normal.z < 0.0:
            f.normal_flip()
    bm_bed.normal_update()
    bed_mesh = bpy.data.meshes.new("LakeBedMesh")
    bm_bed.to_mesh(bed_mesh)
    bm_bed.free()
    bed_obj = bpy.data.objects.new("LakeBed", bed_mesh)
    vista_col.objects.link(bed_obj)

    mat_bed = bpy.data.materials.new("LakeBedMat")
    mat_bed.use_nodes = True
    bn = mat_bed.node_tree.nodes
    bl = mat_bed.node_tree.links
    bn.clear()
    b_out = bn.new("ShaderNodeOutputMaterial")
    b_bsdf = bn.new("ShaderNodeBsdfPrincipled")
    b_bsdf.inputs["Roughness"].default_value = 0.68
    b_geom = bn.new("ShaderNodeNewGeometry")
    b_map = bn.new("ShaderNodeMapping")
    b_map.inputs["Scale"].default_value = (0.35, 0.35, 0.35)
    b_img = bn.new("ShaderNodeTexImage")
    b_img.image = load_image(manifest["textures"]["river_small_rocks"]["diff"], "sRGB")
    b_img.projection = "BOX"
    b_mul = bn.new("ShaderNodeMix")
    b_mul.data_type = "RGBA"
    b_mul.blend_type = "MULTIPLY"
    b_mul.inputs["Factor"].default_value = 1.0
    b_mul.inputs[7].default_value = (0.18, 0.44, 0.44, 1.0)
    bl.new(b_geom.outputs["Position"], b_map.inputs["Vector"])
    bl.new(b_map.outputs["Vector"], b_img.inputs["Vector"])
    bl.new(b_img.outputs["Color"], b_mul.inputs[6])
    bl.new(b_mul.outputs[2], b_bsdf.inputs["Base Color"])
    bl.new(b_bsdf.outputs["BSDF"], b_out.inputs["Surface"])
    bed_obj.data.materials.append(mat_bed)

    bpy.ops.mesh.primitive_circle_add(vertices=128, radius=540.0, fill_type="NGON", location=(0.0, 0.0, -0.08))
    water_obj = bpy.context.active_object
    water_obj.name = "AlpineMirrorLake"
    link_only(water_obj, vista_col)

    mat_water = bpy.data.materials.new("AlpineMirrorLakeMat")
    mat_water.use_nodes = True
    wn = mat_water.node_tree.nodes
    wl = mat_water.node_tree.links
    wn.clear()

    w_out = wn.new("ShaderNodeOutputMaterial")
    w_geom = wn.new("ShaderNodeNewGeometry")

    w_n1 = wn.new("ShaderNodeTexNoise")
    w_n1.inputs["Scale"].default_value = 0.55
    w_n1.inputs["Detail"].default_value = 5.0
    w_n1.inputs["Roughness"].default_value = 0.44
    wl.new(w_geom.outputs["Position"], w_n1.inputs["Vector"])

    w_n2 = wn.new("ShaderNodeTexNoise")
    w_n2.inputs["Scale"].default_value = 2.8
    w_n2.inputs["Detail"].default_value = 4.0
    w_n2.inputs["Roughness"].default_value = 0.48
    wl.new(w_geom.outputs["Position"], w_n2.inputs["Vector"])

    w_nmix = wn.new("ShaderNodeMath")
    w_nmix.operation = "ADD"
    wl.new(w_n1.outputs["Fac"], w_nmix.inputs[0])
    w_n2_scale = wn.new("ShaderNodeMath")
    w_n2_scale.operation = "MULTIPLY"
    w_n2_scale.inputs[1].default_value = 0.30
    wl.new(w_n2.outputs["Fac"], w_n2_scale.inputs[0])
    wl.new(w_n2_scale.outputs["Value"], w_nmix.inputs[1])

    w_bump = wn.new("ShaderNodeBump")
    w_bump.inputs["Strength"].default_value = 0.013
    w_bump.inputs["Distance"].default_value = 0.03
    wl.new(w_nmix.outputs["Value"], w_bump.inputs["Height"])

    w_fres = wn.new("ShaderNodeFresnel")
    w_fres.inputs["IOR"].default_value = 1.333
    wl.new(w_bump.outputs["Normal"], w_fres.inputs["Normal"])

    w_len = wn.new("ShaderNodeVectorMath")
    w_len.operation = "LENGTH"
    wl.new(w_geom.outputs["Position"], w_len.inputs[0])
    w_depth_fac = wn.new("ShaderNodeMapRange")
    w_depth_fac.inputs["From Min"].default_value = 7.5
    w_depth_fac.inputs["From Max"].default_value = 80.0
    wl.new(w_len.outputs["Value"], w_depth_fac.inputs["Value"])

    # Crystal alpine turquoise-emerald lake water body
    w_body_col = wn.new("ShaderNodeMix")
    w_body_col.data_type = "RGBA"
    w_body_col.inputs[6].default_value = (0.06, 0.29, 0.29, 1.0)
    w_body_col.inputs[7].default_value = (0.020, 0.118, 0.162, 1.0)
    wl.new(w_depth_fac.outputs["Result"], w_body_col.inputs["Factor"])

    w_refract = wn.new("ShaderNodeBsdfTransparent")
    w_refract.inputs["Color"].default_value = (0.48, 0.80, 0.78, 1.0)
    w_deep = wn.new("ShaderNodeBsdfDiffuse")
    wl.new(w_body_col.outputs[2], w_deep.inputs["Color"])
    wl.new(w_bump.outputs["Normal"], w_deep.inputs["Normal"])

    w_shallow_mix = wn.new("ShaderNodeMixShader")
    w_shallow_fac = wn.new("ShaderNodeMapRange")
    w_shallow_fac.inputs["From Min"].default_value = 6.5
    w_shallow_fac.inputs["From Max"].default_value = 26.0
    w_shallow_fac.inputs["To Min"].default_value = 0.30
    w_shallow_fac.inputs["To Max"].default_value = 0.90
    wl.new(w_len.outputs["Value"], w_shallow_fac.inputs["Value"])
    wl.new(w_shallow_fac.outputs["Result"], w_shallow_mix.inputs["Fac"])
    wl.new(w_refract.outputs["BSDF"], w_shallow_mix.inputs[1])
    wl.new(w_deep.outputs["BSDF"], w_shallow_mix.inputs[2])

    w_glossy = wn.new("ShaderNodeBsdfGlossy")
    w_glossy.inputs["Color"].default_value = (0.97, 0.99, 1.0, 1.0)
    w_glossy.inputs["Roughness"].default_value = 0.011
    wl.new(w_bump.outputs["Normal"], w_glossy.inputs["Normal"])

    w_fres_boost = wn.new("ShaderNodeMapRange")
    w_fres_boost.inputs["From Min"].default_value = 0.0
    w_fres_boost.inputs["From Max"].default_value = 1.0
    w_fres_boost.inputs["To Min"].default_value = 0.18
    w_fres_boost.inputs["To Max"].default_value = 0.96
    wl.new(w_fres.outputs["Fac"], w_fres_boost.inputs["Value"])

    w_mix = wn.new("ShaderNodeMixShader")
    wl.new(w_fres_boost.outputs["Result"], w_mix.inputs["Fac"])
    wl.new(w_shallow_mix.outputs["Shader"], w_mix.inputs[1])
    wl.new(w_glossy.outputs["BSDF"], w_mix.inputs[2])
    wl.new(w_mix.outputs["Shader"], w_out.inputs["Surface"])
    water_obj.data.materials.append(mat_water)

    # -------------------------------------------------------------------------
    # Import & Instance Dense Real 3D Alpine Conifer Forest (fir_tree_01)
    # -------------------------------------------------------------------------
    print("  [Scene] Importing Poly Haven 3D fir conifer & scattering dense alpine groves...", flush=True)
    tree_proto = None
    objs = import_gltf_meshes(manifest["models"]["fir_tree_01"], "proto_fir")
    if objs:
        if len(objs) > 1:
            bpy.ops.object.select_all(action="DESELECT")
            for o in objs:
                o.select_set(True)
            bpy.context.view_layer.objects.active = objs[0]
            bpy.ops.object.join()
        tree_proto = objs[0]
        normalize_mesh_unit_height(tree_proto, target_height=11.5)
        for c in list(tree_proto.users_collection):
            c.objects.unlink(tree_proto)

    rng_state = [0x51A7A16E]

    def rand01() -> float:
        rng_state[0] = (rng_state[0] * 1664525 + 1013904223) & 0xFFFFFFFF
        return rng_state[0] / 4294967296.0

    tree_count = 0
    if tree_proto:
        target_trees = 550 if args.preview else 1450
        attempts = 0
        while tree_count < target_trees and attempts < target_trees * 28:
            attempts += 1
            a = rand01() * math.tau
            r = 68.0 + 255.0 * (rand01() ** 0.78)
            tx = r * math.cos(a)
            ty = r * math.sin(a)
            tz = valley_height(tx, ty)
            if tz < 0.50 or tz > 48.0:
                continue
            gx = (valley_height(tx + 3.0, ty) - valley_height(tx - 3.0, ty)) / 6.0
            gy = (valley_height(tx, ty + 3.0) - valley_height(tx, ty - 3.0)) / 6.0
            if math.hypot(gx, gy) > 1.15:
                continue
            inst = bpy.data.objects.new(f"Conifer_{tree_count:04d}", tree_proto.data)
            s = (0.75 + 0.95 * rand01()) * (1.0 - 0.24 * (tz / 50.0))
            inst.location = (tx, ty, tz - 0.55)
            inst.rotation_euler = (
                (rand01() - 0.5) * 0.06,
                (rand01() - 0.5) * 0.06,
                rand01() * math.tau,
            )
            inst.scale = (s, s, s * (0.90 + 0.26 * rand01()))
            vista_col.objects.link(inst)
            tree_count += 1
    print(f"  [Scene] Scattered {tree_count} real 3D fir conifer instances.", flush=True)

    # -------------------------------------------------------------------------
    # Subtle Sunlit Alpine Mist Veils nestled softly at the foot of far snow peaks
    # -------------------------------------------------------------------------
    mat_mist = bpy.data.materials.new("AlpineMistMat")
    mat_mist.use_nodes = True
    mn = mat_mist.node_tree.nodes
    ml = mat_mist.node_tree.links
    mn.clear()
    m_out = mn.new("ShaderNodeOutputMaterial")
    m_mix = mn.new("ShaderNodeMixShader")
    m_trans = mn.new("ShaderNodeBsdfTransparent")
    m_emit = mn.new("ShaderNodeEmission")
    m_emit.inputs["Color"].default_value = (1.0, 0.98, 0.94, 1.0)
    m_emit.inputs["Strength"].default_value = 1.25

    m_uv = mn.new("ShaderNodeTexCoord")
    m_sep = mn.new("ShaderNodeSeparateXYZ")
    ml.new(m_uv.outputs["UV"], m_sep.inputs["Vector"])

    m_dx = mn.new("ShaderNodeMath"); m_dx.operation = "SUBTRACT"; m_dx.inputs[1].default_value = 0.5
    m_dy = mn.new("ShaderNodeMath"); m_dy.operation = "SUBTRACT"; m_dy.inputs[1].default_value = 0.5
    ml.new(m_sep.outputs["X"], m_dx.inputs[0])
    ml.new(m_sep.outputs["Y"], m_dy.inputs[0])
    m_x2 = mn.new("ShaderNodeMath"); m_x2.operation = "MULTIPLY"
    m_y2 = mn.new("ShaderNodeMath"); m_y2.operation = "MULTIPLY"
    ml.new(m_dx.outputs["Value"], m_x2.inputs[0]); ml.new(m_dx.outputs["Value"], m_x2.inputs[1])
    ml.new(m_dy.outputs["Value"], m_y2.inputs[0]); ml.new(m_dy.outputs["Value"], m_y2.inputs[1])
    m_r2 = mn.new("ShaderNodeMath"); m_r2.operation = "ADD"
    ml.new(m_x2.outputs["Value"], m_r2.inputs[0]); ml.new(m_y2.outputs["Value"], m_r2.inputs[1])
    m_env = mn.new("ShaderNodeMapRange")
    m_env.inputs["From Min"].default_value = 0.02
    m_env.inputs["From Max"].default_value = 0.21
    m_env.inputs["To Min"].default_value = 1.0
    m_env.inputs["To Max"].default_value = 0.0
    ml.new(m_r2.outputs["Value"], m_env.inputs["Value"])

    m_noise = mn.new("ShaderNodeTexNoise")
    m_noise.inputs["Scale"].default_value = 3.0
    m_noise.inputs["Detail"].default_value = 5.0
    m_noise.inputs["Roughness"].default_value = 0.58
    ml.new(m_uv.outputs["UV"], m_noise.inputs["Vector"])

    m_nmask = mn.new("ShaderNodeMapRange")
    m_nmask.inputs["From Min"].default_value = 0.45
    m_nmask.inputs["From Max"].default_value = 0.80
    ml.new(m_noise.outputs["Fac"], m_nmask.inputs["Value"])

    m_alpha1 = mn.new("ShaderNodeMath"); m_alpha1.operation = "MULTIPLY"
    ml.new(m_env.outputs["Result"], m_alpha1.inputs[0])
    ml.new(m_nmask.outputs["Result"], m_alpha1.inputs[1])

    m_alpha = mn.new("ShaderNodeMath"); m_alpha.operation = "MULTIPLY"
    m_alpha.inputs[1].default_value = 0.14  # whisper-delicate golden alpine mist
    ml.new(m_alpha1.outputs["Value"], m_alpha.inputs[0])

    ml.new(m_alpha.outputs["Value"], m_mix.inputs["Fac"])
    ml.new(m_trans.outputs["BSDF"], m_mix.inputs[1])
    ml.new(m_emit.outputs["Emission"], m_mix.inputs[2])
    ml.new(m_mix.outputs["Shader"], m_out.inputs["Surface"])

    mist_cards = [
        (-135.0, 310.0, 26.0, 195.0, 26.0, -18.0),
        ( 145.0, 305.0, 24.0, 190.0, 24.0,  16.0),
        ( -15.0, 385.0, 36.0, 240.0, 30.0,   4.0),
    ]
    for idx, (mx, my, mz, mw, mh, myaw) in enumerate(mist_cards):
        bpy.ops.mesh.primitive_plane_add(size=1.0, location=(mx, my, mz))
        card = bpy.context.active_object
        card.name = f"MistWisp_{idx}"
        card.scale = (mw, mh, 1.0)
        card.rotation_euler = (math.radians(90.0), 0.0, math.radians(myaw))
        card.data.materials.append(mat_mist)
        card.visible_shadow = False
        link_only(card, vista_col)

    # -------------------------------------------------------------------------
    # Build Photogrammetry Foreground Terrace (r = 0..8.5m, ZERO fake grass!)
    #   - TerraceInner (r_norm = 0..6.75m, opaque, dead-flat z=0 for r<=3.0m)
    #   - TerraceShoreFade (r_norm = 6.75..8.50m, C1-smooth slope + alpha feather)
    # -------------------------------------------------------------------------
    print("  [Foreground] Building photogrammetry mossy slate terrace + 6 boulders...", flush=True)

    def smoothstep(edge0: float, edge1: float, x: float) -> float:
        t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
        return t * t * (3.0 - 2.0 * t)

    def terrace_elevation(r_norm: float, angle_gl: float) -> float:
        if r_norm <= 3.05:
            return 0.0
        # Smooth organic micro-relief peaking gently around r = 4.6m, then C1-smoothly
        # dipping across r = 5.8..8.5m down to lake water (-0.078m) with ZERO ridge kink!
        mid_env = smoothstep(3.05, 4.4, r_norm) * (1.0 - smoothstep(5.6, 7.2, r_norm))
        undul = (
            0.015 * math.sin(angle_gl * 3.0 + r_norm * 1.1)
            + 0.009 * math.cos(angle_gl * 5.0 - r_norm * 1.6)
        )
        shore_dip = -0.078 * smoothstep(5.9, 8.5, r_norm)
        return (0.018 + undul) * mid_env + shore_dip

    n_seg = 84
    r_all_steps = [
        0.38, 0.82, 1.28, 1.78, 2.28, 2.78, 3.18,
        3.68, 4.22, 4.78, 5.32, 5.85, 6.32, 6.75,
        7.08, 7.42, 7.78, 8.14, 8.50,
    ]
    split_ring_idx = r_all_steps.index(6.75)

    def uv_from_xy(x: float, y: float) -> tuple[float, float]:
        u = 0.5 + (x / 19.6) * 0.94
        v = 0.5 + (y / 19.6) * 0.94
        return (u, v)

    # Build ONE unified seamless TerraceMaster mesh so Cycles bakes a 100% seamless
    # 4K atlas with ZERO dilation border at r = 6.75m; split into TerraceInner &
    # TerraceShoreFade AFTER baking!
    bm_t = bmesh.new()
    uv_layer = bm_t.loops.layers.uv.new("UVMap")
    ring_verts = []
    for rn in r_all_steps:
        ring = []
        for ia in range(n_seg):
            a_gl = (ia / n_seg) * math.tau
            rf = shore_radius_factor(a_gl)
            contour_blend = smoothstep(2.6, 5.8, rn)
            r_actual = rn * (1.0 + (rf - 1.0) * contour_blend)
            x_b = r_actual * math.cos(a_gl)
            y_b = -r_actual * math.sin(a_gl)
            z_b = terrace_elevation(rn, a_gl)
            ring.append(bm_t.verts.new((x_b, y_b, z_b)))
        ring_verts.append(ring)

    vc = bm_t.verts.new((0.0, 0.0, 0.0))
    for ia in range(n_seg):
        ia2 = (ia + 1) % n_seg
        f = bm_t.faces.new((vc, ring_verts[0][ia2], ring_verts[0][ia]))
        f.material_index = 0
        for loop in f.loops:
            loop[uv_layer].uv = uv_from_xy(loop.vert.co.x, loop.vert.co.y)

    for ir in range(len(r_all_steps) - 1):
        r0 = ring_verts[ir]
        r1 = ring_verts[ir + 1]
        is_shore_ring = ir >= split_ring_idx
        for ia in range(n_seg):
            ia2 = (ia + 1) % n_seg
            f = bm_t.faces.new((r0[ia], r1[ia], r1[ia2], r0[ia2]))
            f.material_index = 1 if is_shore_ring else 0
            for loop in f.loops:
                loop[uv_layer].uv = uv_from_xy(loop.vert.co.x, loop.vert.co.y)

    bm_t.normal_update()
    for f in bm_t.faces:
        if f.normal.z < 0.0:
            f.normal_flip()
    bm_t.normal_update()

    terrace_mesh = bpy.data.meshes.new("TerraceMasterMesh")
    bm_t.to_mesh(terrace_mesh)
    bm_t.free()
    for p in terrace_mesh.polygons:
        p.use_smooth = True
    terrace_master = bpy.data.objects.new("TerraceMaster", terrace_mesh)
    fg_col.objects.link(terrace_master)

    # Anti-tiled Dual-Scale 4K Photogrammetry Cycles Material for Terrace:
    # Cool natural alpine slate + crisp emerald-olive moss crevices + damp lakeside pebbles!
    mat_terrace_src = bpy.data.materials.new("TerraceSourcePBR")
    mat_terrace_src.use_nodes = True
    gn = mat_terrace_src.node_tree.nodes
    gl = mat_terrace_src.node_tree.links
    gn.clear()

    g_out = gn.new("ShaderNodeOutputMaterial")
    g_bsdf = gn.new("ShaderNodeBsdfPrincipled")
    g_bsdf.inputs["Specular IOR Level"].default_value = 0.38
    gl.new(g_bsdf.outputs["BSDF"], g_out.inputs["Surface"])

    g_geom = gn.new("ShaderNodeNewGeometry")
    g_rad = gn.new("ShaderNodeVectorMath")
    g_rad.operation = "LENGTH"
    gl.new(g_geom.outputs["Position"], g_rad.inputs[0])

    # Organic low-frequency variation noise for dual-scale anti-tiling & biome transitions
    g_noise_macro = gn.new("ShaderNodeTexNoise")
    g_noise_macro.inputs["Scale"].default_value = 0.36
    g_noise_macro.inputs["Detail"].default_value = 5.0
    g_noise_macro.inputs["Roughness"].default_value = 0.60
    gl.new(g_geom.outputs["Position"], g_noise_macro.inputs["Vector"])

    g_noise_patch = gn.new("ShaderNodeTexNoise")
    g_noise_patch.inputs["Scale"].default_value = 0.72
    g_noise_patch.inputs["Detail"].default_value = 6.0
    g_noise_patch.inputs["Roughness"].default_value = 0.62
    gl.new(g_geom.outputs["Position"], g_noise_patch.inputs["Vector"])

    def g_mix_c(fac, a, b):
        m = gn.new("ShaderNodeMix"); m.data_type = "RGBA"
        gl.new(fac, m.inputs["Factor"]); gl.new(a, m.inputs[6]); gl.new(b, m.inputs[7])
        return m.outputs[2]

    def g_mix_f(fac, a, b):
        m = gn.new("ShaderNodeMix"); m.data_type = "FLOAT"
        gl.new(fac, m.inputs["Factor"]); gl.new(a, m.inputs[2]); gl.new(b, m.inputs[3])
        return m.outputs[0]

    def add_antitiled_ground_layer(tex_id: str, scale_a: float, scale_b: float, rot_b_deg: float, tint: tuple, rough_shift: float = 0.0):
        paths = manifest["textures"][tex_id]
        nm_a = gn.new("ShaderNodeMapping")
        nm_a.inputs["Scale"].default_value = (scale_a, scale_a, scale_a)
        gl.new(g_geom.outputs["Position"], nm_a.inputs["Vector"])

        nm_b = gn.new("ShaderNodeMapping")
        nm_b.inputs["Scale"].default_value = (scale_b, scale_b, scale_b)
        nm_b.inputs["Rotation"].default_value = (0.0, 0.0, math.radians(rot_b_deg))
        nm_b.inputs["Location"].default_value = (3.7, -2.3, 0.0)
        gl.new(g_geom.outputs["Position"], nm_b.inputs["Vector"])

        nd_a = gn.new("ShaderNodeTexImage"); nd_a.image = load_image(paths["diff"], "sRGB")
        nd_b = gn.new("ShaderNodeTexImage"); nd_b.image = load_image(paths["diff"], "sRGB")
        gl.new(nm_a.outputs["Vector"], nd_a.inputs["Vector"])
        gl.new(nm_b.outputs["Vector"], nd_b.inputs["Vector"])

        nr_a = gn.new("ShaderNodeTexImage"); nr_a.image = load_image(paths["rough"], "Non-Color")
        nr_b = gn.new("ShaderNodeTexImage"); nr_b.image = load_image(paths["rough"], "Non-Color")
        gl.new(nm_a.outputs["Vector"], nr_a.inputs["Vector"])
        gl.new(nm_b.outputs["Vector"], nr_b.inputs["Vector"])

        nn_a = gn.new("ShaderNodeTexImage"); nn_a.image = load_image(paths["nor"], "Non-Color")
        nn_b = gn.new("ShaderNodeTexImage"); nn_b.image = load_image(paths["nor"], "Non-Color")
        gl.new(nm_a.outputs["Vector"], nn_a.inputs["Vector"])
        gl.new(nm_b.outputs["Vector"], nn_b.inputs["Vector"])

        n_blend = gn.new("ShaderNodeMapRange")
        n_blend.inputs["From Min"].default_value = 0.34
        n_blend.inputs["From Max"].default_value = 0.66
        gl.new(g_noise_macro.outputs["Fac"], n_blend.inputs["Value"])

        d_mix = g_mix_c(n_blend.outputs["Result"], nd_a.outputs["Color"], nd_b.outputs["Color"])
        r_mix = g_mix_f(n_blend.outputs["Result"], nr_a.outputs["Color"], nr_b.outputs["Color"])
        n_mix = g_mix_c(n_blend.outputs["Result"], nn_a.outputs["Color"], nn_b.outputs["Color"])

        nt = gn.new("ShaderNodeMix")
        nt.data_type = "RGBA"
        nt.blend_type = "MULTIPLY"
        nt.inputs["Factor"].default_value = 1.0
        nt.inputs[7].default_value = (tint[0], tint[1], tint[2], 1.0)
        gl.new(d_mix, nt.inputs[6])

        nra = gn.new("ShaderNodeMath")
        nra.operation = "ADD"
        nra.use_clamp = True
        nra.inputs[1].default_value = rough_shift
        gl.new(r_mix, nra.inputs[0])

        return nt.outputs[2], nra.outputs[0], n_mix

    # Cool wet alpine slate clearing + rich deep-emerald moss rim + dark wet lakeside cobbles!
    # Harmonizes seamlessly with the turquoise mirror lake & snow peaks while making the dancer pop!
    slate_c, slate_r, slate_n = add_antitiled_ground_layer("rock_pitted_mossy", 0.42, 0.28, 47.0, (0.44, 0.50, 0.52), 0.10)
    moss_c, moss_r, moss_n = add_antitiled_ground_layer("rock_pitted_mossy", 0.34, 0.22, 33.0, (0.30, 0.48, 0.30), 0.10)
    peb_c, peb_r, peb_n = add_antitiled_ground_layer("river_small_rocks", 0.44, 0.31, 49.0, (0.26, 0.40, 0.42), -0.05)

    g_noff = gn.new("ShaderNodeMapRange")
    g_noff.inputs["From Min"].default_value = 0.25
    g_noff.inputs["From Max"].default_value = 0.75
    g_noff.inputs["To Min"].default_value = -1.35
    g_noff.inputs["To Max"].default_value = 1.35
    gl.new(g_noise_patch.outputs["Fac"], g_noff.inputs["Value"])

    g_r_pert = gn.new("ShaderNodeMath")
    g_r_pert.operation = "ADD"
    gl.new(g_rad.outputs["Value"], g_r_pert.inputs[0])
    gl.new(g_noff.outputs["Result"], g_r_pert.inputs[1])

    # Cool alpine slate clearing in center (r < 2.6m), weaving organically into mossy alpine rock (2.4..5.6m)
    g_moss_fac = gn.new("ShaderNodeMapRange")
    g_moss_fac.inputs["From Min"].default_value = 2.2
    g_moss_fac.inputs["From Max"].default_value = 5.4
    gl.new(g_r_pert.outputs["Value"], g_moss_fac.inputs["Value"])

    # Damp lakeside river cobbles transitioning cleanly into the turquoise mirror lake (5.6..7.8m)
    g_peb_fac = gn.new("ShaderNodeMapRange")
    g_peb_fac.inputs["From Min"].default_value = 5.5
    g_peb_fac.inputs["From Max"].default_value = 7.7
    gl.new(g_r_pert.outputs["Value"], g_peb_fac.inputs["Value"])

    c2 = g_mix_c(g_moss_fac.outputs["Result"], slate_c, moss_c)
    c3 = g_mix_c(g_peb_fac.outputs["Result"], c2, peb_c)

    r2 = g_mix_f(g_moss_fac.outputs["Result"], slate_r, moss_r)
    r3 = g_mix_f(g_peb_fac.outputs["Result"], r2, peb_r)

    n2 = g_mix_c(g_moss_fac.outputs["Result"], slate_n, moss_n)
    n3 = g_mix_c(g_peb_fac.outputs["Result"], n2, peb_n)

    g_nmap = gn.new("ShaderNodeNormalMap")
    g_nmap.inputs["Strength"].default_value = 1.15
    gl.new(n3, g_nmap.inputs["Color"])

    gl.new(c3, g_bsdf.inputs["Base Color"])
    gl.new(r3, g_bsdf.inputs["Roughness"])
    gl.new(g_nmap.outputs["Normal"], g_bsdf.inputs["Normal"])

    terrace_master.data.materials.append(mat_terrace_src)
    terrace_master.data.materials.append(mat_terrace_src)

    # -------------------------------------------------------------------------
    # Import & Place 6 Real Poly Haven Photogrammetry 3D Boulders (r = 4.5..7.2m)
    #   + Also place 8 grounded lakeside shoreline boulders in VistaWorld!
    # -------------------------------------------------------------------------
    boulder_sources = []
    for bid in ("boulder_01", "rock_moss_set_02", "rock_07"):
        objs = import_gltf_meshes(manifest["models"][bid], f"fg_{bid}")
        objs.sort(
            key=lambda o: max(o.dimensions.x, 0.01) * max(o.dimensions.y, 0.01) * max(o.dimensions.z, 0.01),
            reverse=True,
        )
        for o in objs:
            for c in list(o.users_collection):
                c.objects.unlink(o)
        if bid == "rock_moss_set_02":
            boulder_sources.extend(objs[:3])
        elif objs:
            boulder_sources.append(objs[0])

    # Place grounded cool-grey mossy photogrammetry boulders half-submerged along distant lake shoreline
    shore_boulder_spots = [
        (0, -82.0,  66.0, 4.4,  25.0),
        (1,  88.0,  62.0, 4.8, -55.0),
        (2, -96.0, 128.0, 5.5,  72.0),
        (0, 102.0, 122.0, 5.2, -110.0),
    ]
    for idx, (sidx, sx, sy, sh, syaw) in enumerate(shore_boulder_spots):
        src = boulder_sources[sidx % len(boulder_sources)]
        sb = bpy.data.objects.new(f"ShoreBoulder_{idx}", src.data)
        bb = [src.matrix_world @ Vector(c) for c in src.bound_box]
        h_cur = max(0.1, max(p.z for p in bb) - min(p.z for p in bb))
        sc = sh / h_cur
        sb.location = (sx, sy, -1.1)  # firmly seated into lake shoreline
        sb.rotation_euler = (0.0, 0.0, math.radians(syaw))
        sb.scale = (sc, sc, sc)
        vista_col.objects.link(sb)

    # 6 Foreground Terrace Photogrammetry Boulders (r = 4.4..7.2m, clear central clearing & sightline!)
    # Uses verified mossy photogrammetry scans (boulder_01 + 3 distinct rocks from rock_moss_set_02).
    boulder_layout = [
        # (source_idx, x_b, y_b, target_height_m, yaw_deg, sink_m)
        (1, -4.35,  3.75, 0.78,  32.0, 0.17),  # Left-front mossy boulder
        (2,  4.55,  3.55, 0.84, -22.0, 0.21),  # Right-front mossy boulder (seated deeper & flush)
        (3, -5.65,  0.55, 0.90,  86.0, 0.18),  # Left-flank mossy boulder
        (0,  5.70, -0.45, 0.74, -112.0, 0.17), # Right-flank lichen boulder_01
        (2, -4.75, -3.55, 0.62, 145.0, 0.15),  # Left-rear mossy boulder
        (1,  4.80, -3.65, 0.56, -155.0, 0.15), # Right-rear mossy stone
    ]

    placed_boulders = []
    for idx, (sidx, bx, by, target_h, yaw_deg, sink) in enumerate(boulder_layout):
        src = boulder_sources[sidx % len(boulder_sources)]
        b_obj = src.copy()
        b_obj.data = src.data.copy()
        b_obj.name = f"Boulder_{idx:02d}"
        fg_col.objects.link(b_obj)

        normalize_mesh_unit_height(b_obj, target_height=target_h)
        if not b_obj.data.uv_layers:
            b_obj.data.uv_layers.new(name="OrigUV")
        else:
            b_obj.data.uv_layers[0].name = "OrigUV"

        # Weld glTF seam duplicates & recalc outward normals BEFORE decimating!
        bm_b = bmesh.new()
        bm_b.from_mesh(b_obj.data)
        bmesh.ops.remove_doubles(bm_b, verts=bm_b.verts, dist=1e-4)
        bmesh.ops.recalc_face_normals(bm_b, faces=bm_b.faces)
        bm_b.to_mesh(b_obj.data)
        bm_b.free()

        tri_count = sum(len(p.vertices) - 2 for p in b_obj.data.polygons)
        target_tris = 2400
        if tri_count > target_tris:
            mod = b_obj.modifiers.new("Decimate", type="DECIMATE")
            mod.ratio = target_tris / float(tri_count)
            bpy.ops.object.select_all(action="DESELECT")
            b_obj.select_set(True)
            bpy.context.view_layer.objects.active = b_obj
            bpy.ops.object.modifier_apply(modifier=mod.name)

        # Unwrap EACH boulder into its own dedicated 1/3 x 1/2 tile of the 2048x2048 atlas!
        # Normalize UV bounds in pure bmesh so it NEVER shrinks into a corner in headless mode!
        b_obj.data.uv_layers.new(name="BakeUV")
        b_obj.data.uv_layers["OrigUV"].active_render = True
        b_obj.data.uv_layers.active = b_obj.data.uv_layers["BakeUV"]

        bpy.ops.object.select_all(action="DESELECT")
        b_obj.select_set(True)
        bpy.context.view_layer.objects.active = b_obj
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(angle_limit=math.radians(66.0), island_margin=0.02, scale_to_bounds=True)
        bpy.ops.object.mode_set(mode="OBJECT")

        bm_uv = bmesh.new()
        bm_uv.from_mesh(b_obj.data)
        bake_layer = bm_uv.loops.layers.uv["BakeUV"]
        us = [loop[bake_layer].uv.x for f in bm_uv.faces for loop in f.loops]
        vs = [loop[bake_layer].uv.y for f in bm_uv.faces for loop in f.loops]
        u_min, u_max = min(us), max(us)
        v_min, v_max = min(vs), max(vs)
        u_span = max(1e-5, u_max - u_min)
        v_span = max(1e-5, v_max - v_min)
        col_i = idx % 3
        row_i = idx // 3
        pad = 0.015
        u0 = col_i / 3.0 + pad
        v0 = row_i / 2.0 + pad
        tw = 1.0 / 3.0 - 2.0 * pad
        th = 1.0 / 2.0 - 2.0 * pad
        for f in bm_uv.faces:
            for loop in f.loops:
                uv = loop[bake_layer].uv
                uv.x = u0 + ((uv.x - u_min) / u_span) * tw
                uv.y = v0 + ((uv.y - v_min) / v_span) * th
        bm_uv.to_mesh(b_obj.data)
        bm_uv.free()

        a_gl = math.atan2(-by, bx)
        rn = math.hypot(bx, by) / shore_radius_factor(a_gl)
        ground_z = terrace_elevation(rn, a_gl)
        b_obj.location = (bx, by, ground_z - sink)
        b_obj.rotation_euler = (0.0, 0.0, math.radians(yaw_deg))
        for p in b_obj.data.polygons:
            p.use_smooth = True
        placed_boulders.append(b_obj)

    bpy.ops.object.select_all(action="DESELECT")
    for b in placed_boulders:
        b.select_set(True)
    bpy.context.view_layer.objects.active = placed_boulders[0]
    bpy.ops.object.join()
    boulders_obj = bpy.context.active_object
    boulders_obj.name = "Boulders"
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    boulders_obj.data.uv_layers["OrigUV"].active_render = True
    boulders_obj.data.uv_layers.active = boulders_obj.data.uv_layers["BakeUV"]

    for mat in boulders_obj.data.materials:
        if not mat or not mat.use_nodes:
            continue
        nt = mat.node_tree
        uv_node = nt.nodes.new("ShaderNodeUVMap")
        uv_node.uv_map = "OrigUV"
        for node in nt.nodes:
            if node.type == "TEX_IMAGE" and not node.inputs["Vector"].is_linked:
                nt.links.new(uv_node.outputs["UV"], node.inputs["Vector"])

    # -------------------------------------------------------------------------
    # STEP A: Render 6 Exact Cubemap Faces (4096x4096 + 41px OIDN overscan)
    # -------------------------------------------------------------------------
    if not args.skip_vista:
        print(f"  [Vista] Rendering 6 cubemap faces ({args.face_size}+2*{args.overscan}px, {args.vista_samples} spp)...", flush=True)
        fg_col.hide_render = True
        vista_col.hide_render = False

        cam_data = bpy.data.cameras.new("CubeFaceCam")
        cam_data.type = "PERSP"
        cam_data.sensor_fit = "HORIZONTAL"
        cam_data.sensor_width = 36.0
        full_px = args.face_size + 2 * args.overscan
        cam_data.lens = (cam_data.sensor_width * 0.5) * (args.face_size / float(full_px))
        cam_data.clip_start = 0.2
        cam_data.clip_end = 2500.0
        cam_obj = bpy.data.objects.new("CubeFaceCam", cam_data)
        cam_obj.location = (0.0, 0.0, 1.55)
        scene.collection.objects.link(cam_obj)
        scene.camera = cam_obj

        scene.render.resolution_x = full_px
        scene.render.resolution_y = full_px
        scene.render.resolution_percentage = 100
        scene.render.image_settings.file_format = "PNG"
        scene.render.image_settings.color_mode = "RGB"
        scene.render.image_settings.color_depth = "8"
        scene.cycles.samples = args.vista_samples

        face_orientations = {
            "px": (Vector(( 1.0,  0.0,  0.0)), Vector((0.0,  0.0, 1.0))),
            "nx": (Vector((-1.0,  0.0,  0.0)), Vector((0.0,  0.0, 1.0))),
            "py": (Vector(( 0.0,  0.0,  1.0)), Vector((0.0,  1.0, 0.0))),
            "ny": (Vector(( 0.0,  0.0, -1.0)), Vector((0.0, -1.0, 0.0))),
            "pz": (Vector(( 0.0, -1.0,  0.0)), Vector((0.0,  0.0, 1.0))),
            "nz": (Vector(( 0.0,  1.0,  0.0)), Vector((0.0,  0.0, 1.0))),
        }

        for face_name in FACES:
            t_f = time.time()
            fwd, up = face_orientations[face_name]
            right = fwd.cross(up).normalized()
            up_orth = right.cross(fwd).normalized()
            rot_m = Matrix((
                (right.x, up_orth.x, -fwd.x),
                (right.y, up_orth.y, -fwd.y),
                (right.z, up_orth.z, -fwd.z),
            ))
            cam_obj.rotation_euler = rot_m.to_euler()
            out_png = raw_faces_dir / f"{face_name}.png"
            scene.render.filepath = str(out_png)
            bpy.ops.render.render(write_still=True)
            print(f"    rendered {face_name} ({full_px}x{full_px}) in {time.time() - t_f:.1f}s", flush=True)

        bpy.data.objects.remove(cam_obj, do_unlink=True)

    # -------------------------------------------------------------------------
    # STEP B: Render 2K Matching Radiance HDR (house.hdr) at Dancer Height
    # -------------------------------------------------------------------------
    hdr_out = Path(args.hdr_out)
    hdr_out.parent.mkdir(parents=True, exist_ok=True)
    fg_col.hide_render = False
    vista_col.hide_render = False

    print("  [HDR] Rendering 2048x1024 Radiance house.hdr...", flush=True)
    hcam_data = bpy.data.cameras.new("HdrCam")
    hcam_data.type = "PANO"
    hcam_data.panorama_type = "EQUIRECTANGULAR"
    hcam_obj = bpy.data.objects.new("HdrCam", hcam_data)
    hcam_obj.location = (0.0, 0.0, 1.25)
    hcam_obj.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    scene.collection.objects.link(hcam_obj)
    scene.camera = hcam_obj
    scene.render.resolution_x = 2048
    scene.render.resolution_y = 1024
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "HDR"
    scene.render.image_settings.color_mode = "RGB"
    scene.cycles.samples = 16
    scene.render.filepath = str(hdr_out)
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(hcam_obj, do_unlink=True)

    # -------------------------------------------------------------------------
    # STEP C: Cycles GI Bake of Foreground Terrace (4K) & Boulders (2K) -> GLB
    # -------------------------------------------------------------------------
    if not args.skip_bake:
        print(
            f"  [Bake] Baking Cycles GI onto Terrace ({args.bake_ground}px) "
            f"& Boulders ({args.bake_boulders}px) @ {args.bake_samples} spp...",
            flush=True,
        )
        fg_col.hide_render = False
        vista_col.hide_render = False
        scene.cycles.samples = args.bake_samples
        scene.render.bake.use_pass_direct = True
        scene.render.bake.use_pass_indirect = True
        scene.render.bake.use_pass_diffuse = True
        scene.render.bake.use_pass_glossy = False
        scene.render.bake.use_pass_emit = True
        scene.render.bake.margin = 16
        scene.render.bake.use_clear = True

        # 1. Bake unified TerraceMaster as a SINGLE object -> ZERO seam or dilation stripe at r = 6.75m!
        img_terrace = bpy.data.images.new(
            "TerraceBakeFloat",
            width=args.bake_ground,
            height=args.bake_ground,
            alpha=False,
            float_buffer=True,
        )
        t_bake_node = mat_terrace_src.node_tree.nodes.new("ShaderNodeTexImage")
        t_bake_node.image = img_terrace
        mat_terrace_src.node_tree.nodes.active = t_bake_node

        bpy.ops.object.select_all(action="DESELECT")
        terrace_master.select_set(True)
        bpy.context.view_layer.objects.active = terrace_master
        bpy.ops.object.bake(type="COMBINED")

        scene.render.image_settings.file_format = "JPEG"
        scene.render.image_settings.quality = 93
        scene.render.image_settings.color_mode = "RGB"
        terrace_jpg = bake_dir / "terrace_baked.jpg"
        img_terrace.save_render(str(terrace_jpg), scene=scene)

        # 2. Bake Boulders into 2K float image using exact 3x2 full-bounds BakeUV tiles
        img_boulders = bpy.data.images.new(
            "BouldersBakeFloat",
            width=args.bake_boulders,
            height=args.bake_boulders,
            alpha=False,
            float_buffer=True,
        )
        for mat in boulders_obj.data.materials:
            if not mat or not mat.use_nodes:
                continue
            bn = mat.node_tree.nodes.new("ShaderNodeTexImage")
            bn.image = img_boulders
            mat.node_tree.nodes.active = bn

        boulders_obj.data.uv_layers["OrigUV"].active_render = True
        boulders_obj.data.uv_layers.active = boulders_obj.data.uv_layers["BakeUV"]
        bpy.ops.object.select_all(action="DESELECT")
        boulders_obj.select_set(True)
        bpy.context.view_layer.objects.active = boulders_obj
        bpy.ops.object.bake(type="COMBINED")

        boulders_jpg = bake_dir / "boulders_baked.jpg"
        img_boulders.save_render(str(boulders_jpg), scene=scene)

        # Remove OrigUV so exported GLB only carries clean non-overlapping BakeUV
        if "OrigUV" in boulders_obj.data.uv_layers and "BakeUV" in boulders_obj.data.uv_layers:
            boulders_obj.data.uv_layers.remove(boulders_obj.data.uv_layers["OrigUV"])
            boulders_obj.data.uv_layers["BakeUV"].name = "UVMap"
            boulders_obj.data.uv_layers["UVMap"].active = True
            boulders_obj.data.uv_layers["UVMap"].active_render = True

        # Build crisp KHR_materials_unlit (Background shader) materials from AgX-baked JPEGs
        def make_unlit_mat(mat_name: str, jpg_path: Path):
            m = bpy.data.materials.new(mat_name)
            m.use_nodes = True
            nodes = m.node_tree.nodes
            links = m.node_tree.links
            nodes.clear()
            out = nodes.new("ShaderNodeOutputMaterial")
            bg = nodes.new("ShaderNodeBackground")
            tex = nodes.new("ShaderNodeTexImage")
            tex.image = load_image(str(jpg_path), "sRGB")
            tex.extension = "EXTEND"
            links.new(tex.outputs["Color"], bg.inputs["Color"])
            links.new(bg.outputs["Background"], out.inputs["Surface"])
            return m

        mat_inner_unlit = make_unlit_mat("TerraceInnerUnlit", terrace_jpg)
        mat_shore_unlit = make_unlit_mat("TerraceShoreFadeUnlit", terrace_jpg)
        mat_boulders_unlit = make_unlit_mat("BouldersUnlit", boulders_jpg)

        # Assign slot 0 (inner r <= 6.75m) -> TerraceInnerUnlit, slot 1 (outer shore) -> TerraceShoreFadeUnlit,
        # then separate by material into TerraceInner and TerraceShoreFade with 100% continuous baked UVs!
        terrace_master.data.materials[0] = mat_inner_unlit
        terrace_master.data.materials[1] = mat_shore_unlit
        bpy.ops.object.select_all(action="DESELECT")
        terrace_master.select_set(True)
        bpy.context.view_layer.objects.active = terrace_master
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.separate(type="MATERIAL")
        bpy.ops.object.mode_set(mode="OBJECT")

        terrace_parts = [o for o in bpy.context.selected_objects if o.type == "MESH"]
        for part in terrace_parts:
            used_idx = part.data.polygons[0].material_index if part.data.polygons else 0
            mat_used = part.data.materials[used_idx]
            part.data.materials.clear()
            part.data.materials.append(mat_used)
            part.name = "TerraceShoreFade" if "ShoreFade" in mat_used.name else "TerraceInner"

        boulders_obj.data.materials.clear()
        boulders_obj.data.materials.append(mat_boulders_unlit)

        bpy.ops.object.select_all(action="DESELECT")
        for obj in [*terrace_parts, boulders_obj]:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = terrace_parts[0]

        raw_glb = work_dir / "stage_raw.glb"
        bpy.ops.export_scene.gltf(
            filepath=str(raw_glb),
            export_format="GLB",
            use_selection=True,
            export_yup=True,
            export_apply=True,
            export_normals=True,
            export_texcoords=True,
            export_materials="EXPORT",
            export_image_format="JPEG",
            export_image_quality=92,
            export_lights=False,
            export_cameras=False,
        )
        print(f"  [Bake] Exported raw foreground GLB: {raw_glb.stat().st_size / 1e6:.2f} MB", flush=True)


def main() -> None:
    if "--in-blender" in sys.argv:
        idx = sys.argv.index("--") + 1 if "--" in sys.argv else 1
        run_in_blender(sys.argv[idx:])
        return

    parser = argparse.ArgumentParser(description="Build Route 3 cinema-dome (16K Cycles Vista + Photogrammetry Foreground)")
    parser.add_argument("--preview", action="store_true", help="Fast 512x512 lookdev preview")
    parser.add_argument("--face-size", type=int, default=4096, help="Native cubemap face size (default 4096)")
    parser.add_argument("--samples", type=int, default=72, help="Cycles OptiX samples per vista face (default 72)")
    parser.add_argument("--skip-vista", action="store_true", help="Skip 6-face cubemap render")
    parser.add_argument("--skip-bake", action="store_true", help="Skip foreground terrace/boulders bake & GLB")
    args = parser.parse_args()
    run_host_pipeline(args)


if __name__ == "__main__":
    main()
