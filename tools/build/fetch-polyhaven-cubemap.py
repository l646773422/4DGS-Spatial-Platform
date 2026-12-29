#!/usr/bin/env python3
"""Fetch high-resolution CC0 Poly Haven panoramas (up to 20K HDR or tonemapped JPG)
and slice them into Three.js-aligned 4096x4096x6 cubemap faces, then update
ar/content/environments/catalog.json with verified SHA-256 hashes and byte sizes.

Dependencies: Python 3 standard library + ffmpeg (D:\\Projects\\i3DV\\ffmpeg.exe or PATH).
When slicing Radiance .hdr files on Windows, uses scripts/equirect-to-cubemap.ps1
for 2x2 linear-HDR supersampling + ACES Filmic tonemapping (matching snow-sunrise),
with ffmpeg encoding the 6 faces to 4:4:4 JPEG. Use --slicer ffmpeg to slice any
HDR or JPG purely via ffmpeg's v360=e:c6x1 filter.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
ENV_DIR = ROOT / "ar" / "content" / "environments"
CATALOG_PATH = ENV_DIR / "catalog.json"
CONVERTER_PS1 = ROOT / "scripts" / "equirect-to-cubemap.ps1"
DEFAULT_FFMPEG = Path(r"D:\Projects\i3DV\ffmpeg.exe")
FACES = ("px", "nx", "py", "ny", "pz", "nz")
USER_AGENT = "4DGS-PolyHaven-Cubemap-Fetcher/1.0"

# Known curated metadata for catalog entries (all CC0-1.0 Poly Haven assets).
PRESETS: dict[str, dict] = {
    "grasslands-sunset": {
        "sourceId": "grasslands_sunset",
        "name": "长风暮原",
        "short": "长风暮原",
        "audio": "mountain",
        "yawOffset": 0.35,
        "tripodHeight": 1.55,
        "exposure": 1.0,
        "targetMedian": 0.24,
        "exposureMul": 1.0,
        "riftColors": {
            "deep": [0.24, 0.14, 0.08],
            "mid": [0.98, 0.62, 0.22],
            "hot": [1.32, 1.06, 0.74],
        },
    },
    "lilienstein": {
        "sourceId": "lilienstein",
        "name": "翠岭晴原",
        "short": "翠岭晴原",
        "audio": "mountain",
        "yawOffset": 2.43,
        "tripodHeight": 1.55,
        "exposure": 1.0,
        "targetMedian": 0.25,
        "exposureMul": 1.0,
        "riftColors": {
            "deep": [0.06, 0.22, 0.16],
            "mid": [0.34, 0.78, 0.44],
            "hot": [1.14, 1.24, 0.92],
        },
    },
    "alps-peak": {
        "sourceId": "alps_field",
        "name": "阿尔卑斯",
        "short": "阿尔卑斯",
        "audio": "mountain",
        "yawOffset": 0.0,
        "tripodHeight": 1.55,
        "exposure": 1.0,
        "targetMedian": 0.24,
        "exposureMul": 1.0,
        "defaultResolution": [16384, 8192],
        "riftColors": {
            "deep": [0.06, 0.22, 0.46],
            "mid": [0.32, 0.82, 1.18],
            "hot": [1.12, 1.18, 1.32],
        },
    },
    "sunset-lake": {
        "sourceId": "qwantani_sunset",
        "name": "暮光山湖",
        "short": "暮光山湖",
        "audio": "lakeside",
        "yawOffset": -0.55,
        "tripodHeight": 1.55,
        "exposure": 1.0,
        "targetMedian": 0.20,
        "exposureMul": 1.0,
        "defaultResolution": [16384, 8192],
        "riftColors": {
            "deep": [0.34, 0.12, 0.05],
            "mid": [1.02, 0.56, 0.18],
            "hot": [1.32, 0.98, 0.68],
        },
    },
    "snow-sunrise": {
        "sourceId": "stierberg_sunrise",
        "name": "雪原日出",
        "short": "雪原日出",
        "audio": "mountain",
        "yawOffset": -0.45,
        "tripodHeight": 1.55,
        "exposure": 1.0,
        "targetMedian": 0.24,
        "exposureMul": 1.0,
        "defaultResolution": [16384, 8192],
        "riftColors": {
            "deep": [0.22, 0.14, 0.36],
            "mid": [0.95, 0.66, 0.26],
            "hot": [1.3, 1.12, 0.82],
        },
    },
}


def find_ffmpeg(explicit: str | None = None) -> str:
    if explicit:
        p = Path(explicit)
        if not p.is_file():
            raise FileNotFoundError(f"ffmpeg not found at {p}")
        return str(p)
    if DEFAULT_FFMPEG.is_file():
        return str(DEFAULT_FFMPEG)
    found = shutil.which("ffmpeg")
    if found:
        return found
    raise FileNotFoundError("ffmpeg executable not found (checked D:\\Projects\\i3DV\\ffmpeg.exe and PATH)")


def api_json(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def jpeg_dimensions(path: Path) -> tuple[int, int]:
    """Read (width, height) from JPEG SOF marker using pure Python."""
    data = path.read_bytes()
    if len(data) < 4 or data[:2] != b"\xff\xd8":
        raise ValueError(f"Not a valid JPEG: {path}")
    i = 2
    n = len(data)
    while i < n - 8:
        while i < n and data[i] == 0xFF:
            i += 1
        if i >= n:
            break
        marker = data[i]
        i += 1
        if marker in (0xC0, 0xC1, 0xC2, 0xC3):
            height, width = struct.unpack(">HH", data[i + 3 : i + 7])
            return width, height
        seg_len = struct.unpack(">H", data[i : i + 2])[0]
        i += seg_len
    raise ValueError(f"Could not find SOF frame in JPEG: {path}")


def read_hdr_dimensions(path: Path) -> tuple[int, int]:
    with path.open("rb") as f:
        head = f.read(8192).decode("ascii", errors="replace")
    lines = [line.strip("\r") for line in head.split("\n")]
    blank = lines.index("")
    parts = lines[blank + 1].strip().split()
    if len(parts) != 4 or parts[0] != "-Y" or parts[2] != "+X":
        raise RuntimeError(f"Unexpected HDR resolution line: {lines[blank + 1]}")
    return int(parts[3]), int(parts[1])


def pick_download_source(polyhaven_id: str, res_pref: str) -> tuple[str, str, int, tuple[int, int] | None]:
    """Return (url, kind ['hdr'|'jpg'], expected_bytes, max_resolution_or_none)."""
    files = api_json(f"https://api.polyhaven.com/files/{polyhaven_id}")
    info = api_json(f"https://api.polyhaven.com/info/{polyhaven_id}")
    max_res = info.get("max_resolution")
    max_res_tuple = (int(max_res[0]), int(max_res[1])) if isinstance(max_res, list) and len(max_res) == 2 else None

    if res_pref == "tonemapped":
        tm = files.get("tonemapped")
        if not tm or not tm.get("url"):
            raise RuntimeError(f"No tonemapped JPG available for {polyhaven_id}")
        return tm["url"], "jpg", int(tm.get("size", 0)), max_res_tuple

    hdri = files.get("hdri", {})
    if not hdri:
        raise RuntimeError(f"No hdri map in Poly Haven API for {polyhaven_id}")

    def res_key_num(k: str) -> int:
        digits = "".join(ch for ch in k if ch.isdigit())
        return int(digits) if digits else 0

    available = sorted(
        (k for k, v in hdri.items() if isinstance(v, dict) and "hdr" in v and v["hdr"].get("url")),
        key=res_key_num,
        reverse=True,
    )
    if not available:
        raise RuntimeError(f"No .hdr files found for {polyhaven_id}")

    if res_pref == "max":
        chosen = available[0]
    elif res_pref in hdri and "hdr" in hdri[res_pref]:
        chosen = res_pref
    else:
        # Pick highest resolution <= requested (or closest available)
        target_k = res_key_num(res_pref)
        under = [k for k in available if res_key_num(k) <= target_k]
        chosen = under[0] if under else available[-1]

    entry = hdri[chosen]["hdr"]
    return entry["url"], "hdr", int(entry.get("size", 0)), max_res_tuple


def download_parallel(url: str, dest: Path, expected_size: int = 0, workers: int = 12) -> None:
    """Download a large file using parallel HTTP Range requests with retry."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    if expected_size <= 0:
        head_req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(head_req, timeout=30) as r:
            expected_size = int(r.headers.get("Content-Length", "0"))

    if expected_size < 8 * 1024 * 1024 or workers <= 1:
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=180) as r, dest.open("wb") as out:
            shutil.copyfileobj(r, out, 1 << 20)
        return

    chunk_size = 8 * 1024 * 1024
    ranges = []
    offset = 0
    while offset < expected_size:
        end = min(expected_size - 1, offset + chunk_size - 1)
        ranges.append((offset, end))
        offset = end + 1

    # Pre-allocate file
    with dest.open("wb") as f:
        f.truncate(expected_size)

    completed = [0]
    t0 = time.time()

    def fetch_range(start: int, end: int) -> tuple[int, bytes]:
        for attempt in range(4):
            try:
                req = urllib.request.Request(
                    url,
                    headers={"User-Agent": USER_AGENT, "Range": f"bytes={start}-{end}"},
                )
                with urllib.request.urlopen(req, timeout=90) as r:
                    data = r.read()
                if len(data) != (end - start + 1):
                    raise IOError(f"Short read for {start}-{end}: got {len(data)}")
                return start, data
            except Exception:
                if attempt == 3:
                    raise
                time.sleep(1.0 * (attempt + 1))
        raise RuntimeError("unreachable")

    with dest.open("r+b") as out, concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
        futs = [ex.submit(fetch_range, s, e) for s, e in ranges]
        for fut in concurrent.futures.as_completed(futs):
            start, data = fut.result()
            out.seek(start)
            out.write(data)
            completed[0] += len(data)
            dt = max(0.01, time.time() - t0)
            pct = completed[0] * 100.0 / expected_size
            mb_s = completed[0] / 1e6 / dt
            if completed[0] == expected_size or (completed[0] // (32 * 1024 * 1024)) != ((completed[0] - len(data)) // (32 * 1024 * 1024)):
                print(f"  downloaded {completed[0]/1e6:.1f}/{expected_size/1e6:.1f} MB ({pct:.0f}%, {mb_s:.1f} MB/s)", flush=True)


def slice_with_ffmpeg(ffmpeg: str, src: Path, src_kind: str, out_dir: Path, face_size: int, quality: int = 2) -> None:
    """Slice equirectangular JPG/PNG/HDR into 6 Three.js CubeTexture faces using ffmpeg v360=e:c6x1.

    Verified Three.js CubeTexture orientation mapping from v360 out_forder=rludfb:
      tile 0 (r, +X) -> hflip -> px
      tile 1 (l, -X) -> hflip -> nx
      tile 2 (u, +Y) -> vflip -> py
      tile 3 (d, -Y) -> vflip -> ny
      tile 5 (b, +Z) -> hflip -> pz
      tile 4 (f, -Z) -> hflip -> nz
    """
    out_dir.mkdir(parents=True, exist_ok=True)
    S = face_size
    pre = ""
    if src_kind == "hdr":
        pre = (
            "zscale=pin=bt709:tin=linear:min=gbr:rin=full:p=bt709:t=linear:m=gbr:r=full,"
            "tonemap=hable:desat=0,"
            "zscale=t=iec61966-2-1:p=bt709:m=bt709:r=full,format=rgb24,"
        )
    fc = (
        f"[0:v]{pre}v360=e:c6x1:w={S*6}:h={S}:interp=lanczos:out_forder=rludfb,"
        f"split=6[c0][c1][c2][c3][c4][c5];"
        f"[c0]crop={S}:{S}:{0*S}:0,hflip[px];"
        f"[c1]crop={S}:{S}:{1*S}:0,hflip[nx];"
        f"[c2]crop={S}:{S}:{2*S}:0,vflip[py];"
        f"[c3]crop={S}:{S}:{3*S}:0,vflip[ny];"
        f"[c4]crop={S}:{S}:{5*S}:0,hflip[pz];"
        f"[c5]crop={S}:{S}:{4*S}:0,hflip[nz]"
    )
    cmd = [ffmpeg, "-y", "-loglevel", "warning", "-i", str(src), "-filter_complex", fc]
    for face in FACES:
        cmd += [
            "-map", f"[{face}]",
            "-frames:v", "1",
            "-update", "1",
            "-pix_fmt", "yuvj444p",
            "-q:v", str(quality),
            str(out_dir / f"{face}.jpg"),
        ]
    subprocess.run(cmd, check=True)


def slice_hdr_aces(ffmpeg: str, hdr_path: Path, out_dir: Path, tmp_dir: Path, face_size: int,
                   target_median: float = 0.24, exposure_mul: float = 1.0, quality: int = 2) -> None:
    """Convert Radiance HDR via scripts/equirect-to-cubemap.ps1 (2x2 linear supersample + ACES Filmic)
    and encode the 6 raw RGB faces into 4:4:4 JPEGs via ffmpeg."""
    out_dir.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "powershell",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(CONVERTER_PS1),
            "-InputHdr",
            str(hdr_path),
            "-OutDir",
            str(tmp_dir),
            "-FaceSize",
            str(face_size),
            "-TargetMedian",
            str(target_median),
            "-ExposureMul",
            str(exposure_mul),
        ],
        check=True,
    )
    for face in FACES:
        raw_rgb = tmp_dir / f"{face}.rgb"
        jpg_out = out_dir / f"{face}.jpg"
        subprocess.run(
            [
                ffmpeg, "-y", "-loglevel", "warning",
                "-f", "rawvideo",
                "-pix_fmt", "rgb24",
                "-s", f"{face_size}x{face_size}",
                "-i", str(raw_rgb),
                "-frames:v", "1",
                "-update", "1",
                "-pix_fmt", "yuvj444p",
                "-q:v", str(quality),
                str(jpg_out),
            ],
            check=True,
        )
        raw_rgb.unlink(missing_ok=True)


