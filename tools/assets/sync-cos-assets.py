"""Sync large externalized repository assets with Tencent COS (or a public HTTPS mirror).

Immutable content-addressed layout:
    <cosPrefix>/sha256/<sha256>/<basename>

Subcommands:
    status         Show local asset state (OK, MODIFIED_LOCAL, MISSING_LOCAL, UNTRACKED_NEW, CATALOG_DRIFT).
    publish        Atomically upload modified/new assets, HEAD-verify on COS, then update manifest & catalogs.
    pull           Safe idempotent download with non-clobber protection, auto version upgrade/rollback, and common-repo cache reuse.
    check          Verify local (or git-common-dir) assets against the manifest.
    verify-remote  Verify manifest entries (all or changed since --base-ref) exist on COS with matching Content-Length.
    audit-remote   Read-only COS bucket audit classifying active manifest objects vs historical rollback objects.
    generate       Scan repository assets and rewrite tools/assets/cos-assets.manifest.json.
    upload         Idempotently upload manifest assets to Tencent COS (head_object dedupe).
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from datetime import datetime, timezone
import hashlib
import json
import mimetypes
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import threading
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen

SCHEMA_VERSION = 1
STATE_SCHEMA_VERSION = 1
DEFAULT_COS_PREFIX = "4d-editing/repo-assets"
DEFAULT_MANIFEST_REL = "tools/assets/cos-assets.manifest.json"
STAGE_CATALOG_REL = "ar/content/stages/catalog.json"
ENV_CATALOG_REL = "ar/content/environments/catalog.json"
VENDOR_OBJECTS_MANIFEST_REL = "ar/vendor/objects/manifest.json"
ID01_CONFIG_REL = "ar/content/id01/config.json"
OPTIONAL_ASSETS_MANIFEST_REL = "ar/content/optional-assets.manifest.json"
SYNCED_STATE_FILENAME = "cos-synced-state.json"

CHUNK_BYTES = 1024 * 1024
MULTIPART_THRESHOLD_BYTES = 20 * 1024 * 1024
MAX_KNOWN_SHAS_PER_FILE = 32

FLAGSHIP_STAGES = (
    "yangshuo-karst",
    "xiata-ancient-path",
    "heidu-mountain",
    "coastal-retreat",
    "madagascar-island",
    "seychelles-beach",
    "snowfield-sunrise",
    "basketball-arena",
)

FLAGSHIP_HDR_STAGE_MAP = {
    "basketball-arena": "dunhuang-grotto",
}

FLAGSHIP_ASSET_PATHS = frozenset(
    path
    for stage in FLAGSHIP_STAGES
    for path in (
        f"ar/content/stages/{stage}/premiere/stage.glb",
        f"ar/content/stages/{FLAGSHIP_HDR_STAGE_MAP.get(stage, stage)}/premiere/house.hdr",
    )
)

AUTHORITATIVE_ACTOR_FILES = (
    "dist/LatinSolo_550f_SH0_PCG_merge120k_clean_v4.gsseq",
    "dist/DH_Solo_PCG_gold_SH0_v4.gsseq",
    "dist/DH_Solo_PCG_blue_SH0_v4.gsseq",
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
    "flagship": "Unity 8 Flagship stages premiere/stage.glb and premiere/house.hdr (including basketball-arena -> dunhuang-grotto HDR)",
    "web": "Non-flagship Web stages, 16K environments, MediaPipe vendor, and id01 demo model",
    "sources": "Build-time authoring sources (NotoSerifSC TTF font and Blender .blend sources)",
    "actors": "Unity 3 authoritative .gsseq actors in dist/ (~1.44 GB, opt-in only)",
}

PROFILE_ALIASES = {
    "flagship": ("flagship",),
    "web": ("web",),
    "sources": ("sources",),
    "actors": ("actors",),
    "runtime": ("flagship", "web"),
    "all": ("flagship", "web", "sources"),
    "full": ("flagship", "web", "sources", "actors"),
}

CONTENT_TYPES = {
    ".glb": "model/gltf-binary",
    ".hdr": "application/octet-stream",
    ".4dv": "application/octet-stream",
    ".ftc": "application/octet-stream",
    ".gsseq": "application/octet-stream",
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


class LocalConflictError(AssetSyncError):
    """Raised by safe pull when local unpublished modifications would be overwritten."""

    def __init__(self, conflicts: list[dict], message: str | None = None):
        self.conflicts = conflicts
        if message is None:
            names = ", ".join(c["path"] for c in conflicts[:5])
            extra = f" (+{len(conflicts) - 5} more)" if len(conflicts) > 5 else ""
            message = (
                f"本地存在 {len(conflicts)} 个未发布修改，已拒绝覆盖: {names}{extra}。"
                "请先运行 `python tools/assets/sync-cos-assets.py publish` 上传，"
                "或确认丢弃本地改动后加 `--force`，或使用 `--backup` 备份后再覆盖。"
            )
        super().__init__(message)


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


def _run_git(repo_root: Path, args: list[str], *, timeout: int = 10) -> subprocess.CompletedProcess | None:
    try:
        return subprocess.run(
            ["git", "-C", str(repo_root), *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.SubprocessError):
        return None


def resolve_git_dir(repo_root: Path) -> Path | None:
    """Resolve the .git directory for repo_root itself (never walking up to an outer repo)."""
    resolved_root = _strip_win_extended_prefix(repo_root.resolve())
    if not (resolved_root / ".git").exists():
        return None
    res = _run_git(resolved_root, ["rev-parse", "--show-toplevel", "--git-dir"], timeout=5)
    if res is None or res.returncode != 0:
        return None
    lines = [line.strip() for line in (res.stdout or "").splitlines() if line.strip()]
    if len(lines) < 2:
        return None
    top = _strip_win_extended_prefix(Path(lines[0]).resolve())
    if top != resolved_root:
        return None
    git_dir = Path(lines[1])
    if not git_dir.is_absolute():
        git_dir = (resolved_root / git_dir).resolve()
    else:
        git_dir = git_dir.resolve()
    return _strip_win_extended_prefix(git_dir)


def resolve_git_common_repo_root(repo_root: Path) -> Path | None:
    """Resolve the main repository root when running inside a git worktree."""
    resolved_root = _strip_win_extended_prefix(repo_root.resolve())
    if not (resolved_root / ".git").exists():
        return None
    res = _run_git(resolved_root, ["rev-parse", "--show-toplevel", "--git-common-dir"], timeout=5)
    if res is None or res.returncode != 0:
        return None
    lines = [line.strip() for line in (res.stdout or "").splitlines() if line.strip()]
    if len(lines) < 2:
        return None
    top = _strip_win_extended_prefix(Path(lines[0]).resolve())
    if top != resolved_root:
        return None
    common = Path(lines[1])
    if not common.is_absolute():
        common = (resolved_root / common).resolve()
    else:
        common = common.resolve()
    common = _strip_win_extended_prefix(common)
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


def normalize_user_path(raw_path: str, repo_root: Path) -> str:
    """Normalize a CLI/user path (Windows or POSIX, relative or absolute inside repo_root) to a safe rel_path."""
    if not isinstance(raw_path, str) or not raw_path.strip():
        raise AssetSyncError(f"Invalid path argument: {raw_path!r}")
    text = raw_path.strip()
    candidate = Path(text)
    root_resolved = _strip_win_extended_prefix(repo_root.resolve())
    if candidate.is_absolute():
        abs_path = _strip_win_extended_prefix(candidate.resolve())
        if not abs_path.is_relative_to(root_resolved):
            raise AssetSyncError(f"Path is outside repository root: {raw_path!r}")
        rel = abs_path.relative_to(root_resolved).as_posix()
        return validate_rel_path(rel)
    posix = text.replace("\\", "/")
    while posix.startswith("./"):
        posix = posix[2:]
    posix = posix.rstrip("/")
    return validate_rel_path(posix)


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


def load_manifest_at_git_ref(repo_root: Path, git_ref: str, manifest_rel: str = DEFAULT_MANIFEST_REL) -> dict | None:
    """Read and validate cos-assets.manifest.json at a specific git revision, or None if unavailable."""
    if resolve_git_dir(repo_root) is None:
        return None
    res = _run_git(repo_root, ["show", f"{git_ref}:{manifest_rel}"], timeout=10)
    if res is None or res.returncode != 0 or not res.stdout.strip():
        return None
    try:
        data = json.loads(res.stdout)
        return validate_manifest(data)
    except (json.JSONDecodeError, AssetSyncError):
        return None


def select_entries(manifest: dict, profile: str) -> list[dict]:
    if profile not in PROFILE_ALIASES:
        raise AssetSyncError(f"Unknown profile {profile!r}; choose from {', '.join(PROFILE_ALIASES)}.")
    wanted = set(PROFILE_ALIASES[profile])
    return [entry for entry in manifest["files"] if entry["profile"] in wanted]


def _normalize_stage_list(stages: list[str] | None) -> list[str]:
    if not stages:
        return []
    out: list[str] = []
    for raw in stages:
        for part in str(raw).split(","):
            s = part.strip()
            if s and s not in out:
                out.append(s)
    return out


def _path_matches_filters(rel_path: str, norm_paths: list[str]) -> bool:
    for p in norm_paths:
        if rel_path == p or rel_path.startswith(p + "/"):
            return True
    return False


def filter_entries(
    manifest: dict,
    repo_root: Path,
    *,
    profile: str = "all",
    stages: list[str] | None = None,
    paths: list[str] | None = None,
) -> list[dict]:
    entries = select_entries(manifest, profile)
    stage_list = _normalize_stage_list(stages)
    norm_paths = [normalize_user_path(p, repo_root) for p in (paths or [])]
    if stage_list:
        prefixes = tuple(f"ar/content/stages/{s}/" for s in stage_list)
        entries = [e for e in entries if e["path"].startswith(prefixes)]
    if norm_paths:
        entries = [e for e in entries if _path_matches_filters(e["path"], norm_paths)]
    if (stage_list or norm_paths) and not entries:
        raise AssetSyncError(
            f"No manifest entries matched filters (profile={profile}, stages={stage_list}, paths={norm_paths})."
        )
    return entries


def infer_profile_for_path(rel_path: str) -> str:
    norm = validate_rel_path(rel_path)
    if norm in FLAGSHIP_ASSET_PATHS:
        return "flagship"
    if norm in AUTHORITATIVE_ACTOR_FILES:
        return "actors"
    if norm.startswith("tools/stages/sources/") or norm.startswith("tools/stages/font-source/"):
        return "sources"
    return "web"


def _is_temp_or_backup_name(name: str) -> bool:
    return ".part." in name or ".local-bak." in name or name.endswith(".tmp")


def _load_optional_env_ids(repo_root: Path) -> set[str]:
    opt_path = repo_root / OPTIONAL_ASSETS_MANIFEST_REL
    if not opt_path.is_file():
        return set()
    try:
        data = json.loads(opt_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return set()
    envs = data.get("environments")
    if not isinstance(envs, list):
        return set()
    return {str(e["id"]) for e in envs if isinstance(e, dict) and e.get("id")}


def scan_managed_disk_files(repo_root: Path) -> list[tuple[str, str]]:
    """Scan managed heavy-asset directories on disk and return sorted [(rel_path, inferred_profile)]."""
    root_resolved = _strip_win_extended_prefix(repo_root.resolve())
    found: dict[str, str] = {}

    def record(path_obj: Path) -> None:
        if not path_obj.is_file() or path_obj.is_symlink() or _is_temp_or_backup_name(path_obj.name):
            return
        rel = _strip_win_extended_prefix(path_obj.resolve()).relative_to(root_resolved).as_posix()
        found[rel] = infer_profile_for_path(rel)

    stages_root = root_resolved / "ar" / "content" / "stages"
    if stages_root.is_dir():
        for stage_dir in sorted(p for p in stages_root.iterdir() if p.is_dir()):
            stage = stage_dir.name
            if stage == "_shared":
                continue
            premiere_dir = stage_dir / "premiere"
            if premiere_dir.is_dir():
                for f in sorted(premiere_dir.iterdir()):
                    if f.is_file() and f.suffix.lower() in (".glb", ".hdr", ".4dv"):
                        record(f)
            audio_dir = stage_dir / "audio"
            if audio_dir.is_dir() and stage not in FLAGSHIP_AUDIO_BANKS:
                for f in sorted(audio_dir.iterdir()):
                    if f.is_file() and f.suffix.lower() in (".ogg", ".m4a", ".wav"):
                        record(f)

    optional_envs = _load_optional_env_ids(root_resolved)
    envs_root = root_resolved / "ar" / "content" / "environments"
    if envs_root.is_dir():
        for env_dir in sorted(p for p in envs_root.iterdir() if p.is_dir()):
            if env_dir.name in optional_envs:
                continue
            for f in sorted(env_dir.iterdir()):
                if f.is_file() and f.suffix.lower() == ".jpg":
                    record(f)

    for rel in MEDIAPIPE_VENDOR_FILES:
        p = root_resolved / rel
        if p.is_file():
            record(p)
    wasm_dir = root_resolved / "ar" / "vendor" / "objects" / "wasm"
    if wasm_dir.is_dir():
        for f in sorted(wasm_dir.iterdir()):
            if f.is_file() and f.suffix.lower() == ".wasm":
                record(f)

    id01_ftc = root_resolved / "ar" / "content" / "id01" / "model.ftc"
    if id01_ftc.is_file():
        record(id01_ftc)

    font_dir = root_resolved / "tools" / "stages" / "font-source"
    if font_dir.is_dir():
        for f in sorted(font_dir.iterdir()):
            if f.is_file() and f.suffix.lower() == ".ttf":
                record(f)

    sources_dir = root_resolved / "tools" / "stages" / "sources"
    if sources_dir.is_dir():
        for stage_dir in sorted(p for p in sources_dir.iterdir() if p.is_dir()):
            for f in sorted(stage_dir.iterdir()):
                if f.is_file() and f.suffix.lower() == ".blend":
                    record(f)

    for rel in AUTHORITATIVE_ACTOR_FILES:
        actor_path = root_resolved / rel
        if actor_path.is_file():
            record(actor_path)

    return sorted(found.items(), key=lambda item: (item[1], item[0]))


def _resolve_existing_source(repo_root: Path, common_root: Path | None, rel_path: str) -> Path | None:
    p1 = resolve_safe_dest(repo_root, rel_path)
    if p1.is_file():
        return p1
    if common_root and common_root.resolve() != repo_root.resolve():
        p2 = resolve_safe_dest(common_root, rel_path)
        if p2.is_file():
            return p2
    return None


def _write_json_atomic(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.part.{os.getpid()}.{threading.get_ident()}")
    payload = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
    try:
        tmp.write_text(payload, encoding="utf-8")
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def write_manifest_atomic(manifest_path: Path, manifest: dict) -> None:
    _write_json_atomic(manifest_path, manifest)


def _copy_local_atomic(src: Path, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    part_path = dest.with_name(f"{dest.name}.part.{os.getpid()}.{threading.get_ident()}")
    try:
        shutil.copyfile(src, part_path)
        os.replace(part_path, dest)
    except Exception:
        if part_path.exists():
            try:
                part_path.unlink()
            except OSError:
                pass
        raise


def resolve_synced_state_path(dest_root: Path) -> Path:
    resolved = _strip_win_extended_prefix(dest_root.resolve())
    git_dir = resolve_git_dir(resolved)
    if git_dir is not None:
        return git_dir / SYNCED_STATE_FILENAME
    return resolved / ".git" / SYNCED_STATE_FILENAME


def load_synced_state(dest_root: Path) -> dict:
    state_path = resolve_synced_state_path(dest_root)
    if not state_path.is_file():
        return {"schemaVersion": STATE_SCHEMA_VERSION, "files": {}}
    try:
        data = json.loads(state_path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("files"), dict):
            return data
    except (OSError, json.JSONDecodeError):
        pass
    return {"schemaVersion": STATE_SCHEMA_VERSION, "files": {}}


def _known_shas_from_state(state: dict, rel_path: str) -> set[str]:
    rec = state.get("files", {}).get(rel_path)
    if not isinstance(rec, dict):
        return set()
    shas: set[str] = set()
    cur = rec.get("sha256")
    if isinstance(cur, str) and SHA256_RE.fullmatch(cur):
        shas.add(cur)
    for item in rec.get("knownShas") or []:
        if isinstance(item, str) and SHA256_RE.fullmatch(item):
            shas.add(item)
    return shas


def record_synced_files(dest_root: Path, updates: dict[str, str]) -> Path | None:
    if not updates:
        return None
    state = load_synced_state(dest_root)
    files_map = state.setdefault("files", {})
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    for rel_path, sha_hex in updates.items():
        if not SHA256_RE.fullmatch(sha_hex):
            continue
        prev = files_map.get(rel_path)
        known: list[str] = []
        if isinstance(prev, dict):
            for s in prev.get("knownShas") or []:
                if isinstance(s, str) and SHA256_RE.fullmatch(s) and s not in known:
                    known.append(s)
            prev_sha = prev.get("sha256")
            if isinstance(prev_sha, str) and SHA256_RE.fullmatch(prev_sha) and prev_sha not in known:
                known.append(prev_sha)
        if sha_hex not in known:
            known.append(sha_hex)
        if len(known) > MAX_KNOWN_SHAS_PER_FILE:
            known = known[-MAX_KNOWN_SHAS_PER_FILE:]
        files_map[rel_path] = {
            "sha256": sha_hex,
            "knownShas": known,
            "updatedAt": now,
        }
    state["schemaVersion"] = STATE_SCHEMA_VERSION
    state_path = resolve_synced_state_path(dest_root)
    _write_json_atomic(state_path, state)
    return state_path


def load_historical_manifest_shas(
    repo_root: Path,
    manifest_rel: str = DEFAULT_MANIFEST_REL,
    max_commits: int = 20,
) -> dict[str, set[str]]:
    """Collect previously published SHA-256 digests per asset path from git manifest history."""
    if resolve_git_dir(repo_root) is None:
        return {}
    revs: list[str] = []
    for ref in ("ORIG_HEAD", "HEAD", "HEAD~1", "main"):
        chk = _run_git(repo_root, ["rev-parse", "--verify", "--quiet", f"{ref}^{{commit}}"], timeout=5)
        if chk is not None and chk.returncode == 0:
            sha = (chk.stdout or "").strip()
            if sha and sha not in revs:
                revs.append(sha)
    log_res = _run_git(repo_root, ["log", f"-n{max_commits}", "--format=%H", "--", manifest_rel], timeout=10)
    if log_res is not None and log_res.returncode == 0:
        for line in (log_res.stdout or "").splitlines():
            sha = line.strip()
            if sha and sha not in revs:
                revs.append(sha)

    history: dict[str, set[str]] = {}
    for rev in revs:
        m = load_manifest_at_git_ref(repo_root, rev, manifest_rel)
        if m is None:
            continue
        for entry in m["files"]:
            history.setdefault(entry["path"], set()).add(entry["sha256"])
    return history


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

    for rel in sorted(FLAGSHIP_ASSET_PATHS):
        add_asset(rel, "flagship")

    for stage in V1_LEGACY_ROOT_STAGES:
        for fname in ("stage.glb", "house.hdr"):
            rel = f"ar/content/stages/{stage}/{fname}"
            if _resolve_existing_source(repo_root, common_root, rel) is not None:
                add_redundant(rel, "v1_root_legacy", f"ar/content/stages/{stage}/premiere/{fname}")

    stages_root = repo_root / "ar" / "content" / "stages"
    if not stages_root.is_dir():
        raise AssetSyncError(f"Missing stages directory: {stages_root}")
    for stage_dir in sorted(p for p in stages_root.iterdir() if p.is_dir()):
        stage = stage_dir.name
        if stage in ("_shared",):
            continue
        premiere_dir = stage_dir / "premiere"
        if premiere_dir.is_dir():
            for f in sorted(premiere_dir.iterdir()):
                if not f.is_file() or f.suffix.lower() not in (".glb", ".hdr", ".4dv"):
                    continue
                rel = f"ar/content/stages/{stage}/premiere/{f.name}"
                if rel in added_paths:
                    continue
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

    for env_id in TRACKED_ENVIRONMENTS:
        for face in ("nx", "ny", "nz", "px", "py", "pz"):
            add_asset(f"ar/content/environments/{env_id}/{face}.jpg", "web")

    for rel in MEDIAPIPE_VENDOR_FILES:
        add_asset(rel, "web")
    add_asset("ar/content/id01/model.ftc", "web")

    for rel in SOURCE_AUTHORING_FILES:
        add_asset(rel, "sources")

    for rel in AUTHORITATIVE_ACTOR_FILES:
        if _resolve_existing_source(repo_root, common_root, rel) is not None:
            add_asset(rel, "actors")

    entries.sort(key=lambda item: (item["profile"], item["path"]))
    redundant.sort(key=lambda item: item["path"])

    manifest = {
        "schemaVersion": SCHEMA_VERSION,
        "cosPrefix": cos_prefix.strip("/"),
        "profiles": {
            **PROFILE_DESCRIPTIONS,
            "runtime": list(PROFILE_ALIASES["runtime"]),
            "all": list(PROFILE_ALIASES["all"]),
            "full": list(PROFILE_ALIASES["full"]),
        },
        "files": entries,
        "step2RedundantPaths": redundant,
    }
    return validate_manifest(manifest)


def detect_catalog_drift(
    repo_root: Path,
    effective_files: dict[str, tuple[int, str, str]],
) -> list[dict]:
    """Compare effective asset (bytes, sha256) against tracked stage/env/vendor/id01 catalogs."""
    root = _strip_win_extended_prefix(repo_root.resolve())
    drifts: list[dict] = []

    def check_record(
        rel_path: str,
        catalog_rel: str,
        cat_bytes: int | None,
        cat_sha: str | None,
    ) -> None:
        if rel_path not in effective_files:
            return
        actual_bytes, actual_sha, source = effective_files[rel_path]
        bytes_mismatch = cat_bytes is not None and cat_bytes != actual_bytes
        sha_mismatch = cat_sha != actual_sha
        if bytes_mismatch or sha_mismatch:
            drifts.append({
                "path": rel_path,
                "catalogPath": catalog_rel,
                "catalogBytes": cat_bytes,
                "catalogSha256": cat_sha or "",
                "actualBytes": actual_bytes,
                "actualSha256": actual_sha,
                "source": source,
            })

    stage_cat_path = root / STAGE_CATALOG_REL
    if stage_cat_path.is_file():
        try:
            stage_cat = json.loads(stage_cat_path.read_text(encoding="utf-8"))
            for item in stage_cat.get("files") or []:
                if not isinstance(item, dict) or not isinstance(item.get("path"), str):
                    continue
                rel = f"ar/content/stages/{item['path']}"
                check_record(rel, STAGE_CATALOG_REL, item.get("bytes"), item.get("sha256"))
        except (OSError, json.JSONDecodeError) as err:
            raise AssetSyncError(f"Failed to parse {STAGE_CATALOG_REL}: {err}") from None

    env_cat_path = root / ENV_CATALOG_REL
    if env_cat_path.is_file():
        try:
            env_cat = json.loads(env_cat_path.read_text(encoding="utf-8"))
            for item in env_cat.get("items") or []:
                faces = ((item.get("resources") or {}).get("faces") or {}) if isinstance(item, dict) else {}
                for face in faces.values():
                    if not isinstance(face, dict) or not isinstance(face.get("path"), str):
                        continue
                    rel = f"ar/content/environments/{face['path']}"
                    check_record(rel, ENV_CATALOG_REL, face.get("bytes"), face.get("sha256"))
        except (OSError, json.JSONDecodeError):
            pass

    vendor_path = root / VENDOR_OBJECTS_MANIFEST_REL
    if vendor_path.is_file():
        try:
            vendor_data = json.loads(vendor_path.read_text(encoding="utf-8"))
            for item in vendor_data.get("files") or []:
                if not isinstance(item, dict) or not isinstance(item.get("path"), str):
                    continue
                rel = f"ar/vendor/objects/{item['path']}"
                check_record(rel, VENDOR_OBJECTS_MANIFEST_REL, item.get("bytes"), item.get("sha256"))
        except (OSError, json.JSONDecodeError):
            pass

    id01_path = root / ID01_CONFIG_REL
    if id01_path.is_file() and "ar/content/id01/model.ftc" in effective_files:
        try:
            id01_data = json.loads(id01_path.read_text(encoding="utf-8"))
            check_record("ar/content/id01/model.ftc", ID01_CONFIG_REL, None, id01_data.get("sha256"))
        except (OSError, json.JSONDecodeError):
            pass

    drifts.sort(key=lambda d: (d["catalogPath"], d["path"]))
    return drifts


def sync_catalogs_for_updates(repo_root: Path, updates: dict[str, tuple[int, str]]) -> list[str]:
    """Atomically update bytes and sha256 signatures in stage/env/vendor/id01 catalogs for published assets."""
    if not updates:
        return []
    root = _strip_win_extended_prefix(repo_root.resolve())
    touched: list[str] = []

    stage_cat_path = root / STAGE_CATALOG_REL
    if stage_cat_path.is_file():
        stage_cat = json.loads(stage_cat_path.read_text(encoding="utf-8"))
        changed = False
        for item in stage_cat.get("files") or []:
            if not isinstance(item, dict) or not isinstance(item.get("path"), str):
                continue
            rel = f"ar/content/stages/{item['path']}"
            if rel in updates:
                new_bytes, new_sha = updates[rel]
                if item.get("bytes") != new_bytes or item.get("sha256") != new_sha:
                    item["bytes"] = new_bytes
                    item["sha256"] = new_sha
                    changed = True
        if changed:
            _write_json_atomic(stage_cat_path, stage_cat)
            touched.append(STAGE_CATALOG_REL)

    env_cat_path = root / ENV_CATALOG_REL
    if env_cat_path.is_file():
        env_cat = json.loads(env_cat_path.read_text(encoding="utf-8"))
        changed = False
        for item in env_cat.get("items") or []:
            faces = ((item.get("resources") or {}).get("faces") or {}) if isinstance(item, dict) else {}
            for face in faces.values():
                if not isinstance(face, dict) or not isinstance(face.get("path"), str):
                    continue
                rel = f"ar/content/environments/{face['path']}"
                if rel in updates:
                    new_bytes, new_sha = updates[rel]
                    if face.get("bytes") != new_bytes or face.get("sha256") != new_sha:
                        face["bytes"] = new_bytes
                        face["sha256"] = new_sha
                        changed = True
        if changed:
            _write_json_atomic(env_cat_path, env_cat)
            touched.append(ENV_CATALOG_REL)

    vendor_path = root / VENDOR_OBJECTS_MANIFEST_REL
    if vendor_path.is_file():
        vendor_data = json.loads(vendor_path.read_text(encoding="utf-8"))
        changed = False
        for item in vendor_data.get("files") or []:
            if not isinstance(item, dict) or not isinstance(item.get("path"), str):
                continue
            rel = f"ar/vendor/objects/{item['path']}"
            if rel in updates:
                new_bytes, new_sha = updates[rel]
                if item.get("bytes") != new_bytes or item.get("sha256") != new_sha:
                    item["bytes"] = new_bytes
                    item["sha256"] = new_sha
                    changed = True
        if changed:
            _write_json_atomic(vendor_path, vendor_data)
            touched.append(VENDOR_OBJECTS_MANIFEST_REL)

    id01_path = root / ID01_CONFIG_REL
    if id01_path.is_file() and "ar/content/id01/model.ftc" in updates:
        id01_data = json.loads(id01_path.read_text(encoding="utf-8"))
        _, new_sha = updates["ar/content/id01/model.ftc"]
        if id01_data.get("sha256") != new_sha:
            id01_data["sha256"] = new_sha
            _write_json_atomic(id01_path, id01_data)
            touched.append(ID01_CONFIG_REL)

    return touched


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
        Timeout=180,
    )
    return CosS3Client(cos_cfg)


def _resolve_cos_client(
    repo_root: Path,
    common_root: Path | None,
    *,
    client=None,
    bucket: str | None = None,
    required: bool = True,
) -> tuple[object | None, str]:
    if client is not None:
        if not bucket:
            raise AssetSyncError("Bucket name is required when passing a custom COS client.")
        return client, bucket
    load_repo_dotenv(repo_root, common_root)
    cfg = CosAssetConfig.from_env(dict(os.environ))
    if cfg is None:
        if required:
            raise AssetSyncError(
                "COS credentials not found in environment or .env "
                "(need COS_SECRET_ID, COS_SECRET_KEY, COS_BUCKET, COS_REGION)."
            )
        return None, bucket or ""
    return create_cos_client(cfg), cfg.bucket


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


def _head_remote_entry(client, bucket: str, entry: dict) -> tuple[str, str]:
    """Return ('ok', '') | ('missing', 'HTTP 404') | ('mismatch', reason)."""
    try:
        headers = client.head_object(Bucket=bucket, Key=entry["cosKey"])
    except Exception as err:
        if _is_cos_404(err):
            return "missing", "HTTP 404"
        raise AssetSyncError(
            f"COS head_object failed for {entry['path']} ({_cos_error_status(err)})."
        ) from None
    if not isinstance(headers, dict):
        return "mismatch", "invalid head_object response"
    lowered = {str(k).lower(): str(v) for k, v in headers.items()}
    raw_len = lowered.get("content-length")
    if raw_len is None:
        return "mismatch", "missing Content-Length header"
    try:
        remote_len = int(raw_len)
    except ValueError:
        return "mismatch", f"invalid Content-Length {raw_len!r}"
    if remote_len != entry["bytes"]:
        return "mismatch", f"Content-Length {remote_len} != {entry['bytes']}"
    meta_sha = lowered.get("x-cos-meta-sha256")
    if meta_sha and meta_sha.strip().lower() != entry["sha256"]:
        return "mismatch", f"x-cos-meta-sha256 {meta_sha.strip()[:12]} != {entry['sha256'][:12]}"
    return "ok", ""


def _remote_matches(client, bucket: str, entry: dict) -> bool:
    status, _ = _head_remote_entry(client, bucket, entry)
    return status == "ok"


def _upload_file_object(client, bucket: str, src: Path, entry: dict) -> str:
    """Idempotently upload a single local file matching entry to COS."""
    if _remote_matches(client, bucket, entry):
        return "skipped"
    ctype = _content_type_for(entry["path"])
    cache_ctrl = "public, max-age=31536000, immutable"
    metadata = {"sha256": entry["sha256"]}
    try:
        if entry["bytes"] >= MULTIPART_THRESHOLD_BYTES and hasattr(client, "upload_file"):
            part_size = 16 if entry["bytes"] >= 200 * 1024 * 1024 else 8
            client.upload_file(
                Bucket=bucket,
                Key=entry["cosKey"],
                LocalFilePath=str(src),
                PartSize=part_size,
                MAXThread=4,
                EnableMD5=False,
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


def _upload_one(client, bucket: str, repo_root: Path, common_root: Path | None, entry: dict, dry_run: bool) -> str:
    src = _resolve_existing_source(repo_root, common_root, entry["path"])
    if src is None:
        raise AssetSyncError(f"Local source missing for upload: {entry['path']}")
    actual_bytes, actual_sha = sha256_file(src)
    if actual_bytes != entry["bytes"] or actual_sha != entry["sha256"]:
        raise AssetSyncError(
            f"Local file digest mismatch for {entry['path']} (run publish or generate to refresh manifest before upload)."
        )
    if dry_run:
        if client is not None and _remote_matches(client, bucket, entry):
            return "skipped"
        return "would_upload"
    return _upload_file_object(client, bucket, src, entry)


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
    client, bucket = _resolve_cos_client(
        repo_root,
        common_root,
        client=client,
        bucket=bucket,
        required=not dry_run,
    )

    counts = {
        "uploaded": 0,
        "skipped": 0,
        "would_upload": 0,
        "uploaded_bytes": 0,
        "skipped_bytes": 0,
        "total_files": len(entries),
        "total_bytes": sum(e["bytes"] for e in entries),
    }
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


def status_assets(
    manifest: dict,
    repo_root: Path,
    *,
    profile: str = "all",
    stages: list[str] | None = None,
    paths: list[str] | None = None,
    include_untracked: bool = True,
    include_catalog_drift: bool = True,
) -> dict:
    """Classify local assets into OK, MODIFIED_LOCAL, MISSING_LOCAL, UNTRACKED_NEW, and CATALOG_DRIFT."""
    root_resolved = _strip_win_extended_prefix(repo_root.resolve())
    common_root = resolve_git_common_repo_root(root_resolved)
    if common_root and common_root.resolve() == root_resolved:
        common_root = None

    wanted_profiles = set(PROFILE_ALIASES[profile])
    stage_list = _normalize_stage_list(stages)
    norm_paths = [normalize_user_path(p, root_resolved) for p in (paths or [])]
    stage_prefixes = tuple(f"ar/content/stages/{s}/" for s in stage_list)

    manifest_entries = select_entries(manifest, profile)
    if stage_list:
        manifest_entries = [e for e in manifest_entries if e["path"].startswith(stage_prefixes)]
    if norm_paths:
        manifest_entries = [e for e in manifest_entries if _path_matches_filters(e["path"], norm_paths)]

    all_manifest_paths = {e["path"] for e in manifest["files"]}

    ok_items: list[dict] = []
    modified_items: list[dict] = []
    missing_items: list[dict] = []
    effective_files: dict[str, tuple[int, str, str]] = {}

    for entry in manifest_entries:
        rel = entry["path"]
        target = resolve_safe_dest(root_resolved, rel)
        if not target.is_file():
            cached = False
            if common_root is not None:
                c_path = resolve_safe_dest(common_root, rel)
                if c_path.is_file() and c_path.stat().st_size == entry["bytes"]:
                    _, c_sha = sha256_file(c_path)
                    cached = c_sha == entry["sha256"]
            missing_items.append({
                "path": rel,
                "profile": entry["profile"],
                "bytes": entry["bytes"],
                "sha256": entry["sha256"],
                "cachedInCommonRepo": cached,
            })
            effective_files[rel] = (entry["bytes"], entry["sha256"], "manifest")
            continue

        actual_bytes, actual_sha = sha256_file(target)
        effective_files[rel] = (actual_bytes, actual_sha, "local")
        if actual_bytes == entry["bytes"] and actual_sha == entry["sha256"]:
            ok_items.append({
                "path": rel,
                "profile": entry["profile"],
                "bytes": actual_bytes,
                "sha256": actual_sha,
            })
        else:
            modified_items.append({
                "path": rel,
                "profile": entry["profile"],
                "manifestBytes": entry["bytes"],
                "manifestSha256": entry["sha256"],
                "localBytes": actual_bytes,
                "localSha256": actual_sha,
            })

    untracked_items: list[dict] = []
    if include_untracked:
        for rel, inferred_prof in scan_managed_disk_files(root_resolved):
            if rel in all_manifest_paths:
                continue
            if inferred_prof not in wanted_profiles:
                continue
            if stage_list and not rel.startswith(stage_prefixes):
                continue
            if norm_paths and not _path_matches_filters(rel, norm_paths):
                continue
            target = resolve_safe_dest(root_resolved, rel)
            actual_bytes, actual_sha = sha256_file(target)
            untracked_items.append({
                "path": rel,
                "profile": inferred_prof,
                "localBytes": actual_bytes,
                "localSha256": actual_sha,
            })
            effective_files[rel] = (actual_bytes, actual_sha, "local")

    catalog_drift = detect_catalog_drift(root_resolved, effective_files) if include_catalog_drift else []

    counts = {
        "ok": len(ok_items),
        "modifiedLocal": len(modified_items),
        "missingLocal": len(missing_items),
        "untrackedNew": len(untracked_items),
        "catalogDrift": len(catalog_drift),
    }
    return {
        "profile": profile,
        "repoRoot": str(root_resolved),
        "commonRepoRoot": str(common_root) if common_root else None,
        "ok": ok_items,
        "modifiedLocal": modified_items,
        "missingLocal": missing_items,
        "untrackedNew": untracked_items,
        "catalogDrift": catalog_drift,
        "counts": counts,
        "clean": not (modified_items or missing_items or untracked_items or catalog_drift),
    }


def publish_assets(
    manifest: dict,
    manifest_path: Path,
    repo_root: Path,
    *,
    paths: list[str] | None = None,
    profile: str = "all",
    stages: list[str] | None = None,
    sync_catalog: bool = True,
    dry_run: bool = False,
    workers: int = 4,
    client=None,
    bucket: str | None = None,
) -> dict:
    """Atomically publish modified/new assets: upload -> remote HEAD verify -> write manifest & catalogs."""
    root_resolved = _strip_win_extended_prefix(repo_root.resolve())
    common_root = resolve_git_common_repo_root(root_resolved)
    if common_root and common_root.resolve() == root_resolved:
        common_root = None

    manifest_by_path = {e["path"]: e for e in manifest["files"]}
    cos_prefix = manifest["cosPrefix"]
    norm_paths = [normalize_user_path(p, root_resolved) for p in (paths or [])]

    # Validate explicit paths exist on disk when specified.
    for p in norm_paths:
        target = resolve_safe_dest(root_resolved, p)
        if not target.exists():
            raise AssetSyncError(f"Path not found for publish: {p}")

    st = status_assets(
        manifest,
        root_resolved,
        profile=profile,
        stages=stages,
        paths=norm_paths or None,
        include_untracked=True,
        include_catalog_drift=True,
    )

    candidates: list[dict] = []
    seen_candidates: set[str] = set()

    for item in st["modifiedLocal"]:
        rel = item["path"]
        seen_candidates.add(rel)
        candidates.append({
            "kind": "MODIFIED",
            "path": rel,
            "profile": item["profile"],
            "oldBytes": item["manifestBytes"],
            "oldSha256": item["manifestSha256"],
            "bytes": item["localBytes"],
            "sha256": item["localSha256"],
            "cosKey": build_cos_key(cos_prefix, item["localSha256"], rel),
        })

    for item in st["untrackedNew"]:
        rel = item["path"]
        if rel in seen_candidates:
            continue
        seen_candidates.add(rel)
        candidates.append({
            "kind": "NEW",
            "path": rel,
            "profile": item["profile"],
            "oldBytes": None,
            "oldSha256": None,
            "bytes": item["localBytes"],
            "sha256": item["localSha256"],
            "cosKey": build_cos_key(cos_prefix, item["localSha256"], rel),
        })

    # If user explicitly passed a specific file path outside default directory scans, allow publishing it.
    for p in norm_paths:
        target = resolve_safe_dest(root_resolved, p)
        if target.is_file() and p not in seen_candidates:
            actual_bytes, actual_sha = sha256_file(target)
            old_entry = manifest_by_path.get(p)
            if old_entry is None:
                seen_candidates.add(p)
                candidates.append({
                    "kind": "NEW",
                    "path": p,
                    "profile": infer_profile_for_path(p),
                    "oldBytes": None,
                    "oldSha256": None,
                    "bytes": actual_bytes,
                    "sha256": actual_sha,
                    "cosKey": build_cos_key(cos_prefix, actual_sha, p),
                })
            elif old_entry["bytes"] != actual_bytes or old_entry["sha256"] != actual_sha:
                seen_candidates.add(p)
                candidates.append({
                    "kind": "MODIFIED",
                    "path": p,
                    "profile": old_entry["profile"],
                    "oldBytes": old_entry["bytes"],
                    "oldSha256": old_entry["sha256"],
                    "bytes": actual_bytes,
                    "sha256": actual_sha,
                    "cosKey": build_cos_key(cos_prefix, actual_sha, p),
                })

    candidates.sort(key=lambda c: (c["profile"], c["path"]))

    # Also detect catalog-only drift for files already matching manifest.
    catalog_only_updates: dict[str, tuple[int, str]] = {}
    if sync_catalog:
        for d in st["catalogDrift"]:
            if d["path"] not in seen_candidates:
                catalog_only_updates[d["path"]] = (d["actualBytes"], d["actualSha256"])

    if not candidates and not catalog_only_updates:
        return {
            "dryRun": dry_run,
            "published": [],
            "uploaded": 0,
            "skippedUpload": 0,
            "manifestUpdated": False,
            "catalogsUpdated": [],
            "commonCacheRefreshed": [],
            "commonCacheSkipped": [],
            "gitAddPaths": [],
        }

    if dry_run:
        cos_client, cos_bucket = _resolve_cos_client(
            root_resolved,
            common_root,
            client=client,
            bucket=bucket,
            required=False,
        )
        planned: list[dict] = []
        for cand in candidates:
            remote_ok = cos_client is not None and _remote_matches(cos_client, cos_bucket, cand)
            planned.append({
                **cand,
                "uploadStatus": "already-on-cos" if remote_ok else "would-upload",
                "headVerified": remote_ok,
            })
        would_touch_catalogs: list[str] = []
        if sync_catalog:
            eff = {c["path"]: (c["bytes"], c["sha256"], "local") for c in candidates}
            for rel, (b, s) in catalog_only_updates.items():
                eff[rel] = (b, s, "local")
            would_touch_catalogs = sorted({d["catalogPath"] for d in detect_catalog_drift(root_resolved, eff)})
        git_paths = ([DEFAULT_MANIFEST_REL] if candidates else []) + would_touch_catalogs
        return {
            "dryRun": True,
            "published": planned,
            "uploaded": 0,
            "skippedUpload": sum(1 for p in planned if p["uploadStatus"] == "already-on-cos"),
            "wouldUpload": sum(1 for p in planned if p["uploadStatus"] == "would-upload"),
            "manifestUpdated": False,
            "catalogsUpdated": would_touch_catalogs,
            "commonCacheRefreshed": [],
            "commonCacheSkipped": [],
            "gitAddPaths": git_paths,
        }

    uploaded_count = 0
    skipped_upload_count = 0
    published_records: list[dict] = []

    if candidates:
        cos_client, cos_bucket = _resolve_cos_client(
            root_resolved,
            common_root,
            client=client,
            bucket=bucket,
            required=True,
        )

        # Phase 1: Upload all candidates to immutable COS keys BEFORE touching manifest.
        upload_statuses: dict[str, str] = {}
        max_workers = max(1, min(workers, len(candidates)))
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            future_map = {
                pool.submit(
                    _upload_file_object,
                    cos_client,
                    cos_bucket,
                    resolve_safe_dest(root_resolved, cand["path"]),
                    cand,
                ): cand
                for cand in candidates
            }
            for future in as_completed(future_map):
                cand = future_map[future]
                upload_statuses[cand["path"]] = future.result()

        # Phase 2: Secondary remote HEAD verification (existence + Content-Length) for EVERY candidate.
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            verify_map = {
                pool.submit(_head_remote_entry, cos_client, cos_bucket, cand): cand
                for cand in candidates
            }
            for future in as_completed(verify_map):
                cand = verify_map[future]
                v_status, v_reason = future.result()
                if v_status != "ok":
                    raise AssetSyncError(
                        f"Remote HEAD verification failed after upload for {cand['path']} "
                        f"({v_status}: {v_reason}). Manifest was NOT modified."
                    )

        for cand in candidates:
            st_str = upload_statuses[cand["path"]]
            if st_str == "uploaded":
                uploaded_count += 1
            else:
                skipped_upload_count += 1
            published_records.append({
                **cand,
                "uploadStatus": st_str,
                "headVerified": True,
            })

        # Phase 3: Atomically rewrite manifest ONLY after 100% upload + HEAD verification succeed.
        new_files_map = {e["path"]: dict(e) for e in manifest["files"]}
        for cand in candidates:
            new_files_map[cand["path"]] = {
                "path": cand["path"],
                "profile": cand["profile"],
                "bytes": cand["bytes"],
                "sha256": cand["sha256"],
                "cosKey": cand["cosKey"],
            }
        new_files = sorted(new_files_map.values(), key=lambda item: (item["profile"], item["path"]))
        new_manifest = dict(manifest)
        new_manifest["files"] = new_files
        validate_manifest(new_manifest)
        write_manifest_atomic(manifest_path, new_manifest)

    # Phase 4: Sync stage/env/vendor/id01 catalogs atomically.
    catalogs_updated: list[str] = []
    if sync_catalog:
        cat_updates = {c["path"]: (c["bytes"], c["sha256"]) for c in candidates}
        cat_updates.update(catalog_only_updates)
        catalogs_updated = sync_catalogs_for_updates(root_resolved, cat_updates)

    # Phase 5: Record local synced state and safely refresh common-repo cache if in a worktree.
    if candidates:
        record_synced_files(root_resolved, {c["path"]: c["sha256"] for c in candidates})

    common_refreshed: list[str] = []
    common_skipped: list[str] = []
    if common_root is not None and candidates:
        common_state = load_synced_state(common_root)
        common_state_updates: dict[str, str] = {}
        for cand in candidates:
            rel = cand["path"]
            src = resolve_safe_dest(root_resolved, rel)
            dst = resolve_safe_dest(common_root, rel)
            if not dst.exists():
                _copy_local_atomic(src, dst)
                common_state_updates[rel] = cand["sha256"]
                common_refreshed.append(rel)
                continue
            _, dst_sha = sha256_file(dst)
            if dst_sha == cand["sha256"]:
                common_state_updates[rel] = cand["sha256"]
                continue
            known_common = _known_shas_from_state(common_state, rel)
            if cand["oldSha256"]:
                known_common.add(cand["oldSha256"])
            if dst_sha in known_common:
                _copy_local_atomic(src, dst)
                common_state_updates[rel] = cand["sha256"]
                common_refreshed.append(rel)
            else:
                common_skipped.append(rel)
        if common_state_updates:
            record_synced_files(common_root, common_state_updates)

    manifest_rel = (
        _strip_win_extended_prefix(manifest_path.resolve()).relative_to(root_resolved).as_posix()
        if _strip_win_extended_prefix(manifest_path.resolve()).is_relative_to(root_resolved)
        else DEFAULT_MANIFEST_REL
    )
    git_add_paths = ([manifest_rel] if candidates else []) + catalogs_updated

    return {
        "dryRun": False,
        "published": published_records,
        "uploaded": uploaded_count,
        "skippedUpload": skipped_upload_count,
        "manifestUpdated": bool(candidates),
        "catalogsUpdated": catalogs_updated,
        "commonCacheRefreshed": common_refreshed,
        "commonCacheSkipped": common_skipped,
        "gitAddPaths": git_add_paths,
    }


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


def _backup_local_file(target: Path, timestamp: str) -> Path:
    candidate = target.with_name(f"{target.name}.local-bak.{timestamp}")
    idx = 1
    while candidate.exists():
        candidate = target.with_name(f"{target.name}.local-bak.{timestamp}.{idx}")
        idx += 1
    shutil.copy2(target, candidate)
    return candidate


def _pull_one(
    dest_root: Path,
    entry: dict,
    *,
    common_source: Path | None,
    base_url: str | None,
    client,
    bucket: str | None,
) -> str:
    target = resolve_safe_dest(dest_root, entry["path"])
    if common_source is not None:
        _copy_local_atomic(common_source, target)
        return "reused_common"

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
    profile: str = "all",
    dest: Path | None = None,
    use_common_repo: bool = False,
    workers: int = 4,
    base_url: str | None = None,
    client=None,
    bucket: str | None = None,
    *,
    stages: list[str] | None = None,
    paths: list[str] | None = None,
    force: bool = False,
    backup: bool = False,
) -> dict:
    root_resolved = _strip_win_extended_prefix(repo_root.resolve())
    entries = filter_entries(manifest, root_resolved, profile=profile, stages=stages, paths=paths)
    common_root = resolve_git_common_repo_root(root_resolved)
    if dest is not None:
        dest_root = _strip_win_extended_prefix(dest.resolve())
    elif use_common_repo and common_root is not None:
        dest_root = _strip_win_extended_prefix(common_root.resolve())
    else:
        dest_root = root_resolved

    reuse_root = (
        common_root
        if (common_root is not None and _strip_win_extended_prefix(common_root.resolve()) != dest_root)
        else None
    )

    state = load_synced_state(dest_root)
    historical_shas: dict[str, set[str]] | None = None

    # Phase 1: Inspect local state & classify skip / conflict / auto-upgrade / common-cache hit.
    skipped_entries: list[dict] = []
    work_items: list[tuple[dict, Path | None, str]] = []  # (entry, common_source, action_tag)
    conflicts: list[dict] = []
    backup_targets: list[Path] = []
    synced_updates: dict[str, str] = {}

    for entry in entries:
        rel = entry["path"]
        target = resolve_safe_dest(dest_root, rel)
        action_tag = "fresh"

        if target.is_file():
            actual_bytes, actual_sha = sha256_file(target)
            if actual_bytes == entry["bytes"] and actual_sha == entry["sha256"]:
                skipped_entries.append(entry)
                synced_updates[rel] = entry["sha256"]
                continue

            # Local file differs from manifest target. Determine if it is a known clean published version.
            known_shas = _known_shas_from_state(state, rel)
            is_known_clean = actual_sha in known_shas
            if not is_known_clean:
                if historical_shas is None:
                    historical_shas = load_historical_manifest_shas(root_resolved)
                is_known_clean = actual_sha in historical_shas.get(rel, set())

            if is_known_clean:
                action_tag = "upgraded"
            elif force:
                action_tag = "forced"
            elif backup:
                action_tag = "backed_up"
                backup_targets.append(target)
            else:
                conflicts.append({
                    "path": rel,
                    "localBytes": actual_bytes,
                    "localSha256": actual_sha,
                    "manifestBytes": entry["bytes"],
                    "manifestSha256": entry["sha256"],
                })
                continue

        # Check common-repo local cache for zero-network reuse.
        common_source: Path | None = None
        if reuse_root is not None:
            cand = resolve_safe_dest(reuse_root, rel)
            if cand.is_file() and cand.stat().st_size == entry["bytes"]:
                _, cand_sha = sha256_file(cand)
                if cand_sha == entry["sha256"]:
                    common_source = cand

        work_items.append((entry, common_source, action_tag))

    if conflicts:
        raise LocalConflictError(conflicts)

    needs_network = any(common_src is None for _, common_src, _ in work_items)
    if needs_network:
        if base_url is None and client is None:
            load_repo_dotenv(root_resolved, common_root)
            env_base = str(os.environ.get("COS_ASSETS_BASE_URL") or "").strip()
            if env_base:
                base_url = env_base
            else:
                cfg = CosAssetConfig.from_env(dict(os.environ))
                if cfg is None:
                    raise AssetSyncError(
                        "Set COS_ASSETS_BASE_URL (public HTTPS) or configure "
                        "COS_SECRET_ID/COS_SECRET_KEY/COS_BUCKET/COS_REGION in .env."
                    )
                bucket = cfg.bucket
                client = create_cos_client(cfg)
        elif client is not None and not bucket:
            raise AssetSyncError("Bucket name is required when passing a custom COS client.")

    if not needs_network and work_items:
        mode = "common-repo-cache"
    elif base_url:
        mode = "public-https"
    else:
        mode = "cos-sdk"

    # Perform backups before overwriting any files.
    backup_paths: list[str] = []
    if backup_targets:
        ts = datetime.now().strftime("%Y%m%d-%H%M%S")
        for t in backup_targets:
            bak = _backup_local_file(t, ts)
            backup_paths.append(bak.relative_to(dest_root).as_posix())

    # Pre-create parent directories on the main thread (Windows Path.resolve + concurrent mkdir safety).
    for entry, _, _ in work_items:
        resolve_safe_dest(dest_root, entry["path"]).parent.mkdir(parents=True, exist_ok=True)

    counts = {
        "mode": mode,
        "dest": str(dest_root),
        "downloaded": 0,
        "reused_common": 0,
        "skipped": len(skipped_entries),
        "upgraded": 0,
        "forced": 0,
        "backed_up": backup_paths,
        "downloaded_bytes": 0,
        "reused_common_bytes": 0,
        "skipped_bytes": sum(e["bytes"] for e in skipped_entries),
        "total_files": len(entries),
        "total_bytes": sum(e["bytes"] for e in entries),
    }

    lock = threading.Lock()
    if work_items:
        max_workers = max(1, min(workers, len(work_items)))
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            future_map = {
                pool.submit(
                    _pull_one,
                    dest_root,
                    entry,
                    common_source=common_src,
                    base_url=base_url,
                    client=client,
                    bucket=bucket,
                ): (entry, action_tag)
                for entry, common_src, action_tag in work_items
            }
            for future in as_completed(future_map):
                entry, action_tag = future_map[future]
                outcome = future.result()
                with lock:
                    counts[outcome] += 1
                    if outcome == "downloaded":
                        counts["downloaded_bytes"] += entry["bytes"]
                    elif outcome == "reused_common":
                        counts["reused_common_bytes"] += entry["bytes"]
                    if action_tag == "upgraded":
                        counts["upgraded"] += 1
                    elif action_tag == "forced":
                        counts["forced"] += 1
                    synced_updates[entry["path"]] = entry["sha256"]

    if synced_updates:
        record_synced_files(dest_root, synced_updates)

    return counts


def verify_remote_assets(
    manifest: dict,
    repo_root: Path,
    *,
    profile: str = "all",
    stages: list[str] | None = None,
    paths: list[str] | None = None,
    base_ref: str | None = None,
    workers: int = 8,
    client=None,
    bucket: str | None = None,
) -> dict:
    """Verify manifest entries exist on COS with HTTP 200 and matching Content-Length."""
    root_resolved = _strip_win_extended_prefix(repo_root.resolve())
    common_root = resolve_git_common_repo_root(root_resolved)
    entries = filter_entries(manifest, root_resolved, profile=profile, stages=stages, paths=paths)

    if base_ref:
        base_manifest = load_manifest_at_git_ref(root_resolved, base_ref)
        if base_manifest is not None:
            base_map = {e["path"]: e["sha256"] for e in base_manifest["files"]}
            entries = [e for e in entries if base_map.get(e["path"]) != e["sha256"]]

    if not entries:
        return {
            "baseRef": base_ref,
            "checked": 0,
            "ok": 0,
            "missing": [],
            "mismatched": [],
            "passed": True,
        }

    cos_client, cos_bucket = _resolve_cos_client(
        root_resolved,
        common_root,
        client=client,
        bucket=bucket,
        required=True,
    )

    ok_count = 0
    missing: list[dict] = []
    mismatched: list[dict] = []
    max_workers = max(1, min(workers, len(entries)))

    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        future_map = {
            pool.submit(_head_remote_entry, cos_client, cos_bucket, entry): entry
            for entry in entries
        }
        for future in as_completed(future_map):
            entry = future_map[future]
            status, reason = future.result()
            if status == "ok":
                ok_count += 1
            elif status == "missing":
                missing.append({"path": entry["path"], "cosKey": entry["cosKey"], "sha256": entry["sha256"], "reason": reason})
            else:
                mismatched.append({"path": entry["path"], "cosKey": entry["cosKey"], "sha256": entry["sha256"], "reason": reason})

    missing.sort(key=lambda x: x["path"])
    mismatched.sort(key=lambda x: x["path"])
    return {
        "baseRef": base_ref,
        "checked": len(entries),
        "ok": ok_count,
        "missing": missing,
        "mismatched": mismatched,
        "passed": not missing and not mismatched,
    }


def _list_cos_objects_readonly(client, bucket: str, prefix: str) -> list[dict]:
    """Read-only paginated listing of COS objects under prefix."""
    objects: list[dict] = []
    marker = ""
    while True:
        try:
            resp = client.list_objects(Bucket=bucket, Prefix=prefix, Marker=marker, MaxKeys=1000)
        except Exception as err:
            raise AssetSyncError(
                f"COS list_objects failed for prefix {prefix!r} ({_cos_error_status(err)})."
            ) from None
        raw_contents = resp.get("Contents") if isinstance(resp, dict) else None
        if isinstance(raw_contents, dict):
            page = [raw_contents]
        elif isinstance(raw_contents, list):
            page = raw_contents
        else:
            page = []
        for item in page:
            if not isinstance(item, dict) or not item.get("Key"):
                continue
            objects.append({
                "key": str(item["Key"]),
                "bytes": int(item.get("Size") or 0),
                "lastModified": str(item.get("LastModified") or ""),
            })
        truncated = resp.get("IsTruncated") if isinstance(resp, dict) else False
        is_truncated = truncated is True or str(truncated).lower() == "true"
        if not is_truncated or not page:
            break
        next_marker = str(resp.get("NextMarker") or "")
        if not next_marker:
            next_marker = str(page[-1].get("Key") or "")
        if not next_marker or next_marker == marker:
            break
        marker = next_marker
    return objects


def audit_remote_assets(
    manifest: dict,
    repo_root: Path,
    *,
    client=None,
    bucket: str | None = None,
) -> dict:
    """Read-only audit of COS objects under <cosPrefix>/sha256/: active vs historical rollback versions."""
    root_resolved = _strip_win_extended_prefix(repo_root.resolve())
    common_root = resolve_git_common_repo_root(root_resolved)
    cos_client, cos_bucket = _resolve_cos_client(
        root_resolved,
        common_root,
        client=client,
        bucket=bucket,
        required=True,
    )

    cos_prefix = manifest["cosPrefix"].strip("/")
    scan_prefix = f"{cos_prefix}/sha256/"
    remote_objs = _list_cos_objects_readonly(cos_client, cos_bucket, scan_prefix)

    active_key_to_paths: dict[str, list[str]] = {}
    for entry in manifest["files"]:
        active_key_to_paths.setdefault(entry["cosKey"], []).append(entry["path"])

    active_list: list[dict] = []
    historical_list: list[dict] = []
    seen_keys: set[str] = set()

    for obj in remote_objs:
        key = obj["key"]
        seen_keys.add(key)
        suffix = key[len(scan_prefix):] if key.startswith(scan_prefix) else key
        parts = suffix.split("/", 1)
        sha_part = parts[0] if len(parts) == 2 and SHA256_RE.fullmatch(parts[0]) else ""
        basename = parts[1] if len(parts) == 2 else PurePosixPath(key).name
        rec = {
            "key": key,
            "sha256": sha_part,
            "basename": basename,
            "bytes": obj["bytes"],
            "lastModified": obj["lastModified"],
        }
        if key in active_key_to_paths:
            rec["manifestPaths"] = active_key_to_paths[key]
            active_list.append(rec)
        else:
            historical_list.append(rec)

    missing_active = sorted(k for k in active_key_to_paths if k not in seen_keys)
    active_list.sort(key=lambda r: r["key"])
    historical_list.sort(key=lambda r: (r["basename"], r["lastModified"], r["key"]))

    active_bytes = sum(r["bytes"] for r in active_list)
    historical_bytes = sum(r["bytes"] for r in historical_list)
    return {
        "bucket": cos_bucket,
        "prefix": scan_prefix,
        "readOnly": True,
        "totalObjects": len(remote_objs),
        "totalBytes": active_bytes + historical_bytes,
        "activeObjects": len(active_list),
        "activeBytes": active_bytes,
        "historicalObjects": len(historical_list),
        "historicalBytes": historical_bytes,
        "missingActiveKeys": missing_active,
        "active": active_list,
        "historical": historical_list,
    }


def check_assets(
    manifest: dict,
    repo_root: Path,
    profile: str = "all",
    dest: Path | None = None,
    allow_common_repo: bool = False,
    verify_hash: bool = True,
) -> dict:
    entries = select_entries(manifest, profile)
    target_root = _strip_win_extended_prefix(dest.resolve()) if dest is not None else _strip_win_extended_prefix(repo_root.resolve())
    common_root = resolve_git_common_repo_root(repo_root) if allow_common_repo else None
    if common_root and _strip_win_extended_prefix(common_root.resolve()) == target_root:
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


def summarize_missing_fast(repo_root: Path, profile: str = "runtime", allow_common_repo: bool = True) -> dict | None:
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


def _print_status_report(st: dict) -> None:
    c = st["counts"]
    print(
        f"[cos-assets] STATUS profile={st['profile']} root={st['repoRoot']}: "
        f"OK={c['ok']}, MODIFIED_LOCAL={c['modifiedLocal']}, MISSING_LOCAL={c['missingLocal']}, "
        f"UNTRACKED_NEW={c['untrackedNew']}, CATALOG_DRIFT={c['catalogDrift']}"
    )
    if st["modifiedLocal"]:
        print("  MODIFIED_LOCAL (local edits not yet published to COS):")
        for item in st["modifiedLocal"]:
            print(
                f"    - {item['path']} [{item['profile']}] "
                f"{_fmt_mb(item['manifestBytes'])} ({item['manifestSha256'][:12]}) -> "
                f"{_fmt_mb(item['localBytes'])} ({item['localSha256'][:12]})"
            )
    if st["untrackedNew"]:
        print("  UNTRACKED_NEW (new heavy assets in managed directories not yet in manifest):")
        for item in st["untrackedNew"]:
            print(
                f"    - {item['path']} [{item['profile']}] "
                f"{_fmt_mb(item['localBytes'])} ({item['localSha256'][:12]})"
            )
    if st["catalogDrift"]:
        print("  CATALOG_DRIFT (bytes/sha256 mismatch against tracked catalog):")
        for item in st["catalogDrift"]:
            cat_b = _fmt_mb(item["catalogBytes"]) if item["catalogBytes"] is not None else "n/a"
            print(
                f"    - {item['path']} vs {item['catalogPath']}: "
                f"catalog={cat_b} ({item['catalogSha256'][:12]}) != "
                f"{item['source']}={_fmt_mb(item['actualBytes'])} ({item['actualSha256'][:12]})"
            )
    if st["missingLocal"]:
        cached_count = sum(1 for m in st["missingLocal"] if m.get("cachedInCommonRepo"))
        hint = f" ({cached_count} available in common-repo local cache)" if cached_count else ""
        print(f"  MISSING_LOCAL ({len(st['missingLocal'])} files{hint}):")
        for item in st["missingLocal"][:10]:
            tag = " [common-cache]" if item.get("cachedInCommonRepo") else ""
            print(f"    - {item['path']} ({_fmt_mb(item['bytes'])}){tag}")
        if len(st["missingLocal"]) > 10:
            print(f"    ... and {len(st['missingLocal']) - 10} more missing files")

    if st["modifiedLocal"] or st["untrackedNew"] or st["catalogDrift"]:
        print("  Next: python tools/assets/sync-cos-assets.py publish")
    elif st["missingLocal"]:
        print(f"  Next: python tools/assets/sync-cos-assets.py pull --profile {st['profile']}")


def _print_publish_report(res: dict) -> None:
    tag = "PUBLISH DRY-RUN" if res["dryRun"] else "PUBLISH"
    items = res["published"]
    if not items and not res["catalogsUpdated"]:
        print(f"[cos-assets] {tag}: everything is up to date; nothing to publish.")
        return
    print(
        f"[cos-assets] {tag}: assets={len(items)}, uploaded={res['uploaded']}, "
        f"reused_on_cos={res['skippedUpload']}, catalogs_synced={len(res['catalogsUpdated'])}"
    )
    for item in items:
        old_desc = (
            f"{_fmt_mb(item['oldBytes'])} ({item['oldSha256'][:12]})"
            if item["oldBytes"] is not None and item["oldSha256"]
            else "NEW"
        )
        new_desc = f"{_fmt_mb(item['bytes'])} ({item['sha256'][:12]})"
        head_tag = "HEAD-OK" if item["headVerified"] else "PENDING"
        print(f"  - [{item['kind']}] {item['path']}: {old_desc} -> {new_desc} [{item['uploadStatus']}, {head_tag}]")
    if res["catalogsUpdated"]:
        print("  Catalogs synced: " + ", ".join(res["catalogsUpdated"]))
    if res["commonCacheRefreshed"]:
        print(f"  Common-repo cache refreshed: {len(res['commonCacheRefreshed'])} file(s)")
    if res["commonCacheSkipped"]:
        print(
            "  Common-repo cache skipped (local edits in main repo preserved): "
            + ", ".join(res["commonCacheSkipped"])
        )
    if res["gitAddPaths"]:
        add_str = " ".join(res["gitAddPaths"])
        verb = "Would commit after real publish" if res["dryRun"] else "Next Git step"
        print(f'  {verb}: git add {add_str} && git commit -m "chore(assets): publish updated COS assets"')


def _print_audit_report(res: dict) -> None:
    print(
        f"[cos-assets] AUDIT-REMOTE (read-only) bucket={res['bucket']} prefix={res['prefix']}: "
        f"total={res['totalObjects']} ({_fmt_mb(res['totalBytes'])}), "
        f"active={res['activeObjects']} ({_fmt_mb(res['activeBytes'])}), "
        f"historical={res['historicalObjects']} ({_fmt_mb(res['historicalBytes'])}), "
        f"missing_active={len(res['missingActiveKeys'])}"
    )
    if res["missingActiveKeys"]:
        print("  WARNING: Active manifest keys missing on COS:")
        for key in res["missingActiveKeys"][:20]:
            print(f"    - {key}")
    if res["historical"]:
        print("  Historical versions retained for git checkout rollback (never auto-deleted):")
        for item in res["historical"][:30]:
            print(
                f"    - {item['basename']} sha256={item['sha256'][:12]} "
                f"{_fmt_mb(item['bytes'])} modified={item['lastModified']}"
            )
        if len(res["historical"]) > 30:
            print(f"    ... and {len(res['historical']) - 30} more historical objects")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo-root", type=Path, default=default_repo_root(), help="Repository root path")
    parser.add_argument("--manifest", type=Path, help="Path to cos-assets.manifest.json")

    sub = parser.add_subparsers(dest="command", required=True)

    p_stat = sub.add_parser("status", help="Detect local asset changes, missing files, untracked binaries, and catalog drift")
    p_stat.add_argument("--profile", default="all", choices=list(PROFILE_ALIASES))
    p_stat.add_argument("--stage", action="append", default=[], help="Filter to specific stage ID(s)")
    p_stat.add_argument("--json", action="store_true", help="Emit machine-readable JSON")

    p_pub = sub.add_parser("publish", help="Atomically upload changed/new assets, HEAD-verify on COS, then update manifest & catalogs")
    p_pub.add_argument("paths", nargs="*", help="Optional specific file or directory paths to publish")
    p_pub.add_argument("--profile", default="all", choices=list(PROFILE_ALIASES))
    p_pub.add_argument("--stage", action="append", default=[], help="Filter to specific stage ID(s)")
    p_pub.add_argument("--sync-catalog", dest="sync_catalog", action="store_true", default=True, help="Sync stage/env/vendor catalogs (default)")
    p_pub.add_argument("--no-sync-catalog", dest="sync_catalog", action="store_false", help="Skip syncing tracked catalogs")
    p_pub.add_argument("--dry-run", action="store_true", help="Preview publish plan without writing COS or manifest")
    p_pub.add_argument("--workers", type=int, default=4)
    p_pub.add_argument("--json", action="store_true", help="Emit machine-readable JSON")

    p_gen = sub.add_parser("generate", help="Generate/update cos-assets.manifest.json from repository files")
    p_gen.add_argument("--prefix", default=DEFAULT_COS_PREFIX, help="COS object key prefix")

    p_up = sub.add_parser("upload", help="Upload manifest assets to Tencent COS (idempotent)")
    p_up.add_argument("--profile", default="all", choices=list(PROFILE_ALIASES))
    p_up.add_argument("--dry-run", action="store_true")
    p_up.add_argument("--workers", type=int, default=4)

    p_pull = sub.add_parser("pull", help="Safe idempotent download with non-clobber protection and common-repo cache reuse")
    p_pull.add_argument("--profile", default=None, choices=list(PROFILE_ALIASES))
    p_pull.add_argument("--stage", action="append", default=[], help="Pull only specified stage ID(s)")
    p_pull.add_argument("--path", dest="paths", action="append", default=[], help="Pull only specified relative path(s) or prefixes")
    p_pull.add_argument("--dest", type=Path, help="Destination root directory (default: repo root)")
    p_pull.add_argument("--common-repo", action="store_true", help="Pull into git common-dir main repo root")
    p_pull.add_argument("--workers", type=int, default=4)
    conflict_grp = p_pull.add_mutually_exclusive_group()
    conflict_grp.add_argument("--force", action="store_true", help="Overwrite unpublished local modifications")
    conflict_grp.add_argument("--backup", action="store_true", help="Backup unpublished local modifications to .local-bak.<ts> before overwriting")

    p_chk = sub.add_parser("check", help="Verify local asset presence and SHA-256 digests")
    p_chk.add_argument("--profile", default="all", choices=list(PROFILE_ALIASES))
    p_chk.add_argument("--dest", type=Path, help="Target root directory to inspect")
    p_chk.add_argument("--allow-common-repo", action="store_true", help="Allow fallback to git common-dir main repo")
    p_chk.add_argument("--quick", action="store_true", help="Verify file existence and byte size only (skip SHA-256)")

    p_ver = sub.add_parser("verify-remote", help="Verify manifest assets exist on COS with HTTP 200 and matching Content-Length")
    p_ver.add_argument("--profile", default="all", choices=list(PROFILE_ALIASES))
    p_ver.add_argument("--stage", action="append", default=[], help="Filter to specific stage ID(s)")
    p_ver.add_argument("--path", dest="paths", action="append", default=[], help="Filter to specific relative path(s)")
    p_ver.add_argument("--base-ref", help="Only verify entries added or changed vs this git ref (e.g. origin/main)")
    p_ver.add_argument("--workers", type=int, default=8)
    p_ver.add_argument("--json", action="store_true", help="Emit machine-readable JSON")

    p_aud = sub.add_parser("audit-remote", help="Read-only COS bucket audit: active vs historical rollback versions")
    p_aud.add_argument("--json", action="store_true", help="Emit machine-readable JSON")

    args = parser.parse_args(argv)
    repo_root = _strip_win_extended_prefix(args.repo_root.resolve())
    manifest_path = _strip_win_extended_prefix(args.manifest.resolve()) if args.manifest else (repo_root / DEFAULT_MANIFEST_REL)

    try:
        if args.command == "generate":
            manifest = discover_manifest_data(repo_root, cos_prefix=args.prefix)
            write_manifest_atomic(manifest_path, manifest)
            total_bytes = sum(e["bytes"] for e in manifest["files"])
            print(
                f"[cos-assets] Generated {manifest_path}: {len(manifest['files'])} files ({_fmt_mb(total_bytes)}), "
                f"step2Redundant={len(manifest['step2RedundantPaths'])}"
            )
            for prof in PROFILE_DESCRIPTIONS:
                sub_entries = [e for e in manifest["files"] if e["profile"] == prof]
                print(f"  - {prof}: {len(sub_entries)} files / {_fmt_mb(sum(e['bytes'] for e in sub_entries))}")
            return 0

        manifest = load_manifest(manifest_path)

        if args.command == "status":
            st = status_assets(manifest, repo_root, profile=args.profile, stages=args.stage)
            if args.json:
                print(json.dumps(st, indent=2, ensure_ascii=False))
            else:
                _print_status_report(st)
            return 0

        if args.command == "publish":
            res = publish_assets(
                manifest,
                manifest_path,
                repo_root,
                paths=args.paths or None,
                profile=args.profile,
                stages=args.stage,
                sync_catalog=args.sync_catalog,
                dry_run=args.dry_run,
                workers=args.workers,
            )
            if args.json:
                print(json.dumps(res, indent=2, ensure_ascii=False))
            else:
                _print_publish_report(res)
            return 0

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
            effective_profile = args.profile or ("full" if args.paths else "all")
            res = pull_assets(
                manifest,
                repo_root,
                profile=effective_profile,
                dest=args.dest,
                use_common_repo=args.common_repo,
                workers=args.workers,
                stages=args.stage,
                paths=args.paths,
                force=args.force,
                backup=args.backup,
            )
            extras: list[str] = []
            if res["reused_common"]:
                extras.append(f"reused_common={res['reused_common']} ({_fmt_mb(res['reused_common_bytes'])})")
            if res["upgraded"]:
                extras.append(f"auto_upgraded={res['upgraded']}")
            if res["forced"]:
                extras.append(f"forced={res['forced']}")
            if res["backed_up"]:
                extras.append(f"backed_up={len(res['backed_up'])}")
            extra_str = (", " + ", ".join(extras)) if extras else ""
            print(
                f"[cos-assets] PULL ({res['mode']}) profile={effective_profile} -> {res['dest']}: "
                f"total={res['total_files']} ({_fmt_mb(res['total_bytes'])}), "
                f"downloaded={res['downloaded']} ({_fmt_mb(res['downloaded_bytes'])}), "
                f"skipped={res['skipped']} ({_fmt_mb(res['skipped_bytes'])}){extra_str}"
            )
            if res["backed_up"]:
                for bak in res["backed_up"]:
                    print(f"  BACKUP: {bak}")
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

        if args.command == "verify-remote":
            res = verify_remote_assets(
                manifest,
                repo_root,
                profile=args.profile,
                stages=args.stage,
                paths=args.paths,
                base_ref=args.base_ref,
                workers=args.workers,
            )
            if args.json:
                print(json.dumps(res, indent=2, ensure_ascii=False))
            elif res["passed"]:
                scope = f" (diff vs {res['baseRef']})" if res["baseRef"] else ""
                print(f"[cos-assets] VERIFY-REMOTE OK{scope}: {res['ok']}/{res['checked']} objects verified on COS.")
            else:
                print(
                    f"[cos-assets] VERIFY-REMOTE FAILED: ok={res['ok']}/{res['checked']}, "
                    f"missing={len(res['missing'])}, mismatched={len(res['mismatched'])}.",
                    file=sys.stderr,
                )
                for item in res["missing"]:
                    print(f"  MISSING ON COS: {item['path']} ({item['cosKey']})", file=sys.stderr)
                for item in res["mismatched"]:
                    print(f"  MISMATCH ON COS: {item['path']} ({item['reason']})", file=sys.stderr)
            return 0 if res["passed"] else 1

        if args.command == "audit-remote":
            res = audit_remote_assets(manifest, repo_root)
            if args.json:
                print(json.dumps(res, indent=2, ensure_ascii=False))
            else:
                _print_audit_report(res)
            return 0
    except LocalConflictError as err:
        print(f"[cos-assets] CONFLICT_LOCAL_MODIFIED: {err}", file=sys.stderr)
        for item in err.conflicts:
            print(
                f"  - {item['path']}: local={_fmt_mb(item['localBytes'])} ({item['localSha256'][:12]}) != "
                f"manifest={_fmt_mb(item['manifestBytes'])} ({item['manifestSha256'][:12]})",
                file=sys.stderr,
            )
        return 2
    except AssetSyncError as err:
        print(f"[cos-assets] ERROR: {err}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
