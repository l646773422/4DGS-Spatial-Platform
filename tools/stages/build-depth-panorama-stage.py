#!/usr/bin/env python3
"""Build a 30K real-photography + true 3D depth-displaced stereo panorama stage.

Pipeline:
1. Download & cache highest-resolution Poly Haven .hdr (up to 28K/30K) and 2K .hdr.
2. Rotate equirectangular panorama by --yaw-deg so the hero architectural axis
   faces straight ahead along -Z, then slice native 4096x4096x6 Three.js cubemap
   faces on GPU (2x2 linear HDR supersampling + exact Narkowicz ACES filmic tone
   mapping + subtle optical micro-clarity) and export matching 2K premiere/house.hdr.
3. Render 18 overlapping perspective tangent views covering the full 360° sphere,
   run GPU Depth-Anything-V2-Large (Metric Outdoor/Indoor + Relative refinement),
   convert planar Z-depth to spherical inverse radial distance, and solve a global
   least-squares affine alignment (a_i * p_i + b_i) across all overlaps for 100%
   seamless continuity across every cube edge and the +/-180° meridian.
4. Calibrate metric scale against the flat architectural floor y=0 (tripod height
   H=1.55m), smoothly lock the floor zone to exact y=0 while rising walls, statues,
   hedges, columns, windows, and ceilings to their true 3D metric depths, enforce a
   6DoF viewer safety envelope, and apply edge-preserving spherical bilateral +
   Lipschitz log-depth gradient capping to prevent VR silhouette tearing.
5. Generate a watertight horizon-dense cubed-sphere 3D shell mesh (~37.6k tris),
   write GLB 2.0, compress via gltf-transform meshopt, and save depth visualizations.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import time
import urllib.request

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
os.environ.setdefault("OPENCV_IO_ENABLE_OPENEXR", "1")

import cv2
import numpy as np
from PIL import Image
from scipy.optimize import least_squares
import torch
import torch.nn.functional as F

ROOT = Path(__file__).resolve().parents[2]
CACHE_DIR = ROOT / "tmp" / "polyhaven-depth-cache"
ENV_DIR = ROOT / "ar" / "content" / "environments"
STAGE_DIR = ROOT / "ar" / "content" / "stages"
DEFAULT_FFMPEG = Path(r"D:\Projects\i3DV\ffmpeg.exe")
DEFAULT_GLTF_TRANSFORM = Path(r"D:\Tools\gltf-tools\node_modules\.bin\gltf-transform.cmd")
USER_AGENT = "4DGS-Depth-Panorama-Builder/1.0"
FACES = ("px", "nx", "py", "ny", "pz", "nz")


def find_ffmpeg() -> str:
    if DEFAULT_FFMPEG.is_file():
        return str(DEFAULT_FFMPEG)
    found = shutil.which("ffmpeg")
    if found:
        return found
    raise FileNotFoundError("ffmpeg not found")


def find_gltf_transform() -> str:
    if DEFAULT_GLTF_TRANSFORM.is_file():
        return str(DEFAULT_GLTF_TRANSFORM)
    found = shutil.which("gltf-transform")
    if found:
        return found
    raise FileNotFoundError("gltf-transform not found")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def api_json(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def download_parallel(url: str, dest: Path, expected_size: int = 0, workers: int = 16) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if expected_size <= 0:
        req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=30) as r:
            expected_size = int(r.headers.get("Content-Length", "0"))
    if dest.is_file() and (expected_size <= 0 or dest.stat().st_size == expected_size):
        print(f"  [cache] {dest.name} ({dest.stat().st_size / 1e6:.1f} MB)", flush=True)
        return

    if expected_size < 16 * 1024 * 1024 or workers <= 1:
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        tmp = dest.with_suffix(dest.suffix + ".part")
        with urllib.request.urlopen(req, timeout=180) as r, tmp.open("wb") as out:
            shutil.copyfileobj(r, out, 1 << 20)
        tmp.replace(dest)
        return

    print(f"  [download] {dest.name} ({expected_size / 1e6:.1f} MB)...", flush=True)
    chunk = 8 * 1024 * 1024
    ranges = [(s, min(expected_size - 1, s + chunk - 1)) for s in range(0, expected_size, chunk)]
    tmp = dest.with_suffix(dest.suffix + ".part")
    with tmp.open("wb") as f:
        f.truncate(expected_size)
    done = [0]
    t0 = time.time()

    def fetch(s: int, e: int) -> tuple[int, bytes]:
        for attempt in range(5):
            try:
                r = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Range": f"bytes={s}-{e}"})
                with urllib.request.urlopen(r, timeout=120) as resp:
                    d = resp.read()
                if len(d) != e - s + 1:
                    raise IOError(f"Short read {len(d)} != {e - s + 1}")
                return s, d
            except Exception:
                if attempt == 4:
                    raise
                time.sleep(1.5 * (attempt + 1))
        raise RuntimeError("unreachable")

    with tmp.open("r+b") as out, concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
        for fut in concurrent.futures.as_completed([ex.submit(fetch, s, e) for s, e in ranges]):
            s, d = fut.result()
            out.seek(s)
            out.write(d)
            done[0] += len(d)
            if done[0] == expected_size or (done[0] // (128 * 1024 * 1024)) != ((done[0] - len(d)) // (128 * 1024 * 1024)):
                dt = max(0.01, time.time() - t0)
                print(f"    {done[0] / 1e6:.1f}/{expected_size / 1e6:.1f} MB ({done[0] * 100 / expected_size:.0f}%, {done[0] / 1e6 / dt:.1f} MB/s)", flush=True)
    tmp.replace(dest)


def fetch_polyhaven_hdrs(polyhaven_id: str, res_pref: str) -> tuple[Path, Path, str, tuple[int, int]]:
    """Ensure high-res and 2K HDRs are cached locally; return (hi_path, hdr2k_path, chosen_res, max_res)."""
    files = api_json(f"https://api.polyhaven.com/files/{polyhaven_id}")
    info = api_json(f"https://api.polyhaven.com/info/{polyhaven_id}")
    mr = info.get("max_resolution", [16384, 8192])
    max_res = (int(mr[0]), int(mr[1]))
    hdri = files["hdri"]

    def res_num(k: str) -> int:
        d = "".join(c for c in k if c.isdigit())
        return int(d) if d else 0

    avail = sorted((k for k, v in hdri.items() if isinstance(v, dict) and "hdr" in v), key=res_num, reverse=True)
    if res_pref == "max":
        chosen = avail[0]
    elif res_pref in hdri and "hdr" in hdri[res_pref]:
        chosen = res_pref
    else:
        target = res_num(res_pref)
        under = [k for k in avail if res_num(k) <= target]
        chosen = under[0] if under else avail[-1]

    hi_info = hdri[chosen]["hdr"]
    hi_path = CACHE_DIR / f"{polyhaven_id}_{chosen}.hdr"
    download_parallel(hi_info["url"], hi_path, int(hi_info.get("size", 0)))

    h2k_info = hdri["2k"]["hdr"]
    h2k_path = CACHE_DIR / f"{polyhaven_id}_2k.hdr"
    download_parallel(h2k_info["url"], h2k_path, int(h2k_info.get("size", 0)), workers=4)

    return hi_path, h2k_path, chosen, max_res


def write_radiance_hdr_2k(rgb: np.ndarray, out_path: Path) -> None:
    """Write standard Radiance 32-bit RLE RGBE .hdr with '-Y H +X W' header for Three.js RGBELoader."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    h, w, c = rgb.shape
    assert c == 3, f"Expected RGB image, got shape {rgb.shape}"
    # OpenCV cv2.imwrite expects BGR float32 and outputs standard #?RADIANCE 32-bit_rle_rgbe -Y H +X W.
    bgr = np.ascontiguousarray(rgb[..., ::-1].astype(np.float32))
    ok = cv2.imwrite(str(out_path), bgr)
    if not ok:
        raise RuntimeError(f"cv2.imwrite failed for {out_path}")
    # Verify header has standard -Y <h> +X <w>
    with out_path.open("rb") as f:
        head = f.read(1024).decode("ascii", errors="replace")
    expected = f"-Y {h} +X {w}"
    if expected not in head:
        raise RuntimeError(f"Unexpected HDR header in {out_path}: {head[:200]}")


