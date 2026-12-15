"""Local HTTP regression checks for relocatable AR hosting and FTC delivery."""
from http.client import HTTPConnection
import json
from pathlib import Path
import sys
import tempfile
from unittest.mock import patch
import threading

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import serve


def request(port, path, method="HEAD", headers=None):
    connection = HTTPConnection("127.0.0.1", port, timeout=30)
    connection.request(method, path, headers=headers or {})
    response = connection.getresponse()
    body = response.read()
    result = response.status, dict(response.getheaders()), body
    connection.close()
    return result


def main():
    server = serve.ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    port = server.server_address[1]
    try:
        with tempfile.TemporaryDirectory() as tmp, patch.object(serve, "AR_ROOT", Path(tmp).resolve()):
            for ext, expected in {
                "ktx2": "image/ktx2", "hdr": "application/octet-stream",
                "mjs": "text/javascript; charset=utf-8", "woff2": "font/woff2",
                "mp3": "audio/mpeg", "ogg": "audio/ogg", "wav": "audio/wav",
            }.items():
                name = "fixture." + ext
                (serve.AR_ROOT / name).write_bytes(b"stage")
                for prefix in ("/ar/", "/4dgs/"):
                    status, headers, body = request(port, prefix + name, "GET")
                    assert (status, headers.get("Content-Type"), body) == (200, expected, b"stage"), name
        etags = set()
        for prefix in ("/ar", "/4dgs"):
            status, headers, _ = request(port, prefix + "?content=cube")
            assert status == 308 and headers["Location"] == prefix + "/?content=cube"
            status, headers, body = request(port, prefix + "/", "GET")
            assert status == 200 and b'src="./entry.js"' in body and b'src="/ar/' not in body
            assert "camera=(self)" in headers.get("Permissions-Policy", "")
            for module in ("entry.js", "experience.js"):
                status, headers, _ = request(port, prefix + "/" + module)
                assert status == 200 and headers["Content-Type"].startswith("text/javascript")
            status, _, body = request(port, prefix + "/content/catalog.json", "GET")
            catalog = json.loads(body)
            assert status == 200 and catalog["defaultContent"] == "id01"
            status, headers, _ = request(port, prefix + "/app.js")
            assert status == 200 and headers["Content-Type"].startswith("text/javascript")
            assert headers.get("ETag")
            status, _, body = request(port, prefix + "/app.js", "GET", {"If-None-Match": headers["ETag"]})
            assert status == 304 and not body, "Unchanged runtime modules must revalidate without downloading again"
            status, headers, _ = request(port, prefix + "/content/id01/model.ftc")
            assert status == 200 and headers["Content-Type"] == "application/octet-stream"
            etags.add(headers["ETag"])
            status, headers, body = request(port, prefix + "/content/id01/model.ftc", "GET", {"Range": "bytes=0-1023"})
            assert status == 206 and len(body) == 1024 and headers["Content-Range"].startswith("bytes 0-1023/")
            status, _, _ = request(port, prefix + "/missing.js")
            assert status == 404
            for asset, mime in (
                ("content/objects/yes_hand/yes_hand.ply", "application/octet-stream"),
                ("content/objects/yes_hand/yes_hand.obj", "text/plain"),
                ("vendor/objects/hand_landmarker.task", "application/octet-stream"),
                ("vendor/objects/wasm/vision_wasm_internal.wasm", "application/wasm"),
            ):
                status, headers, _ = request(port, f"{prefix}/{asset}")
                assert status == 200 and headers["Content-Type"].startswith(mime), asset
        assert len(etags) == 1
        status, headers, _ = request(port, "/ID01.ftc")
        assert status == 200 and headers["ETag"] in etags
        status, _, body = request(port, "/", "GET")
        assert status == 200 and b'ar/content/id01/model.ftc' in body
        print("Relocatable AR routes, catalog, FTC ETag/Range and compatibility alias: PASS")
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


if __name__ == "__main__":
    main()
