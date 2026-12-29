"""Build a read-only, content-addressed snapshot without copying assets into ar/."""
from dataclasses import dataclass
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import runpy
import struct
import subprocess
import sys
import tempfile
import wave

from runtime import add_runtime

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parents[1]
AR = ROOT / "ar"
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))
from show_blueprint import MAX_SHOW, STAGES, validate, valid_id
from show_image import image_slots, check_image, validate_png
from show_media import FILES, check_audio, encode, scan_sequence
from show_store import ShowStore, read_catalog
from stages.actor_contract import sequence_info, sha256, validate_calibration, verify_ftc

TARGET = {"name": "pico-space-pro", "device": "B3110", "os": "6.3.1", "abi": "arm64-v8a",
          "maxTextureSize": 4096, "halfFloat": False, "qualification": "pending-device"}
MIMES = {
    ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript",
    ".json": "application/json", ".webmanifest": "application/manifest+json", ".wasm": "application/wasm", ".woff2": "font/woff2",
    ".svg": "image/svg+xml", ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
    ".glb": "model/gltf-binary", ".4dv": "application/octet-stream", ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".wav": "audio/wav",
    ".txt": "text/plain", ".md": "text/plain", ".obj": "text/plain",
}
PUBLIC = runpy.run_path(str(ROOT / "tools/build/package-ar.py"))


def unique(pairs):
    mapping = dict(pairs)
    if len(mapping) != len(pairs):
        raise ValueError("Duplicate JSON key")
    return mapping


def safe_file(root, relative):
    if not re.fullmatch(r"[a-zA-Z0-9_./~-]+", relative) or ".." in relative.split("/") or relative.startswith("/"):
        raise ValueError(f"Invalid local reference {relative!r}")
    file = root / relative
    if file.resolve() != file or not file.is_file() or not file.is_relative_to(root):
        raise ValueError(f"Missing resource, symlink or path escape: {relative}")
    return file


def as_json(file, limit):
    if file.stat().st_size > limit:
        raise ValueError(f"{file.name} exceeds {limit} bytes")
    return json.loads(file.read_bytes(), object_pairs_hook=unique)


def no_links(value, pointer=""):
    if isinstance(value, dict):
        for key, item in value.items():
            no_links(item, f"{pointer}/{key}")
    elif isinstance(value, list):
        for i, item in enumerate(value):
            no_links(item, f"{pointer}/{i}")
    elif isinstance(value, str) and re.search(r"(?:\b(?:https?|wss?|file|content|javascript):|^\s*//)", value, re.I):
        raise ValueError(f"{pointer}: external URL")


def glb(file):
    with file.open("rb") as stream:
        magic, version, length, extent, chunk = struct.unpack("<4sIII4s", stream.read(20))
        if (magic != b"glTF" or version != 2 or length != file.stat().st_size
                or chunk != b"JSON" or extent > length - 20):
            raise ValueError(f"Invalid GLB: {file.name}")
        doc = json.loads(stream.read(extent))
    for part in doc.get("buffers", []) + doc.get("images", []):
        if "uri" in part and not part["uri"].startswith("data:"):
            raise ValueError(f"External GLB resource: {file.name}")


@dataclass(frozen=True)
class Asset:
    path: str
    source: bytes | Path
    size: int
    sha: str

    def open(self):
        return io.BytesIO(self.source) if isinstance(self.source, bytes) else self.source.open("rb")

    @property
    def mime(self):
        if self.path.startswith("/api/"):
            return "application/json"
        return MIMES.get(PurePosixPath(self.path).suffix, "application/octet-stream")


