"""Sync large externalized repository assets with Tencent COS (or a public HTTPS mirror).

Immutable content-addressed layout:
    <cosPrefix>/sha256/<sha256>/<basename>

Subcommands:
    generate  Scan repository assets and rewrite tools/assets/cos-assets.manifest.json.
    upload    Idempotently upload manifest assets to Tencent COS (head_object dedupe).
    pull      Idempotently download assets with atomic .part write + SHA-256 check.
    check     Verify local (or git-common-dir) assets against the manifest.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
import hashlib
import json
import mimetypes
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import threading
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen

SCHEMA_VERSION = 1
DEFAULT_COS_PREFIX = "4d-editing/repo-assets"
DEFAULT_MANIFEST_REL = "tools/assets/cos-assets.manifest.json"
CHUNK_BYTES = 1024 * 1024
MULTIPART_THRESHOLD_BYTES = 20 * 1024 * 1024

FLAGSHIP_STAGES = (
    "celestial-pavilion",
    "yangshuo-karst",
    "xiata-ancient-path",
    "heidu-mountain",
    "coastal-retreat",
    "madagascar-island",
    "seychelles-beach",
    "dunhuang-grotto",
)

FLAGSHIP_AUDIO_BANKS = frozenset({
    "celestial-pavilion",
    "dunhuang-grotto",
    "steppe-horizon",
    "snowfield-sunrise",
})

V1_LEGACY_ROOT_STAGES = (
    "abyssal-aurora",
    "celestial-pavilion",
    "prism-nova",
    "cyber-observatory",
)

DUPLICATE_STAGE_HDRS = {
    "ar/content/stages/sponza-courtyard/premiere/house.hdr": "ar/content/stages/cycles-alpine/premiere/house.hdr",
    "ar/content/stages/xiata-valley/premiere/house.hdr": "ar/content/stages/cycles-alpine/premiere/house.hdr",
    "ar/content/stages/basketball-arena/premiere/house.hdr": "ar/content/stages/dunhuang-grotto/premiere/house.hdr",
}

TRACKED_ENVIRONMENTS = (
    "cycles-vista",
    "grasslands-sunset",
    "lilienstein",
    "mirrored-hall",
    "royal-palace",
    "snow-sunrise",
)

MEDIAPIPE_VENDOR_FILES = (
    "ar/vendor/objects/hand_landmarker.task",
    "ar/vendor/objects/wasm/vision_wasm_internal.wasm",
    "ar/vendor/objects/wasm/vision_wasm_nosimd_internal.wasm",
)

SOURCE_AUTHORING_FILES = (
    "tools/stages/font-source/NotoSerifSC[wght].ttf",
    "tools/stages/sources/abyssal-aurora/abyssal-aurora.blend",
    "tools/stages/sources/celestial-pavilion/celestial-pavilion.blend",
    "tools/stages/sources/cyber-observatory/cyber-observatory.blend",
    "tools/stages/sources/prism-nova/prism-nova.blend",
)

PROFILE_DESCRIPTIONS = {
    "flagship": "Unity 8 Flagship stages premiere/stage.glb and premiere/house.hdr",
    "web": "Non-flagship Web stages, 16K environments, MediaPipe vendor, and id01 demo model",
    "sources": "Build-time authoring sources (NotoSerifSC TTF font and Blender .blend sources)",
}

PROFILE_ALIASES = {
    "flagship": ("flagship",),
    "web": ("web",),
    "sources": ("sources",),
    "full": ("flagship", "web"),
    "all": ("flagship", "web", "sources"),
}

CONTENT_TYPES = {
    ".glb": "model/gltf-binary",
    ".hdr": "application/octet-stream",
    ".4dv": "application/octet-stream",
    ".ftc": "application/octet-stream",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".wasm": "application/wasm",
    ".task": "application/octet-stream",
    ".ogg": "audio/ogg",
    ".m4a": "audio/mp4",
    ".wav": "audio/wav",
    ".ttf": "font/ttf",
    ".blend": "application/octet-stream",
}

SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
BUCKET_RE = re.compile(r"^[a-z0-9][a-z0-9-]*-\d+$")
REGION_RE = re.compile(r"^[a-z][a-z0-9-]{1,63}$")


class AssetSyncError(Exception):
    """Sanitized operational error safe to print to stdout/stderr without leaking secrets."""


@dataclass(frozen=True)
class CosAssetConfig:
    secret_id: str = field(repr=False)
    secret_key: str = field(repr=False)
    bucket: str
    region: str

    @classmethod
    def from_env(cls, env: dict[str, str]) -> "CosAssetConfig | None":
        names = ("COS_SECRET_ID", "COS_SECRET_KEY", "COS_BUCKET", "COS_REGION")
        values = [str(env.get(name) or "").strip() for name in names]
        if not any(values):
            return None
        missing = [name for name, val in zip(names, values) if not val]
        if missing:
            raise AssetSyncError("COS configuration incomplete; missing: " + ", ".join(missing))
        secret_id, secret_key, bucket, region = values
        if not BUCKET_RE.fullmatch(bucket) or not REGION_RE.fullmatch(region):
            raise AssetSyncError("Invalid COS_BUCKET or COS_REGION format.")
        return cls(secret_id=secret_id, secret_key=secret_key, bucket=bucket, region=region)


def default_repo_root() -> Path:
    return Path(__file__).resolve().parents[2]


def resolve_git_common_repo_root(repo_root: Path) -> Path | None:
    """Resolve the main repository root when running inside a git worktree."""
    try:
        res = subprocess.run(
            ["git", "-C", str(repo_root), "rev-parse", "--git-common-dir"],
            capture_output=True,
            text=True,
            timeout=5,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if res.returncode != 0:
        return None
    raw = (res.stdout or "").strip().splitlines()
    if not raw:
        return None
    common = Path(raw[0].strip())
    if not common.is_absolute():
        common = (repo_root / common).resolve()
    else:
        common = common.resolve()
    if common.name.lower() == ".git":
        return common.parent
    return None


def _load_dotenv_file(env_path: Path) -> bool:
    if not env_path.is_file():
        return False
    try:
        from dotenv import load_dotenv

        load_dotenv(env_path, override=False, interpolate=False)
        return True
    except ImportError:
        # Lightweight stdlib fallback when python-dotenv is not installed (e.g. public HTTPS mode).
        for raw_line in env_path.read_text(encoding="utf-8", errors="replace").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = val
        return True


def load_repo_dotenv(repo_root: Path, common_root: Path | None = None) -> list[Path]:
    """Load .env from repo_root and (if different) common_root without overriding existing env vars."""
    loaded: list[Path] = []
    candidates = [repo_root / ".env"]
    if common_root and common_root.resolve() != repo_root.resolve():
        candidates.append(common_root / ".env")
    for candidate in candidates:
        if _load_dotenv_file(candidate):
            loaded.append(candidate)
    return loaded


def sha256_file(path: Path) -> tuple[int, str]:
    digest = hashlib.sha256()
    total = 0
    with path.open("rb") as stream:
        while True:
            chunk = stream.read(CHUNK_BYTES)
            if not chunk:
                break
            digest.update(chunk)
            total += len(chunk)
    return total, digest.hexdigest()


def build_cos_key(cos_prefix: str, sha256_hex: str, rel_path: str) -> str:
    prefix = cos_prefix.strip("/")
    basename = PurePosixPath(rel_path).name
    if not basename or basename in (".", ".."):
        raise AssetSyncError(f"Invalid asset basename for path: {rel_path!r}")
    if not SHA256_RE.fullmatch(sha256_hex):
        raise AssetSyncError(f"Invalid sha256 digest: {sha256_hex!r}")
    return f"{prefix}/sha256/{sha256_hex}/{basename}"


def validate_rel_path(rel_path: str) -> str:
    if not isinstance(rel_path, str) or not rel_path or "\\" in rel_path or rel_path.startswith("/"):
        raise AssetSyncError(f"Invalid relative asset path: {rel_path!r}")
    parts = PurePosixPath(rel_path).parts
    if not parts or any(part in ("", ".", "..") for part in parts):
        raise AssetSyncError(f"Unsafe relative asset path: {rel_path!r}")
    return "/".join(parts)


def _strip_win_extended_prefix(path: Path) -> Path:
    raw = str(path)
    if raw.startswith("\\\\?\\UNC\\"):
        return Path("\\\\" + raw[8:])
    if raw.startswith("\\\\?\\"):
        return Path(raw[4:])
    if raw.startswith("//?/UNC/"):
        return Path("//" + raw[8:])
    if raw.startswith("//?/"):
        return Path(raw[4:])
    return path


def resolve_safe_dest(dest_root: Path, rel_path: str) -> Path:
    norm = validate_rel_path(rel_path)
    root_resolved = _strip_win_extended_prefix(dest_root.resolve())
    target = _strip_win_extended_prefix((root_resolved / norm).resolve())
    if not target.is_relative_to(root_resolved):
        raise AssetSyncError(f"Path escapes destination root: {rel_path!r}")
    return target


def validate_manifest(manifest: dict) -> dict:
    if not isinstance(manifest, dict) or manifest.get("schemaVersion") != SCHEMA_VERSION:
        raise AssetSyncError(f"Unsupported manifest schemaVersion (expected {SCHEMA_VERSION}).")
    cos_prefix = str(manifest.get("cosPrefix") or "").strip("/")
    if not cos_prefix:
        raise AssetSyncError("Manifest missing cosPrefix.")
    files = manifest.get("files")
    if not isinstance(files, list):
        raise AssetSyncError("Manifest missing files list.")
    seen_paths: set[str] = set()
    for entry in files:
        if not isinstance(entry, dict):
            raise AssetSyncError("Manifest entry must be an object.")
        rel = validate_rel_path(entry.get("path"))
        if rel in seen_paths:
            raise AssetSyncError(f"Duplicate path in manifest: {rel}")
        seen_paths.add(rel)
        profile = entry.get("profile")
        if profile not in PROFILE_DESCRIPTIONS:
            raise AssetSyncError(f"Invalid profile {profile!r} for {rel}")
        size = entry.get("bytes")
        if type(size) is not int or size <= 0:
            raise AssetSyncError(f"Invalid byte size for {rel}: {size!r}")
        digest = entry.get("sha256")
        if not isinstance(digest, str) or not SHA256_RE.fullmatch(digest):
            raise AssetSyncError(f"Invalid sha256 for {rel}")
        expected_key = build_cos_key(cos_prefix, digest, rel)
        if entry.get("cosKey") != expected_key:
            raise AssetSyncError(f"Non-canonical cosKey for {rel}: expected {expected_key}, got {entry.get('cosKey')!r}")
    return manifest


def load_manifest(manifest_path: Path) -> dict:
    if not manifest_path.is_file():
        raise AssetSyncError(f"Manifest not found: {manifest_path}")
    try:
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as err:
        raise AssetSyncError(f"Failed to parse manifest {manifest_path}: {err}") from None
    return validate_manifest(data)


def select_entries(manifest: dict, profile: str) -> list[dict]:
    if profile not in PROFILE_ALIASES:
        raise AssetSyncError(f"Unknown profile {profile!r}; choose from {', '.join(PROFILE_ALIASES)}.")
    wanted = set(PROFILE_ALIASES[profile])
    return [entry for entry in manifest["files"] if entry["profile"] in wanted]


def _resolve_existing_source(repo_root: Path, common_root: Path | None, rel_path: str) -> Path | None:
    p1 = resolve_safe_dest(repo_root, rel_path)
    if p1.is_file():
        return p1
    if common_root and common_root.resolve() != repo_root.resolve():
        p2 = resolve_safe_dest(common_root, rel_path)
        if p2.is_file():
            return p2
    return None


def discover_manifest_data(repo_root: Path, cos_prefix: str = DEFAULT_COS_PREFIX) -> dict:
    """Scan repo_root (with common_root fallback) and construct deterministic manifest JSON."""
    common_root = resolve_git_common_repo_root(repo_root)
    entries: list[dict] = []
    redundant: list[dict] = []
    added_paths: set[str] = set()

    def add_asset(rel: str, profile: str) -> None:
        norm = validate_rel_path(rel)
        if norm in added_paths:
            return
        src = _resolve_existing_source(repo_root, common_root, norm)
        if src is None:
            raise AssetSyncError(f"Required asset missing while generating manifest: {norm}")
        size, digest = sha256_file(src)
        entries.append({
            "path": norm,
            "profile": profile,
            "bytes": size,
            "sha256": digest,
            "cosKey": build_cos_key(cos_prefix, digest, norm),
        })
        added_paths.add(norm)

    def add_redundant(rel: str, reason: str, replacement: str) -> None:
        norm = validate_rel_path(rel)
        src = _resolve_existing_source(repo_root, common_root, norm)
        size = src.stat().st_size if src and src.is_file() else 0
        redundant.append({
            "path": norm,
            "reason": reason,
            "bytes": size,
            "replacement": validate_rel_path(replacement),
        })

    # 1. Flagship stages: premiere/stage.glb + premiere/house.hdr
    flagship_set = set(FLAGSHIP_STAGES)
    for stage in FLAGSHIP_STAGES:
        add_asset(f"ar/content/stages/{stage}/premiere/stage.glb", "flagship")
        add_asset(f"ar/content/stages/{stage}/premiere/house.hdr", "flagship")

    # 2. v1 legacy root stage.glb / house.hdr -> Step 2 redundant list
    for stage in V1_LEGACY_ROOT_STAGES:
        for fname in ("stage.glb", "house.hdr"):
            rel = f"ar/content/stages/{stage}/{fname}"
            if _resolve_existing_source(repo_root, common_root, rel) is not None:
                add_redundant(rel, "v1_root_legacy", f"ar/content/stages/{stage}/premiere/{fname}")

    # 3. Non-flagship stages: premiere/*.glb, *.hdr, *.4dv + non-flagship exclusive audio
    stages_root = repo_root / "ar" / "content" / "stages"
    if not stages_root.is_dir():
        raise AssetSyncError(f"Missing stages directory: {stages_root}")
    for stage_dir in sorted(p for p in stages_root.iterdir() if p.is_dir()):
        stage = stage_dir.name
        if stage in ("_shared",) or stage in flagship_set:
            continue
        premiere_dir = stage_dir / "premiere"
        if premiere_dir.is_dir():
            for f in sorted(premiere_dir.iterdir()):
                if not f.is_file() or f.suffix.lower() not in (".glb", ".hdr", ".4dv"):
                    continue
                rel = f"ar/content/stages/{stage}/premiere/{f.name}"
                if rel in DUPLICATE_STAGE_HDRS:
                    add_redundant(rel, "duplicate_stage_hdr", DUPLICATE_STAGE_HDRS[rel])
                else:
                    add_asset(rel, "web")
        audio_dir = stage_dir / "audio"
        if audio_dir.is_dir() and stage not in FLAGSHIP_AUDIO_BANKS:
            for f in sorted(audio_dir.iterdir()):
                if not f.is_file() or f.suffix.lower() not in (".ogg", ".m4a", ".wav"):
                    continue
                rel = f"ar/content/stages/{stage}/audio/{f.name}"
                if stage == "basketball-arena":
                    add_redundant(rel, "duplicate_stage_audio", f"ar/content/stages/dunhuang-grotto/audio/{f.name}")
                else:
                    add_asset(rel, "web")

    # 4. 16K environments (6 tracked cubemaps)
    for env_id in TRACKED_ENVIRONMENTS:
        for face in ("nx", "ny", "nz", "px", "py", "pz"):
            add_asset(f"ar/content/environments/{env_id}/{face}.jpg", "web")

    # 5. MediaPipe vendor binaries & id01 demo model
    for rel in MEDIAPIPE_VENDOR_FILES:
        add_asset(rel, "web")
    add_asset("ar/content/id01/model.ftc", "web")

    # 6. Authoring sources
    for rel in SOURCE_AUTHORING_FILES:
        add_asset(rel, "sources")

    entries.sort(key=lambda item: (item["profile"], item["path"]))
    redundant.sort(key=lambda item: item["path"])

    manifest = {
        "schemaVersion": SCHEMA_VERSION,
        "cosPrefix": cos_prefix.strip("/"),
        "profiles": {
            **PROFILE_DESCRIPTIONS,
            "full": list(PROFILE_ALIASES["full"]),
            "all": list(PROFILE_ALIASES["all"]),
        },
        "files": entries,
        "step2RedundantPaths": redundant,
    }
    return validate_manifest(manifest)


def write_manifest_atomic(manifest_path: Path, manifest: dict) -> None:
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = manifest_path.with_suffix(manifest_path.suffix + f".part.{os.getpid()}")
    payload = json.dumps(manifest, indent=2, ensure_ascii=False) + "\n"
    try:
        tmp.write_text(payload, encoding="utf-8")
        os.replace(tmp, manifest_path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def create_cos_client(config: CosAssetConfig):
    try:
        from qcloud_cos import CosConfig, CosS3Client
    except ImportError:
        raise AssetSyncError(
            "Missing COS SDK dependency. Run: python -m pip install -r requirements.txt"
        ) from None
    cos_cfg = CosConfig(
        Region=config.region,
        SecretId=config.secret_id,
        SecretKey=config.secret_key,
        Scheme="https",
        Timeout=120,
    )
    return CosS3Client(cos_cfg)


def _is_cos_404(error: Exception) -> bool:
    getter = getattr(error, "get_status_code", None)
    if callable(getter):
        try:
            return int(getter()) == 404
        except (TypeError, ValueError):
            return False
    return False


def _cos_error_status(error: Exception) -> str:
    getter = getattr(error, "get_status_code", None)
    if callable(getter):
        try:
            code = getter()
            if code is not None:
                return f"HTTP {code}"
        except Exception:
            pass
    return type(error).__name__


def _content_type_for(rel_path: str) -> str:
    suffix = PurePosixPath(rel_path).suffix.lower()
    if suffix in CONTENT_TYPES:
        return CONTENT_TYPES[suffix]
    guessed, _ = mimetypes.guess_type(rel_path)
    return guessed or "application/octet-stream"


def _remote_matches(client, bucket: str, entry: dict) -> bool:
    try:
        headers = client.head_object(Bucket=bucket, Key=entry["cosKey"])
    except Exception as err:
        if _is_cos_404(err):
            return False
        raise AssetSyncError(
            f"COS head_object failed for {entry['path']} ({_cos_error_status(err)})."
        ) from None
    if not isinstance(headers, dict):
        return False
    lowered = {str(k).lower(): str(v) for k, v in headers.items()}
    raw_len = lowered.get("content-length")
    if raw_len is None:
        return False
    try:
        if int(raw_len) != entry["bytes"]:
            return False
    except ValueError:
        return False
    meta_sha = lowered.get("x-cos-meta-sha256")
    if meta_sha and meta_sha.strip().lower() != entry["sha256"]:
        return False
    return True


def _upload_one(client, bucket: str, repo_root: Path, common_root: Path | None, entry: dict, dry_run: bool) -> str:
    src = _resolve_existing_source(repo_root, common_root, entry["path"])
    if src is None:
        raise AssetSyncError(f"Local source missing for upload: {entry['path']}")
    actual_bytes, actual_sha = sha256_file(src)
    if actual_bytes != entry["bytes"] or actual_sha != entry["sha256"]:
        raise AssetSyncError(
            f"Local file digest mismatch for {entry['path']} (run generate to refresh manifest before upload)."
        )
    if dry_run:
        if client is not None and _remote_matches(client, bucket, entry):
            return "skipped"
        return "would_upload"
    if _remote_matches(client, bucket, entry):
        return "skipped"
    ctype = _content_type_for(entry["path"])
    cache_ctrl = "public, max-age=31536000, immutable"
    metadata = {"sha256": entry["sha256"]}
    try:
        if actual_bytes >= MULTIPART_THRESHOLD_BYTES and hasattr(client, "upload_file"):
            client.upload_file(
                Bucket=bucket,
                Key=entry["cosKey"],
                LocalFilePath=str(src),
                PartSize=8,
                MAXThread=4,
                ContentType=ctype,
                CacheControl=cache_ctrl,
                Metadata=metadata,
            )
        else:
            with src.open("rb") as stream:
                client.put_object(
                    Bucket=bucket,
                    Key=entry["cosKey"],
                    Body=stream,
                    ContentType=ctype,
                    CacheControl=cache_ctrl,
                    Metadata=metadata,
                )
    except Exception as err:
        raise AssetSyncError(
            f"COS upload failed for {entry['path']} ({_cos_error_status(err)})."
        ) from None
    return "uploaded"


def upload_assets(
    manifest: dict,
    repo_root: Path,
    profile: str = "all",
    dry_run: bool = False,
    workers: int = 4,
    client=None,
    bucket: str | None = None,
) -> dict:
    entries = select_entries(manifest, profile)
    common_root = resolve_git_common_repo_root(repo_root)
    if client is None:
        load_repo_dotenv(repo_root, common_root)
        cfg = CosAssetConfig.from_env(dict(os.environ))
        if cfg is None:
            if not dry_run:
                raise AssetSyncError(
                    "COS credentials not found in environment or .env (need COS_SECRET_ID, COS_SECRET_KEY, COS_BUCKET, COS_REGION)."
                )
            bucket = bucket or ""
        else:
            bucket = cfg.bucket
            client = create_cos_client(cfg)
    elif not bucket:
        raise AssetSyncError("Bucket name is required when passing a custom COS client.")

    counts = {"uploaded": 0, "skipped": 0, "would_upload": 0, "uploaded_bytes": 0, "skipped_bytes": 0, "total_files": len(entries), "total_bytes": sum(e["bytes"] for e in entries)}
    lock = threading.Lock()
    max_workers = max(1, min(workers, len(entries) or 1))

    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        future_map = {
            pool.submit(_upload_one, client, bucket, repo_root, common_root, entry, dry_run): entry
            for entry in entries
        }
        for future in as_completed(future_map):
            entry = future_map[future]
            status = future.result()
            with lock:
                counts[status] += 1
                if status == "uploaded":
                    counts["uploaded_bytes"] += entry["bytes"]
                elif status == "skipped":
                    counts["skipped_bytes"] += entry["bytes"]
    return counts


def _public_asset_url(base_url: str, cos_key: str) -> str:
    parsed = urlsplit(base_url.strip())
    if parsed.scheme not in ("https", "http") or not parsed.netloc:
        raise AssetSyncError("COS_ASSETS_BASE_URL must be an http(s) URL.")
    encoded_key = "/".join(quote(seg, safe="-_.~") for seg in cos_key.strip("/").split("/"))
    return f"{base_url.strip().rstrip('/')}/{encoded_key}"


def _stream_to_part_and_verify(stream, part_path: Path, entry: dict) -> None:
    digest = hashlib.sha256()
    written = 0
    with part_path.open("wb") as out:
        while True:
            chunk = stream.read(CHUNK_BYTES)
            if not chunk:
                break
            out.write(chunk)
            digest.update(chunk)
            written += len(chunk)
    if written != entry["bytes"]:
        raise AssetSyncError(
            f"Size mismatch downloading {entry['path']}: expected {entry['bytes']} bytes, got {written}."
        )
    actual_sha = digest.hexdigest()
    if actual_sha != entry["sha256"]:
        raise AssetSyncError(
            f"SHA-256 mismatch downloading {entry['path']}: expected {entry['sha256'][:12]}, got {actual_sha[:12]}."
        )


def _pull_one(
    dest_root: Path,
    entry: dict,
    *,
    base_url: str | None,
    client,
    bucket: str | None,
) -> str:
    target = resolve_safe_dest(dest_root, entry["path"])
    if target.is_file() and target.stat().st_size == entry["bytes"]:
        _, actual_sha = sha256_file(target)
        if actual_sha == entry["sha256"]:
            return "skipped"

    target.parent.mkdir(parents=True, exist_ok=True)
    part_path = target.with_name(f"{target.name}.part.{os.getpid()}.{threading.get_ident()}")
    try:
        if base_url:
            url = _public_asset_url(base_url, entry["cosKey"])
            req = Request(url, headers={"User-Agent": "lumina-cos-sync/1"})
            try:
                with urlopen(req, timeout=120) as resp:
                    _stream_to_part_and_verify(resp, part_path, entry)
            except HTTPError as err:
                raise AssetSyncError(f"HTTP {err.code} downloading {entry['path']} from public mirror.") from None
            except URLError as err:
                raise AssetSyncError(f"Network error downloading {entry['path']}: {err.reason}") from None
        else:
            try:
                resp = client.get_object(Bucket=bucket, Key=entry["cosKey"])
            except Exception as err:
                raise AssetSyncError(
                    f"COS get_object failed for {entry['path']} ({_cos_error_status(err)})."
                ) from None
            raw_stream = resp["Body"].get_raw_stream()
            try:
                _stream_to_part_and_verify(raw_stream, part_path, entry)
            finally:
                raw_stream.close()
        os.replace(part_path, target)
    except Exception:
        if part_path.exists():
            try:
                part_path.unlink()
            except OSError:
                pass
        raise
    return "downloaded"


def pull_assets(
    manifest: dict,
    repo_root: Path,
    profile: str = "full",
    dest: Path | None = None,
    use_common_repo: bool = False,
    workers: int = 4,
    base_url: str | None = None,
    client=None,
    bucket: str | None = None,
) -> dict:
    entries = select_entries(manifest, profile)
    common_root = resolve_git_common_repo_root(repo_root)
    if dest is not None:
        dest_root = dest.resolve()
    elif use_common_repo and common_root is not None:
        dest_root = common_root.resolve()
    else:
        dest_root = repo_root.resolve()

    if base_url is None and client is None:
        load_repo_dotenv(repo_root, common_root)
        env_base = str(os.environ.get("COS_ASSETS_BASE_URL") or "").strip()
        if env_base:
            base_url = env_base
        else:
            cfg = CosAssetConfig.from_env(dict(os.environ))
            if cfg is None:
                raise AssetSyncError(
                    "Set COS_ASSETS_BASE_URL (public HTTPS) or configure COS_SECRET_ID/COS_SECRET_KEY/COS_BUCKET/COS_REGION in .env."
                )
            bucket = cfg.bucket
            client = create_cos_client(cfg)
    elif client is not None and not bucket:
        raise AssetSyncError("Bucket name is required when passing a custom COS client.")

    mode = "public-https" if base_url else "cos-sdk"
    counts = {
        "mode": mode,
        "dest": str(dest_root),
        "downloaded": 0,
        "skipped": 0,
        "downloaded_bytes": 0,
        "skipped_bytes": 0,
        "total_files": len(entries),
        "total_bytes": sum(e["bytes"] for e in entries),
    }
    lock = threading.Lock()
    max_workers = max(1, min(workers, len(entries) or 1))

    # Pre-validate destination paths and create parent directories on the main thread
    # to avoid Windows Path.resolve() + concurrent mkdir() extended-prefix races.
    for entry in entries:
        resolve_safe_dest(dest_root, entry["path"]).parent.mkdir(parents=True, exist_ok=True)

    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        future_map = {
            pool.submit(_pull_one, dest_root, entry, base_url=base_url, client=client, bucket=bucket): entry
            for entry in entries
        }
        for future in as_completed(future_map):
            entry = future_map[future]
            status = future.result()
            with lock:
                counts[status] += 1
                if status == "downloaded":
                    counts["downloaded_bytes"] += entry["bytes"]
                else:
                    counts["skipped_bytes"] += entry["bytes"]
    return counts


def check_assets(
    manifest: dict,
    repo_root: Path,
    profile: str = "full",
    dest: Path | None = None,
    allow_common_repo: bool = False,
    verify_hash: bool = True,
) -> dict:
    entries = select_entries(manifest, profile)
    target_root = dest.resolve() if dest is not None else repo_root.resolve()
    common_root = resolve_git_common_repo_root(repo_root) if allow_common_repo else None
    if common_root and common_root.resolve() == target_root:
        common_root = None

    ok_local = 0
    ok_common = 0
    missing: list[str] = []
    corrupt: list[dict] = []

    for entry in entries:
        rel = entry["path"]
        p_local = resolve_safe_dest(target_root, rel)
        p_common = resolve_safe_dest(common_root, rel) if common_root else None
        chosen: Path | None = None
        source_kind = ""
        if p_local.is_file():
            chosen = p_local
            source_kind = "local"
        elif p_common is not None and p_common.is_file():
            chosen = p_common
            source_kind = "common"

        if chosen is None:
            missing.append(rel)
            continue
        actual_size = chosen.stat().st_size
        if actual_size != entry["bytes"]:
            corrupt.append({"path": rel, "reason": f"size {actual_size} != {entry['bytes']}"})
            continue
        if verify_hash:
            _, actual_sha = sha256_file(chosen)
            if actual_sha != entry["sha256"]:
                corrupt.append({"path": rel, "reason": f"sha256 {actual_sha[:12]} != {entry['sha256'][:12]}"})
                continue
        if source_kind == "local":
            ok_local += 1
        else:
            ok_common += 1

    return {
        "profile": profile,
        "total": len(entries),
        "ok_local": ok_local,
        "ok_common": ok_common,
        "missing": missing,
        "corrupt": corrupt,
        "ok": not missing and not corrupt,
    }


def summarize_missing_fast(repo_root: Path, profile: str = "full", allow_common_repo: bool = True) -> dict | None:
    """Fast startup check (size-only, no hashing) safe for serve.py."""
    manifest_path = repo_root / DEFAULT_MANIFEST_REL
    if not manifest_path.is_file():
        return None
    try:
        manifest = load_manifest(manifest_path)
        return check_assets(
            manifest,
            repo_root,
            profile=profile,
            allow_common_repo=allow_common_repo,
            verify_hash=False,
        )
    except AssetSyncError:
        return None


def _fmt_mb(num_bytes: int) -> str:
    return f"{num_bytes / 1e6:.2f} MB"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo-root", type=Path, default=default_repo_root(), help="Repository root path")
    parser.add_argument("--manifest", type=Path, help="Path to cos-assets.manifest.json")

    sub = parser.add_subparsers(dest="command", required=True)

    p_gen = sub.add_parser("generate", help="Generate/update cos-assets.manifest.json from repository files")
    p_gen.add_argument("--prefix", default=DEFAULT_COS_PREFIX, help="COS object key prefix")

    p_up = sub.add_parser("upload", help="Upload manifest assets to Tencent COS (idempotent)")
    p_up.add_argument("--profile", default="all", choices=list(PROFILE_ALIASES))
    p_up.add_argument("--dry-run", action="store_true")
    p_up.add_argument("--workers", type=int, default=4)

    p_pull = sub.add_parser("pull", help="Download manifest assets to local workspace (idempotent)")
    p_pull.add_argument("--profile", default="full", choices=list(PROFILE_ALIASES))
    p_pull.add_argument("--dest", type=Path, help="Destination root directory (default: repo root)")
    p_pull.add_argument("--common-repo", action="store_true", help="Pull into git common-dir main repo root")
    p_pull.add_argument("--workers", type=int, default=4)

    p_chk = sub.add_parser("check", help="Verify local asset presence and SHA-256 digests")
    p_chk.add_argument("--profile", default="full", choices=list(PROFILE_ALIASES))
    p_chk.add_argument("--dest", type=Path, help="Target root directory to inspect")
    p_chk.add_argument("--allow-common-repo", action="store_true", help="Allow fallback to git common-dir main repo")
    p_chk.add_argument("--quick", action="store_true", help="Verify file existence and byte size only (skip SHA-256)")

    args = parser.parse_args(argv)
    repo_root = args.repo_root.resolve()
    manifest_path = args.manifest.resolve() if args.manifest else (repo_root / DEFAULT_MANIFEST_REL)

    try:
        if args.command == "generate":
            manifest = discover_manifest_data(repo_root, cos_prefix=args.prefix)
            write_manifest_atomic(manifest_path, manifest)
            total_bytes = sum(e["bytes"] for e in manifest["files"])
            by_prof = {}
            for prof in PROFILE_DESCRIPTIONS:
                sub_entries = [e for e in manifest["files"] if e["profile"] == prof]
                by_prof[prof] = f"{len(sub_entries)} files / {_fmt_mb(sum(e['bytes'] for e in sub_entries))}"
            print(
                f"[cos-assets] Generated {manifest_path}: {len(manifest['files'])} files ({_fmt_mb(total_bytes)}), "
                f"step2Redundant={len(manifest['step2RedundantPaths'])}"
            )
            for prof, desc in by_prof.items():
                print(f"  - {prof}: {desc}")
            return 0

        manifest = load_manifest(manifest_path)

        if args.command == "upload":
            res = upload_assets(
                manifest,
                repo_root,
                profile=args.profile,
                dry_run=args.dry_run,
                workers=args.workers,
            )
            tag = "DRY-RUN" if args.dry_run else "UPLOAD"
            print(
                f"[cos-assets] {tag} profile={args.profile}: total={res['total_files']} ({_fmt_mb(res['total_bytes'])}), "
                f"uploaded={res['uploaded']} ({_fmt_mb(res['uploaded_bytes'])}), "
                f"skipped={res['skipped']} ({_fmt_mb(res['skipped_bytes'])})"
                + (f", would_upload={res['would_upload']}" if args.dry_run else "")
            )
            return 0

        if args.command == "pull":
            res = pull_assets(
                manifest,
                repo_root,
                profile=args.profile,
                dest=args.dest,
                use_common_repo=args.common_repo,
                workers=args.workers,
            )
            print(
                f"[cos-assets] PULL ({res['mode']}) profile={args.profile} -> {res['dest']}: "
                f"total={res['total_files']} ({_fmt_mb(res['total_bytes'])}), "
                f"downloaded={res['downloaded']} ({_fmt_mb(res['downloaded_bytes'])}), "
                f"skipped={res['skipped']} ({_fmt_mb(res['skipped_bytes'])})"
            )
            return 0

        if args.command == "check":
            res = check_assets(
                manifest,
                repo_root,
                profile=args.profile,
                dest=args.dest,
                allow_common_repo=args.allow_common_repo,
                verify_hash=not args.quick,
            )
            if res["ok"]:
                print(
                    f"[cos-assets] CHECK OK profile={args.profile}: {res['total']} files verified "
                    f"(local={res['ok_local']}, common_repo={res['ok_common']})."
                )
                return 0
            print(
                f"[cos-assets] CHECK FAILED profile={args.profile}: "
                f"missing={len(res['missing'])}, corrupt={len(res['corrupt'])} / {res['total']} files.",
                file=sys.stderr,
            )
            for rel in res["missing"][:10]:
                print(f"  MISSING: {rel}", file=sys.stderr)
            if len(res["missing"]) > 10:
                print(f"  ... and {len(res['missing']) - 10} more missing files", file=sys.stderr)
            for item in res["corrupt"][:10]:
                print(f"  CORRUPT: {item['path']} ({item['reason']})", file=sys.stderr)
            print(
                f"Run: python tools/assets/sync-cos-assets.py pull --profile {args.profile}",
                file=sys.stderr,
            )
            return 1
    except AssetSyncError as err:
        print(f"[cos-assets] ERROR: {err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
