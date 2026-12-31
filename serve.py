"""LAN host with validated FTC sharing in local storage or Tencent COS."""
import argparse
import hashlib
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import secrets
import socket
import ssl
import shutil
import subprocess
import tempfile
import threading
import uuid
from datetime import datetime, timezone
from functools import lru_cache
from urllib.parse import parse_qs, unquote, urlsplit
import show_store
import viewer_crop
from director_hub import DirectorHub, start_discovery_beacon
from show_store import byte_range
from ftc_uploads import MAX_UPLOAD_BYTES, UPLOAD_ID, validate_and_calibrate
from upload_storage import LocalUploadStorage, StorageError, storage_from_environment

ROOT = Path(__file__).resolve().parent
BENCH_MANIFEST_PATH = (ROOT / "ar" / "bench" / "assets.manifest.json").resolve()
BENCH_REPORT_ROOT = (ROOT / "test-results" / "bench").resolve()
BENCH_MAX_PART_BYTES = 64 * 1024 * 1024
BENCH_RUN_ID = re.compile(r"^[0-9]{8}-[0-9]{6}-[a-z0-9._-]{1,80}$")
BENCH_ALLOWED_EXTS = {".json", ".png", ".html", ".md", ".txt"}
FILES = {
    "/": ("4D-Editing-Results.html", "text/html; charset=utf-8"),
    "/4D-Editing-Results.html": ("4D-Editing-Results.html", "text/html; charset=utf-8"),
    # Compatibility for the original standalone player and old LAN bookmarks.
    "/ID01.ftc": ("ar/content/id01/model.ftc", "application/octet-stream"),
}
AR_ROOT = (ROOT / "ar").resolve()
AR_PREFIXES = ("/ar/", "/4dgs/")
UPLOAD_ROOT = ROOT / "uploads"
UPLOAD_SLOTS = threading.BoundedSemaphore(1)
STATIC_TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".json": "application/json", ".wasm": "application/wasm",
    ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".png": "image/png", ".webp": "image/webp", ".bin": "application/octet-stream",
    ".data": "application/octet-stream", ".ftc": "application/octet-stream",
    ".gsseq": "application/octet-stream", ".gseq": "application/octet-stream", ".4dv": "application/octet-stream",
    ".ktx2": "image/ktx2", ".hdr": "application/octet-stream",
    ".mjs": "text/javascript; charset=utf-8", ".woff2": "font/woff2",
    ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".opus": "audio/ogg; codecs=opus", ".m4a": "audio/mp4", ".wav": "audio/wav",
    ".i3dv": "application/octet-stream", ".pcm": "application/octet-stream",
    ".glb": "model/gltf-binary", ".tflite": "application/octet-stream",
    ".ply": "application/octet-stream", ".obj": "text/plain; charset=utf-8",
    ".task": "application/octet-stream", ".cer": "application/x-x509-ca-cert",
    ".crt": "application/x-x509-ca-cert", ".mobileconfig": "application/x-apple-aspen-config",
    ".txt": "text/plain; charset=utf-8"}


@lru_cache(maxsize=4)
def _load_bench_manifest_cached(mtime_ns):
    if not BENCH_MANIFEST_PATH.is_file():
        return {"schemaVersion": 1, "assets": []}
    return json.loads(BENCH_MANIFEST_PATH.read_text(encoding="utf-8"))


def load_bench_manifest():
    try:
        stat = BENCH_MANIFEST_PATH.stat()
    except OSError:
        return {"schemaVersion": 1, "assets": []}
    return _load_bench_manifest_cached(stat.st_mtime_ns)


def sanitize_bench_token(raw, fallback="unknown", max_len=28):
    cleaned = re.sub(r"[^a-z0-9._-]+", "-", str(raw or "").strip().lower()).strip("-._")
    return (cleaned[:max_len] or fallback)


