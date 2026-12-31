"""Validated .gsseq point-cloud crop export backend for the GSSEQ Asset Viewer."""
from __future__ import annotations

from collections import OrderedDict
import json
import math
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import tempfile
import threading
from urllib.parse import unquote

from show_blueprint import valid_id
from show_http import fingerprint
from show_media import atomic_write, encode

REPO_ROOT = Path(__file__).resolve().parent
CROP_SCRIPT = REPO_ROOT / "tools" / "converters" / "crop-gsseq.cjs"
ALLOWED_INPUT_DIRS = ("dist", "local-media", "ar/content", "test-results")
ALLOWED_OUTPUT_DIRS = ("dist", "test-results")
ALLOWED_GSSEQ_SUFFIXES = (".gsseq", ".gseq")
MAX_JSON_BODY_BYTES = 65536
MAX_UPLOAD_GSSEQ_BYTES = 2 * 1024 * 1024 * 1024  # 2 GiB
CROP_TIMEOUT_SEC = 600
EXPORT_TOKEN_RE = re.compile(r"^[0-9a-f]{24}$")
WINDOWS_RESERVED = frozenset({
    "con", "prn", "aux", "nul",
    *(f"com{i}" for i in range(1, 10)),
    *(f"lpt{i}" for i in range(1, 10)),
})

CROP_SLOTS = threading.BoundedSemaphore(1)

NODE_ERROR_STATUS = {
    "INVALID_PARAMS": 400,
    "INVALID_INPUT": 400,
    "SAME_PATH": 400,
    "EMPTY_CROP": 400,
    "UNSUPPORTED_CODEC": 400,
    "GPU_UNAVAILABLE": 503,
    "NOT_FOUND": 404,
    "TARGET_EXISTS": 409,
}


