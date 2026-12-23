"""Range and validator handling shared by the LAN services and the standalone player."""
import hashlib
import os
import re


def fingerprint(stat):
    return f"{stat.st_ino:x}-{stat.st_mtime_ns:x}-{stat.st_size:x}"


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


def send_file(handler, source, mime, head=False, *, cache="no-cache", headers=None, ranges=True, digest=None,
              hash_content=False):
    # Stat the open descriptor so a replacement cannot mix the old ETag with new bytes.
    with source.open("rb") as stream:
        stat = os.fstat(stream.fileno())
        size = stat.st_size
        if hash_content:
            checksum = hashlib.sha256()
            for chunk in iter(lambda: stream.read(128 * 1024), b""):
                checksum.update(chunk)
            digest = checksum.hexdigest()
        etag = f'"{digest}"' if digest else f'"{fingerprint(stat)}"'
        modified = handler.date_time_string(stat.st_mtime)
        interval = handler.headers.get("Range") if ranges else None
        if handler.headers.get("If-Range") not in (None, etag, modified):
            interval = None
        if handler.headers.get("If-None-Match") == etag and not interval:
            handler.send_response(304)
            handler.send_header("ETag", etag)
            for key, value in (headers or {}).items():
                handler.send_header(key, value)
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