def collect_faces_meta(env_id: str, expected_size: int | None = None) -> dict[str, dict]:
    env_path = ENV_DIR / env_id
    faces: dict[str, dict] = {}
    for face in FACES:
        jpg = env_path / f"{face}.jpg"
        if not jpg.is_file():
            raise FileNotFoundError(f"Missing cubemap face: {jpg}")
        w, h = jpeg_dimensions(jpg)
        if w != h or (expected_size and w != expected_size):
            raise RuntimeError(f"Unexpected face dimensions for {jpg}: {w}x{h} (expected {expected_size})")
        faces[face] = {
            "path": f"{env_id}/{face}.jpg",
            "sha256": sha256_file(jpg),
            "bytes": jpg.stat().st_size,
            "size": w,
        }
    return faces


def build_catalog_item(env_id: str, faces: dict, source_id: str, resolution: list[int], existing: dict | None = None) -> dict:
    preset = PRESETS.get(env_id, {})
    base = dict(existing or {})
    return {
        "id": env_id,
        "name": preset.get("name", base.get("name", env_id)),
        "short": preset.get("short", base.get("short", preset.get("name", env_id))),
        "kind": "cubemap",
        "ground": base.get("ground", "grounded"),
        "audio": preset.get("audio", base.get("audio", "mountain")),
        "yawOffset": preset.get("yawOffset", base.get("yawOffset", 0.0)),
        "tripodHeight": preset.get("tripodHeight", base.get("tripodHeight", 1.55)),
        "exposure": preset.get("exposure", base.get("exposure", 1.0)),
        "riftColors": preset.get("riftColors", base.get("riftColors", {
            "deep": [0.16, 0.14, 0.24],
            "mid": [0.85, 0.62, 0.28],
            "hot": [1.28, 1.08, 0.80],
        })),
        "resources": {"faces": faces},
        "source": {
            "id": source_id,
            "resolution": resolution,
            "license": "CC0-1.0",
            "url": f"https://polyhaven.com/a/{source_id}",
        },
    }


