"""Exercise the release pipeline with real built-ins and disposable, indexed media."""
import hashlib
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
import zlib

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "tools/offline-pico"))
from snapshot import AR, TARGET, TOOLS, Asset, Snapshot, collect, encode, run_node, scan_sequence
from bundle import LIMIT, PIECE, layout
from show_blueprint import STAGES, derive
from show_media import CODECS


def digest(data):
    return hashlib.sha256(data).hexdigest()


def png():
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(b"\x00\xef\x80\x14\xff")) + chunk(b"IEND", b""))


def payload(version):
    if version == 1:
        return (AR / "content/objects/shiba/Shiba.ply").read_bytes()
    if version == 2:
        data = bytearray(4144 + 20)
        struct.pack_into("<4sI", data, 0, b"SOG2", 1)
        struct.pack_into("<f", data, 60, 1)
    elif version == 4:
        data = bytearray(128 + 45)
        struct.pack_into("<4sIIBBB", data, 0, b"4DV1", 1, 1, 3, 0, 20)
    else:
        data = bytearray(212 + 87040)
        struct.pack_into("<4sIIII", data, 0, b"I3A1", 1, 1, 50, 10)
        data[172] = 255
    return bytes(data)


def sequence(version, problem=None):
    data = payload(version)
    index = dict(version=version, codec=CODECS[version], fps=25, frames=[])
    offset = 0 if version == 5 else 4096
    body = bytearray()
    if version == 5:
        index["blockBytes"] = 8388608
    for i in range(5):
        frame = data[:212] if version == 5 and i else data
        row = dict(offset=offset + len(body), byteLength=len(frame), sourceFrame=i)
        if version == 5:
            row.update(previous=i > 0, points=1, anchors=1, sha256=digest(data), weights=digest(data[212:]))
        if i == 1:
            if problem == "header":
                frame = b"BAD!" + frame[4:]
            elif problem == "wrong-sha":
                row["sha256"] = "a" * 64
            elif problem == "wrong-adjacency":
                row["weights"] = "a" * 64
            elif problem == "overlap":
                row["offset"] -= 8
            elif problem == "nan":
                frame = frame[:48] + struct.pack("<f", float("nan")) + frame[52:]
        index["frames"].append(row)
        body.extend(frame)
    if problem == "truncated":
        body.pop()
    return struct.pack("<4sI", b"GSEQ", 4088) + encode(index).ljust(4088, b" ") + body


class PackageTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="pico-library-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.items = self.root / "local-shows/items"
        self.items.mkdir(parents=True)

    def save(self, show):
        (self.items / (show["id"] + ".json")).write_bytes(encode(show))
        return show["id"]

    def content(self, *shows, classic=False, default=None):
        return collect(self.root, list(shows), default or shows[0], classic, 123)

    def media(self, folder, name, data, **meta):
        base = self.root / "local-media" / folder
        base.mkdir(parents=True, exist_ok=True)
        file = base / name
        file.write_bytes(data)
        if name == "actor.gsseq":
            (base / "manifest.json").write_bytes(encode(scan_sequence(file)))
        else:
            meta.update(bytes=len(data), sha256=digest(data), originalName="private-original")
            file.with_suffix(".json").write_bytes(encode(meta))
        return file

    def clip(self, version, problem=None):
        key = "clip-" + str(version)
        self.media("sequences/" + key, "actor.gsseq", sequence(version, problem))
        show = derive(AR, "neon-arena")
        show["id"] = "show-" + key
        show["cast"][0]["source"] = dict(kind="local-media", mediaId=key)
        return self.save(show)

    def test_precise_stage_and_shared_audio(self):
        shot = self.content("neon-arena")
        routes = set(shot.assets)
        self.assertTrue(any("/prism-nova/audio/" in path for path in routes))
        self.assertFalse(any("/prism-nova/" in path and path.endswith((".glb", ".hdr")) for path in routes))
        self.assertFalse(any("/editor/" in path or "/bench/" in path for path in routes))
        self.assertNotIn("/ar/xr/index.html", routes)
        self.assertIn("/ar/content/id01/model.ftc", routes)
        self.assertIn("/ar/xr/offline/basis-worker.js", routes)
        stages = json.loads(shot.assets["/ar/content/stages/catalog.json"].source)
        self.assertEqual([row["id"] for row in stages["items"]], ["neon-arena"])
        self.assertEqual(layout(shot, "auto")[0], "apk")

    def test_classic_and_explicit_default(self):
        shot = self.content("neon-arena", "celestial-pavilion", "neon-arena", classic=True, default="celestial-pavilion")
        self.assertEqual(len(shot.reports["stages"]), len(STAGES))
        self.assertIn("/ar/xr/index.html", shot.assets)
        self.assertIn("/ar/content/environments/catalog.json", shot.assets)
        listing = json.loads(shot.assets["/api/shows"].source)
        self.assertEqual([row["id"] for row in listing["items"]], ["celestial-pavilion", "neon-arena"])
        self.assertFalse(listing["writeEnabled"])
        for row in listing["items"]:
            self.assertEqual(row["etag"], '"' + shot.assets["/api/shows/" + row["id"]].sha + '"')
        with self.assertRaisesRegex(ValueError, "default"):
            self.content("neon-arena", default="prism-nova")

    def test_all_codecs_and_media(self):
        keys = [self.clip(i) for i in range(1, 6)]
        data = bytes(192000)
        self.media("audio/music", "track.pcm", data, durationSec=1, bpm=120, sampleRate=48000,
                   channels=2, firstDownbeatSec=0)
        self.media("images/logo", "image.png", png(), width=1, height=1)
        show = derive(AR, "neon-arena")
        track = dict(kind="local-media", mediaId="music")
        show["audio"].update(mainTrack=track, introTrack=track, transitionCue=track)
        show["opening"] = dict(enabled=True, logo="logo")
        shot = self.content(*keys, self.save(show))
        reports = shot.reports["sequences"]
        self.assertEqual([(row["version"], row["frames"]) for row in reports], [(i, 5) for i in range(1, 6)])
        self.assertEqual(len(shot.media["audio"]), 1)
        self.assertEqual(len(shot.media["images"]), 1)
        self.assertNotIn(b"private-original", shot.assets["/api/local-media"].source)
        self.assertNotIn(b"fingerprint", shot.assets["/api/local-media"].source)
        self.assertEqual(layout(shot, "auto")[0], "dir")

    def test_catalog_named_show_and_saved_override(self):
        show = derive(AR, "neon-arena")
        show["title"] = "本地覆盖版"
        overridden = self.save(show)
        show["id"] = "catalog"
        self.media("sequences/dancer", "actor.gsseq", sequence(2))
        show["cast"][0]["source"] = dict(kind="local-media", mediaId="dancer")
        self.save(show)
        shot = self.content("catalog", overridden)
        local, built_in = shot.shows
        self.assertEqual(local["id"], "catalog")
        self.assertFalse(local["builtin"])
        self.assertTrue(built_in["overridden"])
        self.assertEqual(built_in["title"], "本地覆盖版")

    def test_corrupt_indexed_frames(self):
        for version, problem, message in [
            (2, "truncated", "truncated"), (2, "overlap", "Overlapping"), (2, "header", "frame 1"),
            (2, "nan", "frame 1"), (5, "wrong-sha", "weights"), (5, "wrong-adjacency", "adjacent")
        ]:
            with self.subTest(problem=problem), self.assertRaisesRegex(ValueError, message):
                self.content(self.clip(version, problem))

    def test_frame_past_four_gib(self):
        # Exercise the actual Node reader without allocating or hashing a 4 GiB test asset.
        movie = self.root / "actor.gsseq"
        movie.touch()
        if os.name == "nt":
            result = subprocess.run(["fsutil", "sparse", "setflag", movie], capture_output=True)
            if result.returncode:
                self.skipTest("The temporary volume does not support sparse files")
        frame = payload(2)
        offset = 2**32 + 4096
        header = dict(version=2, codec=CODECS[2], fps=25,
                      frames=[dict(offset=offset, byteLength=len(frame), points=1)])
        with movie.open("r+b") as stream:
            stream.write(struct.pack("<4sI", b"GSEQ", 4088) + encode(header).ljust(4088, b" "))
            stream.seek(offset)
            stream.write(frame)
        job = self.root / "job.json"
        meta = dict(id="large", version=2, bytes=movie.stat().st_size)
        job.write_bytes(encode(dict(target=TARGET, shows=[], paths={"large": str(movie)},
                                    catalog={"sequences": [meta]})))
        report = run_node(TOOLS / "validate.mjs", job)
        self.assertEqual(report["sequences"][0]["largest"], len(frame))

    def test_replaced_pcm_and_damaged_png(self):
        show = derive(AR, "neon-arena")
        show["audio"]["mainTrack"] = dict(kind="local-media", mediaId="music")
        audio = self.media("audio/music", "track.pcm", bytes(192000), durationSec=1, bpm=120,
                           sampleRate=48000, channels=2, firstDownbeatSec=0)
        audio.write_bytes(b"\x01" * 192000)
        with self.assertRaisesRegex(ValueError, "track.pcm SHA-256"):
            self.content(self.save(show))
        audio.write_bytes(bytes(192000))
        show["opening"] = dict(enabled=True, logo="logo")
        self.media("images/logo", "image.png", png()[:-1] + b"!", width=1, height=1)
        with self.assertRaisesRegex(ValueError, "PNG.*CRC"):
            self.content(self.save(show))

    def test_missing_resource_external_url_and_budget(self):
        show = derive(AR, "neon-arena")
        show["cast"][0]["source"] = dict(kind="local-media", mediaId="missing")
        with self.assertRaisesRegex(ValueError, "/cast/0/source/mediaId"):
            self.content(self.save(show))
        show = derive(AR, "neon-arena")
        show["x-resource"] = "https://example.invalid/load"
        with self.assertRaisesRegex(ValueError, "external URL"):
            self.content(self.save(show))
        show = derive(AR, "neon-arena")
        show["tables"] = [dict(id=f"t{i}", position=[i, 0, 0], yaw=0, appear=0, dissolve="end") for i in range(5)]
        with self.assertRaisesRegex(ValueError, r"block|60,?000"):
            self.content(self.save(show))

    def test_size_and_path_guards(self):
        shot = Snapshot()
        large = Asset("/ar/content/local-media/sequences/movie/actor.gsseq", self.root, 5 * PIECE, "a" * 64)
        shot.put(large)
        self.assertEqual(LIMIT, 1792 * 1048576)
        self.assertEqual(PIECE, 1 << 30)
        self.assertEqual(layout(shot, "auto")[:2], ("dir", {large.sha}))
        with self.assertRaisesRegex(ValueError, "1792 MiB.*actor.gsseq"):
            layout(shot, "apk")
        with self.assertRaisesRegex(ValueError, "Conflicting route"):
            shot.generated(large.path.upper().replace("/AR/", "/ar/"), b"x")
        for path in ["/ar/../secret", "/ar//b", "/ar/%00", "/ar/a\\b", "/ar/c:foo"]:
            with self.assertRaisesRegex(ValueError, "Invalid route"):
                shot.generated(path, b"x")


if __name__ == "__main__":
    unittest.main()