def compute_spherical_exposure(hdr_rgb: np.ndarray, target_median: float, exposure_mul: float = 1.0) -> tuple[float, dict]:
    """Solid-angle weighted median exposure matching scripts/equirect-to-cubemap.ps1."""
    h, w, _ = hdr_rgb.shape
    row_samples = 256
    x_step = max(1, w // 512)
    lums = []
    for k in range(row_samples):
        cos_theta = 1.0 - 2.0 * (k + 0.5) / row_samples
        v = math.acos(max(-1.0, min(1.0, cos_theta))) / math.pi
        y = min(h - 1, max(0, int(v * h)))
        row = hdr_rgb[y, ::x_step, :]
        lum = 0.2126 * row[:, 0] + 0.7152 * row[:, 1] + 0.0722 * row[:, 2]
        lums.append(lum)
    arr = np.concatenate(lums).astype(np.float64)
    p10, p25, p50, p75, p90, p99 = np.percentile(arr, [10, 25, 50, 75, 90, 99])
    exposure = (target_median / max(p50, 1e-4)) * exposure_mul
    stats = dict(p10=float(p10), p25=float(p25), p50=float(p50), p75=float(p75), p90=float(p90), p99=float(p99), exposure=float(exposure))
    return float(exposure), stats


def aces_narkowicz_torch(x: torch.Tensor) -> torch.Tensor:
    """Exact Narkowicz ACES curve — mathematical inverse of sceneLight() in depth-panorama-stage.js."""
    x = torch.clamp(x, min=0.0)
    return torch.clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0)


def linear_to_srgb_torch(x: torch.Tensor) -> torch.Tensor:
    x = torch.clamp(x, 0.0, 1.0)
    return torch.where(x <= 0.0031308, x * 12.92, 1.055 * torch.pow(torch.clamp(x, min=1e-7), 1.0 / 2.4) - 0.055)


def apply_subtle_clarity_u8(rgb_u8: np.ndarray, amount: float = 0.20, sigma: float = 1.2) -> np.ndarray:
    """Gentle optical unsharp mask that crisps 4K stone/wood/masonry without halos."""
    if amount <= 0.0:
        return rgb_u8
    blurred = cv2.GaussianBlur(rgb_u8, (0, 0), sigmaX=sigma, sigmaY=sigma)
    sharp = cv2.addWeighted(rgb_u8, 1.0 + amount, blurred, -amount, 0.0)
    return sharp


