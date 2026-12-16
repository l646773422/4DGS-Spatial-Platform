"""Shared catalog and HTTP delivery for the editor and Wi-Fi theatre."""
import json
import os
import re


CATALOGS = {
    "content/catalog.json": "motions",
    "content/objects/catalog.json": "objects",
    "content/environments/catalog.json": "environments",
}


def host_allowed(handler):
    port = handler.server.server_port
    hosts = handler.headers.get_all("Host", [])
    if len(hosts) != 1:
        return False
    local = {"127.0.0.1", "localhost", handler.connection.getsockname()[0]}
    host = hosts[0].lower()
    return host in {f"{name}:{port}" for name in local} or (
        port == (443 if getattr(handler.server, "is_tls", False) else 80) and host in local)


def read_catalog(ar_root, relative, uploads=()):
    catalog = json.loads((ar_root / relative).read_bytes())
    kind = CATALOGS[relative]
    try:
        optional = json.loads((ar_root / "content/optional-assets.manifest.json").read_bytes())
    except (OSError, ValueError):
        optional = {}
    base = (ar_root / relative).parent

    def present(path):
        resolved = path.resolve()
        return resolved.is_relative_to(ar_root) and resolved.is_file()

    def complete(item):
        resources = item.get("resources", {})
        if kind == "motions":
            config = (base / item.get("config", "")).resolve()
            if item.get("type") != "4dgs" or not present(config):
                return False
            try:
                asset = json.loads(config.read_bytes())["asset"]
            except (OSError, ValueError, KeyError, TypeError):
                return False
            return isinstance(asset, str) and present(config.parent / asset)
        if kind == "environments":
            faces = resources.get("faces", {})
            return len(faces) == 6 and all(present(base / f.get("path", "")) for f in faces.values())
        return all(present(base / resources.get(k, {}).get("path", ""))
                   for k in ("ply", "obj", "physics", "collider"))

    existing = {item["id"] for item in catalog["items"]}
    for item in optional.get(kind, []):
        if item.get("id") and item["id"] not in existing and complete(item):
            catalog["items"].append(item)
            existing.add(item["id"])
    if kind == "motions":
        catalog["items"].extend(uploads)
    return catalog


def send_json(handler, status, data, head=False, etag=None):
    body = json.dumps(data, ensure_ascii=False, allow_nan=False).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("X-Content-Type-Options", "nosniff")
    handler.send_header("Content-Length", str(len(body)))
    if etag:
        handler.send_header("ETag", etag)
    handler.end_headers()
    if not head:
        handler.wfile.write(body)


def byte_range(size, header):
    if not header:
        return 0, size - 1
    match = re.fullmatch(r"bytes=(\d*)-(\d*)", header.strip())
    if not match or not any(match.groups()):
        raise ValueError("Invalid byte range")
    first, last = match.groups()
    start, end = 0, size - 1
    if first:
        start = int(first)
        end = min(int(last), end) if last else end
    else:
        if int(last) <= 0:
            raise ValueError("Invalid byte range")
        start = max(0, size - int(last))
    if start > end or start >= size:
        raise ValueError("Invalid byte range")
    return start, end


def send_file(handler, source, mime, head=False, *, cache="no-cache", headers=None, ranges=True, digest=None):
    # Stat the open descriptor so a replacement cannot mix the old ETag with new bytes.
    with source.open("rb") as stream:
        stat = os.fstat(stream.fileno())
        size = stat.st_size
        etag = f'"{digest}"' if digest else f'"{stat.st_ino:x}-{stat.st_mtime_ns:x}-{size:x}"'
        modified = handler.date_time_string(stat.st_mtime)
        interval = handler.headers.get("Range") if ranges else None
        if handler.headers.get("If-Range") not in (None, etag, modified):
            interval = None
        if handler.headers.get("If-None-Match") == etag and not interval:
            handler.send_response(304)
            handler.send_header("ETag", etag)
            handler.end_headers()
            return
        try:
            start, end = byte_range(size, interval)
        except ValueError:
            handler.send_response(416)
            handler.send_header("Content-Range", f"bytes */{size}")
            handler.send_header("Content-Length", "0")
            handler.send_header("ETag", etag)
            handler.end_headers()
            return
        handler.send_response(206 if interval else 200)
        handler.send_header("Content-Type", mime)
        handler.send_header("X-Content-Type-Options", "nosniff")
        handler.send_header("Cache-Control", cache)
        handler.send_header("ETag", etag)
        handler.send_header("Last-Modified", modified)
        handler.send_header("Content-Length", str(end - start + 1))
        if ranges:
            handler.send_header("Accept-Ranges", "bytes")
        if interval:
            handler.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        for key, value in (headers or {}).items():
            handler.send_header(key, value)
        handler.end_headers()
        if head:
            return
        try:
            stream.seek(start)
            remaining = end - start + 1
            while remaining:
                block = stream.read(min(remaining, 256 * 1024))
                if not block:
                    handler.close_connection = True
                    break
                handler.wfile.write(block)
                remaining -= len(block)
        except ConnectionError:
            handler.close_connection = True
