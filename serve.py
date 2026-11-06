"""Small read-only LAN host for the standalone player (Python standard library)."""
import argparse
import hashlib
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import socket
import ssl
import threading
import uuid
from datetime import datetime, timezone
from functools import lru_cache
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent
FILES = {
    "/": ("4D-Editing-Results.html", "text/html; charset=utf-8"),
    "/4D-Editing-Results.html": ("4D-Editing-Results.html", "text/html; charset=utf-8"),
    # Compatibility for the original standalone player and old LAN bookmarks.
    "/ID01.ftc": ("ar/content/id01/model.ftc", "application/octet-stream"),
}
AR_ROOT = (ROOT / "ar").resolve()
AR_PREFIXES = ("/ar/", "/4dgs/")
STATIC_TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".json": "application/json", ".wasm": "application/wasm",
    ".svg": "image/svg+xml", ".bin": "application/octet-stream", ".data": "application/octet-stream",
    ".ftc": "application/octet-stream", ".glb": "model/gltf-binary", ".tflite": "application/octet-stream",
    ".cer": "application/x-x509-ca-cert", ".crt": "application/x-x509-ca-cert",
    ".mobileconfig": "application/x-apple-aspen-config", ".txt": "text/plain; charset=utf-8"}


@lru_cache(maxsize=128)
def file_sha256(path, mtime_ns, size):
    digest = hashlib.sha256()
    with open(path, "rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_HEAD(self):
        self.send_file(head=True)

    def do_GET(self):
        self.send_file()

    def do_POST(self):
        if urlsplit(self.path).path not in ("/report", "/ar/report", "/4dgs/report"):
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

    def send_file(self, head=False):
        request_url = urlsplit(self.path)
        path = unquote(request_url.path)
        if path == "/health":
            body = json.dumps({"service": "luca4d-lan", "status": "ok",
                "httpsPort": getattr(self.server, "https_port", None),
                "tls": getattr(self.server, "is_tls", False)}).encode()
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
        if path in ("/ar", "/4dgs"):
            self.send_response(308)
            self.send_header("Location", path + "/" + ("?" + request_url.query if request_url.query else ""))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        ar_prefix = next((prefix for prefix in AR_PREFIXES if path.startswith(prefix)), None)
        if ar_prefix:
            relative = path[len(ar_prefix):]
            if not relative or relative.endswith("/"):
                relative += "index.html"
            source = (AR_ROOT / relative).resolve()
            mime = STATIC_TYPES.get(source.suffix.lower())
            if source.name in ("LICENSE", "PACKAGE-LICENSE", "NOTICE"):
                mime = "text/plain; charset=utf-8"
            if not source.is_relative_to(AR_ROOT) or not source.is_file() or not mime or any(p.startswith(".") for p in Path(relative).parts):
                self.send_error(404)
                return
            name = source.name
        elif path in FILES:
            name, mime = FILES[path]
            source = ROOT / name
        else:
            self.send_error(404)
            return
        stat = source.stat()
        size = stat.st_size
        is_asset = name.endswith(".ftc")
        etag = '"' + file_sha256(str(source), stat.st_mtime_ns, size) + '"' if is_asset else None
        range_header = self.headers.get("Range") if is_asset else None
        if self.headers.get("If-Range") not in (None, etag):
            range_header = None
        if etag and self.headers.get("If-None-Match") == etag and not range_header:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.end_headers()
            return
        start, end = 0, size - 1
        if range_header:
            match = re.fullmatch(r"bytes=(\d*)-(\d*)", range_header)
            try:
                if not match or not any(match.groups()):
                    raise ValueError
                first, last = match.groups()
                if first:
                    start = int(first)
                    end = min(int(last), end) if last else end
                else:
                    if int(last) <= 0:
                        raise ValueError
                    start = max(0, size - int(last))
                if start > end or start >= size:
                    raise ValueError
            except ValueError:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
        self.send_response(206 if range_header else 200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Cache-Control", "public, max-age=3600" if is_asset else "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        if path.endswith("/setup/root-ca.crt"):
            self.send_header("Content-Disposition", 'attachment; filename="4DGS-LAN-Root.crt"')
        if ar_prefix:
            self.send_header("Permissions-Policy", "camera=(self), microphone=(), accelerometer=(self), gyroscope=(self), magnetometer=(self)")
        if is_asset:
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--https-port", type=int)
    parser.add_argument("--cert", type=Path)
    parser.add_argument("--key", type=Path)
    parser.add_argument("--keep-awake", action="store_true", help="Keep this Windows server process awake without keeping the display on")
    args = parser.parse_args()
    if args.keep_awake:
        import ctypes
        import os
        if os.name == "nt":
            ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.https_port = args.https_port
    secure_server = None
    if args.https_port:
        if not args.cert or not args.key:
            parser.error("--cert and --key are required with --https-port")
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(args.cert, args.key)
        secure_server = ThreadingHTTPServer((args.host, args.https_port), Handler)
        secure_server.is_tls = True
        secure_server.https_port = args.https_port
        secure_server.socket = context.wrap_socket(secure_server.socket, server_side=True)
        threading.Thread(target=secure_server.serve_forever, daemon=True).start()
    print(f"4DGS LAN server: http://127.0.0.1:{args.port}/", flush=True)
    for address in sorted(set(socket.gethostbyname_ex(socket.gethostname())[2])):
        if not address.startswith(("127.", "169.254.")):
            print(f"LAN: http://{address}:{args.port}/", flush=True)
            print(f"Certificate setup: http://{address}:{args.port}/ar/setup/", flush=True)
            if secure_server:
                print(f"AR HTTPS: https://{address}:{args.https_port}/ar/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        if secure_server:
            secure_server.shutdown()
            secure_server.server_close()
        if args.keep_awake and os.name == "nt":
            ctypes.windll.kernel32.SetThreadExecutionState(0x80000000)