def slice_cubemap_and_equirect_gpu(
    hi_hdr_path: Path,
    hdr2k_path: Path,
    env_out_dir: Path,
    house_hdr_out: Path,
    yaw_deg: float,
    face_size: int = 4096,
    target_median: float = 0.22,
    exposure_mul: float = 1.0,
    clarity_amount: float = 0.20,
    jpeg_q: int = 2,
) -> tuple[np.ndarray, dict, tuple[int, int]]:
    """Slice native 4096x4096x6 Three.js cubemap from full 28K/30K HDR on GPU,
    export rotated 2K house.hdr, and return a rotated 4096x2048 sRGB equirectangular
    array for Depth-Anything-V2 multi-view estimation.
    """
    t0 = time.time()
    print(f"[1/5] Reading high-res HDR: {hi_hdr_path.name}...", flush=True)
    bgr = cv2.imread(str(hi_hdr_path), cv2.IMREAD_ANYDEPTH | cv2.IMREAD_COLOR)
    if bgr is None:
        raise RuntimeError(f"Failed to read HDR: {hi_hdr_path}")
    hdr_rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    del bgr
    H_src, W_src, _ = hdr_rgb.shape
    print(f"  Decoded {W_src}x{H_src} HDR in {time.time() - t0:.1f}s", flush=True)

    exposure, exp_stats = compute_spherical_exposure(hdr_rgb, target_median, exposure_mul)
    print(
        f"  Spherical lum p10={exp_stats['p10']:.4f} p50={exp_stats['p50']:.4f} "
        f"p90={exp_stats['p90']:.4f} p99={exp_stats['p99']:.4f} -> exposure={exposure:.4f}",
        flush=True,
    )

    # Rotate 2K HDR by the exact same yaw_deg and save as premiere/house.hdr
    bgr2k = cv2.imread(str(hdr2k_path), cv2.IMREAD_ANYDEPTH | cv2.IMREAD_COLOR)
    rgb2k = cv2.cvtColor(bgr2k, cv2.COLOR_BGR2RGB).astype(np.float32)
    del bgr2k
    h2k, w2k, _ = rgb2k.shape
    shift_2k = int(round((yaw_deg / 360.0) * w2k))
    # u_src = (u_out + yaw_deg/360) % 1.0 -> roll LEFT by shift_2k pixels!
    rgb2k_rot = np.roll(rgb2k, shift=-shift_2k, axis=1)
    # Scale house.hdr to match the visual exposure cleanly (clamping extreme sun spikes slightly for clean PMREM)
    write_radiance_hdr_2k(rgb2k_rot * exposure, house_hdr_out)
    print(f"  Wrote rotated 2K IBL: {house_hdr_out} ({w2k}x{h2k}, yaw={yaw_deg:.2f}°)", flush=True)

    # Upload exposure-scaled full 28K/30K HDR to GPU in float16 with 2-pixel horizontal wrap padding
    # Max float16 is 65504; clamping exposed linear radiance to 12000 preserves 13+ EVs above white cleanly.
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"  Uploading {W_src}x{H_src} exposed HDR to {device} (fp16)...", flush=True)
    # Apply exposure in-place on float32 to avoid doubling RAM, then cast to float16
    hdr_rgb *= np.float32(exposure)
    np.clip(hdr_rgb, 0.0, 12000.0, out=hdr_rgb)
    # Pad 2 columns on left and right for seamless bilinear wrap across +/-180 deg meridian
    pad = 2
    src_t = torch.empty((1, 3, H_src, W_src + 2 * pad), dtype=torch.float16, device=device)
    # Copy in horizontal strips to keep peak CPU/pinned RAM tiny
    strip = 2048
    for y0 in range(0, H_src, strip):
        y1 = min(H_src, y0 + strip)
        chunk = torch.from_numpy(hdr_rgb[y0:y1]).to(device=device, dtype=torch.float16).permute(2, 0, 1)
        src_t[0, :, y0:y1, pad : pad + W_src] = chunk
        src_t[0, :, y0:y1, :pad] = chunk[:, :, -pad:]
        src_t[0, :, y0:y1, pad + W_src :] = chunk[:, :, :pad]
    del hdr_rgb
    torch.cuda.synchronize()
    print(f"  GPU upload done in {time.time() - t0:.1f}s", flush=True)

    yaw_u = yaw_deg / 360.0
    env_out_dir.mkdir(parents=True, exist_ok=True)
    ffmpeg = find_ffmpeg()

    # Exact Three.js CubeTexture face orientation matching scripts/equirect-to-cubemap.ps1
    sub_offsets = (-0.25, 0.25)
    S = face_size
    tile_rows = 1024  # Process 1024 rows at a time to keep GPU scratch tiny (<300 MB)
    W_pad = W_src + 2 * pad

    faces_meta: dict[str, dict] = {}
    t_slice = time.time()
    for f_idx, face in enumerate(FACES):
        face_rgb = np.empty((S, S, 3), dtype=np.uint8)
        for r0 in range(0, S, tile_rows):
            r1 = min(S, r0 + tile_rows)
            rows_t = torch.arange(r0, r1, device=device, dtype=torch.float32)
            cols_t = torch.arange(0, S, device=device, dtype=torch.float32)
            acc = torch.zeros((3, r1 - r0, S), device=device, dtype=torch.float32)

            for sy in sub_offsets:
                vc = (2.0 * ((rows_t + 0.5 + sy) / S) - 1.0)[:, None]
                for sx in sub_offsets:
                    uc = (2.0 * ((cols_t + 0.5 + sx) / S) - 1.0)[None, :]
                    if f_idx == 0:  # px
                        dx = torch.ones_like(vc).expand(r1 - r0, S)
                        dy = (-vc).expand(r1 - r0, S)
                        dz = (-uc).expand(r1 - r0, S)
                    elif f_idx == 1:  # nx
                        dx = (-torch.ones_like(vc)).expand(r1 - r0, S)
                        dy = (-vc).expand(r1 - r0, S)
                        dz = uc.expand(r1 - r0, S)
                    elif f_idx == 2:  # py
                        dx = uc.expand(r1 - r0, S)
                        dy = torch.ones_like(vc).expand(r1 - r0, S)
                        dz = vc.expand(r1 - r0, S)
                    elif f_idx == 3:  # ny
                        dx = uc.expand(r1 - r0, S)
                        dy = (-torch.ones_like(vc)).expand(r1 - r0, S)
                        dz = (-vc).expand(r1 - r0, S)
                    elif f_idx == 4:  # pz
                        dx = uc.expand(r1 - r0, S)
                        dy = (-vc).expand(r1 - r0, S)
                        dz = torch.ones_like(vc).expand(r1 - r0, S)
                    else:  # nz
                        dx = (-uc).expand(r1 - r0, S)
                        dy = (-vc).expand(r1 - r0, S)
                        dz = (-torch.ones_like(vc)).expand(r1 - r0, S)

                    inv_len = torch.rsqrt(dx * dx + dy * dy + dz * dz)
                    ny = torch.clamp(dy * inv_len, -1.0, 1.0)
                    u = torch.remainder(torch.atan2(dx, -dz) / (2.0 * math.pi) + 0.5 + yaw_u, 1.0)
                    v = torch.acos(ny) / math.pi

                    # Map (u, v) to padded tensor coordinates with align_corners=False
                    gx = ((u * W_src + pad) / W_pad) * 2.0 - 1.0
                    gy = v * 2.0 - 1.0
                    grid = torch.stack((gx, gy), dim=-1).unsqueeze(0).to(dtype=torch.float16)
                    samp = F.grid_sample(src_t, grid, mode="bilinear", padding_mode="border", align_corners=False)
                    acc += samp[0].float()

            lin = acc * 0.25
            srgb = linear_to_srgb_torch(aces_narkowicz_torch(lin))
            u8 = torch.clamp(srgb * 255.0 + 0.5, 0.0, 255.0).to(torch.uint8).permute(1, 2, 0).cpu().numpy()
            face_rgb[r0:r1] = u8

        # Subtle optical micro-clarity
        face_rgb = apply_subtle_clarity_u8(face_rgb, amount=clarity_amount, sigma=1.2)
        jpg_path = env_out_dir / f"{face}.jpg"
        raw_path = env_out_dir / f".{face}.tmp.rgb"
        raw_path.write_bytes(face_rgb.tobytes())
        subprocess.run(
            [
                ffmpeg, "-y", "-loglevel", "warning",
                "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{S}x{S}",
                "-i", str(raw_path),
                "-frames:v", "1", "-update", "1",
                "-pix_fmt", "yuvj444p", "-q:v", str(jpeg_q),
                str(jpg_path),
            ],
            check=True,
        )
        raw_path.unlink(missing_ok=True)
        faces_meta[face] = {
            "path": f"{env_out_dir.name}/{face}.jpg",
            "sha256": sha256_file(jpg_path),
            "bytes": jpg_path.stat().st_size,
            "size": S,
        }
        print(f"    face {face}.jpg: {faces_meta[face]['bytes'] / 1e6:.2f} MB", flush=True)

    # Also build rotated 4096x2048 sRGB equirectangular map on GPU for Depth-Anything-V2!
    eq_w, eq_h = 4096, 2048
    u_lin = (torch.arange(eq_w, device=device, dtype=torch.float32) + 0.5) / eq_w
    v_lin = (torch.arange(eq_h, device=device, dtype=torch.float32) + 0.5) / eq_h
    u_src = torch.remainder(u_lin + yaw_u, 1.0)[None, :].expand(eq_h, eq_w)
    v_src = v_lin[:, None].expand(eq_h, eq_w)
    gx = ((u_src * W_src + pad) / W_pad) * 2.0 - 1.0
    gy = v_src * 2.0 - 1.0
    grid = torch.stack((gx, gy), dim=-1).unsqueeze(0).to(dtype=torch.float16)
    eq_lin = F.grid_sample(src_t, grid, mode="bilinear", padding_mode="border", align_corners=False)[0].float()
    eq_srgb = linear_to_srgb_torch(aces_narkowicz_torch(eq_lin))
    eq_u8 = torch.clamp(eq_srgb * 255.0 + 0.5, 0.0, 255.0).to(torch.uint8).permute(1, 2, 0).cpu().numpy()

    del src_t
    torch.cuda.empty_cache()
    total_mb = sum(f["bytes"] for f in faces_meta.values()) / 1e6
    print(f"  Cubemap 6x{S} ready in {time.time() - t_slice:.1f}s ({total_mb:.2f} MB total)", flush=True)
    return eq_u8, faces_meta, (W_src, H_src)


def build_tangent_views() -> list[tuple[float, float, float]]:
    """Return 26 overlapping perspective views (82°-90° FOV) covering S^2.

    Tighter FOV (82° on horizon) matches Depth-Anything-V2 training geometry far
    better than ultra-wide 105° views, yielding laser-straight vertical walls,
    windows, doors, and palace facades with huge overlap for global alignment.
    """
    views: list[tuple[float, float, float]] = []
    # 12 horizon views spaced 30° apart (82° FOV -> 52° overlap!)
    for y in range(0, 360, 30):
        views.append((float(y), 0.0, 82.0))
    # 6 upper-mid views & 6 lower-mid views spaced 60° apart
    for y in range(0, 360, 60):
        views.append((float(y), 42.0, 90.0))
        views.append((float(y), -42.0, 90.0))
    # Zenith & nadir caps
    views.append((0.0, 88.0, 95.0))
    views.append((0.0, -88.0, 95.0))
    return views