class Snapshot:
    def __init__(self):
        self.assets = {}
        self.names = set()
        self.provenance = []
        self.reports = {}
        self.shows = []
        self.media = {kind: [] for kind in FILES}
        self.paths = {}

    def put(self, asset):
        if (not re.fullmatch(r"/(?:ar|api)/[a-zA-Z0-9_./~-]+", asset.path)
                or "/." in asset.path or "//" in asset.path or asset.size <= 0 or asset.size >= 2**53):
            raise ValueError(f"Invalid route or size: {asset.path}")
        if asset.path.casefold() in self.names:
            if self.assets.get(asset.path) != asset:
                raise ValueError(f"Conflicting route: {asset.path}")
            return
        self.assets[asset.path] = asset
        self.names.add(asset.path.casefold())

    def generated(self, route, value):
        data = value if isinstance(value, bytes) else encode(value)
        if route.startswith("/api/") and len(data) > MAX_SHOW:
            raise ValueError(f"{route} exceeds {MAX_SHOW} bytes")
        asset = Asset(route, data, len(data), hashlib.sha256(data).hexdigest())
        self.put(asset)
        return asset

    def static(self, name, meta=None):
        file = safe_file(AR, name)
        path = "/ar/" + file.relative_to(AR).as_posix()
        if path not in self.assets:
            if file.suffix == ".glb":
                glb(file)
            self.put(Asset(path, file, file.stat().st_size, sha256(file)))
        item = self.assets[path]
        if meta and (meta["sha256"] != item.sha or meta.get("bytes", item.size) != item.size):
            raise ValueError(f"Asset integrity mismatch: {path}")
        return item

    @staticmethod
    def read(name):
        return safe_file(AR, name).read_bytes()

    @staticmethod
    def json(name):
        return as_json(safe_file(AR, name), 4 * 1024 * 1024)

    def local(self, root, kind, key):
        if not valid_id(key):
            raise ValueError(f"Invalid {kind} ID {key}")
        if any(row["id"] == key for row in self.media[kind]):
            return
        info, name = FILES[kind]
        folder = f"local-media/{kind}/{key}/"
        route = "/ar/content/" + folder
        meta = as_json(safe_file(root, folder + info), 8192)
        file = safe_file(root, folder + name)
        size = file.stat().st_size
        if kind == "images":
            clean = check_image(meta, size)
            validate_png(file.read_bytes(), clean)
        elif kind == "audio":
            clean = check_audio(meta, size)
        else:
            clean = scan_sequence(file)
            clean.pop("fingerprint")
            if any(meta.get(field) != clean[field] for field in clean):
                raise ValueError("GSEQ metadata or SHA-256 mismatch")
            if clean["version"] != 5:
                sequence_info(file)
            self.paths[key] = str(file)
        if kind != "sequences":
            if clean["sha256"] != sha256(file):
                raise ValueError(f"{name} SHA-256 mismatch")
            clean["originalName"] = name
        self.generated(route + info, clean)
        self.put(Asset(route + name, file, size, clean["sha256"]))
        self.media[kind].append(dict(clean, id=key))

    def references(self, root, show):
        def add(pointer, kind, key):
            try:
                self.local(root, kind, key)
            except (OSError, ValueError, KeyError, TypeError) as error:
                raise ValueError(f"{show['id']} {pointer} {kind}/{key}: {error}") from error
            self.provenance.append(dict(show=show["id"], pointer=pointer, resource=f"{kind}/{key}"))

        stage = show["stage"]["id"]
        stages = {stage}
        actor = show["cast"][0]["source"]
        if actor["kind"] == "local-media":
            add("/cast/0/source/mediaId", "sequences", actor["mediaId"])
        for idx, alt in enumerate(show["cast"][0].get("x-swap-cast") or []):
            if isinstance(alt, dict) and alt.get("kind") == "local-media" and alt.get("mediaId"):
                add(f"/cast/0/x-swap-cast/{idx}/mediaId", "sequences", alt["mediaId"])
        audio = show["audio"]
        for slot in ("introTrack", "transitionCue", "mainTrack" if audio.get("mainTrack") else "source"):
            track = audio.get(slot)
            if not track:
                continue
            if track["kind"] == "stage":
                stages.add(track["stageId"])
            elif track["kind"] == "local-media":
                add(f"/audio/{slot}/mediaId", "audio", track["mediaId"])
        for pointer, key in image_slots(show):
            if key:
                add(pointer, "images", key)
        return stages

    def actors(self, shows):
        catalog = read_catalog(AR, "content/catalog.json")
        wanted = {"id01", catalog["defaultContent"]}
        wanted.update(show["cast"][0]["source"].get("assetId") for show in shows)
        actors = []
        catalog["items"] = [row for row in catalog["items"] if row["id"] in wanted or row["type"] == "cube"]
        for row in catalog["items"]:
            if row["type"] != "4dgs":
                continue
            name = (PurePosixPath("content") / row["config"]).as_posix()
            config = self.json(name)
            validate_calibration(config, row["id"])
            self.static(name)
            model = (PurePosixPath(name).parent / config["asset"]).as_posix()
            asset = self.static(model, config)
            if "actorContract" in config:
                verify_ftc(asset.source, config)
            actors.append(dict(row, sha256=asset.sha))
        if "id01" not in {row["id"] for row in actors}:
            raise ValueError("Required id01 actor is missing")
        self.generated("/ar/content/catalog.json", catalog)
        return actors

    def objects(self, shows):
        name = "content/objects/catalog.json"
        catalog = read_catalog(AR, name)
        wanted = {row["id"] for row in self.json(name)["items"]}
        wanted.update(prop["assetId"] for show in shows for prop in show["props"])
        catalog["items"] = [row for row in catalog["items"] if row["id"] in wanted]
        for row in catalog["items"]:
            for resource in row["resources"].values():
                self.static("content/objects/" + resource["path"], resource)
        table = re.search(rb"display-table\.ply',sha256:'([a-f0-9]{64})'", self.read("xr/objects/table.js"))
        if not table:
            raise ValueError("Missing table digest")
        self.static("content/objects/display-table.ply", {"sha256": table[1].decode()})
        self.generated("/ar/" + name, catalog)
        return catalog["items"]

    def stages(self, wanted):
        folder = "content/stages/"
        catalog = self.json(folder + "catalog.json")
        catalog["items"] = [row for row in catalog["items"] if row["id"] in wanted]
        if {row["id"] for row in catalog["items"]} != wanted:
            raise ValueError("Unknown stage or audio source")
        files = {row["path"]: row for row in catalog["files"]}
        chosen = set()

        def include(name):
            if name in chosen:
                return
            if name not in files:
                raise ValueError(f"Stage resource or license missing: {name}")
            chosen.add(name)
            row = files[name]
            self.static(folder + name, row)
            include(row["license"])

        include("_shared/lumina-sc.woff2")
        durations, sound, cubemaps = {}, {}, set()
        for row in catalog["items"]:
            for name in row["resources"]:
                include(name)
            cubemap = (row.get("premiere") or {}).get("cubemap")
            if cubemap:
                cubemaps.add(cubemap)
            spec = self.json(folder + row["show"])["audio"]
            durations[row["id"]] = spec["duration"]
            bank = spec.get("sourceStageId", row["id"])
            sound[row["id"]] = sound_bytes(AR / folder / bank / "audio", spec, row["id"])
        catalog["files"] = [row for row in catalog["files"] if row["path"] in chosen]
        self.generated("/ar/" + folder + "catalog.json", catalog)
        return durations, sound, cubemaps

    def environments(self, wanted=None):
        name = "content/environments/catalog.json"
        catalog = self.json(name)
        if wanted is not None:
            catalog["items"] = [item for item in catalog["items"] if item["id"] in wanted]
            if {item["id"] for item in catalog["items"]} != wanted:
                raise ValueError("Unknown stage cubemap environment")
        for item in catalog["items"]:
            for resource in item["resources"]["faces"].values():
                self.static("content/environments/" + resource["path"], resource)
            item.get("source", {}).pop("url", None)
        self.generated("/ar/" + name, catalog)

    def classic(self):
        self.environments(None)


