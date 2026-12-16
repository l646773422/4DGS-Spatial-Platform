"""Manifest-backed, range-addressable audio, artwork and Gaussian sequences."""
import hashlib
import json
import math
import os
from pathlib import Path
import re
import secrets
import shutil
import tempfile
import threading

from show_blueprint import valid_id
from show_http import fingerprint
from show_image import check_image, validate_png

MAX_PCM = 180 * 48000 * 4
CODECS = {1: "ply", 2: "sog-quantized", 3: "i3dv-anchor", 4: "chunk-4dv", 5: "i3dv-anchor"}
FILES = {"audio": ("track.json", "track.pcm"), "images": ("image.json", "image.png"),
         "sequences": ("manifest.json", "actor.gsseq")}


def encode(data):
    return json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def atomic_write(path, data):
    if path.resolve() != path:
        raise ValueError("Invalid storage path")
    path.parent.mkdir(parents=True, exist_ok=True)
    name = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
            name = tmp.name
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(name, path)
    finally:
        if name:
            Path(name).unlink(missing_ok=True)


def bounded_json(path, limit):
    if path.resolve() != path:
        raise ValueError("Invalid storage path")
    with path.open("rb") as source:
        data = source.read(limit + 1)
    if len(data) > limit:
        raise ValueError("File too large")
    return json.loads(data)


def number(value, low, high):
    return type(value) in (float, int) and math.isfinite(value) and low <= value <= high


def check_audio(meta, size):
    duration = size / 192000
    if (not isinstance(meta, dict) or not 8 <= size <= MAX_PCM or size % 4
            or meta.get("bytes") != size or meta.get("sampleRate") != 48000 or meta.get("channels") != 2
            or not number(meta.get("durationSec"), duration - 1/48000, duration + 1/48000)
            or not number(meta.get("bpm"), 40, 220) or not number(meta.get("firstDownbeatSec"), 0, duration)
            or not isinstance(meta.get("originalName"), str) or not 1 <= len(meta["originalName"]) <= 255
            or not re.fullmatch("[0-9a-f]{64}", str(meta.get("sha256")))):
        raise ValueError("Invalid 48 kHz stereo PCM metadata")
    return {key: meta[key] for key in ("bytes", "sha256", "durationSec", "sampleRate", "channels",
                                       "bpm", "firstDownbeatSec", "originalName")}


def scan_sequence(path):
    with path.open("rb") as stream:
        stat = os.fstat(stream.fileno())
        if stream.read(4) != b"GSEQ":
            raise ValueError("Missing GSEQ header")
        length = int.from_bytes(stream.read(4), "little")
        if not 4 <= length <= min(16 * 1024 * 1024, stat.st_size - 8):
            raise ValueError("Invalid GSEQ index length")
        header = json.loads(stream.read(length))
        if not isinstance(header, dict) or type(header.get("version")) is not int:
            raise ValueError("Invalid GSEQ index")
        version = header["version"]
        if version not in CODECS or header.get("codec") != CODECS[version] or not header.get("frames"):
            raise ValueError("Unsupported GSEQ codec")
        stream.seek(0)
        digest = hashlib.sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    if fingerprint(path.stat()) != fingerprint(stat):
        raise ValueError("Sequence changed during indexing")
    return dict(bytes=stat.st_size, sha256=digest.hexdigest(), version=version, codec=CODECS[version],
                fingerprint=fingerprint(stat))


class LocalMedia:
    def __init__(self, root, writable):
        self.root = root
        self.writable = writable
        self._lock = threading.Lock()
        self._scanning = False
        self._cache = {}

    def _dirs(self, kind):
        parent = self.root / kind
        if parent.is_dir() and parent.resolve() == parent:
            for entry in sorted(parent.iterdir()):
                if valid_id(entry.name) and entry.is_dir() and entry.resolve() == entry:
                    yield entry

    def _index(self, paths):
        try:
            for path in paths:
                try:
                    meta = scan_sequence(path)
                    if self.writable:
                        atomic_write(path.with_name("manifest.json"), encode(meta))
                    with self._lock:
                        self._cache[path] = meta
                except (OSError, ValueError, OverflowError, RecursionError):
                    continue
        finally:
            with self._lock:
                self._scanning = False

    def listing(self):
        result = {kind: [] for kind in FILES}
        missing = []
        for kind, (info, name) in FILES.items():
            for directory in self._dirs(kind):
                path = directory / name
                if path.resolve() != path or not path.is_file():
                    continue
                try:
                    stat = path.stat()
                    with self._lock:
                        meta = self._cache.get(path)
                    if not meta or meta.get("fingerprint") != fingerprint(stat):
                        meta = bounded_json(directory / info, 8192)
                    if kind == "audio":
                        meta = check_audio(meta, stat.st_size)
                    elif kind == "images":
                        if not isinstance(meta, dict) or meta.get("fingerprint") != fingerprint(stat):
                            raise ValueError("Image has changed")
                        meta = check_image(meta, stat.st_size)
                    elif (not isinstance(meta, dict) or meta.get("bytes") != stat.st_size
                          or meta.get("fingerprint", fingerprint(stat)) != fingerprint(stat)
                          or type(meta.get("version")) is not int or meta["version"] not in CODECS
                          or meta.get("codec") != CODECS[meta["version"]]
                          or not re.fullmatch("[0-9a-f]{64}", str(meta.get("sha256")))):
                        raise ValueError("Sequence needs indexing")
                    else:
                        meta = {key: meta[key] for key in ("bytes", "sha256", "version", "codec")}
                    result[kind].append(dict(meta, id=directory.name))
                except (OSError, ValueError, OverflowError, RecursionError):
                    if kind == "sequences":
                        missing.append(path)
        if missing:
            with self._lock:
                if not self._scanning:
                    self._scanning = True
                    threading.Thread(target=self._index, args=(missing,), daemon=True).start()
        return result

    def source(self, relative):
        kind, identifier, name = relative.split("/")
        if kind not in FILES or not valid_id(identifier) or name not in FILES[kind]:
            raise ValueError("Invalid media path")
        path = self.root / kind / identifier / name
        if path.resolve() != path:
            raise ValueError("Invalid media path")
        return path

    def upload(self, meta, size, stream, *, kind="audio"):
        if kind == "images":
            meta = check_image(meta, size)
        elif kind == "audio":
            meta = check_audio(meta, size)
        else:
            raise ValueError("Unknown upload type")
        info, name = FILES[kind]
        identifier = Path(name).stem + "-" + secrets.token_hex(10)
        parent = self.root / kind
        if not self.writable or parent.resolve() != parent:
            raise ValueError("Invalid storage path")
        parent.mkdir(parents=True, exist_ok=True)
        directory = Path(tempfile.mkdtemp(dir=parent, prefix=".upload-"))
        moved = False
        try:
            digest = hashlib.sha256()
            path = directory / name
            with path.open("wb") as output:
                remaining = size
                while remaining:
                    data = stream.read(min(remaining, 256 * 1024))
                    if not data:
                        raise ValueError("Truncated media")
                    output.write(data)
                    digest.update(data)
                    remaining -= len(data)
            if digest.hexdigest() != meta["sha256"]:
                raise ValueError("Media checksum mismatch")
            stored = meta
            if kind == "images":
                validate_png(path.read_bytes(), meta)
                stored = dict(meta, fingerprint=fingerprint(path.stat()))
            (directory / info).write_bytes(encode(stored))
            os.replace(directory, parent / identifier)
            moved = True
        finally:
            if not moved and directory.exists():
                shutil.rmtree(directory, ignore_errors=True)
        return dict(meta, id=identifier)