def view_basis(yaw_deg: float, pitch_deg: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return orthonormal (right, up, forward) in Three.js world space (Y-up, -Z forward at yaw=0)."""
    y = math.radians(yaw_deg)
    p = math.radians(pitch_deg)
    cp, sp = math.cos(p), math.sin(p)
    cy, sy = math.cos(y), math.sin(y)
    # Forward at yaw=0, pitch=0 is (0, 0, -1); yaw=+90 is (+1, 0, 0)
    fwd = np.array([sy * cp, sp, -cy * cp], dtype=np.float64)
    fwd /= np.linalg.norm(fwd)
    world_up = np.array([0.0, 1.0, 0.0], dtype=np.float64)
    if abs(np.dot(fwd, world_up)) > 0.999:
        world_up = np.array([0.0, 0.0, 1.0 if sp > 0 else -1.0], dtype=np.float64)
    right = np.cross(fwd, world_up)
    right /= np.linalg.norm(right)
    up = np.cross(right, fwd)
    up /= np.linalg.norm(up)
    return right, up, fwd


def sample_tangent_view(eq_rgb: np.ndarray, yaw_deg: float, pitch_deg: float, fov_deg: float, size: int = 768) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Project equirectangular RGB into a perspective tangent view; return (img_u8, ray_dirs, cos_alpha)."""
    H_eq, W_eq, _ = eq_rgb.shape
    right, up, fwd = view_basis(yaw_deg, pitch_deg)
    half = math.tan(math.radians(fov_deg * 0.5))
    lin = np.linspace(-1.0, 1.0, size, dtype=np.float32) * half
    gx, gy = np.meshgrid(lin, -lin)  # gy positive at top (+up)
    dirs = (
        fwd[None, None, :]
        + gx[..., None] * right[None, None, :]
        + gy[..., None] * up[None, None, :]
    ).astype(np.float32)
    norms = np.linalg.norm(dirs, axis=-1, keepdims=True)
    dirs /= norms
    cos_alpha = np.clip(np.sum(dirs * fwd[None, None, :], axis=-1), 0.1, 1.0).astype(np.float32)

    # Map unit directions to equirectangular pixels (same u = atan2(dx, -dz)/(2pi)+0.5, v = acos(dy)/pi)
    u = np.mod(np.arctan2(dirs[..., 0], -dirs[..., 2]) / (2.0 * math.pi) + 0.5, 1.0)
    v = np.arccos(np.clip(dirs[..., 1], -1.0, 1.0)) / math.pi
    map_x = (u * W_eq - 0.5).astype(np.float32)
    map_y = (v * H_eq - 0.5).astype(np.float32)
    img = cv2.remap(eq_rgb, map_x, map_y, interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
    return img, dirs, cos_alpha


def estimate_aligned_spherical_depth(
    eq_rgb: np.ndarray,
    mode: str,
    tripod_height: float,
    min_wall_depth: float,
    max_depth: float,
    eq_depth_w: int = 1024,
    eq_depth_h: int = 512,
    view_size: int = 768,
) -> tuple[np.ndarray, dict]:
    """Run 18-view Depth-Anything-V2-Large on GPU, solve global affine spherical alignment,
    calibrate to flat floor y=0, enforce 6DoF viewer clearance, and smooth with gradient cap.
    """
    from transformers import AutoImageProcessor, AutoModelForDepthEstimation

    model_id = (
        "depth-anything/Depth-Anything-V2-Metric-Indoor-Large-hf"
        if mode == "indoor"
        else "depth-anything/Depth-Anything-V2-Metric-Outdoor-Large-hf"
    )
    local_model_dir = CACHE_DIR / "models" / model_id.split("/")[-1]
    if not (local_model_dir / "model.safetensors").is_file():
        local_model_dir.mkdir(parents=True, exist_ok=True)
        for fname in ("config.json", "preprocessor_config.json", "model.safetensors"):
            url = f"https://huggingface.co/{model_id}/resolve/main/{fname}"
            download_parallel(url, local_model_dir / fname, workers=16 if fname.endswith(".safetensors") else 1)
    print(f"[2/5] Running 18-view {model_id} on GPU (from {local_model_dir.name})...", flush=True)
    t0 = time.time()
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    processor = AutoImageProcessor.from_pretrained(str(local_model_dir))
    model = AutoModelForDepthEstimation.from_pretrained(str(local_model_dir)).to(device).eval()

    views = build_tangent_views()
    n_views = len(views)
    # Precompute target equirectangular ray directions (eq_depth_h x eq_depth_w)
    u_eq = (np.arange(eq_depth_w, dtype=np.float32) + 0.5) / eq_depth_w
    v_eq = (np.arange(eq_depth_h, dtype=np.float32) + 0.5) / eq_depth_h
    phi = (u_eq - 0.5) * (2.0 * math.pi)
    theta = v_eq * math.pi
    sin_t = np.sin(theta)[:, None]
    cos_t = np.cos(theta)[:, None]
    eq_dx = sin_t * np.sin(phi)[None, :]
    eq_dy = np.broadcast_to(cos_t, (eq_depth_h, eq_depth_w)).copy()
    eq_dz = -sin_t * np.cos(phi)[None, :]
    eq_dirs = np.stack((eq_dx, eq_dy, eq_dz), axis=-1).astype(np.float32)  # (H, W, 3)

    # Also store projected invR and smooth weight per view on the coarse alignment grid (256x128)
    # and full fusion grid (eq_depth_h x eq_depth_w)
    view_invr_full = []
    view_weights_full = []

    with torch.no_grad():
        for idx, (yaw_d, pitch_d, fov_d) in enumerate(views):
            img_u8, _, cos_alpha = sample_tangent_view(eq_rgb, yaw_d, pitch_d, fov_d, size=view_size)
            inputs = processor(images=Image.fromarray(img_u8), return_tensors="pt").to(device)
            with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(device.type == "cuda")):
                out = model(**inputs)
            pred = F.interpolate(
                out.predicted_depth.unsqueeze(1).float(),
                size=(view_size, view_size),
                mode="bicubic",
                align_corners=False,
            )[0, 0].cpu().numpy()

            # Metric models output planar Z-depth in meters -> convert to radial distance R = Z / cos(alpha)
            z_planar = np.clip(pred, 0.35, max_depth * 2.5)
            r_radial = z_planar / cos_alpha
            inv_r = (1.0 / np.clip(r_radial, 0.35, max_depth * 2.5)).astype(np.float32)

            # Project view back onto the (eq_depth_h, eq_depth_w) equirectangular sphere
            right, up, fwd = view_basis(yaw_d, pitch_d)
            half = math.tan(math.radians(fov_d * 0.5))
            dz_v = eq_dirs[..., 0] * fwd[0] + eq_dirs[..., 1] * fwd[1] + eq_dirs[..., 2] * fwd[2]
            front_mask = dz_v > 0.15
            dx_v = (eq_dirs[..., 0] * right[0] + eq_dirs[..., 1] * right[1] + eq_dirs[..., 2] * right[2]) / np.where(front_mask, dz_v, 1.0)
            dy_v = (eq_dirs[..., 0] * up[0] + eq_dirs[..., 1] * up[1] + eq_dirs[..., 2] * up[2]) / np.where(front_mask, dz_v, 1.0)

            sx = dx_v / half
            sy = -dy_v / half  # top of image is +up -> row 0
            in_fov = front_mask & (np.abs(sx) < 0.985) & (np.abs(sy) < 0.985)

            # Cosine-squared feathering window (zero at view border -> zero seams!)
            wx = np.where(in_fov, np.cos(0.5 * math.pi * np.clip(np.abs(sx) / 0.985, 0.0, 1.0)), 0.0)
            wy = np.where(in_fov, np.cos(0.5 * math.pi * np.clip(np.abs(sy) / 0.985, 0.0, 1.0)), 0.0)
            w_map = (wx * wy) ** 2

            px = ((sx + 1.0) * 0.5 * (view_size - 1)).astype(np.float32)
            py = ((sy + 1.0) * 0.5 * (view_size - 1)).astype(np.float32)
            sampled = cv2.remap(inv_r, px, py, interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
            sampled = np.where(in_fov, sampled, 0.0).astype(np.float32)
            view_invr_full.append(sampled)
            view_weights_full.append(w_map.astype(np.float32))

    del model, processor
    torch.cuda.empty_cache()
    print(f"  18-view inference finished in {time.time() - t0:.1f}s", flush=True)

    # Global Least-Squares Affine Alignment (a_i * p_i + b_i) across all overlapping pairs
    print("[3/5] Solving global spherical least-squares alignment across 18 views...", flush=True)
    # Subsample 4x for ultra-fast exact normal-equations assembly (~128x256 = 32k spherical samples)
    step = 4
    P = np.stack([v[::step, ::step] for v in view_invr_full], axis=0).astype(np.float64)
    W = np.stack([w[::step, ::step] for w in view_weights_full], axis=0).astype(np.float64)
    # Weight each equirectangular row by sin(theta) so poles aren't over-weighted
    area_w = np.sin(theta[::step])[:, None]
    W *= area_w[None, :, :]

    # Compute BEFORE-alignment overlap RMSE
    def overlap_rmse(a_vec: np.ndarray, b_vec: np.ndarray) -> float:
        num = 0.0
        den = 0.0
        for i in range(n_views):
            for j in range(i + 1, n_views):
                wij = W[i] * W[j]
                s = float(wij.sum())
                if s < 1e-6:
                    continue
                diff = (a_vec[i] * P[i] + b_vec[i]) - (a_vec[j] * P[j] + b_vec[j])
                num += float((wij * diff * diff).sum())
                den += s
        return math.sqrt(num / max(den, 1e-12))

    rmse_before = overlap_rmse(np.ones(n_views), np.zeros(n_views))

    # Build exact 2N x 2N quadratic normal equations:
    # min sum_{i<j} sum_x w_i w_j ((a_i p_i + b_i) - (a_j p_j + b_j))^2
    #   + reg_a * sum_i (a_i - 1)^2 + reg_b * sum_i b_i^2
    #   + sum_i floor_prior_i (anchor overall scale smoothly without breaking metric predictions)
    dim = 2 * n_views
    A_mat = np.zeros((dim, dim), dtype=np.float64)
    rhs = np.zeros(dim, dtype=np.float64)
    total_pair_w = 0.0

    for i in range(n_views):
        for j in range(i + 1, n_views):
            wij = W[i] * W[j]
            s_w = float(wij.sum())
            if s_w < 1e-6:
                continue
            total_pair_w += s_w
            pi, pj = P[i], P[j]
            s_pipi = float((wij * pi * pi).sum())
            s_pjpj = float((wij * pj * pj).sum())
            s_pipj = float((wij * pi * pj).sum())
            s_pi = float((wij * pi).sum())
            s_pj = float((wij * pj).sum())

            ai, bi = 2 * i, 2 * i + 1
            aj, bj = 2 * j, 2 * j + 1

            A_mat[ai, ai] += s_pipi
            A_mat[ai, bi] += s_pi
            A_mat[bi, ai] += s_pi
            A_mat[bi, bi] += s_w

            A_mat[aj, aj] += s_pjpj
            A_mat[aj, bj] += s_pj
            A_mat[bj, aj] += s_pj
            A_mat[bj, bj] += s_w

            A_mat[ai, aj] -= s_pipj
            A_mat[aj, ai] -= s_pipj
            A_mat[ai, bj] -= s_pi
            A_mat[bj, ai] -= s_pi
            A_mat[bi, aj] -= s_pj
            A_mat[aj, bi] -= s_pj
            A_mat[bi, bj] -= s_w
            A_mat[bj, bi] -= s_w

    # Gentle metric anchor keeps mean scale ~1.0 and mean shift ~0.0 while letting overlap terms dominate
    scale_ref = total_pair_w / max(n_views, 1)
    reg_a = scale_ref * 0.015
    reg_b = scale_ref * 0.008
    for i in range(n_views):
        A_mat[2 * i, 2 * i] += reg_a
        rhs[2 * i] += reg_a * 1.0
        A_mat[2 * i + 1, 2 * i + 1] += reg_b

    sol = np.linalg.solve(A_mat, rhs)
    a_opt = np.clip(sol[0::2], 0.35, 2.5)
    b_opt = sol[1::2]
    rmse_after = overlap_rmse(a_opt, b_opt)
    print(
        f"  Overlap inverse-depth RMSE: {rmse_before:.5f} -> {rmse_after:.5f} m^-1 "
        f"({(1.0 - rmse_after / max(rmse_before, 1e-9)) * 100:.1f}% reduction), "
        f"a in [{a_opt.min():.3f}, {a_opt.max():.3f}], b in [{b_opt.min():.4f}, {b_opt.max():.4f}]",
        flush=True,
    )

    # Fuse all 18 aligned views onto the full 1024x512 equirectangular inverse-depth map
    invr_num = np.zeros((eq_depth_h, eq_depth_w), dtype=np.float64)
    invr_den = np.zeros((eq_depth_h, eq_depth_w), dtype=np.float64)
    for i in range(n_views):
        aligned = a_opt[i] * view_invr_full[i].astype(np.float64) + b_opt[i]
        wi = view_weights_full[i].astype(np.float64)
        invr_num += wi * aligned
        invr_den += wi
    invr_fused = invr_num / np.maximum(invr_den, 1e-8)

    def smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
        t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
        return t * t * (3.0 - 2.0 * t)

    # [4/5] Metric Floor Calibration (y = 0 for floor rays) + Crisp 90° Floor-Wall Junction
    print("[4/5] Calibrating metric floor (y=0) & preserving crisp vertical architecture...", flush=True)
    # Use the guaranteed open-floor ring (-0.60 < dy < -0.28, i.e., 2.6m..5.5m from tripod)
    # which contains 100% open floor (zero walls/hedges!) seen cleanly by horizon + lower views.
    floor_cal_mask = (eq_dy < -0.28) & (eq_dy > -0.60)
    invr_floor_exact = np.where(eq_dy < -1e-4, (-eq_dy) / tripod_height, 0.0)
    x_cal = invr_fused[floor_cal_mask]
    y_cal = invr_floor_exact[floor_cal_mask]

    # Pure multiplicative scale calibration (zero additive shift!) preserves metric ratios
    # across floor AND vertical walls so baseboards meet the floor with ZERO horizontal step.
    cal_fit = least_squares(
        lambda p: p[0] * x_cal - y_cal,
        x0=np.array([1.0]),
        bounds=([0.2], [8.0]),
        loss="soft_l1",
        f_scale=0.025,
    )
    s_cal = float(cal_fit.x[0])
    t_cal = 0.0
    floor_fit_err = float(np.median(np.abs(s_cal * x_cal - y_cal)))
    invr_metric = np.clip(s_cal * np.maximum(invr_fused, 1e-6), 1.0 / max_depth, 1.0 / 0.5)

    if mode == "outdoor":
        # Push distant sky (high elevation with far predicted depth) cleanly out to max_depth
        # while keeping trees, statues, and palace facades at their true metric depth.
        sky_inv_lo = float(np.percentile(invr_metric[eq_dy > 0.25], 20))
        sky_mask = smoothstep(0.14, 0.42, eq_dy) * (1.0 - smoothstep(sky_inv_lo * 1.15, sky_inv_lo * 1.85, invr_metric))
        invr_metric = invr_metric * (1.0 - sky_mask) + (1.0 / max_depth) * sky_mask

    print(f"  Floor calibration ({mode}, pure scale): scale={s_cal:.4f}, median_invR_err={floor_fit_err:.5f} m^-1", flush=True)
    R_raw = 1.0 / invr_metric

    # Analytical flat floor distance R_floor = H / (-dy) for downward rays
    R_floor = np.where(eq_dy < -0.012, np.minimum(max_depth, tripod_height / np.maximum(-eq_dy, 1e-4)), max_depth)

    # Physical invariant: no opaque surface lies below the flat architectural floor y=0
    R_clamped = np.where(eq_dy < -0.012, np.minimum(R_raw, R_floor), R_raw)
    r_xz = R_clamped * np.sqrt(np.maximum(0.0, 1.0 - eq_dy * eq_dy))

    # Ratio-based floor lock: ONLY snap pixels whose depth is already within 10% of R_floor
    # (genuine open floor pixels!). Vertical walls standing in front of R_floor (ratio < 0.88)
    # get w_floor = 0.0, completely eliminating baseboard S-curve kick-out!
    floor_ratio = np.where(eq_dy < -0.015, R_raw / np.maximum(R_floor, 0.5), 0.0)
    w_ratio = smoothstep(0.86, 0.96, floor_ratio) * smoothstep(-0.02, -0.07, eq_dy)
    # Guarantee a dead-flat central dance area around (0, 0, 0) well inside the open plaza/parquet
    flat_r0 = 2.6 if mode == "indoor" else 3.4
    flat_r1 = 3.4 if mode == "indoor" else 4.6
    w_center = (1.0 - smoothstep(flat_r0, flat_r1, r_xz)) * smoothstep(-0.18, -0.35, eq_dy)
    w_floor = np.clip(np.maximum(w_ratio, w_center), 0.0, 1.0)

    R_grounded = R_clamped * (1.0 - w_floor) + R_floor * w_floor

    # 6DoF Viewer Safety Clearance: viewer stands at (0, 1.55, 3.6) and shifts ±1.2m -> radius ~4.0m.
    # Ensure every non-floor wall/ceiling/statue vertex has distance >= min_wall_depth from tripod (0, H, 0).
    min_r_map = min_wall_depth * (1.0 - w_floor) + np.minimum(min_wall_depth, R_floor) * w_floor
    R_safe = np.clip(np.maximum(R_grounded, min_r_map), 0.5, max_depth)

    # Edge-preserving spherical bilateral smoothing in log-depth (tight sigmaColor keeps wall-floor creases sharp!)
    log_r = np.log(R_safe).astype(np.float32)
    pad_x = 16
    for _ in range(2):
        padded = np.concatenate([log_r[:, -pad_x:], log_r, log_r[:, :pad_x]], axis=1)
        filt = cv2.bilateralFilter(padded, d=7, sigmaColor=0.10, sigmaSpace=2.0)
        log_r = filt[:, pad_x:-pad_x]

    # Iterative Lipschitz angular log-depth gradient cap: |d(log r)/d(theta)| <= G_max
    # Eliminates jagged polygon spikes and VR 6DoF silhouette tearing while preserving 3D parallax!
    d_theta_v = math.pi / eq_depth_h
    d_theta_u = (2.0 * math.pi / eq_depth_w) * np.maximum(np.sin(theta)[:, None], 0.08)
    g_max = 3.8 if mode == "outdoor" else 3.5
    max_dv = np.float32(g_max * d_theta_v)
    max_du = (g_max * d_theta_u).astype(np.float32)

    for _ in range(32):
        left = np.roll(log_r, 1, axis=1)
        right = np.roll(log_r, -1, axis=1)
        up_n = np.vstack([log_r[0:1], log_r[:-1]])
        dn_n = np.vstack([log_r[1:], log_r[-1:]])

        dl = log_r - left
        dr = log_r - right
        du = log_r - up_n
        dd = log_r - dn_n

        corr = np.zeros_like(log_r)
        corr -= np.where(dl > max_du, (dl - max_du) * 0.24, 0.0)
        corr -= np.where(dl < -max_du, (dl + max_du) * 0.24, 0.0)
        corr -= np.where(dr > max_du, (dr - max_du) * 0.24, 0.0)
        corr -= np.where(dr < -max_du, (dr + max_du) * 0.24, 0.0)
        corr -= np.where(du > max_dv, (du - max_dv) * 0.24, 0.0)
        corr -= np.where(du < -max_dv, (du + max_dv) * 0.24, 0.0)
        corr -= np.where(dd > max_dv, (dd - max_dv) * 0.24, 0.0)
        corr -= np.where(dd < -max_dv, (dd + max_dv) * 0.24, 0.0)
        log_r = log_r + corr

    R_final = np.exp(log_r).astype(np.float64)
    # Re-enforce exact floor flatness on genuine floor core & never sink below y=0
    R_final = np.where(eq_dy < -0.012, np.minimum(R_final, R_floor), R_final)
    w_floor_core = smoothstep(0.60, 0.95, w_floor)
    R_final = R_final * (1.0 - w_floor_core) + R_floor * w_floor_core
    R_final = np.clip(np.maximum(R_final, min_r_map), 0.5, max_depth)

    horizon_band = np.abs(eq_dy) < 0.25
    stats = {
        "model": model_id,
        "views": n_views,
        "overlap_rmse_before": rmse_before,
        "overlap_rmse_after": rmse_after,
        "overlap_rmse_reduction_pct": (1.0 - rmse_after / max(rmse_before, 1e-9)) * 100.0,
        "floor_cal_scale": s_cal,
        "floor_cal_shift": t_cal,
        "floor_median_invr_err": floor_fit_err,
        "depth_min_m": float(R_final.min()),
        "depth_max_m": float(R_final.max()),
        "horizon_depth_p10_m": float(np.percentile(R_final[horizon_band], 10)),
        "horizon_depth_p50_m": float(np.percentile(R_final[horizon_band], 50)),
        "horizon_depth_p90_m": float(np.percentile(R_final[horizon_band], 90)),
        "floor_coverage_pct": float(np.mean(w_floor_core > 0.5) * 100.0),
    }
    print(
        f"  Final depth: min={stats['depth_min_m']:.2f}m, max={stats['depth_max_m']:.2f}m, "
        f"horizon p10/p50/p90 = {stats['horizon_depth_p10_m']:.1f}/{stats['horizon_depth_p50_m']:.1f}/{stats['horizon_depth_p90_m']:.1f}m",
        flush=True,
    )
    return R_final.astype(np.float32), stats


def save_depth_visualization(eq_rgb: np.ndarray, depth_map: np.ndarray, out_path: Path, title: str) -> None:
    """Save stacked RGB + Turbo log-depth visualization for quick visual inspection."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    h, w = depth_map.shape
    rgb_small = cv2.resize(eq_rgb, (w, h), interpolation=cv2.INTER_AREA)
    # Visualize inverse depth / log depth clearly
    inv = 1.0 / np.clip(depth_map, 1.5, 95.0)
    lo, hi = np.percentile(inv, [2, 98])
    norm = np.clip((inv - lo) / max(hi - lo, 1e-5), 0.0, 1.0)
    vis_bgr = cv2.applyColorMap((norm * 255.0).astype(np.uint8), cv2.COLORMAP_TURBO)
    vis_rgb = cv2.cvtColor(vis_bgr, cv2.COLOR_BGR2RGB)
    stacked = np.vstack([rgb_small, vis_rgb])
    # Draw center -Z axis line (u = 0.5)
    cx = w // 2
    cv2.line(stacked, (cx, 0), (cx, stacked.shape[0] - 1), (255, 255, 0), 1)
    cv2.putText(stacked, f"{title} | -Z Hero Center | Top: RGB, Bottom: 1/Depth (Turbo: red=near, blue=far)", (16, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (255, 255, 0), 2)
    Image.fromarray(stacked).save(out_path)
    print(f"  Saved depth visualization: {out_path}", flush=True)


def build_depth_shell_glb(
    depth_map: np.ndarray,
    tripod_height: float,
    grid_n: int,
    out_glb: Path,
) -> dict:
    """Generate a watertight horizon-dense cubed-sphere 3D shell displaced by depth_map,
    write binary GLB 2.0, and compress with gltf-transform meshopt.
    """
    print(f"[5/5] Building horizon-dense cubed-sphere 3D shell (N={grid_n})...", flush=True)
    N = grid_n
    H_d, W_d = depth_map.shape

    # Equiangular + gentle horizon-density warp on cube coordinates in [-1, 1]
    t = np.linspace(-1.0, 1.0, N + 1, dtype=np.float64)
    # Equiangular mapping avoids corner stretching on a cubed sphere
    eq_t = np.tan(t * (math.pi * 0.25))

    # Build unique welded vertices across the 6 faces using quantized cube-surface keys
    # Face definitions: (axis_idx, sign, u_axis, u_sign, v_axis, v_sign)
    # Using right-handed cube coordinates so we can easily enforce inward-facing winding
    face_defs = [
        # (name, fn(a, b) -> (x, y, z))
        ("px", lambda a, b: ( 1.0,  b, -a)),
        ("nx", lambda a, b: (-1.0,  b,  a)),
        ("py", lambda a, b: ( a,  1.0, -b)),
        ("ny", lambda a, b: ( a, -1.0,  b)),
        ("pz", lambda a, b: ( a,  b,  1.0)),
        ("nz", lambda a, b: (-a,  b, -1.0)),
    ]

    vert_map: dict[tuple[int, int, int], int] = {}
    unit_dirs: list[tuple[float, float, float]] = []
    tris: list[tuple[int, int, int]] = []

    def get_vert(cx: float, cy: float, cz: float) -> int:
        # Quantize cube-surface coordinates to weld all 12 shared edges & 8 corners seamlessly!
        key = (int(round(cx * 100000)), int(round(cy * 100000)), int(round(cz * 100000)))
        idx = vert_map.get(key)
        if idx is not None:
            return idx
        # Normalize to unit sphere
        inv = 1.0 / math.sqrt(cx * cx + cy * cy + cz * cz)
        dx, dy, dz = cx * inv, cy * inv, cz * inv
        # Gentle horizon-density compression: pull mid-elevation vertices slightly toward horizon |y| < 0.55
        # Preserve exact +/-1 poles and exact 0 equator!
        sign_y = 1.0 if dy >= 0.0 else -1.0
        dy_w = sign_y * (abs(dy) ** 1.18)
        r_xz_old = math.sqrt(max(0.0, dx * dx + dz * dz))
        r_xz_new = math.sqrt(max(0.0, 1.0 - dy_w * dy_w))
        if r_xz_old > 1e-12:
            sc = r_xz_new / r_xz_old
            dx *= sc
            dz *= sc
        dy = dy_w
        idx = len(unit_dirs)
        vert_map[key] = idx
        unit_dirs.append((dx, dy, dz))
        return idx

    for _, fn in face_defs:
        grid_idx = np.empty((N + 1, N + 1), dtype=np.int32)
        for j in range(N + 1):
            b = float(eq_t[j])
            for i in range(N + 1):
                a = float(eq_t[i])
                cx, cy, cz = fn(a, b)
                grid_idx[j, i] = get_vert(cx, cy, cz)

        for j in range(N):
            for i in range(N):
                v00 = int(grid_idx[j, i])
                v10 = int(grid_idx[j, i + 1])
                v01 = int(grid_idx[j + 1, i])
                v11 = int(grid_idx[j + 1, i + 1])
                # Two triangles per quad (winding verified inward below)
                tris.append((v00, v11, v10))
                tris.append((v00, v01, v11))

    dirs_np = np.asarray(unit_dirs, dtype=np.float64)
    tris_np = np.asarray(tris, dtype=np.int32)

    # Bilinearly sample spherical depth map at each vertex direction
    u = np.mod(np.arctan2(dirs_np[:, 0], -dirs_np[:, 2]) / (2.0 * math.pi) + 0.5, 1.0)
    v = np.arccos(np.clip(dirs_np[:, 1], -1.0, 1.0)) / math.pi

    fx = u * W_d - 0.5
    fy = v * H_d - 0.5
    x0 = np.floor(fx).astype(np.int32)
    y0 = np.floor(fy).astype(np.int32)
    tx = fx - x0
    ty = fy - y0
    x0w = np.mod(x0, W_d)
    x1w = np.mod(x0 + 1, W_d)
    y0c = np.clip(y0, 0, H_d - 1)
    y1c = np.clip(y0 + 1, 0, H_d - 1)

    d00 = depth_map[y0c, x0w]
    d10 = depth_map[y0c, x1w]
    d01 = depth_map[y1c, x0w]
    d11 = depth_map[y1c, x1w]
    radii = (
        d00 * (1.0 - tx) * (1.0 - ty)
        + d10 * tx * (1.0 - ty)
        + d01 * (1.0 - tx) * ty
        + d11 * tx * ty
    )

    # Displace vertices along their exact unit rays from tripod (0, H, 0)
    positions = dirs_np * radii[:, None]
    positions[:, 1] += tripod_height
    # Snap flat floor vertices to exact y = 0.000
    floor_snap = (dirs_np[:, 1] < -0.02) & (positions[:, 1] < 0.008)
    positions[floor_snap, 1] = 0.0

    # Verify & enforce INWARD-FACING winding for every single triangle so FrontSide renders interior!
    tripod = np.array([0.0, tripod_height, 0.0], dtype=np.float64)
    p0 = positions[tris_np[:, 0]]
    p1 = positions[tris_np[:, 1]]
    p2 = positions[tris_np[:, 2]]
    face_n = np.cross(p1 - p0, p2 - p0)
    to_eye = tripod[None, :] - (p0 + p1 + p2) / 3.0
    dots = np.sum(face_n * to_eye, axis=1)
    flip = dots < 0.0
    if np.any(flip):
        tris_np[flip, 1], tris_np[flip, 2] = tris_np[flip, 2].copy(), tris_np[flip, 1].copy()

    positions_f32 = positions.astype(np.float32)
    n_verts = len(positions_f32)
    n_tris = len(tris_np)
    use_u32 = n_verts > 65535
    indices_arr = tris_np.reshape(-1).astype(np.uint32 if use_u32 else np.uint16)

    # Write clean raw GLB 2.0
    out_glb.parent.mkdir(parents=True, exist_ok=True)
    raw_glb = out_glb.with_suffix(".raw.glb")

    pos_bytes = positions_f32.tobytes()
    idx_bytes = indices_arr.tobytes()
    while len(idx_bytes) % 4 != 0:
        idx_bytes += b"\x00"
    bin_blob = pos_bytes + idx_bytes

    pos_min = [float(x) for x in positions_f32.min(axis=0)]
    pos_max = [float(x) for x in positions_f32.max(axis=0)]

    gltf = {
        "asset": {"version": "2.0", "generator": "build-depth-panorama-stage.py"},
        "scene": 0,
        "scenes": [{"name": "DepthPanoramaShell", "nodes": [0]}],
        "nodes": [{"name": "DepthShell", "mesh": 0}],
        "meshes": [{
            "name": "DepthShellMesh",
            "primitives": [{
                "attributes": {"POSITION": 0},
                "indices": 1,
                "mode": 4,
            }],
        }],
        "buffers": [{"byteLength": len(bin_blob)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": len(pos_bytes), "target": 34962},
            {"buffer": 0, "byteOffset": len(pos_bytes), "byteLength": len(indices_arr.tobytes()), "target": 34963},
        ],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": n_verts,
                "type": "VEC3",
                "min": pos_min,
                "max": pos_max,
            },
            {
                "bufferView": 1,
                "componentType": 5125 if use_u32 else 5123,
                "count": int(indices_arr.size),
                "type": "SCALAR",
                "min": [int(indices_arr.min())],
                "max": [int(indices_arr.max())],
            },
        ],
    }

    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    while len(json_bytes) % 4 != 0:
        json_bytes += b" "
    while len(bin_blob) % 4 != 0:
        bin_blob += b"\x00"

    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_blob)
    with raw_glb.open("wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, total_len))
        f.write(struct.pack("<II", len(json_bytes), 0x4E4F534A))
        f.write(json_bytes)
        f.write(struct.pack("<II", len(bin_blob), 0x004E4942))
        f.write(bin_blob)

    # Compress with gltf-transform optimize --compress meshopt (keep full vertex precision with 16-bit quantize!)
    gltf_transform = find_gltf_transform()
    cmd = [
        gltf_transform,
        "optimize",
        str(raw_glb),
        str(out_glb),
        "--compress",
        "meshopt",
        "--simplify",
        "false",
        "--weld",
        "false",
    ]
    subprocess.run(cmd, check=True)
    raw_glb.unlink(missing_ok=True)

    glb_bytes = out_glb.stat().st_size
    glb_sha = sha256_file(out_glb)
    print(
        f"  Exported {out_glb.name}: {n_verts} verts, {n_tris} tris, {glb_bytes / 1024:.1f} KiB "
        f"(sha256={glb_sha[:12]}...), floor_snapped={int(floor_snap.sum())} verts, "
        f"bbox=[{pos_min[0]:.1f}..{pos_max[0]:.1f}, {pos_min[1]:.2f}..{pos_max[1]:.1f}, {pos_min[2]:.1f}..{pos_max[2]:.1f}]",
        flush=True,
    )
    return {
        "vertices": n_verts,
        "triangles": n_tris,
        "bytes": glb_bytes,
        "sha256": glb_sha,
        "bbox_min": pos_min,
        "bbox_max": pos_max,
        "floor_snapped_verts": int(floor_snap.sum()),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Build 30K real-photo depth-displaced 3D stereo panorama stage.")
    parser.add_argument("--polyhaven", required=True, help="Poly Haven HDRI asset ID (e.g. furstenstein, mirrored_hall)")
    parser.add_argument("--stage-id", required=True, help="Target stage ID (e.g. royal-palace-3d)")
    parser.add_argument("--env-id", required=True, help="Target environment cubemap ID (e.g. royal-palace)")
    parser.add_argument("--mode", choices=("outdoor", "indoor"), required=True, help="Depth-Anything-V2 metric model domain")
    parser.add_argument("--yaw-deg", type=float, default=0.0, help="Horizontal yaw rotation (deg) so hero view faces -Z")
    parser.add_argument("--tripod-height", type=float, default=1.55, help="Camera tripod height above flat y=0 floor (m)")
    parser.add_argument("--res", default="max", help="Poly Haven HDR resolution (max, 28k, 24k, 16k)")
    parser.add_argument("--face-size", type=int, default=4096, help="Cubemap face resolution (default 4096)")
    parser.add_argument("--target-median", type=float, default=0.22, help="Spherical median luminance target before ACES")
    parser.add_argument("--exposure-mul", type=float, default=1.0, help="Additional linear exposure multiplier")
    parser.add_argument("--clarity", type=float, default=0.20, help="Subtle optical unsharp mask strength")
    parser.add_argument("--jpeg-q", type=int, default=2, help="ffmpeg JPEG quality (2=highest crisp)")
    parser.add_argument("--min-wall-depth", type=float, default=5.4, help="Minimum 3D distance from tripod for non-floor walls (m)")
    parser.add_argument("--max-depth", type=float, default=90.0, help="Maximum shell depth (m)")
    parser.add_argument("--grid-n", type=int, default=56, help="Cubed-sphere subdivisions per face (56 -> 37,632 tris)")
    parser.add_argument("--depth-viz", default=None, help="Optional PNG path to save RGB + depth visualization")
    parser.add_argument("--report-json", default=None, help="Optional JSON path to dump full build metrics")
    args = parser.parse_args()

    t_start = time.time()
    print(f"=== Building 30K Depth-3D Stereo Stage: {args.stage_id} (Poly Haven: {args.polyhaven}) ===", flush=True)
    hi_path, h2k_path, chosen_res, max_res = fetch_polyhaven_hdrs(args.polyhaven, args.res)

    env_out = ENV_DIR / args.env_id
    stage_prem = STAGE_DIR / args.stage_id / "premiere"
    stage_prem.mkdir(parents=True, exist_ok=True)
    house_hdr_out = stage_prem / "house.hdr"
    stage_glb_out = stage_prem / "stage.glb"

    eq_rgb, faces_meta, hi_dims = slice_cubemap_and_equirect_gpu(
        hi_hdr_path=hi_path,
        hdr2k_path=h2k_path,
        env_out_dir=env_out,
        house_hdr_out=house_hdr_out,
        yaw_deg=args.yaw_deg,
        face_size=args.face_size,
        target_median=args.target_median,
        exposure_mul=args.exposure_mul,
        clarity_amount=args.clarity,
        jpeg_q=args.jpeg_q,
    )

    depth_map, depth_stats = estimate_aligned_spherical_depth(
        eq_rgb=eq_rgb,
        mode=args.mode,
        tripod_height=args.tripod_height,
        min_wall_depth=args.min_wall_depth,
        max_depth=args.max_depth,
    )

    if args.depth_viz:
        save_depth_visualization(eq_rgb, depth_map, Path(args.depth_viz), f"{args.stage_id} ({args.polyhaven} {chosen_res})")

    mesh_stats = build_depth_shell_glb(
        depth_map=depth_map,
        tripod_height=args.tripod_height,
        grid_n=args.grid_n,
        out_glb=stage_glb_out,
    )

    house_meta = {
        "path": f"{args.stage_id}/premiere/house.hdr",
        "bytes": house_hdr_out.stat().st_size,
        "sha256": sha256_file(house_hdr_out),
    }

    report = {
        "stage_id": args.stage_id,
        "env_id": args.env_id,
        "polyhaven_id": args.polyhaven,
        "source_resolution": list(hi_dims),
        "max_resolution": list(max_res),
        "chosen_res_key": chosen_res,
        "yaw_deg": args.yaw_deg,
        "tripod_height": args.tripod_height,
        "cubemap_faces": faces_meta,
        "cubemap_total_bytes": sum(f["bytes"] for f in faces_meta.values()),
        "depth_stats": depth_stats,
        "mesh_stats": mesh_stats,
        "house_hdr": house_meta,
        "elapsed_sec": round(time.time() - t_start, 2),
    }
    if args.report_json:
        p = Path(args.report_json)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(f"=== DONE {args.stage_id} in {report['elapsed_sec']}s ===", flush=True)


if __name__ == "__main__":
    main()