def sound_bytes(folder, spec, stage):
    stingers = 0
    for name in spec["stingers"]:
        data = safe_file(folder, name + ".ogg").read_bytes()
        start, end = data.find(b"OpusHead"), data.rfind(b"OggS")
        if start < 0 or end <= start:
            raise ValueError(f"Invalid Opus: {name}")
        channels, delay = struct.unpack_from("<BH", data, start + 9)
        length = struct.unpack_from("<Q", data, end + 6)[0] - delay
        if channels not in (1, 2) or not .59 * 48000 <= length <= 1.53 * 48000:
            raise ValueError(f"Invalid phrase duration: {name}")
        stingers += length * channels * 4
    tones = {"abyssal-aurora": .89 + 1.49, "cyber-observatory": 1.24}
    limit = 1.8 if stage in ("dunhuang-grotto", "basketball-arena") else 1.6
    with wave.open(str(safe_file(folder, spec["ir"])), "rb") as ir:
        if ir.getframerate() != 48000 or ir.getnframes() > limit * 48000 or ir.getnchannels() not in (1, 2):
            raise ValueError(f"Invalid IR: {stage}")
        return dict(stingers=stingers + round(tones.get(stage, 0) * 192000),
                    impulse=ir.getnframes() * ir.getnchannels() * 4)


