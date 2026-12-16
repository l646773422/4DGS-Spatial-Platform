"""Download true 16K CC0 Poly Haven Radiance HDR masters and convert to 4096x4096x6 cubemaps."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
RAW_DIR = ROOT / "tmp" / "vr-env-raw"
OUT_DIR = ROOT / "ar" / "content" / "environments"
PREVIEW_DIR = Path(
    r"C:\Users\123\.gemini\antigravity-cli\brain\29d8569b-ab04-43f4-a41d-181f79405ce4\scratch\cubemap-check"
)
CONVERTER_PS1 = ROOT / "scripts" / "equirect-to-cubemap.ps1"
FACE_SIZE = 4096
FACES = ("px", "nx", "py", "ny", "pz", "nz")
OBSOLETE_PANORAMAS = ("starry-lake.jpg", "golden-lake.jpg", "alps-peak.jpg", "grand-stage.jpg")
FALLBACK_MAGICK = Path(r"D:\Program Files\ImageMagick-7.1.1-Q16-HDRI\magick.exe")

SCENES = [
    {
        "id": "snow-sunrise",
        "name": "雪原日出 · 16K",
        "short": "雪原日出",
        "sourceId": "stierberg_sunrise",
        "sourceUrl": "https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/16k%2B/stierberg_sunrise_16k.hdr",
        "author": "Andreas Mischok (Poly Haven, CC0)",
        "audio": "mountain",
        "yawOffset": -0.45,
        "tripodHeight": 1.55,
        "exposure": 1.0,
        "targetMedian": 0.24,
        "exposureMul": 1.0,
        "riftColors": {"deep": [0.22, 0.14, 0.36], "mid": [0.95, 0.66, 0.26], "hot": [1.30, 1.12, 0.82]},
    },
    {
        "id": "alps-peak",
        "name": "阿尔卑斯 · 16K",
        "short": "阿尔卑斯",
        "sourceId": "alps_field",
        "sourceUrl": "https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/16k%2B/alps_field_16k.hdr",
        "author": "Andreas Mischok (Poly Haven, CC0)",
        "audio": "mountain",
        "yawOffset": 0.0,
        "tripodHeight": 1.55,
        "exposure": 1.0,
        "targetMedian": 0.24,
        "exposureMul": 1.0,
        "riftColors": {"deep": [0.06, 0.22, 0.46], "mid": [0.32, 0.82, 1.18], "hot": [1.12, 1.18, 1.32]},
    },
    {
        "id": "sunset-lake",
        "name": "暮光山湖 · 16K",
        "short": "暮光山湖",
        "sourceId": "qwantani_sunset",
        "sourceUrl": "https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/16k%2B/qwantani_sunset_16k.hdr",
        "author": "Greg Zaal & Jarod Guest (Poly Haven, CC0)",
        "audio": "lakeside",
        "yawOffset": -0.55,
        "tripodHeight": 1.55,
        "exposure": 1.0,
        "targetMedian": 0.20,
        "exposureMul": 1.0,
        "riftColors": {"deep": [0.34, 0.12, 0.05], "mid": [1.02, 0.56, 0.18], "hot": [1.32, 0.98, 0.68]},
    },
    {
        "id": "milky-ridge",
        "name": "银河山巅 · 16K",
        "short": "银河山巅",
        "sourceId": "qwantani_night",
        "sourceUrl": "https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/16k%2B/qwantani_night_16k.hdr",
        "author": "Greg Zaal & Jarod Guest (Poly Haven, CC0)",
        "audio": "starlight",
        "yawOffset": 0.0,
        "tripodHeight": 1.55,
        "exposure": 1.0,
        "targetMedian": 0.11,
        "exposureMul": 1.0,
        "riftColors": {"deep": [0.05, 0.14, 0.42], "mid": [0.18, 0.72, 1.18], "hot": [0.96, 0.96, 1.32]},
    },
]


def find_magick() -> str:
    exe = shutil.which("magick")
    if exe:
        return exe
    if FALLBACK_MAGICK.is_file():
        return str(FALLBACK_MAGICK)
    raise FileNotFoundError("ImageMagick 'magick' executable was not found on PATH or fallback path")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def resolve_hdr_url(source_id: str, fallback_url: str) -> str:
    api_url = f"https://api.polyhaven.com/files/{source_id}"
    req = urllib.request.Request(api_url, headers={"User-Agent": "4DGS-VR-Environment-Fetcher/2.1"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        hdr_16k = data.get("hdri", {}).get("16k", {}).get("hdr", {}).get("url")
        if hdr_16k:
            return hdr_16k
    except Exception as exc:
        print(f"API lookup fallback for {source_id}: {exc}", flush=True)
    return fallback_url


def download_file(url: str, dest: Path):
    dest.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": "4DGS-VR-Environment-Fetcher/2.1"})
    with urllib.request.urlopen(req, timeout=300) as resp, dest.open("wb") as out:
        shutil.copyfileobj(resp, out, 1024 * 1024)


def read_hdr_dims(hdr_path: Path):
    with hdr_path.open("rb") as stream:
        head = stream.read(8192).decode("ascii", errors="replace")
    lines = [line.strip("\r") for line in head.split("\n")]
    blank_idx = lines.index("")
    parts = lines[blank_idx + 1].strip().split()
    if len(parts) != 4 or parts[0] != "-Y" or parts[2] != "+X":
        raise RuntimeError(f"Unexpected HDR resolution line in {hdr_path}: {lines[blank_idx + 1]}")
    return int(parts[3]), int(parts[1])


def identify_dims(magick: str, img_path: Path):
    ident = subprocess.run(
        [magick, "identify", "-format", "%wx%h", str(img_path)],
        check=True,
        capture_output=True,
        text=True,
    )
    w_str, h_str = ident.stdout.strip().split("x")
    return int(w_str), int(h_str)


def write_preview(magick: str, scene_id: str, nz_jpg: Path):
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    preview_path = PREVIEW_DIR / f"{scene_id}-nz.jpg"
    subprocess.run(
        [
            magick,
            str(nz_jpg),
            "-resize",
            "512x512!",
            "-quality",
            "90",
            str(preview_path),
        ],
        check=True,
    )


def collect_existing_scene_meta(magick: str, scene: dict):
    scene_out = OUT_DIR / scene["id"]
    faces_meta = {}
    total_bytes = 0
    for face in FACES:
        jpg_face = scene_out / f"{face}.jpg"
        if not jpg_face.is_file():
            raise FileNotFoundError(f"Missing {jpg_face}; run without --scenes to build all scenes")
        out_w, out_h = identify_dims(magick, jpg_face)
        if (out_w, out_h) != (FACE_SIZE, FACE_SIZE):
            raise RuntimeError(f"Expected {FACE_SIZE}x{FACE_SIZE} for {jpg_face}, got {out_w}x{out_h}")
        size = jpg_face.stat().st_size
        total_bytes += size
        faces_meta[face] = {
            "path": f"{scene['id']}/{face}.jpg",
            "sha256": sha256_file(jpg_face),
            "bytes": size,
            "size": FACE_SIZE,
        }
    return faces_meta, (16384, 8192), total_bytes


def process_scene(magick: str, scene: dict):
    scene_raw = RAW_DIR / scene["id"]
    scene_out = OUT_DIR / scene["id"]
    shutil.rmtree(scene_raw, ignore_errors=True)
    scene_raw.mkdir(parents=True, exist_ok=True)
    scene_out.mkdir(parents=True, exist_ok=True)
    master_hdr = scene_raw / f"{scene['sourceId']}_16k.hdr"
    try:
        hdr_url = resolve_hdr_url(scene["sourceId"], scene["sourceUrl"])
        print(f"Downloading {hdr_url} ...", flush=True)
        download_file(hdr_url, master_hdr)
        src_w, src_h = read_hdr_dims(master_hdr)
        hdr_mb = master_hdr.stat().st_size / 1e6
        print(f"Converting {master_hdr.name} ({src_w}x{src_h}, {hdr_mb:.1f} MB) -> 6x {FACE_SIZE}x{FACE_SIZE} ACES cubemap ...", flush=True)
        subprocess.run(
            [
                "powershell",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(CONVERTER_PS1),
                "-InputHdr",
                str(master_hdr),
                "-OutDir",
                str(scene_raw),
                "-FaceSize",
                str(FACE_SIZE),
                "-TargetMedian",
                str(scene["targetMedian"]),
                "-ExposureMul",
                str(scene["exposureMul"]),
            ],
            check=True,
        )
        master_hdr.unlink(missing_ok=True)

        faces_meta = {}
        total_bytes = 0
        for face in FACES:
            raw_face = scene_raw / f"{face}.rgb"
            jpg_face = scene_out / f"{face}.jpg"
            subprocess.run(
                [
                    magick,
                    "-size",
                    f"{FACE_SIZE}x{FACE_SIZE}",
                    "-depth",
                    "8",
                    "-colorspace",
                    "sRGB",
                    f"rgb:{raw_face}",
                    "-strip",
                    "-interlace",
                    "None",
                    "-sampling-factor",
                    "4:4:4",
                    "-quality",
                    "92",
                    str(jpg_face),
                ],
                check=True,
            )
            raw_face.unlink(missing_ok=True)
            out_w, out_h = identify_dims(magick, jpg_face)
            if (out_w, out_h) != (FACE_SIZE, FACE_SIZE):
                raise RuntimeError(f"Expected {FACE_SIZE}x{FACE_SIZE} for {jpg_face}, got {out_w}x{out_h}")
            size = jpg_face.stat().st_size
            total_bytes += size
            faces_meta[face] = {
                "path": f"{scene['id']}/{face}.jpg",
                "sha256": sha256_file(jpg_face),
                "bytes": size,
                "size": FACE_SIZE,
            }
        write_preview(magick, scene["id"], scene_out / "nz.jpg")
        print(f"Ready: {scene['id']} ({src_w}x{src_h} -> {FACE_SIZE}x6, total {total_bytes / 1e6:.2f} MB)", flush=True)
        return faces_meta, (src_w, src_h)
    finally:
        shutil.rmtree(scene_raw, ignore_errors=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--scenes", nargs="*", help="Optional subset of scene IDs to download/convert")
    args = parser.parse_args()
    selected = set(args.scenes) if args.scenes else None

    magick = find_magick()
    if RAW_DIR.exists():
        shutil.rmtree(RAW_DIR, ignore_errors=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for name in OBSOLETE_PANORAMAS:
        (OUT_DIR / name).unlink(missing_ok=True)

    items = []
    license_lines = [
        "Curated true 16K (16384x8192 Radiance HDR -> linear ACES Filmic 4096x4096 x 6 faces) VR cubemap environments from Poly Haven.",
        "License: CC0 1.0 Universal (Public Domain Dedication) - https://creativecommons.org/publicdomain/zero/1.0/",
        "",
        "Included cubemap environments (2x2 linear-HDR supersampled bilinear, ACES Filmic + sRGB, 4:4:4 q92 JPEGs):",
    ]
    try:
        for scene in SCENES:
            if selected is None or scene["id"] in selected:
                faces_meta, (src_w, src_h) = process_scene(magick, scene)
            else:
                faces_meta, (src_w, src_h), _ = collect_existing_scene_meta(magick, scene)
            items.append(
                {
                    "id": scene["id"],
                    "name": scene["name"],
                    "short": scene["short"],
                    "kind": "cubemap",
                    "ground": "grounded",
                    "audio": scene["audio"],
                    "yawOffset": scene["yawOffset"],
                    "tripodHeight": scene["tripodHeight"],
                    "exposure": scene["exposure"],
                    "riftColors": scene["riftColors"],
                    "resources": {"faces": faces_meta},
                    "source": {
                        "id": scene["sourceId"],
                        "resolution": [src_w, src_h],
                        "license": "CC0-1.0",
                        "url": f"https://polyhaven.com/a/{scene['sourceId']}",
                    },
                }
            )
            license_lines.append(
                f"- {scene['id']}/*: {scene['name']} (source: {scene['sourceId']} {src_w}x{src_h} HDR, {scene['author']}, https://polyhaven.com/a/{scene['sourceId']})"
            )
    finally:
        if RAW_DIR.exists():
            shutil.rmtree(RAW_DIR, ignore_errors=True)

    catalog = {"schemaVersion": 2, "items": items}
    (OUT_DIR / "catalog.json").write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    (OUT_DIR / "LICENSE-CC0.txt").write_text("\n".join(license_lines) + "\n", encoding="utf-8")
    print(f"Wrote schemaVersion 2 catalog.json ({len(items)} scenes) and LICENSE-CC0.txt", flush=True)


if __name__ == "__main__":
    main()
