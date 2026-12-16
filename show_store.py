"""Shared catalog and HTTP delivery for the editor and Wi-Fi theatre."""
from datetime import datetime, timezone
import hashlib
import json
import os
import re
import secrets
import socket
import threading
from urllib.parse import unquote

from show_blueprint import DEFAULTS, LIMITS, MAX_SHOW, STAGES, derive, valid_id, validate
from show_media import LocalMedia, MAX_PCM, atomic_write, bounded_json, encode, fingerprint


CATALOGS = {
    "content/catalog.json": "motions",
    "content/objects/catalog.json": "objects",
    "content/environments/catalog.json": "environments",
}


class CloseWriteRequests:
    def finish(self):
        # Windows can discard the error response when a peer is still sending its body.
        if getattr(self, "command", None) in ("PUT", "POST", "DELETE") and self.close_connection:
            try:
                self.wfile.flush()
                self.connection.shutdown(socket.SHUT_WR)
                self.connection.settimeout(.08)
                self.rfile.read(512 * 1024)
            except OSError:
                pass
        super().finish()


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
    if kind == "objects":
        for item in catalog["items"]:
            if item["id"] in DEFAULTS["objectSplats"]:
                item["splats"] = DEFAULTS["objectSplats"][item["id"]]
                continue
            ply = base / item["resources"]["ply"]["path"]
            if present(ply):
                with ply.open("rb") as source:
                    count = re.search(rb"element vertex (\d+)", source.read(4096))
                if count:
                    item["splats"] = int(count[1])
    return catalog


def send_json(handler, status, data, head=False, etag=None):
    body = encode(data)
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("X-Content-Type-Options", "nosniff")
    handler.send_header("Content-Length", str(len(body)))
    if getattr(handler.server, "shows", None):
        handler.send_header("X-Show-Store", "1")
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
        etag = f'"{digest}"' if digest else f'"{fingerprint(stat)}"'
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


def _etag(value):
    return '"' + hashlib.sha256(encode(value)).hexdigest() + '"'


def _identifier(value):
    if not valid_id(value):
        raise ValueError("Invalid or reserved identifier")
    return value


def _read_body(handler, limit):
    lengths = handler.headers.get_all("Content-Length", [])
    if "Transfer-Encoding" in handler.headers or len(lengths) != 1 or not lengths[0].isdigit():
        raise ValueError("Expected a single Content-Length")
    size = int(lengths[0])
    if size > limit:
        raise RequestError(413, "Payload too large")
    if not size:
        raise ValueError("Empty body")
    return size


class RequestError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