def server_revision():
    """Capture the service checkout once. Portable copies may have no Git installation."""
    if not (ROOT / ".git").exists():
        return None
    try:
        result = subprocess.run(["git", "rev-parse", "--verify", "HEAD"], cwd=ROOT,
                                capture_output=True, timeout=2, check=True,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except (OSError, subprocess.SubprocessError):
        return None
    revision = result.stdout.strip()
    if re.fullmatch(rb"[0-9a-f]{40,64}", revision):
        return revision.decode("ascii")


class Handler(show_store.CloseWriteRequests, BaseHTTPRequestHandler):
    report_enabled = True
    server_revision = server_revision()
    protocol_version = "HTTP/1.1"

    def end_headers(self):
        if getattr(self.server, "director_hub", None):
            self.send_header("X-Director-Hub", "1")
        super().end_headers()

    def log_request(self, code="-", size="-"):
        if code != 200 or not self.path.endswith("/telemetry"):
            super().log_request(code, size)

    def parse_request(self):
        if not super().parse_request():
            return False
        if not show_store.host_allowed(self):
            self.close_connection = True
            self.send_error(403)
            return False
        return True

    def send_response(self, code, message=None):
        if code >= 400 and self.command in ("PUT", "DELETE", "POST"):
            self.close_connection = True
        super().send_response(code, message)

    def do_HEAD(self):
        self.read_request(head=True)

    def do_GET(self):
        self.read_request()

    def read_request(self, head=False):
        try:
            self.send_file(head)
        except StorageError as error:
            self.send_json(502, {"error": str(error)}, head)

    @property
    def upload_storage(self):
        return getattr(self.server, "upload_storage", None) or LocalUploadStorage(UPLOAD_ROOT)

    @property
    def uploads_enabled(self):
        return getattr(self.server, "uploads_enabled", False)

    def do_PUT(self):
        store = getattr(self.server, "shows", None)
        if not store:
            self.send_error(403)
            return
        store.write(self, unquote(urlsplit(self.path).path))

    do_DELETE = do_PUT

    def do_POST(self):
        request_url = urlsplit(self.path)
        req_path = unquote(request_url.path)
        hub = getattr(self.server, "director_hub", None)
        if hub and hub.handle(self, req_path):
            return
        if req_path.startswith("/api/local-media"):
            self.do_PUT()
            return
        if req_path in ("/api/viewer/crop-export", "/ar/api/viewer/crop-export", "/4dgs/api/viewer/crop-export"):
            self.handle_viewer_crop_export()
            return
        if req_path in ("/ar/api/uploads", "/4dgs/api/uploads"):
            self.upload_ftc()
            return
        if req_path == "/ar/bench/report/init":
            self.handle_bench_report_init()
            return
        if req_path.startswith("/ar/bench/report/") and req_path.endswith("/file"):
            self.handle_bench_report_file(req_path, request_url.query)
            return
        if req_path not in ("/report", "/ar/report", "/4dgs/report"):
            self.send_error(404)
            return
        origin = self.headers.get("Origin")
        protocol = "https" if getattr(self.server, "is_tls", False) else "http"
        if origin and origin != f"{protocol}://{self.headers.get('Host')}":
            self.send_error(403)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 65536:
                self.send_error(413)
                return
            report = json.loads(self.rfile.read(length))
            if not isinstance(report, dict):
                raise ValueError
        except (ValueError, json.JSONDecodeError):
            self.send_error(400)
            return
        directory = ROOT / "test-results" / "ar-reports"
        directory.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        name = f"{stamp}-{uuid.uuid4().hex[:8]}.json"
        (directory / name).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        body = json.dumps({"saved": True, "id": name}).encode()
        self.send_response(201)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _check_same_origin(self):
        origin = self.headers.get("Origin")
        protocol = "https" if getattr(self.server, "is_tls", False) else "http"
        if origin and origin != f"{protocol}://{self.headers.get('Host')}":
            self.send_error(403)
            return False
        return True

    def _crop_export_root(self):
        explicit = getattr(self.server, "crop_export_root", None)
        if explicit is not None:
            return Path(explicit).resolve()
        shows = getattr(self.server, "shows", None)
        if shows is not None:
            return shows.media.root.parent.resolve()
        return ROOT

    def handle_viewer_crop_export(self):
        viewer_crop.handle_crop_export_request(self, self._crop_export_root())

    def serve_viewer_exported(self, export_id, head=False):
        registry = getattr(self.server, "exported_gsseq", None)
        target = registry.resolve(export_id) if registry else None
        if target is None:
            self.send_error(404)
            return
        headers = {"Cross-Origin-Resource-Policy": "same-origin"}
        show_store.send_file(self, target, "application/octet-stream", head, cache="no-store", headers=headers, ranges=True)

    def handle_bench_report_init(self):
        if not self._check_same_origin():
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length < 0 or length > 65536:
                self.send_error(413)
                return
            payload = json.loads(self.rfile.read(length)) if length else {}
            if not isinstance(payload, dict):
                raise ValueError
        except (ValueError, json.JSONDecodeError):
            self.send_error(400)
            return
        device = sanitize_bench_token(payload.get("device"), "device", 24)
        tag = sanitize_bench_token(payload.get("tag"), "bench", 32)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        run_id = f"{stamp}-{device}-{tag}-{uuid.uuid4().hex[:6]}"
        run_dir = (BENCH_REPORT_ROOT / run_id).resolve()
        if not run_dir.is_relative_to(BENCH_REPORT_ROOT):
            self.send_error(400)
            return
        run_dir.mkdir(parents=True, exist_ok=True)
        self.send_json(201, {"runId": run_id, "dir": str(run_dir.relative_to(ROOT)).replace("\\", "/")})

    def handle_bench_report_file(self, req_path, query):
        if not self._check_same_origin():
            return
        match = re.fullmatch(r"/ar/bench/report/([^/]+)/file", req_path)
        if not match or not BENCH_RUN_ID.fullmatch(match[1]):
            self.send_error(400)
            return
        run_id = match[1]
        run_dir = (BENCH_REPORT_ROOT / run_id).resolve()
        if not run_dir.is_relative_to(BENCH_REPORT_ROOT) or not run_dir.is_dir():
            self.send_error(404)
            return
        params = parse_qs(query, keep_blank_values=False)
        rel_raw = (params.get("path") or [""])[0].replace("\\", "/").lstrip("/")
        if not rel_raw or ".." in Path(rel_raw).parts or any(p.startswith(".") for p in Path(rel_raw).parts):
            self.send_error(400)
            return
        target = (run_dir / rel_raw).resolve()
        if not target.is_relative_to(run_dir) or target.suffix.lower() not in BENCH_ALLOWED_EXTS:
            self.send_error(400)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= BENCH_MAX_PART_BYTES:
                self.send_error(413)
                return
            data = self.rfile.read(length)
            if len(data) != length:
                self.send_error(400)
                return
            if target.suffix.lower() == ".json":
                json.loads(data.decode("utf-8"))
        except (ValueError, UnicodeDecodeError, json.JSONDecodeError):
            self.send_error(400)
            return
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_suffix(target.suffix + ".tmp")
        tmp.write_bytes(data)
        tmp.replace(target)
        self.send_json(201, {"saved": True, "runId": run_id, "path": rel_raw, "bytes": len(data)})

    send_json = show_store.send_json

    def upload_error(self, status, message):
        # An early rejection can leave an unread request body on this connection.
        self.close_connection = True
        self.send_json(status, {"error": message})

    def upload_ftc(self):
        if not self.uploads_enabled:
            self.upload_error(403, "上传功能已暂停，请打开本地 FTC 文件。")
            return
        protocol = "https" if getattr(self.server, "is_tls", False) else "http"
        origin = self.headers.get("Origin")
        if origin and origin != f"{protocol}://{self.headers.get('Host')}":
            self.upload_error(403, "请从本站上传 FTC 文件。")
            return
        if self.headers.get("Content-Type", "").split(";")[0].strip() != "application/octet-stream":
            self.upload_error(415, "请以 FTC 二进制文件上传。")
            return
        filename = unquote(self.headers.get("X-File-Name", ""))
        if (not filename.lower().endswith(".ftc") or not filename[:-4].strip() or len(filename) > 160
                or any(c in filename for c in ("/", "\\", "\x00"))
                or any(ord(c) < 32 for c in filename)):
            self.upload_error(400, "请选择名称有效的 .ftc 文件。")
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if self.headers.get("Transfer-Encoding") or not 8 < length <= MAX_UPLOAD_BYTES:
            self.upload_error(413, "FTC 文件为空或超过 256 MiB。")
            return
        if not UPLOAD_SLOTS.acquire(blocking=False):
            self.upload_error(503, "正在处理另一份素材，请稍后重试。")
            return
        temporary = None
        streaming = self.headers.get('Accept') == 'application/x-ndjson'
        stream_started, connected = False, True

        def emit(event):
            nonlocal stream_started, connected
            if not streaming or not connected:
                return
            try:
                if not stream_started:
                    self.send_response(200)
                    self.send_header('Content-Type', 'application/x-ndjson; charset=utf-8')
                    self.send_header('Transfer-Encoding', 'chunked')
                    self.send_header('Cache-Control', 'no-store')
                    self.send_header('X-Accel-Buffering', 'no')
                    self.end_headers()
                    stream_started = True
                data = (json.dumps(event, ensure_ascii=False)+'\n').encode('utf-8')
                self.wfile.write(f'{len(data):x}\r\n'.encode()+data+b'\r\n')
                self.wfile.flush()
            except (OSError, ConnectionError):
                connected = False

        def progress(stage, **values):
            emit({'type':'progress', 'stage':stage, **values})

        try:
            self.connection.settimeout(120)
            UPLOAD_ROOT.mkdir(parents=True, exist_ok=True)
            temporary = Path(tempfile.mkdtemp(prefix=".incoming-", dir=UPLOAD_ROOT))
            model = temporary / "model.ftc"
            digest, remaining = hashlib.sha256(), length
            with model.open("wb") as stream:
                while remaining:
                    chunk = self.rfile.read(min(1024 * 1024, remaining))
                    if not chunk:
                        raise ValueError("文件上传中断，请重新上传。")
                    stream.write(chunk)
                    digest.update(chunk)
                    remaining -= len(chunk)
            sha256 = digest.hexdigest()
            content_id = "ftc-" + sha256[:32]
            progress('upload',state='done',detail='文件已传送到校验服务')
            progress('check',detail='正在检查内容库中是否已有这份文件…')
            storage = self.upload_storage
            item = storage.get_item(content_id)
            duplicate = item is not None
            progress('check',state='done',detail='已找到同一份文件' if duplicate else '新素材，开始校验')
            if not duplicate:
                progress('validate',detail='正在检查文件格式与分段信息…')
                config = validate_and_calibrate(model, sha256, lambda completed,total: progress('validate',
                    completed=completed,total=total,detail=f'校验与展示配置 {completed}/{total} 段'))
                progress('validate',state='done',detail='文件校验与展示配置已完成')
                item = {"id": content_id, "type": "4dgs", "name": filename[:-4].strip(),
                        "config": f"../uploads/{content_id}/config.json", "defaultHeight": 1.6,
                        "filename": filename, "bytes": length, "sha256": sha256,
                        "duration": config["duration"], "segmentCount": config["segmentCount"], "storage": storage.kind}
                progress('save',detail='正在连接云端存储…' if storage.kind=='cos' else '正在保存到内容库…')
                storage.publish(temporary, item, config, lambda completed,total: progress('save',completed=completed,total=total,
                    detail=f'已传送 {completed/1048576:.1f} / {total/1048576:.1f} MiB · 等待保存确认'))
            else:
                progress('validate',state='done',detail='复用已通过校验的素材')
            progress('save',state='done',detail='共享内容已保存' if not duplicate else '复用内容库中的文件')
            prefix = urlsplit(self.path).path.split("/api/")[0]
            result = {"item": item, "duplicate": duplicate,
                "shareUrl": f"{prefix}/?content={content_id}",
                "downloadUrl": f"{prefix}/uploads/{content_id}/model.ftc"}
            status, failure = (200 if duplicate else 201), None
        except ValueError as error:
            status, failure = 400, str(error)
        except StorageError as error:
            status, failure = 502, str(error)
        except (OSError, TimeoutError):
            status, failure = 500, "上传或保存失败，请检查服务器存储并重试。"
        finally:
            if temporary and temporary.exists():
                shutil.rmtree(temporary)
            UPLOAD_SLOTS.release()
        if streaming and stream_started:
            emit({'type':'error','error':failure,'status':status} if failure else {'type':'result',**result})
            if connected:
                try:
                    self.wfile.write(b'0\r\n\r\n')
                    self.wfile.flush()
                except OSError:
                    pass
        elif failure:
            self.upload_error(status, failure)
        else:
            self.send_json(status, result)

    def send_file(self, head=False):
        request_url = urlsplit(self.path)
        path = unquote(request_url.path)
        hub = getattr(self.server, "director_hub", None)
        if hub and hub.handle(self, path):
            return
        store = getattr(self.server, "shows", None)
        if store and store.read(self, path, head):
            return
        if path == "/health":
            body = json.dumps({"service": "luca4d-lan", "status": "ok",
                "httpsPort": getattr(self.server, "https_port", None),
                "tls": getattr(self.server, "is_tls", False), "storage": self.upload_storage.kind}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if not head:
                self.wfile.write(body)
            return
        if path == "/favicon.ico":
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path in ("/ar", "/4dgs", "/ar/home", "/4dgs/home", "/ar/xr", "/4dgs/xr", "/ar/xr/editor", "/4dgs/xr/editor"):
            self.send_response(308)
            self.send_header("Location", path + "/" + ("?" + request_url.query if request_url.query else ""))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path in ("/home", "/home/"):
            self.send_response(308)
            self.send_header("Location", "/ar/home/" + ("?" + request_url.query if request_url.query else ""))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path == "/bench-assets/manifest.json":
            self.serve_bench_manifest(head)
            return
        if path.startswith("/bench-assets/"):
            self.serve_bench_asset(path[len("/bench-assets/"):], request_url.query, head)
            return
        if path.startswith("/api/viewer/exported/"):
            self.serve_viewer_exported(path[len("/api/viewer/exported/"):], head)
            return
        ar_prefix = next((prefix for prefix in AR_PREFIXES if path.startswith(prefix)), None)
        if ar_prefix:
            relative = path[len(ar_prefix):]
            if relative == "api/uploads":
                self.send_json(200, {"enabled": self.uploads_enabled, "maxBytes": MAX_UPLOAD_BYTES, "format": "FTC1 sequence", "storage": self.upload_storage.kind}, head)
                return
            if relative in show_store.CATALOGS:
                uploads = self.upload_storage.list_items() if relative == "content/catalog.json" else ()
                self.send_json(200, show_store.read_catalog(AR_ROOT, relative, uploads), head)
                return
            if relative.startswith("uploads/"):
                match = re.fullmatch(r"uploads/(" + UPLOAD_ID + r")/(model\.ftc|config\.json)", relative)
                if not match:
                    self.send_error(404)
                    return
                storage = self.upload_storage
                item = storage.get_item(match[1])
                if item is None:
                    self.send_error(404)
                    return
                if match[2] == "config.json":
                    config = storage.get_config(match[1])
                    if config is None:
                        raise StorageError("内容配置缺失，请重新上传。")
                    self.send_json(200, config, head)
                    return
                if storage.kind == "cos":
                    self.serve_cos_model(storage, item, head)
                    return
                source = storage.model_path(match[1])
                if source is None:
                    self.send_error(404)
                    return
                mime = STATIC_TYPES[source.suffix]
                self.serve_source(source, mime, path, ar_prefix, head, item['sha256'])
                return
            if not relative or relative.endswith("/"):
                relative += "index.html"
            source = (AR_ROOT / relative).resolve()
            if source.is_relative_to(AR_ROOT / 'content' / 'cast-ext'):
                self.send_error(404)
                return
            mime = STATIC_TYPES.get(source.suffix.lower())
            if source.name in ("LICENSE", "PACKAGE-LICENSE", "NOTICE"):
                mime = "text/plain; charset=utf-8"
            if not source.is_relative_to(AR_ROOT) or not source.is_file() or not mime or any(p.startswith(".") for p in Path(relative).parts):
                self.send_error(404)
                return
        elif path in FILES:
            name, mime = FILES[path]
            source = ROOT / name
        else:
            self.send_error(404)
            return
        self.serve_source(source, mime, path, ar_prefix, head)

    def serve_source(self, source, mime, path, ar_prefix, head, digest=None):
        suffix = source.suffix.lower()
        asset = suffix in (".ftc", ".gsseq", ".4dv", ".ogg", ".opus", ".m4a", ".mp3", ".wav", ".pcm")
        query = urlsplit(self.path).query
        versioned = (re.search(r"(?:^|&)v=[a-f0-9]{64}(?:&|$)", query)
                     and suffix in (".ftc", ".ply", ".obj", ".json", ".glb", ".wasm", ".jpg", ".jpeg", ".png", ".webp"))
        cache = "public, max-age=31536000, immutable" if versioned else "public, max-age=3600" if asset else "no-cache"
        headers = {}
        if path.endswith("/setup/root-ca.crt"):
            headers["Content-Disposition"] = 'attachment; filename="4DGS-LAN-Root.crt"'
        if ar_prefix:
            headers["Permissions-Policy"] = "camera=(self), microphone=(), accelerometer=(self), gyroscope=(self), magnetometer=(self)"
            headers["Cross-Origin-Resource-Policy"] = "same-origin"
            if ((path.startswith(ar_prefix + "bench/") and "coi=1" in query)
                    or (source.name.endswith("worker.js") and "coi=1" in (self.headers.get("Referer") or ""))):
                headers["Cross-Origin-Opener-Policy"] = "same-origin"
                headers["Cross-Origin-Embedder-Policy"] = "require-corp"
        show_store.send_file(self, source, mime, head, cache=cache, headers=headers, ranges=asset, digest=digest)

    def serve_bench_manifest(self, head=False):
        manifest = load_bench_manifest()
        enriched = []
        for item in manifest.get("assets", []):
            rel = item.get("path", "")
            resolved = (ROOT / rel).resolve() if rel else None
            exists = bool(resolved and resolved.is_relative_to(ROOT) and resolved.is_file())
            stat = resolved.stat() if exists else None
            config_rel = item.get("configPath")
            config_ok = bool(config_rel and (ROOT / config_rel).resolve().is_relative_to(ROOT) and (ROOT / config_rel).resolve().is_file())
            enriched.append({
                **item,
                "exists": exists,
                "sizeBytes": stat.st_size if stat else None,
                "mtimeNs": stat.st_mtime_ns if stat else None,
                "url": f"/bench-assets/{item['id']}",
                **({"configUrl": f"/bench-assets/{item['id']}/config.json"} if config_ok else {}),
            })
        self.send_json(200, {"schemaVersion": manifest.get("schemaVersion", 1), "assets": enriched}, head)

    def serve_bench_asset(self, rest, query, head=False):
        manifest = load_bench_manifest()
        parts = [p for p in rest.split("/") if p]
        if not parts or len(parts) > 2:
            self.send_error(404)
            return
        asset_id = parts[0]
        sub = parts[1] if len(parts) == 2 else None
        item = next((a for a in manifest.get("assets", []) if a.get("id") == asset_id), None)
        if not item:
            self.send_error(404)
            return
        rel = item.get("configPath") if sub == "config.json" else (item.get("path") if sub is None else None)
        if not rel:
            self.send_error(404)
            return
        source = (ROOT / rel).resolve()
        mime = STATIC_TYPES.get(source.suffix.lower(), "application/octet-stream")
        if not source.is_relative_to(ROOT) or not source.is_file():
            self.send_error(404)
            return
        stat = source.stat()
        size = stat.st_size
        etag = f'"bench-{size}-{stat.st_mtime_ns}"'
        params = parse_qs(query, keep_blank_values=False)
        cold = (params.get("cold") or ["0"])[0] == "1"
        range_header = self.headers.get("Range")
        if self.headers.get("If-Range") not in (None, etag):
            range_header = None
        if not cold and etag and self.headers.get("If-None-Match") == etag and not range_header:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.end_headers()
            return
        start, end = 0, size - 1
        if range_header:
            try:
                start, end = byte_range(size, range_header)
            except ValueError:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
        self.send_response(206 if range_header else 200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Cache-Control", "no-store" if cold else "public, max-age=3600")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("ETag", etag)
        if range_header:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if not head:
            try:
                with source.open("rb") as stream:
                    stream.seek(start)
                    remaining = end - start + 1
                    while remaining:
                        chunk = stream.read(min(256 * 1024, remaining))
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        remaining -= len(chunk)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

    def serve_cos_model(self, storage, item, head):
        size, etag = item["bytes"], '"' + item["sha256"] + '"'
        range_header = self.headers.get("Range")
        if self.headers.get("If-Range") not in (None, etag):
            range_header = None
        if self.headers.get("If-None-Match") == etag and not range_header:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.end_headers()
            return
        try:
            start, end = byte_range(size, range_header)
        except ValueError:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        def headers():
            self.send_response(206 if range_header else 200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(end-start+1))
            self.send_header("Cache-Control", "public, max-age=3600")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("ETag", etag)
            if range_header:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.end_headers()

        if head:
            headers()
            return
        # Fetch before sending HTTP headers so COS failures become a clear 502.
        with storage.open_model(item["id"], f"bytes={start}-{end}" if range_header else None) as stream:
            headers()
            try:
                remaining = end-start+1
                while remaining:
                    chunk = stream.read(min(256*1024, remaining))
                    if not chunk:
                        self.close_connection = True
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
            except Exception:
                # Headers have been sent: close an incomplete response, never append JSON.
                self.close_connection = True


def check_cos_assets_startup_notice(root=ROOT):
    """Return a friendly one-line notice if externalized COS assets are missing, else None."""
    manifest_path = Path(root) / "tools" / "assets" / "cos-assets.manifest.json"
    if not manifest_path.is_file():
        return None
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        files = manifest.get("files") or []
    except (OSError, ValueError):
        return None
    wanted = [e for e in files if isinstance(e, dict) and e.get("profile") in ("flagship", "web")]
    if not wanted:
        return None
    missing = 0
    root_path = Path(root)
    for entry in wanted:
        rel = entry.get("path")
        expected = entry.get("bytes")
        if not isinstance(rel, str) or not isinstance(expected, int):
            continue
        target = root_path / rel
        if not target.is_file() or target.stat().st_size != expected:
            missing += 1
    if missing:
        return (
            f"[cos-assets] Notice: {missing}/{len(wanted)} external assets missing locally. "
            "Run: python tools/assets/sync-cos-assets.py pull --profile full"
        )
    return None


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--https-port", type=int)
    parser.add_argument("--cert", type=Path)
    parser.add_argument("--key", type=Path)
    parser.add_argument("--keep-awake", action="store_true", help="Keep this Windows server process awake without keeping the display on")
    parser.add_argument("--enable-uploads", action="store_true", help="Explicitly re-enable paused FTC uploads")
    parser.add_argument("--local-storage", action="store_true", help="Use the local content library without loading COS/dotenv configuration")
    parser.add_argument("--allow-lan-edit", action="store_true", help="Print a LAN link containing the editor token")
    parser.add_argument("--editor-session-only", action="store_true",
                        help="Let the launcher display the local editor link without recording it in server.log")
    args = parser.parse_args()
    try:
        upload_storage = LocalUploadStorage(UPLOAD_ROOT) if args.local_storage else storage_from_environment(ROOT)
    except ValueError as error:
        parser.error(str(error))
    if args.keep_awake:
        import ctypes
        import os
        if os.name == "nt":
            ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.director_hub = DirectorHub()
    discovery_beacon = start_discovery_beacon(server.server_port, args.host)
    token = secrets.token_hex(16)
    server.shows = show_store.ShowStore(ROOT, edit_token=token)
    server.upload_storage = upload_storage
    server.uploads_enabled = args.enable_uploads
    server.https_port = args.https_port
    secure_server = None
    if args.https_port:
        if not args.cert or not args.key:
            parser.error("--cert and --key are required with --https-port")
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(args.cert, args.key)
        secure_server = ThreadingHTTPServer((args.host, args.https_port), Handler)
        secure_server.shows = server.shows
        secure_server.director_hub = server.director_hub
        secure_server.upload_storage = upload_storage
        secure_server.uploads_enabled = args.enable_uploads
        secure_server.is_tls = True
        secure_server.https_port = args.https_port
        secure_server.socket = context.wrap_socket(secure_server.socket, server_side=True)
        threading.Thread(target=secure_server.serve_forever, daemon=True).start()
    server.shows.media.listing()
    editor = f"/ar/xr/editor/#token={token}"
    url = f"http://127.0.0.1:{server.server_port}{editor}"
    session = dict(url=url, port=server.server_port, pid=os.getpid())
    show_store.atomic_write(ROOT / "test-results/editor-session.json", show_store.encode(session))
    print(f"4DGS LAN server: http://127.0.0.1:{server.server_port}/", flush=True)
    if not args.editor_session_only:
        print(f"Local Show Editor: {url}", flush=True)
    print(f"Upload storage: {upload_storage.kind}", flush=True)
    cos_notice = check_cos_assets_startup_notice(ROOT)
    if cos_notice:
        print(cos_notice, flush=True)
    for address in sorted(set(socket.gethostbyname_ex(socket.gethostname())[2])):
        if args.host in ("0.0.0.0", "", address) and not address.startswith(("127.", "169.254.")):
            print(f"LAN: http://{address}:{server.server_port}/", flush=True)
            print(f"Certificate setup: http://{address}:{server.server_port}/ar/setup/", flush=True)
            if args.allow_lan_edit and not args.editor_session_only:
                base = f"https://{address}:{args.https_port}" if secure_server else f"http://{address}:{server.server_port}"
                print(f"LAN Show Editor (private): {base}{editor}", flush=True)
            if secure_server:
                print(f"Home HTTPS: https://{address}:{args.https_port}/ar/home/", flush=True)
                print(f"AR HTTPS: https://{address}:{args.https_port}/ar/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if discovery_beacon:
            discovery_beacon.close()
        server.server_close()
        if secure_server:
            secure_server.shutdown()
            secure_server.server_close()
        if args.keep_awake and os.name == "nt":
            ctypes.windll.kernel32.SetThreadExecutionState(0x80000000)
