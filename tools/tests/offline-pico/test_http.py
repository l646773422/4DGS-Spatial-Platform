import concurrent.futures
import hashlib
import http.client
from pathlib import Path
import random
import socket
import tempfile
import unittest
import urllib.parse

from mount import serve


class HttpTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temporary = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temporary.cleanup)
        root = Path(temporary.name)
        cls.chunk = 8 * 1024 * 1024
        # A distinct byte shift per span makes 32-bit truncation observable at 4 GiB.
        cls.block = random.Random(4).randbytes(cls.chunk + 512)
        cls.small = b"hello, offline browser"
        rows = []
        for name, data in [("payload", cls.block), ("hello", cls.small)]:
            (root / name).write_bytes(b"physical offset" + data + b"NOT PART OF THE ASSET")
            rows.append(("blob", name, name, 15, len(data)))
        cls.path = "/ar/content/catalog.json"
        cls.etag = hashlib.sha256(cls.small).hexdigest()
        rows.append(("file", cls.path, len(cls.small), "application/json", cls.etag, "hello", 0, len(cls.small), 0))
        rows.append(("file", "/ar/xr/offline/basis-worker.js", len(cls.small), "text/javascript",
                     cls.etag, "hello", 0, len(cls.small), 0))
        rows.append(("file", "/ar/xr/premiere.html", len(cls.small), "text/html", cls.etag, "hello", 0, len(cls.small), 0))
        cls.large = "/ar/content/local-media/sequences/latin/actor.gsseq"
        cls.size = cls.chunk * 513
        row = ["file", cls.large, cls.size, "application/octet-stream", "e" * 64]
        for i in range(513):
            row.extend(["payload", i * cls.chunk, cls.chunk, i])
        rows.append(row)
        context = serve(root, rows)
        cls.url = urllib.parse.urlsplit(context.__enter__())
        cls.addClassCleanup(context.__exit__, None, None, None)

    def request(self, path=None, method="GET", status=200, headers=None, expected=None, bare=False):
        client = http.client.HTTPConnection(self.url.hostname, self.url.port, timeout=5)
        try:
            client.request(method, ("" if bare else self.url.path) + (path or self.path), headers=headers or {})
            response = client.getresponse()
            self.assertEqual(response.status, status)
            self.assertIsNone(response.getheader("Transfer-Encoding"))
            self.assertIsNone(response.getheader("Content-Encoding"))
            self.assertIsNone(response.getheader("Access-Control-Allow-Origin"))
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
            if expected is None:
                expected = self.small if status == 200 and method != "HEAD" else b""
            if method != "HEAD" and status != 304:
                self.assertEqual(int(response.getheader("Content-Length")), len(expected))
            self.assertEqual(response.read(), expected)
            return response.headers
        finally:
            client.close()

    def test_conditions(self):
        tag = '"' + self.etag + '"'
        for method in ("GET", "HEAD"):
            h = self.request(method=method)
            self.assertEqual(h["ETag"], tag)
            self.assertEqual(h["X-Show-Store"], "1")
            self.assertIsNone(h["X-Report-Endpoint"])
            self.assertEqual(h["Accept-Ranges"], "bytes")
            self.assertEqual(int(h["Content-Length"]), len(self.small))
            for value in (tag, "*", '"other", W/' + tag):
                self.request(method=method, headers={"If-None-Match": value}, status=304)
        self.request(method="HEAD", headers={"Range": "bytes=1-3"})
        for value in ('"other"', "W/" + tag):
            self.request(headers={"Range": "bytes=1-5", "If-Range": value})
        for value, data in [("1-3", self.small[1:4]), ("-4", self.small[-4:]), ("3-", self.small[3:]),
                            ("0-1000", self.small), ("-1000", self.small)]:
            self.request(headers={"Range": "bytes=" + value, "If-Range": tag}, status=206, expected=data)
        for value in ("0-1,4-5", "-0", "-", "6-1", "a", "999-", "9999999999999999999999-"):
            h = self.request(headers={"Range": "bytes=" + value}, status=416)
            self.assertEqual(h["Content-Range"], f"bytes */{len(self.small)}")

    def test_boundaries_and_cancellation(self):
        h = self.request(self.large, method="HEAD")
        self.assertEqual(int(h["Content-Length"]), self.size)
        client = http.client.HTTPConnection(self.url.hostname, self.url.port, timeout=5)
        client.request("GET", self.url.path + self.large)
        response = client.getresponse()
        self.assertEqual(response.read(16), self.block[:16])
        response.close()
        client.close()

        def check(interval):
            start, n = interval
            span, at = divmod(start, self.chunk)
            first = min(n, self.chunk - at)
            data = self.block[span+at:span+at+first]
            data += self.block[span+1:span+1+n-first]
            end = start + n - 1
            headers = {"Range": f"bytes={start}-{end}", "If-Range": h["ETag"]}
            out = self.request(self.large, headers=headers, status=206, expected=data)
            self.assertEqual(out["Content-Range"], f"bytes {start}-{end}/{self.size}")
        cases = [(0, 1), (2**31-2, 12), (2**32-4, 12), (self.size-1, 1), (2**32-1000, self.chunk)]
        rng = random.Random(27)
        cases.extend((rng.randrange(self.size - 1024), 1024) for _ in range(24))
        with concurrent.futures.ThreadPoolExecutor(6) as pool:
            list(pool.map(check, cases))
        last = self.block[-64:]
        self.assertNotEqual(last, self.block[self.chunk-64:self.chunk])
        self.request(self.large, headers={"Range": "bytes=-64"}, status=206, expected=last)
        self.request(self.large, headers={"Range": f"bytes={self.size-64}-"}, status=206, expected=last)
        self.request(self.large, headers={"Range": f"bytes={self.size}-"}, status=416)

    def test_isolation(self):
        page = self.request()
        self.assertIn("frame-ancestors 'none'", page["Content-Security-Policy"])
        self.assertNotIn("'unsafe-eval'", page["Content-Security-Policy"])
        self.assertEqual(page["Referrer-Policy"], "no-referrer")
        self.assertEqual(page["Cross-Origin-Resource-Policy"], "same-origin")
        worker = self.request("/ar/xr/offline/basis-worker.js")
        self.assertIn("connect-src 'none'", worker["Content-Security-Policy"])
        self.assertIn("'unsafe-eval'", worker["Content-Security-Policy"])
        self.request("/ar/xr/premiere.html?profile=v2&all=1&show=latin-neon-arena&xrQuality=clear")
        for option in ("cast=id01", "trace=lan", "autoplay=1", "path=other", "xrQuality=light"):
            self.request("/ar/xr/premiere.html?" + option, status=404)
        for method in ("POST", "OPTIONS", "PUT", "PATCH", "DELETE", "TRACE", "CONNECT"):
            self.request(method=method, status=405)
        for headers in [{"Host": "localhost"}, {"Origin": "https://other.example"},
                        {"Sec-Fetch-Site": "cross-site"}, {"Content-Length": "1"}]:
            self.request(headers=headers, status=403)
        self.request(bare=True, status=404)
        self.request("/s/old" + self.path, bare=True, status=404)
        for path in ("/../" + self.path, "/%2e%2e/x", "/%252f", "/a\\b", "/%00", "/ar/report",
                     "/api/not-found", self.large + "?other", "//ar/content/catalog.json"):
            self.request(path, status=404)
        with socket.create_connection((self.url.hostname, self.url.port), timeout=3) as conn:
            conn.sendall(f"GET {self.url.path}{self.path} HTTP/1.1\r\nHost: {self.url.netloc}\r\nHost: x\r\n\r\n".encode())
            self.assertTrue(conn.recv(100).startswith(b"HTTP/1.1 400"))


if __name__ == "__main__":
    unittest.main()
