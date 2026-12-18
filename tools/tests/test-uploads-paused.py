"""Uploads are closed by default; existing content remains readable."""
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import threading
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
import serve

spec = importlib.util.spec_from_file_location("upload_checks", Path(__file__).with_name("test-uploads.py"))
checks = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checks)


def main():
    with tempfile.TemporaryDirectory() as directory, patch.object(serve, "UPLOAD_ROOT", Path(directory) / "uploads"):
        server = serve.ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        port = server.server_address[1]
        try:
            for prefix in ("/ar", "/4dgs"):
                status, _, body = checks.request(port, prefix + "/api/uploads")
                assert status == 200 and json.loads(body)["enabled"] is False
                with patch.object(serve, "validate_and_calibrate", side_effect=AssertionError("Disabled upload was parsed")):
                    status, _, body = checks.request(port, prefix + "/api/uploads", "POST", b"FTC1ignored", {"Content-Type": "application/octet-stream", "X-File-Name": "test.ftc"})
                assert status == 403 and "已暂停" in json.loads(body)["error"]
            assert not serve.UPLOAD_ROOT.exists(), "Disabled uploads must not create stored content"
            assert b'uploadLink' not in checks.request(port, "/")[2]
            for prefix in ("/ar", "/4dgs"):
                assert b'href="./upload/"' not in checks.request(port, prefix + "/")[2]
            # Create one small existing item through the explicitly enabled path,
            # then close uploads and verify that catalog/config/model still work.
            server.uploads_enabled = True
            payload = checks.fixture()
            status, _, body = checks.request(port, "/ar/api/uploads", "POST", payload, {"Content-Type": "application/octet-stream", "X-File-Name": "existing.ftc"})
            assert status == 201, body
            item = json.loads(body)
            server.uploads_enabled = False
            assert checks.request(port, item["downloadUrl"])[2] == payload
            for prefix in ("/ar", "/4dgs"):
                catalog = json.loads(checks.request(port, prefix + "/content/catalog.json")[2])
                assert any(entry["id"] == item["item"]["id"] for entry in catalog["items"])
                assert checks.request(port, prefix + "/uploads/" + item["item"]["id"] + "/config.json")[0] == 200
            print("PASS: uploads disabled by default on both aliases, no parsing/writes, no upload links and existing catalog/config/model reads preserved")
        finally:
            server.shutdown()
            server.server_close()
            thread.join()


if __name__ == "__main__":
    main()
