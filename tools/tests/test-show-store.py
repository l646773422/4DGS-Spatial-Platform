"""Compare both show handlers over real loopback HTTP with isolated data."""
from contextlib import ExitStack
from http.client import HTTPConnection
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / "tools/stages")]
import serve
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
        for handler in (serve.Handler, TheatreHandler):
            host = stack.enter_context(LocalServer(("127.0.0.1", 0), handler))
            host.ar_root = self.ar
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
        for key in ("ETag", "Content-Range", "Content-Type", "Content-Length"):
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

    def test_host(self):
        for host in self.hosts:
            for fake in ("untrusted.invalid", "localhost:1"):
                self.assertEqual(request(host, "/", headers={"Host": fake})[0], 403)


if __name__ == "__main__":
    unittest.main(verbosity=2)