def run_node(*arguments):
    result = subprocess.run(["node", *arguments], cwd=ROOT, capture_output=True, encoding="utf-8")
    if result.returncode:
        raise ValueError((result.stderr + result.stdout).strip())
    return json.loads(result.stdout)


def check_shows(shows, catalog, paths):
    with tempfile.TemporaryDirectory(prefix="lumina-validation-") as temp:
        directory = Path(temp)
        # A leading underscore cannot collide with a valid show ID.
        index = directory / "_catalog.json"
        index.write_bytes(encode(catalog))
        for show in shows:
            item = directory / (show["id"] + ".json")
            item.write_bytes(encode(show))
            run_node(TOOLS.parent / "shows/validate-show.cjs", item, "--catalog", index)
        job = directory / "_job.json"
        job.write_bytes(encode(dict(shows=shows, catalog=catalog, paths=paths, target=TARGET)))
        return run_node(TOOLS / "validate.mjs", job)


def collect(root, ids, default, classic, release):
    if default not in ids or not all(valid_id(key) for key in ids):
        raise ValueError("Choose a valid default from the selected show IDs")
    keys = list(dict.fromkeys([default, *ids]))
    for name in ("catalog", "objects", "three", "stages", "entries", "premiere_entries"):
        PUBLIC["validate_" + name]()
    engine = (AR / "vendor/xr/xr.js").exists()
    if engine:
        PUBLIC["validate_engine"]()
    store = ShowStore(root, ar_root=AR)
    snapshot = Snapshot()
    stages = set(STAGES) if classic else set()
    shows, rows = [], []
    for key in keys:
        show, saved = store._load(key)
        if saved:
            file = safe_file(root, f"local-shows/items/{key}.json")
            if as_json(file, MAX_SHOW) != show:
                raise ValueError(f"{key}: show changed during read")
        validate(show)
        no_links(show)
        blueprint = snapshot.generated("/api/shows/" + key, show)
        row = dict(id=key, title=show["title"], subtitle=show.get("subtitle", ""),
                   description=show.get("description", ""), stageId=show["stage"]["id"],
                   revision=show["revision"], etag='"' + blueprint.sha + '"', builtin=key in STAGES,
                   overridden=saved and key in STAGES)
        rows.append(row)
        snapshot.shows.append(dict(row, path=blueprint.path))
        stages.update(snapshot.references(root, show))
        shows.append(show)
    durations, sound, cubemaps = snapshot.stages(stages)
    catalog = dict(snapshot.media, actors=snapshot.actors(shows), objects=snapshot.objects(shows),
                   stageDurations=durations, soundBytes=sound)
    snapshot.generated("/api/shows", dict(items=rows, defaultShowId=default, writeEnabled=False))
    snapshot.generated("/api/show-default", dict(defaultShowId=default))
    snapshot.generated("/api/local-media", snapshot.media)
    if classic:
        snapshot.classic()
    elif cubemaps:
        snapshot.environments(cubemaps)
    add_runtime(snapshot, shows[0], stages, classic, release)
    snapshot.reports = check_shows(shows, catalog, snapshot.paths)
    snapshot.reports["phoneEngine"] = "validated" if engine else "not installed, outside WebXR graph"
    snapshot.reports["stages"] = sorted(stages)
    for show in shows:
        if store._load(show["id"])[0] != show:
            raise ValueError(f"{show['id']}: show changed during validation")
    return snapshot
