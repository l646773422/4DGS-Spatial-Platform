"""Compare both show handlers over real loopback HTTP with isolated data."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from hashlib import sha256
from http.client import HTTPConnection
import json
from pathlib import Path
import struct
import sys
import zlib
from tempfile import TemporaryDirectory
from threading import Thread
import time
import unittest
from urllib.parse import quote
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / "tools/stages")]
import serve
from show_store import ShowStore, encode
from show_blueprint import validate
from premiere_lan import TheatreHandler, LocalServer


def request(server, path, method="GET", headers=None, body=None):
    connection = HTTPConnection(*server.server_address, timeout=10)
    try:
        connection.request(method, path, body=body, headers=headers or {})
        response = connection.getresponse()
        return response.status, dict(response.getheaders()), response.read()
    finally:
        connection.close()


class ShowTest(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.root = Path(stack.enter_context(TemporaryDirectory())).resolve()
        self.ar = self.root / "ar"
        self.ar.mkdir()
        stack.enter_context(patch.object(serve, "AR_ROOT", self.ar))
        stack.enter_context(patch.object(serve.Handler, "log_message", lambda *args: None))
        self.hosts = []
        self.token = "e" * 32
        self.auth = {"Authorization": "Bearer " + self.token}
        for handler in (serve.Handler, TheatreHandler):
            host = stack.enter_context(LocalServer(("127.0.0.1", 0), handler))
            host.ar_root = self.ar
            host.shows = ShowStore(self.root, ar_root=ROOT / "ar", edit_token=self.token if handler is serve.Handler else None)
            host.version = "workspace"
            host.files = {}
            host.upload_storage = serve.LocalUploadStorage(self.root / "uploads")
            thread = Thread(target=host.serve_forever, args=(.02,), daemon=True)
            thread.start()
            stack.callback(thread.join)
            stack.callback(host.shutdown)
            self.hosts.append(host)
        self.pc, self.pico = self.hosts

    def compare(self, url, status, headers=None, method="GET"):
        responses = [request(host, url, method, headers) for host in self.hosts]
        for code, _, _ in responses:
            self.assertEqual(code, status, url)
        self.assertEqual(responses[0][2], responses[1][2], url)
        for key in ("ETag", "Content-Range", "Content-Type", "Content-Length", "Content-Disposition"):
            self.assertEqual(responses[0][1].get(key), responses[1][1].get(key), key)
        return responses[0][1:]

    def test_catalog(self):
        content = self.ar / "content"
        for name in ("", "objects", "environments"):
            directory = content / name
            directory.mkdir(parents=True, exist_ok=True)
            (directory / "catalog.json").write_text('{"items":[]}')
        (content / "optional-assets.manifest.json").write_bytes(
            (ROOT / "ar/content/optional-assets.manifest.json").read_bytes())
        for name in ("content/catalog.json", "content/objects/catalog.json", "content/environments/catalog.json"):
            self.pico.files[name] = self.ar / name
            _, body = self.compare("/ar/" + name, 200)
            self.assertEqual(json.loads(body)["items"], [])
        extra = content / "menggu-dance"
        extra.mkdir()
        (extra / "config.json").write_text('{"asset":"model.ftc"}')
        (extra / "model.ftc").write_bytes(b"ftc")
        for prefix in ("/ar/", "/4dgs/"):
            _, body = self.compare(prefix + "content/catalog.json", 200)
            self.assertEqual([row["id"] for row in json.loads(body)["items"]], ["menggu-dance"])

    def test_report_capability_does_not_follow_edit_permissions(self):
        content = self.ar / "content"
        content.mkdir()
        catalog = content / "catalog.json"
        catalog.write_text('{"items":[]}')
        self.pico.files["content/catalog.json"] = catalog
        self.pc.shows.media.writable = False
        self.pico.shows.media.writable = True
        for server, expected in ((self.pc, "1"), (self.pico, None)):
            code, headers, _ = request(server, "/ar/content/catalog.json", "HEAD")
            self.assertEqual(code, 200)
            self.assertEqual(headers.get("X-Report-Endpoint"), expected)
            revision = headers.get("X-Server-Revision")
            if server is self.pc and (ROOT / ".git").exists():
                self.assertRegex(revision or "", "^[0-9a-f]{40,64}$")
            else:
                self.assertIsNone(revision)
        self.assertGreaterEqual(request(self.pico, "/ar/report", "POST", body=b"{}")[0], 400)

    def test_ranges(self):
        blob = bytes(range(128))
        for suffix in ("wav", "pcm", "gsseq"):
            path = self.ar / ("score." + suffix)
            path.write_bytes(blob)
            self.pico.files[path.name] = path
            url = "/ar/" + path.name
            headers, body = self.compare(url, 200)
            self.assertEqual(body, blob)
            etag = headers["ETag"]
            self.assertRegex(etag, '^"[^"]+"$')
            for value, interval in (("5-10", (5, 10)), ("-4", (124, 127)), ("100-", (100, 127))):
                a, b = interval
                query = {"Range": "bytes=" + value, "If-Range": etag}
                h, data = self.compare(url, 206, query)
                self.assertEqual(data, blob[a:b+1])
                self.assertEqual(h["Content-Range"], f"bytes {a}-{b}/128")
                self.assertEqual(self.compare(url, 206, query, "HEAD")[1], b"")
            for invalid in ("-0", "128-", "10-9", "1-2,3-4"):
                h, data = self.compare(url, 416, {"Range": "bytes=" + invalid})
                self.assertEqual((h["Content-Range"], data), ("bytes */128", b""))
            self.assertEqual(self.compare(url, 200, {"Range": "bytes=0-8", "If-Range": '"stale"'})[1], blob)
            self.compare(url, 304, {"If-None-Match": etag})

    def show(self, identifier="celestial-pavilion"):
        headers, data = self.compare("/api/shows/" + identifier, 200)
        self.assertEqual(headers["ETag"], '"' + sha256(data).hexdigest() + '"')
        self.assertEqual(headers["Cache-Control"], "no-store")
        return json.loads(data), headers["ETag"]

    def write(self, path, value, etag=None, method="PUT"):
        headers = {**self.auth, "Content-Type": "application/json"}
        if etag:
            headers["If-Match"] = etag
        else:
            headers["If-None-Match"] = "*"
        return request(self.pc, path, method, headers, encode(value) if value is not None else None)

    def test_authorization(self):
        for path, method in (("/api/shows/test", "PUT"), ("/api/shows/test", "DELETE"),
                             ("/api/show-default", "PUT"), ("/api/local-media/audio", "POST"),
                             ("/api/local-media/images", "POST")):
            for headers in ({}, {"Authorization": "Bearer incorrect"},
                            {**self.auth, "Origin": "http://untrusted.invalid"}):
                self.assertEqual(request(self.pc, path, method, headers, b"{}")[0], 403)
            self.assertEqual(request(self.pico, path, method, self.auth, b"{}")[0], 405)
        for server in self.hosts:
            for private in ("/test-results/editor-session.json", "/local-shows/_index.json",
                            "/ar/../test-results/editor-session.json"):
                self.assertGreaterEqual(request(server, private)[0], 400)
            listing = json.loads(request(server, "/api/shows", headers=self.auth)[2])
            self.assertEqual(listing["writeEnabled"], server is self.pc)
        self.assertNotIn(self.token.encode(), self.compare("/api/shows", 200)[1])
        for identifier in ("index", "default", "presets", "new", "builtin", "_index", "con",
                           "a%5cb", "..%2Ffoo", "UPPER", "null%00", "bad%0a", "x" * 65):
            url = "/api/shows/" + identifier
            self.assertEqual(self.write(url, {})[0], 400, identifier)
            self.compare(url, 400)
        for path in ("audio/../track.pcm", "sequences/foo%5cbar/actor.gsseq", "audio/ok/x.txt"):
            self.compare("/ar/content/local-media/" + path, 400)
        connection = HTTPConnection(*self.pc.server_address, timeout=2)
        try:
            connection.request("PUT", "/api/shows/test", headers={"Content-Length": "123"})
            response = connection.getresponse()
            self.assertEqual(response.status, 403)
            self.assertTrue(response.read())
            self.assertEqual(response.fp, None)
            self.assertEqual(connection.sock.recv(1), b"")
        finally:
            connection.close()

    def test_derived(self):
        data = json.loads(self.compare("/api/shows", 200)[1])
        self.assertFalse(data["writeEnabled"])
        stages = json.loads((ROOT / "ar/xr/show-defaults.json").read_bytes())["stages"]
        self.assertCountEqual((row["id"] for row in data["items"]), stages.keys())
        for row in data["items"]:
            self.assertTrue(row["builtin"])
            self.assertFalse(row["overridden"])
            show, etag = self.show(row["id"])
            self.assertEqual(row["etag"], etag)
            validate(show)
            self.assertEqual(show["revision"], 0)
            source = ROOT / "ar/content/stages" / row["id"] / "show.json"
            stage = json.loads(source.read_bytes())
            self.assertEqual(show["title"], stage["programme"]["title"])
            if row["id"] == "snow-sunrise-16k":
                self.assertEqual(show["opening"]["variant"], "antigravity")
                self.assertTrue(show["interactions"]["allowTelekinesis"])
            self.assertEqual(show["timeline"]["duration"], stage["shortForm"]["duration"])
            self.assertNotIn("firstDownbeatSec", show["timeline"])
        origin, etag = self.show()
        path = "/api/shows/" + origin["id"]
        changed = dict(origin, title="新场次", **{"x-comment": {"draft": True}})
        self.assertEqual(self.write(path, changed, etag)[0], 200)
        saved, tag = self.show()
        self.assertEqual(saved, dict(changed, revision=1))
        self.assertNotEqual(tag, etag)
        self.assertTrue(json.loads(self.compare("/api/shows", 200)[1])["items"][0]["overridden"])
        self.assertEqual(self.write(path, None, etag, "DELETE")[0], 412)
        self.assertEqual(self.write(path, None, tag, "DELETE")[0], 200)
        self.assertEqual(self.show(), (origin, etag))

    def test_concurrent_edits_and_default(self):
        draft = dict(self.show()[0], id="lan-show")
        path = "/api/shows/lan-show"
        self.assertEqual(self.write(path, draft)[0], 201)
        self.assertEqual(self.write(path, draft)[0], 412)
        prior, etag = self.show("lan-show")
        with ThreadPoolExecutor(max_workers=5) as pool:
            statuses = list(pool.map(lambda i: self.write(path, dict(prior, title="title " + str(i)), etag)[0], range(5)))
        self.assertEqual(sorted(statuses), [200, 412, 412, 412, 412])
        latest, tag = self.show("lan-show")
        self.assertEqual(latest["revision"], 2)
        file = self.root / "local-shows/items/lan-show.json"
        self.assertEqual([file], list(file.parent.iterdir()))
        file.write_bytes(encode(dict(latest, title="outside edit")))
        self.assertEqual(self.write(path, latest, tag)[0], 412)
        self.assertEqual(self.write("/api/show-default", {"id": "lan-show"}, tag)[0], 412)
        latest, current = self.show("lan-show")
        self.assertEqual(latest["title"], "outside edit")
        self.assertEqual(self.write("/api/show-default", {"id": "lan-show"}, current)[0], 200)
        for api in ("shows", "show-default"):
            self.assertEqual(json.loads(self.compare("/api/" + api, 200)[1])["defaultShowId"], "lan-show")
        self.assertEqual(self.write(path, None, current, "DELETE")[0], 200)
        self.compare(path, 404)
        self.assertEqual(json.loads(self.compare("/api/shows", 200)[1])["defaultShowId"], "celestial-pavilion")

    def test_validation(self):
        show, tag = self.show()
        path = "/api/shows/" + show["id"]
        self.assertEqual(self.write(path, dict(show, notes="x" * 262144), tag)[0], 413)
        self.assertEqual(self.write(path, dict(show, revision=1), tag)[0], 412)
        for changes in (dict(title="  "), dict(unknown=True), dict(schemaVersion=True), dict(cast=[]),
                        dict(stage=dict(show["stage"], id="off")), dict(timeline=dict(show["timeline"], freezeAtSec=12.1)),
                        dict(effects=show["effects"] * 2), dict(cast=[dict(show["cast"][0], source=dict(kind="catalog", assetId="missing"))]),
                        dict(audio=dict(show["audio"], source=dict(kind="local-media", mediaId="missing")))):
            self.assertEqual(self.write(path, dict(show, **changes), tag)[0], 400, changes)
        tables = [dict(id=f"t{i}", position=[0, 0, 0], yaw=0, appear=0, dissolve="end") for i in range(24)]
        self.assertEqual(self.write(path, dict(show, tables=tables[:5]), tag)[0], 400)
        self.assertEqual(self.write("/api/shows/heavy", dict(show, id="heavy", tables=tables))[0], 400)
        self.assertEqual(self.write("/api/shows/heavy", dict(show, id="heavy", tables=tables[:5]))[0], 201)
        self.assertEqual(self.write("/api/show-default", {"id": "heavy"})[0], 400)
        self.assertEqual(self.show(), (show, tag))

    def test_images(self):
        def chunk(name, data):
            return struct.pack(">I", len(data)) + name + data + struct.pack(">I", zlib.crc32(name + data))

        def png(width, rows):
            header = struct.pack(">IIBBBBB", width, 1, 8, 6, 0, 0, 0)
            return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
                    + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))

        payload = png(1, b"\0\xab\xbc\xcd\x80")

        def upload(data=payload, mime="image/png", **changes):
            meta = dict(bytes=len(data), width=1, height=1, originalName="剧照.png", sha256=sha256(data).hexdigest())
            headers = {**self.auth, "Content-Type": mime, "X-Image-Meta": quote(encode(dict(meta, **changes)))}
            return request(self.pc, "/api/local-media/images", "POST", headers, data)

        for bad in (b"<svg/>", payload[:-2], payload + b"\0", payload[:29] + b"oops" + payload[33:],
                    png(1, b"\0" * 8000000), png(1, b"\5test"), png(1, b"\0")):
            self.assertEqual(upload(bad)[0], 400)
        self.assertEqual(upload(png(1025, bytes(4101)), width=1025)[0], 400)
        self.assertEqual(upload(width=2)[0], 400)
        self.assertEqual(upload(sha256="0" * 64)[0], 400)
        self.assertEqual(upload(mime="text/plain")[0], 415)
        folder = self.root / "local-media/images"
        self.assertFalse(list(folder.glob("*")))
        code, _, raw = upload()
        self.assertEqual(code, 201)
        image = json.loads(raw)
        self.assertEqual(json.loads(self.compare("/api/local-media", 200)[1])["images"], [image])
        path = "/ar/content/local-media/images/" + image["id"] + "/image.png"
        self.compare(path + "?download=1", 400)
        headers, data = self.compare(path, 200)
        self.assertEqual(data, payload)
        self.assertEqual(headers["Content-Type"], "image/png")
        self.assertEqual(headers["ETag"], '"' + image["sha256"] + '"')
        self.compare(path, 304, {"If-None-Match": headers["ETag"]})
        self.assertEqual(self.compare(path.replace("/ar/", "/4dgs/"), 206, {"Range": "bytes=0-7"})[1], payload[:8])
        self.compare(path, 200, method="HEAD")
        self.compare(path.replace("image.png", "other.png"), 400)
        show, tag = self.show()
        show["opening"] = dict(enabled=True, logo=image["id"], pages=[dict(image=image["id"])],
                               artist=dict(signature=image["id"], portrait=image["id"]))
        self.assertEqual(self.write("/api/shows/" + show["id"], show, tag)[0], 200)
        show, tag = self.show()
        for field, key in (("logo", "logo"), ("artist", "signature"), ("artist", "portrait"), ("pages", "image")):
            obj = show["opening"] if field == "logo" else show["opening"][field]
            if field == "pages":
                obj = obj[0]
            obj[key] = "missing"
            code, _, error = self.write("/api/shows/" + show["id"], show, tag)
            self.assertEqual(code, 400)
            self.assertIn(key, json.loads(error)["error"])
            obj[key] = image["id"]
        (folder / image["id"] / "image.png").write_bytes(payload + b"\0")
        self.assertEqual(json.loads(self.compare("/api/local-media", 200)[1])["images"], [])

    def test_sequence_download(self):
        directory = self.root / "local-media/sequences/local-cast"
        directory.mkdir(parents=True)
        payload = bytes(range(256)) * 1025
        (directory / "actor.gsseq").write_bytes(payload)
        for prefix in ("/ar", "/4dgs"):
            path = prefix + "/content/local-media/sequences/local-cast/actor.gsseq"
            normal, _ = self.compare(path, 206, {"Range": "bytes=0-3"})
            self.assertNotIn("Content-Disposition", normal)
            tag = normal["ETag"]
            url = path + "?download=1"
            for method, status, headers, body in (
                ("GET", 200, {}, payload), ("HEAD", 200, {}, b""),
                ("GET", 206, {"Range": "bytes=128-", "If-Range": tag}, payload[128:]),
                ("HEAD", 206, {"Range": "bytes=128-"}, b""),
                ("GET", 304, {"If-None-Match": tag}, b""),
                ("GET", 200, {"Range": "bytes=128-", "If-Range": '"old"'}, payload),
            ):
                result, data = self.compare(url, status, headers, method)
                self.assertEqual(data, body)
                self.assertEqual(result["ETag"], tag)
                self.assertEqual(result["Content-Disposition"], 'attachment; filename="local-cast.gsseq"')
            result, _ = self.compare(url + "&filename=bad%0d%0a.txt", 200, method="HEAD")
            self.assertEqual(result["Content-Disposition"], 'attachment; filename="local-cast.gsseq"')
            for value in ("", "true", "1&download=1", "1&download=", "1%0a"):
                self.compare(path + "?download=" + value, 400)
            self.compare(url.replace("actor.gsseq", "manifest.json"), 400)
            self.compare(url.replace("local-cast", "local%22cast"), 400)

    def test_media(self):
        pcm = bytes(range(192)) * 1000
        meta = dict(bytes=len(pcm), sampleRate=48000, channels=2, durationSec=1, bpm=120,
                    firstDownbeatSec=0, originalName="音乐.wav", sha256=sha256(pcm).hexdigest())
        url = "/api/local-media/audio"

        def upload(value):
            headers = {**self.auth, "X-Track-Meta": quote(encode(value))}
            return request(self.pc, url, "POST", headers, pcm)
        for changes in (dict(channels=1), dict(bytes=1), dict(durationSec=2), dict(sha256="0"*64)):
            self.assertEqual(upload(dict(meta, **changes))[0], 400)
        self.assertFalse(list((self.root / "local-media/audio").glob("*")))
        code, _, data = upload(meta)
        self.assertEqual(code, 201)
        track = json.loads(data)
        path = "/ar/content/local-media/audio/" + track["id"] + "/track.pcm"
        self.compare(path + "?download=1", 400)
        self.assertEqual(json.loads(self.compare("/api/local-media", 200)[1])["audio"], [track])
        self.assertEqual(self.compare(path, 206, {"Range": "bytes=0-199"})[1], pcm[:200])
        self.compare(path, 416, {"Range": f"bytes={len(pcm)}-"})
        self.assertEqual(self.compare(path.replace("/ar/", "/4dgs/"), 200)[1], pcm)
        directory = self.root / "local-media/sequences/local-cast"
        directory.mkdir(parents=True)
        header = encode(dict(version=4, codec="chunk-4dv", fps=25, frames=[dict(offset=1024, byteLength=64)]))
        blob = (b"GSEQ" + len(header).to_bytes(4, "little") + header).ljust(1088, b"\0")
        (directory / "actor.gsseq").write_bytes(blob)
        request(self.pc, "/api/local-media")
        for _ in range(100):
            if (directory / "manifest.json").exists():
                break
            time.sleep(.01)
        sequences = json.loads(self.compare("/api/local-media", 200)[1])["sequences"]
        self.assertEqual(sequences, [dict(id="local-cast", bytes=1088, sha256=sha256(blob).hexdigest(),
                                          version=4, codec="chunk-4dv")])
        path = "/ar/content/local-media/sequences/local-cast/actor.gsseq"
        self.assertEqual(self.compare(path, 206, {"Range": "bytes=0-3"})[1], b"GSEQ")
        self.compare(path, 416, {"Range": "bytes=1088-"})
        show, tag = self.show()
        show["audio"]["source"] = dict(kind="local-media", mediaId=track["id"])
        show["cast"][0]["source"] = dict(kind="local-media", mediaId="local-cast")
        self.assertEqual(self.write("/api/shows/" + show["id"], show, tag)[0], 200)

    def test_host(self):
        for host in self.hosts:
            for fake in ("untrusted.invalid", "localhost:1"):
                self.assertEqual(request(host, "/", headers={"Host": fake})[0], 403)


if __name__ == "__main__":
    unittest.main(verbosity=2)