class ShowStore:
    def __init__(self, root, *, ar_root=None, edit_token=None):
        root = root.resolve()
        self.items = root / "local-shows/items"
        self.index = root / "local-shows/_index.json"
        self.ar = ar_root or root / "ar"
        self.media = LocalMedia(root / "local-media", writable=bool(edit_token))
        self._token = edit_token
        self._lock = threading.RLock()

    def authorized(self, handler):
        keys = handler.headers.get_all("Authorization", [])
        return bool(self._token and len(keys) == 1 and keys[0].isascii()
                    and secrets.compare_digest(keys[0], "Bearer " + self._token))

    def _load(self, identifier):
        path = self.items / (_identifier(identifier) + ".json")
        if path.is_file():
            data = bounded_json(path, MAX_SHOW)
            validate(data)
            if data["id"] != identifier:
                raise ValueError("/id: filename mismatch")
            return data, True
        if identifier in STAGES:
            return derive(self.ar, identifier), False
        raise FileNotFoundError(identifier)

    def _default(self):
        try:
            data = bounded_json(self.index, 1024)
            return _identifier(data.get("defaultShowId") if isinstance(data, dict) else None)
        except (OSError, ValueError, RecursionError):
            return next(iter(STAGES))

    def _set_default(self, identifier):
        data = dict(defaultShowId=identifier, updatedAt=datetime.now(timezone.utc).isoformat())
        atomic_write(self.index, encode(data))
        return data

    def _summaries(self, can_write):
        ids = list(STAGES)
        if self.items.resolve() == self.items:
            ids += sorted(p.stem for p in self.items.glob("*.json") if valid_id(p.stem) and p.stem not in STAGES)
        rows = []
        for identifier in ids:
            try:
                show, saved = self._load(identifier)
                rows.append(dict(id=identifier, title=show["title"], subtitle=show.get("subtitle", ""),
                                 description=show.get("description", ""), stageId=show["stage"]["id"],
                                 revision=show["revision"], etag=_etag(show), builtin=identifier in STAGES,
                                 overridden=saved and identifier in STAGES))
            except (OSError, ValueError, OverflowError, RecursionError):
                continue
        default = self._default()
        if rows and all(row["id"] != default for row in rows):
            default = rows[0]["id"]
        return dict(items=rows, defaultShowId=default, writeEnabled=can_write)

    def _check_resources(self, show, pico):
        actor = show["cast"][0]["source"]
        audio = show["audio"]["source"]
        if actor["kind"] == "catalog":
            actors = read_catalog(self.ar, "content/catalog.json")["items"]
            if not any(a["id"] == actor["assetId"] and a.get("type") == "4dgs" for a in actors):
                raise ValueError("/cast/0/source/assetId: unknown actor")
        if actor["kind"] == "local-media" or audio["kind"] == "local-media":
            media = self.media.listing()
            for kind, source in (("audio", audio), ("sequences", actor)):
                if source["kind"] == "local-media" and not any(m["id"] == source["mediaId"] for m in media[kind]):
                    raise ValueError(f"Missing media in {kind}")
        counts = [DEFAULTS["objectSplats"]["display-table"]] * len(show["tables"])
        if show["props"]:
            objects = read_catalog(self.ar, "content/objects/catalog.json")["items"]
            splats = {entry["id"]: entry.get("splats") for entry in objects}
            for i, prop in enumerate(show["props"]):
                count = splats.get(prop["assetId"])
                if not count:
                    raise ValueError(f"/props/{i}/assetId: unknown prop")
                counts.append(count)
        if sum(counts) > LIMITS["desktop"]:
            raise ValueError("/props: desktop budget exceeded")
        if pico and (sum(counts) > LIMITS["props"] or max(counts, default=0) > LIMITS["maxProp"]):
            raise ValueError("/props: PICO budget exceeded")

    def read(self, handler, path, head):
        media = re.fullmatch(r"/(?:ar|4dgs)/content/local-media/(.*)", path)
        if not media and not path.startswith(("/api/shows", "/api/show-default", "/api/local-media")):
            return False
        try:
            if media:
                source = self.media.source(media[1])
                mime = "application/json" if source.suffix == ".json" else "application/octet-stream"
                send_file(handler, source, mime, head)
                return True
            if path == "/api/local-media":
                data = self.media.listing()
            else:
                with self._lock:
                    if path == "/api/shows":
                        data = self._summaries(self.authorized(handler))
                    elif path == "/api/show-default":
                        data = {"defaultShowId": self._summaries(False)["defaultShowId"]}
                    elif path.startswith("/api/shows/"):
                        data, _ = self._load(path[len("/api/shows/"):])
                    else:
                        raise FileNotFoundError()
            send_json(handler, 200, data, head, _etag(data))
        except FileNotFoundError:
            send_json(handler, 404, {"error": "Show or media not found"}, head)
        except (ValueError, OverflowError, RecursionError):
            send_json(handler, 400, {"error": "Invalid path or local file"}, head)
        except OSError:
            send_json(handler, 500, {"error": "Cannot read local store"}, head)
        return True

    def _change(self, handler, path, body):
        selecting = path == "/api/show-default"
        if selecting:
            identifier = _identifier(body.get("defaultShowId", body.get("id")))
        elif path.startswith("/api/shows/"):
            identifier = _identifier(path[len("/api/shows/"):])
        else:
            raise RequestError(404, "Unknown route")
        try:
            prior, saved = self._load(identifier)
        except FileNotFoundError:
            prior, saved = None, False
        match = handler.headers.get("If-Match")
        if selecting:
            if not prior:
                raise RequestError(404, "Unknown show")
            if match and match != _etag(prior):
                raise RequestError(412, "Show changed")
            self._check_resources(prior, True)
            return 200, self._set_default(identifier)
        if prior:
            if match != _etag(prior):
                raise RequestError(412, "Show changed, reload before saving")
        elif handler.headers.get("If-None-Match") != "*":
            raise RequestError(412, "New shows require If-None-Match: *")
        file = self.items / (identifier + ".json")
        if handler.command == "DELETE":
            if not saved:
                raise RequestError(404, "No saved show")
            file.unlink()
            if identifier not in STAGES and self._default() == identifier:
                self._set_default(next(iter(STAGES)))
            return 200, {"id": identifier, "restored": identifier in STAGES}
        if body.get("id") != identifier:
            raise ValueError("/id: filename mismatch")
        validate(body)
        revision = prior["revision"] if prior else 0
        if body["revision"] != revision:
            raise RequestError(412, "Revision changed")
        self._check_resources(body, identifier == self._default())
        body["revision"] = int(revision) + 1
        if body["revision"] > 9007199254740990:
            raise ValueError("Revision limit reached")
        data = encode(body)
        if len(data) > MAX_SHOW:
            raise RequestError(413, "Show exceeds 256 KiB")
        atomic_write(file, data)
        return (200 if prior else 201), body

    def write(self, handler, path):
        try:
            if not self.authorized(handler):
                raise RequestError(403, "Editor token required")
            if not handler._check_same_origin():
                return
            if handler.command == "POST":
                if path != "/api/local-media/audio":
                    raise RequestError(404, "Unknown route")
                size = _read_body(handler, MAX_PCM)
                meta = json.loads(unquote(handler.headers.get("X-Track-Meta", "")))
                data = self.media.upload(meta, size, handler.rfile)
                status = 201
            else:
                if handler.command == "DELETE":
                    if path == "/api/show-default" or "Transfer-Encoding" in handler.headers or any(
                            v != "0" for v in handler.headers.get_all("Content-Length", [])):
                        raise ValueError("Invalid DELETE")
                    body = {}
                else:
                    size = _read_body(handler, MAX_SHOW)
                    payload = handler.rfile.read(size)
                    body = json.loads(payload)
                    if len(payload) != size or not isinstance(body, dict):
                        raise ValueError("Invalid blueprint")
                with self._lock:
                    status, data = self._change(handler, path, body)
            send_json(handler, status, data, etag=_etag(data))
            return
        except RequestError as error:
            status, message = error.status, str(error)
        except (ValueError, RecursionError, OverflowError) as error:
            status, message = 400, str(error)[:256]
        except OSError:
            status, message = 500, "Cannot write local store"
        handler.close_connection = True
        send_json(handler, status, {"error": message})