def update_catalog(env_updates: dict[str, tuple[str, list[int]]]) -> None:
    if CATALOG_PATH.is_file():
        doc = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    else:
        doc = {"schemaVersion": 2, "items": []}

    existing_by_id = {item["id"]: item for item in doc.get("items", []) if isinstance(item, dict) and "id" in item}
    ordered_ids = list(existing_by_id.keys())
    for env_id in env_updates:
        if env_id not in ordered_ids:
            ordered_ids.append(env_id)

    items = []
    for env_id in ordered_ids:
        if env_id in env_updates:
            source_id, res = env_updates[env_id]
            faces = collect_faces_meta(env_id)
            items.append(build_catalog_item(env_id, faces, source_id, res, existing_by_id.get(env_id)))
        else:
            items.append(existing_by_id[env_id])

    out_doc = {"schemaVersion": 2, "items": items}
    CATALOG_PATH.write_text(json.dumps(out_doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Updated {CATALOG_PATH} ({len(items)} environments: {[it['id'] for it in items]})", flush=True)


def fetch_and_slice(ffmpeg: str, polyhaven_id: str, env_id: str, res_pref: str, face_size: int, slicer: str, workers: int) -> tuple[str, list[int]]:
    preset = PRESETS.get(env_id, {})
    url, kind, expected_bytes, max_res = pick_download_source(polyhaven_id, res_pref)
    out_dir = ENV_DIR / env_id
    tmp_dir = Path(tempfile.mkdtemp(prefix=f"ph_{env_id}_"))
    try:
        src_file = tmp_dir / f"{polyhaven_id}.{kind}"
        print(f"[{env_id}] Downloading {polyhaven_id} ({kind}, {expected_bytes/1e6:.1f} MB) from {url}", flush=True)
        download_parallel(url, src_file, expected_bytes, workers=workers)
        if kind == "hdr":
            w, h = read_hdr_dimensions(src_file)
        else:
            w, h = jpeg_dimensions(src_file)
        print(f"[{env_id}] Master resolution: {w}x{h} -> slicing 6x {face_size}x{face_size} cubemap faces", flush=True)

        use_aces = (slicer == "aces-hdr") or (slicer == "auto" and kind == "hdr" and CONVERTER_PS1.is_file() and os.name == "nt")
        t0 = time.time()
        if use_aces:
            slice_hdr_aces(
                ffmpeg, src_file, out_dir, tmp_dir, face_size,
                target_median=preset.get("targetMedian", 0.24),
                exposure_mul=preset.get("exposureMul", 1.0),
            )
        else:
            slice_with_ffmpeg(ffmpeg, src_file, kind, out_dir, face_size)
        dt = time.time() - t0
        faces = collect_faces_meta(env_id, expected_size=face_size)
        total_mb = sum(f["bytes"] for f in faces.values()) / 1e6
        print(f"[{env_id}] Ready in {dt:.1f}s: 6x {face_size}x{face_size} ({total_mb:.2f} MB total)", flush=True)
        return polyhaven_id, [w, h]
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="Download Poly Haven 16K/20K panoramas and slice to Three.js cubemaps.")
    parser.add_argument(
        "targets",
        nargs="*",
        help="Targets as polyhaven_id[:env_id] (e.g. grasslands_sunset:grasslands-sunset lilienstein:lilienstein)",
    )
    parser.add_argument("--res", default="max", help="Resolution preference: max (default), 20k, 16k, 8k, tonemapped")
    parser.add_argument("--face-size", type=int, default=4096, help="Cubemap face width/height in pixels (default 4096)")
    parser.add_argument("--slicer", choices=("auto", "aces-hdr", "ffmpeg"), default="auto", help="Slicing backend")
    parser.add_argument("--ffmpeg", default=None, help="Path to ffmpeg executable")
    parser.add_argument("--workers", type=int, default=12, help="Parallel HTTP range download threads")
    parser.add_argument("--update-catalog", action="store_true", help="Update ar/content/environments/catalog.json")
    parser.add_argument(
        "--sync-existing",
        nargs="*",
        default=[],
        help="Also register existing local env dirs in catalog.json (e.g. alps-peak sunset-lake)",
    )
    args = parser.parse_args()

    ffmpeg = find_ffmpeg(args.ffmpeg)
    updates: dict[str, tuple[str, list[int]]] = {}

    for spec in args.targets:
        if ":" in spec:
            ph_id, env_id = spec.split(":", 1)
        else:
            ph_id = spec
            env_id = spec.replace("_", "-")
        source_id, res = fetch_and_slice(ffmpeg, ph_id, env_id, args.res, args.face_size, args.slicer, args.workers)
        updates[env_id] = (source_id, res)

    for env_id in args.sync_existing:
        preset = PRESETS.get(env_id, {})
        source_id = preset.get("sourceId", env_id.replace("-", "_"))
        res = preset.get("defaultResolution", [16384, 8192])
        updates[env_id] = (source_id, res)

    if args.update_catalog and updates:
        update_catalog(updates)


if __name__ == "__main__":
    main()