class CropApiError(Exception):
    def __init__(self, status: int, code: str, message: str, extra: dict | None = None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.extra = extra or {}

    def to_payload(self) -> dict:
        payload = {"ok": False, "code": self.code, "error": self.message}
        payload.update(self.extra)
        return payload


class ExportRegistry:
    """In-memory allowlist of files written by crop-export for safe one-click preview."""

    def __init__(self, max_entries: int = 64):
        self._lock = threading.Lock()
        self._items: OrderedDict[str, Path] = OrderedDict()
        self._max_entries = max_entries

    def register(self, path: Path) -> str:
        resolved = path.resolve()
        token = secrets.token_hex(12)
        with self._lock:
            self._items[token] = resolved
            self._items.move_to_end(token)
            while len(self._items) > self._max_entries:
                self._items.popitem(last=False)
        return token

    def resolve(self, token: str) -> Path | None:
        if not isinstance(token, str) or not EXPORT_TOKEN_RE.fullmatch(token):
            return None
        with self._lock:
            target = self._items.get(token)
        if target is None or not target.is_file() or target.suffix.lower() not in ALLOWED_GSSEQ_SUFFIXES:
            return None
        return target


def _check_clean_relative(raw: str) -> list[str]:
    if not isinstance(raw, str):
        raise CropApiError(400, "INVALID_PATH", "路径参数必须为字符串。")
    cleaned = raw.strip().replace("\\", "/")
    if not cleaned:
        raise CropApiError(400, "INVALID_PATH", "路径不能为空。")
    if "\x00" in cleaned or any(ord(c) < 32 for c in cleaned):
        raise CropApiError(400, "INVALID_PATH", "路径包含非法控制字符。")
    if cleaned.startswith("/") or ":" in cleaned:
        raise CropApiError(400, "PATH_TRAVERSAL", "禁止使用绝对路径或驱动器盘符，请使用允许目录内的相对路径。")
    parts = [p for p in cleaned.split("/") if p != ""]
    if not parts or any(p in (".", "..") or p.startswith(".") for p in parts):
        raise CropApiError(400, "PATH_TRAVERSAL", "检测到非法路径穿越或隐藏目录，已拒绝访问。")
    for part in parts:
        stem = part.split(".", 1)[0].lower()
        if stem in WINDOWS_RESERVED:
            raise CropApiError(400, "INVALID_PATH", f"路径包含系统保留名称: {part}")
    return parts


def resolve_allowed_path(base_root: Path, rel_path: str, allowed_dirs: tuple[str, ...]) -> Path:
    parts = _check_clean_relative(rel_path)
    base_resolved = base_root.resolve()
    candidate = (base_resolved.joinpath(*parts)).resolve()
    allowed_roots = [(base_resolved / d).resolve() for d in allowed_dirs]
    if not any(candidate.is_relative_to(root) for root in allowed_roots):
        allowed_label = " / ".join(allowed_dirs)
        raise CropApiError(400, "PATH_TRAVERSAL", f"路径超出允许目录范围（仅允许: {allowed_label}）。")
    return candidate


def sanitize_output_filename(raw_name: str | None, fallback_stem: str) -> str:
    text = (raw_name or "").strip()
    if not text:
        base = re.sub(r"[^A-Za-z0-9._\-\u4e00-\u9fff]+", "_", fallback_stem).strip("._-") or "cropped"
        text = f"{base}_cropped.gsseq"
    if len(text) > 160:
        raise CropApiError(400, "INVALID_PARAMS", "输出文件名过长（最多 160 个字符）。")
    if any(c in text for c in ("/", "\\", ":", "*", "?", '"', "<", ">", "|", "\x00")) or any(ord(c) < 32 for c in text):
        raise CropApiError(400, "INVALID_PATH", "输出文件名不能包含路径分隔符或非法字符。")
    if text.startswith(".") or ".." in text:
        raise CropApiError(400, "PATH_TRAVERSAL", "输出文件名不能以点开头或包含路径穿越片段。")
    lower = text.lower()
    if not lower.endswith(ALLOWED_GSSEQ_SUFFIXES):
        text += ".gsseq"
    stem = Path(text).stem
    if not stem or stem.lower() in WINDOWS_RESERVED:
        raise CropApiError(400, "INVALID_PARAMS", "输出文件名无效或使用了系统保留名。")
    return text


def normalize_media_id(raw_name: str | None, fallback: str = "cropped") -> str:
    text = (raw_name or "").strip()
    text = re.sub(r"\.(gsseq|gseq)$", "", text, flags=re.IGNORECASE)
    if not text:
        text = f"{fallback}-cropped"
    slug = re.sub(r"[^a-z0-9-]+", "-", text.lower()).strip("-")
    slug = re.sub(r"-{2,}", "-", slug)[:48].strip("-")
    if not slug:
        slug = "cropped-seq"
    if not valid_id(slug):
        candidate = f"crop-{slug}"[:48].strip("-")
        if valid_id(candidate):
            slug = candidate
        else:
            raise CropApiError(400, "INVALID_PARAMS", f"本机素材库 ID 无效: {raw_name}（仅支持小写字母、数字和连字符）。")
    return slug


def suggest_file_name(target: Path) -> str:
    stem = target.stem
    suffix = target.suffix or ".gsseq"
    parent = target.parent
    for idx in range(2, 1000):
        candidate = f"{stem}_{idx}{suffix}"
        if not (parent / candidate).exists():
            return candidate
    return f"{stem}_{secrets.token_hex(3)}{suffix}"


def suggest_media_id(sequences_dir: Path, base_id: str) -> str:
    prefix = base_id[:42].rstrip("-")
    for idx in range(2, 1000):
        candidate = f"{prefix}-{idx}"
        if valid_id(candidate) and not (sequences_dir / candidate / "actor.gsseq").exists():
            return candidate
    return f"{prefix[:38]}-{secrets.token_hex(3)}"


def validate_crop_params(cfg: dict) -> dict:
    if not isinstance(cfg, dict):
        raise CropApiError(400, "INVALID_PARAMS", "裁剪配置必须为 JSON 对象。")
    mode = cfg.get("mode", "budget")
    if mode not in ("budget", "alpha", "merge"):
        raise CropApiError(400, "INVALID_PARAMS", f"不支持的裁剪模式: {mode}（仅支持 budget、merge 或 alpha）。")

    max_points = 0
    min_alpha = 0.0
    if mode in ("budget", "merge"):
        raw_mp = cfg.get("maxPoints", 0)
        if isinstance(raw_mp, bool) or not isinstance(raw_mp, (int, float)) or not math.isfinite(raw_mp) or raw_mp < 0:
            raise CropApiError(400, "INVALID_PARAMS", "maxPoints 必须为非负整数。")
        max_points = int(raw_mp)
    else:
        raw_a = cfg.get("minAlpha", cfg.get("alpha", 0))
        if isinstance(raw_a, bool) or not isinstance(raw_a, (int, float)) or not math.isfinite(raw_a) or not (0.0 <= raw_a <= 1.0):
            raise CropApiError(400, "INVALID_PARAMS", "minAlpha 必须在 0 到 1 之间。")
        min_alpha = float(raw_a)

    start_frame = cfg.get("startFrame")
    end_frame = cfg.get("endFrame")
    if start_frame is not None and start_frame != "":
        if isinstance(start_frame, bool) or not isinstance(start_frame, (int, float)) or int(start_frame) != start_frame or int(start_frame) < 1:
            raise CropApiError(400, "INVALID_PARAMS", "startFrame 必须为大于等于 1 的整数。")
        start_frame = int(start_frame)
    else:
        start_frame = None
    if end_frame is not None and end_frame != "":
        if isinstance(end_frame, bool) or not isinstance(end_frame, (int, float)) or int(end_frame) != end_frame or int(end_frame) < 1:
            raise CropApiError(400, "INVALID_PARAMS", "endFrame 必须为大于等于 1 的整数。")
        end_frame = int(end_frame)
    else:
        end_frame = None
    if start_frame is not None and end_frame is not None and start_frame > end_frame:
        raise CropApiError(400, "INVALID_PARAMS", "起始帧不能大于结束帧。")

    output_target = cfg.get("outputTarget", "dist")
    if output_target not in ("dist", "local-media"):
        raise CropApiError(400, "INVALID_PARAMS", f"不支持的输出目标: {output_target}。")

    raw_jobs = cfg.get("jobs")
    jobs = None
    if raw_jobs is not None and raw_jobs != "":
        if isinstance(raw_jobs, bool) or not isinstance(raw_jobs, (int, float)) or int(raw_jobs) != raw_jobs or not (1 <= int(raw_jobs) <= 64):
            raise CropApiError(400, "INVALID_PARAMS", "jobs 必须为 1 到 64 之间的整数。")
        jobs = int(raw_jobs)

    raw_backend = cfg.get("backend", "auto")
    if raw_backend is None or raw_backend == "":
        backend = "auto"
    elif isinstance(raw_backend, str) and raw_backend.strip().lower() in ("auto", "gpu", "cpu"):
        backend = raw_backend.strip().lower()
    else:
        raise CropApiError(400, "INVALID_PARAMS", f"不支持的计算后端: {raw_backend}（仅支持 auto、gpu 或 cpu）。")

    return {
        "mode": mode,
        "maxPoints": max_points,
        "minAlpha": min_alpha,
        "filterIsolated": bool(cfg.get("filterIsolated", False)),
        "startFrame": start_frame,
        "endFrame": end_frame,
        "jobs": jobs,
        "backend": backend,
        "outputTarget": output_target,
        "outputDir": cfg.get("outputDir"),
        "outputName": cfg.get("outputName"),
        "overwrite": bool(cfg.get("overwrite", False)),
        "sourceMediaId": cfg.get("sourceMediaId"),
        "sourcePath": cfg.get("sourcePath"),
        "sourceFileName": cfg.get("sourceFileName"),
    }


def run_node_crop(input_path: Path, output_path: Path, params: dict, display_name: str | None = None) -> dict:
    if not CROP_SCRIPT.is_file():
        raise CropApiError(500, "INTERNAL", "缺少点云裁剪后端脚本 crop-gsseq.cjs。")
    cmd = [
        "node",
        str(CROP_SCRIPT),
        str(input_path),
        "-o", str(output_path),
        "--mode", params["mode"],
        "--json",
    ]
    if params["mode"] in ("budget", "merge"):
        cmd.extend(["--max-points", str(params["maxPoints"])])
    else:
        cmd.extend(["--min-alpha", f"{params['minAlpha']:.6f}"])
    if params["filterIsolated"]:
        cmd.append("--filter-isolated")
    if params["startFrame"] is not None:
        cmd.extend(["--start-frame", str(params["startFrame"])])
    if params["endFrame"] is not None:
        cmd.extend(["--end-frame", str(params["endFrame"])])
    if params.get("jobs") is not None:
        cmd.extend(["--jobs", str(params["jobs"])])
    if params.get("backend"):
        cmd.extend(["--backend", str(params["backend"])])
    if display_name:
        cmd.extend(["--name", display_name])
    if params["overwrite"]:
        cmd.append("--overwrite")

    try:
        proc = subprocess.run(
            cmd,
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=CROP_TIMEOUT_SEC,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except FileNotFoundError as exc:
        raise CropApiError(500, "INTERNAL", "服务端未找到 Node.js 运行环境，无法执行点云裁剪。") from exc
    except subprocess.TimeoutExpired as exc:
        raise CropApiError(504, "TIMEOUT", "点云裁剪耗时超过上限，请缩小帧范围后重试。") from exc

    if proc.returncode != 0:
        err_text = (proc.stderr or proc.stdout or "").strip()
        try:
            err_json = json.loads(err_text.splitlines()[-1]) if err_text else {}
        except ValueError:
            err_json = {}
        code = err_json.get("code", "INTERNAL")
        message = err_json.get("error") or err_text or "点云裁剪落盘失败。"
        status = NODE_ERROR_STATUS.get(code, 500)
        raise CropApiError(status, code, message)

    out_lines = [line for line in (proc.stdout or "").splitlines() if line.strip()]
    if not out_lines:
        raise CropApiError(500, "INTERNAL", "裁剪任务未返回有效结果。")
    try:
        return json.loads(out_lines[-1])
    except ValueError as exc:
        raise CropApiError(500, "INTERNAL", "裁剪结果解析失败。") from exc


def execute_crop_export(
    *,
    base_root: Path,
    params: dict,
    shows=None,
    uploaded_input: Path | None = None,
    export_registry: ExportRegistry | None = None,
) -> dict:
    base_resolved = base_root.resolve()
    media_root = shows.media.root.resolve() if shows is not None else (base_resolved / "local-media").resolve()

    # 1. Resolve input .gsseq path
    source_media_id = params.get("sourceMediaId")
    source_path_rel = params.get("sourcePath")
    if uploaded_input is not None:
        input_path = uploaded_input.resolve()
        fallback_stem = Path(params.get("sourceFileName") or "uploaded").stem
    elif source_media_id:
        if not valid_id(source_media_id):
            raise CropApiError(400, "INVALID_PATH", f"无效的本机素材 ID: {source_media_id}")
        input_path = (media_root / "sequences" / source_media_id / "actor.gsseq").resolve()
        if not input_path.is_relative_to(media_root / "sequences"):
            raise CropApiError(400, "PATH_TRAVERSAL", "源素材路径非法。")
        if not input_path.is_file():
            raise CropApiError(404, "NOT_FOUND", f"未找到本机序列: {source_media_id}")
        fallback_stem = source_media_id
    elif source_path_rel:
        input_path = resolve_allowed_path(base_resolved, source_path_rel, ALLOWED_INPUT_DIRS)
        if input_path.suffix.lower() not in ALLOWED_GSSEQ_SUFFIXES:
            raise CropApiError(400, "INVALID_PATH", "源文件必须为 .gsseq 或 .gseq 文件。")
        if not input_path.is_file():
            raise CropApiError(404, "NOT_FOUND", f"源文件不存在: {source_path_rel}")
        fallback_stem = input_path.stem
    else:
        raise CropApiError(400, "INVALID_PARAMS", "缺少源序列标识（请提供 sourceMediaId、sourcePath 或上传 .gsseq 文件）。")

    # 2. Resolve output .gsseq path with strict non-overwrite and containment guarantees
    output_target = params["outputTarget"]
    output_media_id = None
    created_media_dir = None

    if output_target == "local-media":
        if shows is not None and not shows.media.writable:
            raise CropApiError(403, "READ_ONLY", "当前服务处于只读模式，不允许写入本机素材库。")
        output_media_id = normalize_media_id(params.get("outputName"), fallback=fallback_stem)
        if source_media_id and output_media_id == source_media_id:
            raise CropApiError(400, "SAME_PATH", "输出素材 ID 不能与源素材相同，禁止覆盖原序列。")
        sequences_dir = (media_root / "sequences").resolve()
        target_dir = (sequences_dir / output_media_id).resolve()
        if not target_dir.is_relative_to(sequences_dir):
            raise CropApiError(400, "PATH_TRAVERSAL", "输出素材目录非法。")
        output_path = (target_dir / "actor.gsseq").resolve()
        if output_path == input_path:
            raise CropApiError(400, "SAME_PATH", "输出路径不能与源 .gsseq 文件相同，禁止覆盖源文件。")
        if output_path.exists() and not params["overwrite"]:
            suggested = suggest_media_id(sequences_dir, output_media_id)
            raise CropApiError(
                409,
                "TARGET_EXISTS",
                f"本机素材库已存在同名序列「{output_media_id}」，请更换名称或勾选允许覆盖。",
                {"suggestedName": suggested, "outputMediaId": output_media_id},
            )
        if not target_dir.exists():
            created_media_dir = target_dir
        file_name = f"{output_media_id}.gsseq"
        display_name = output_media_id
    else:
        output_dir_raw = params.get("outputDir")
        if output_dir_raw is not None and str(output_dir_raw).strip():
            out_dir = resolve_allowed_path(base_resolved, str(output_dir_raw), ALLOWED_OUTPUT_DIRS)
        else:
            out_dir = (base_resolved / "dist" / "cropped").resolve()
        file_name = sanitize_output_filename(params.get("outputName"), fallback_stem)
        output_path = (out_dir / file_name).resolve()
        if not output_path.is_relative_to(out_dir):
            raise CropApiError(400, "PATH_TRAVERSAL", "输出文件路径非法。")
        if output_path == input_path:
            raise CropApiError(400, "SAME_PATH", "输出路径不能与源 .gsseq 文件相同，禁止覆盖源文件。")
        if output_path.exists() and not params["overwrite"]:
            suggested = suggest_file_name(output_path)
            raise CropApiError(
                409,
                "TARGET_EXISTS",
                f"目标文件「{file_name}」已存在，请修改文件名或勾选允许覆盖。",
                {"suggestedName": suggested},
            )
        display_name = output_path.stem

    # 3. Execute atomic crop via Node.js converter
    try:
        summary = run_node_crop(input_path, output_path, params, display_name=display_name)
    except Exception:
        if created_media_dir and created_media_dir.exists():
            try:
                if not any(created_media_dir.iterdir()):
                    created_media_dir.rmdir()
            except OSError:
                pass
        raise

    # 4. Write manifest.json for local-media targets so /api/local-media lists it immediately
    export_id = None
    if output_target == "local-media" and output_media_id:
        stat = output_path.stat()
        manifest = {
            "bytes": stat.st_size,
            "sha256": summary["sha256"],
            "version": summary["version"],
            "codec": summary["codec"],
            "fingerprint": fingerprint(stat),
        }
        atomic_write(output_path.with_name("manifest.json"), encode(manifest))
        if shows is not None:
            with shows.media._lock:
                shows.media._cache[output_path] = manifest
        preview_url = f"/ar/content/local-media/sequences/{output_media_id}/actor.gsseq"
    else:
        if export_registry is not None:
            export_id = export_registry.register(output_path)
            preview_url = f"/api/viewer/exported/{export_id}"
        else:
            preview_url = None

    try:
        rel_path = output_path.relative_to(base_resolved).as_posix()
    except ValueError:
        rel_path = output_path.as_posix()

    summary.update({
        "outputPath": output_path.as_posix(),
        "relativePath": rel_path,
        "outputTarget": output_target,
        "outputMediaId": output_media_id,
        "exportId": export_id,
        "previewUrl": preview_url,
        "fileName": file_name,
    })
    return summary


def handle_crop_export_request(handler, base_root: Path):
    if not handler._check_same_origin():
        return
    if not CROP_SLOTS.acquire(blocking=False):
        handler.close_connection = True
        handler.send_json(503, {"ok": False, "code": "BUSY", "error": "正在执行另一项点云裁剪落盘任务，请稍后重试。"})
        return

    tmp_dir = None
    try:
        ctype = handler.headers.get("Content-Type", "").split(";")[0].strip().lower()
        shows = getattr(handler.server, "shows", None)
        registry = getattr(handler.server, "exported_gsseq", None)
        if registry is None:
            registry = ExportRegistry()
            handler.server.exported_gsseq = registry

        if ctype == "application/json":
            try:
                length = int(handler.headers.get("Content-Length", "0"))
            except ValueError:
                raise CropApiError(400, "INVALID_PARAMS", "无效的 Content-Length。")
            if not 0 < length <= MAX_JSON_BODY_BYTES:
                raise CropApiError(413, "PAYLOAD_TOO_LARGE", "请求体过大或为空。")
            raw = handler.rfile.read(length)
            if len(raw) != length:
                raise CropApiError(400, "INVALID_PARAMS", "请求体读取不完整。")
            try:
                payload = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, ValueError) as exc:
                raise CropApiError(400, "INVALID_PARAMS", "请求 JSON 格式无效。") from exc
            params = validate_crop_params(payload)
            result = execute_crop_export(
                base_root=base_root,
                params=params,
                shows=shows,
                uploaded_input=None,
                export_registry=registry,
            )
            handler.send_json(201, result)
            return

        if ctype == "application/octet-stream":
            raw_cfg = unquote(handler.headers.get("X-Crop-Config", ""))
            if not raw_cfg:
                raise CropApiError(400, "INVALID_PARAMS", "缺少 X-Crop-Config 裁剪参数头。")
            try:
                payload = json.loads(raw_cfg)
            except ValueError as exc:
                raise CropApiError(400, "INVALID_PARAMS", "X-Crop-Config JSON 解析失败。") from exc
            params = validate_crop_params(payload)
            try:
                length = int(handler.headers.get("Content-Length", "0"))
            except ValueError:
                length = 0
            if handler.headers.get("Transfer-Encoding") or not 16 <= length <= MAX_UPLOAD_GSSEQ_BYTES:
                raise CropApiError(413, "PAYLOAD_TOO_LARGE", "上传的 .gsseq 文件为空或超过 2 GiB 上限。")

            handler.connection.settimeout(300)
            tmp_dir = Path(tempfile.mkdtemp(prefix=".crop-in-"))
            tmp_in = tmp_dir / "source.gsseq"
            remaining = length
            checked_magic = False
            with tmp_in.open("wb") as stream:
                while remaining:
                    chunk = handler.rfile.read(min(1024 * 1024, remaining))
                    if not chunk:
                        raise CropApiError(400, "INVALID_INPUT", "上传源 .gsseq 文件中断，请重试。")
                    if not checked_magic:
                        if len(chunk) < 4 or chunk[:4] != b"GSEQ":
                            raise CropApiError(400, "INVALID_INPUT", "上传的文件不是有效的 .gsseq 序列包。")
                        checked_magic = True
                    stream.write(chunk)
                    remaining -= len(chunk)

            result = execute_crop_export(
                base_root=base_root,
                params=params,
                shows=shows,
                uploaded_input=tmp_in,
                export_registry=registry,
            )
            handler.send_json(201, result)
            return

        raise CropApiError(415, "UNSUPPORTED_MEDIA_TYPE", "请使用 application/json 或 application/octet-stream 提交裁剪导出请求。")
    except CropApiError as err:
        handler.close_connection = True
        handler.send_json(err.status, err.to_payload())
    except OSError as err:
        handler.close_connection = True
        handler.send_json(500, {"ok": False, "code": "IO_ERROR", "error": f"文件读写失败: {err.strerror or err}"})
    finally:
        if tmp_dir and tmp_dir.exists():
            shutil.rmtree(tmp_dir, ignore_errors=True)
        CROP_SLOTS.release()
