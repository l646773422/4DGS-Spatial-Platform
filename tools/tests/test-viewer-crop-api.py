"""HTTP API tests for GSSEQ point-cloud crop export and security redlines."""
from http.client import HTTPConnection
import json
import math
from pathlib import Path
import struct
import sys
from tempfile import TemporaryDirectory
import threading
import unittest
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
import serve
from show_store import ShowStore


def build_ply_frame(n: int, low_alpha_count: int = 0) -> bytes:
    fields = ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity", "scale_0", "scale_1", "scale_2",
              "rot_0", "rot_1", "rot_2", "rot_3"]
    header = ("\n".join([
        "ply",
        "format binary_little_endian 1.0",
        f"element vertex {n}",
        *[f"property float {f}" for f in fields],
        "end_header",
        "",
    ])).encode("ascii")
    chunks = [header]
    for i in range(n):
        t = i / max(1, n - 1)
        opa = -3.0 if i < low_alpha_count else 3.0
        ls = math.log(0.005 + 0.015 * t)
        chunks.append(struct.pack(
            "<14f",
            -0.5 + t, ((i * 29) % 100) / 100.0, ((i * 47) % 100) / 100.0 - 0.5,
            0.5, 0.2, -0.3, opa, ls, ls, ls, 1.0, 0.0, 0.0, 0.0,
        ))
    return b"".join(chunks)


def build_gsseq_v1(counts: list[tuple[int, int]]) -> bytes:
    frame_bufs = [build_ply_frame(n, low) for n, low in counts]
    reserved_start = 4096
    cursor = reserved_start
    frames = []
    padded = []
    for idx, ((n, _), buf) in enumerate(zip(counts, frame_bufs)):
        frames.append({"sourceFrame": 10 + idx * 2, "offset": cursor, "byteLength": len(buf), "points": n})
        nxt = (cursor + len(buf) + 7) & ~7
        padded.append(buf + b"\x00" * (nxt - cursor - len(buf)))
        cursor = nxt
    hdr_json = json.dumps({
        "version": 1, "codec": "ply", "compression": "none", "name": "api-test", "fps": 25,
        "frameCount": len(frames), "frames": frames,
    }).encode("utf-8")
    hdr_buf = hdr_json.ljust(reserved_start - 8, b" ")
    return b"GSEQ" + struct.pack("<I", len(hdr_buf)) + hdr_buf + b"".join(padded)


def request(port: int, path: str, method: str = "GET", headers: dict | None = None, body: bytes | None = None):
    conn = HTTPConnection("127.0.0.1", port, timeout=60)
    try:
        conn.request(method, path, body=body, headers=headers or {})
        resp = conn.getresponse()
        return resp.status, dict(resp.getheaders()), resp.read()
    finally:
        conn.close()


class ViewerCropApiTest(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory(prefix="viewer-crop-api-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()

        class QuietHandler(serve.Handler):
            def log_message(self, *args):
                pass

        self.server = serve.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        self.server.shows = ShowStore(self.root, ar_root=ROOT / "ar", edit_token="a" * 32)
        self.server.crop_export_root = self.root
        self.thread = threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True)
        self.thread.start()
        self.addCleanup(self.thread.join)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.port = self.server.server_address[1]

        # Seed a local-media sequence and a dist .gsseq file
        self.sample_bytes = build_gsseq_v1([(300, 100), (140, 20)])
        media_dir = self.root / "local-media" / "sequences" / "sample-v1"
        media_dir.mkdir(parents=True)
        (media_dir / "actor.gsseq").write_bytes(self.sample_bytes)

        dist_dir = self.root / "dist"
        dist_dir.mkdir(parents=True)
        (dist_dir / "sample_dist.gsseq").write_bytes(self.sample_bytes)

    def post_json(self, payload: dict, extra_headers: dict | None = None):
        headers = {"Content-Type": "application/json", **(extra_headers or {})}
        return request(self.port, "/api/viewer/crop-export", "POST", headers, json.dumps(payload).encode("utf-8"))

    def test_local_media_export_and_preview(self):
        status, _, body = self.post_json({
            "sourceMediaId": "sample-v1",
            "mode": "budget",
            "maxPoints": 180,
            "outputTarget": "local-media",
            "outputName": "sample-v1-max180",
        })
        self.assertEqual(status, 201, body)
        res = json.loads(body)
        self.assertTrue(res["ok"])
        self.assertEqual(res["outputTarget"], "local-media")
        self.assertEqual(res["outputMediaId"], "sample-v1-max180")
        self.assertEqual(res["sourceTotalPoints"], 440)
        self.assertEqual(res["croppedTotalPoints"], 320)  # 180 + 140
        self.assertEqual(res["sourceFirstFramePoints"], 300)
        self.assertEqual(res["croppedFirstFramePoints"], 180)
        self.assertEqual(res["frameCount"], 2)
        self.assertGreater(res["outputBytes"], 4096)

        out_file = self.root / "local-media" / "sequences" / "sample-v1-max180" / "actor.gsseq"
        manifest_file = out_file.with_name("manifest.json")
        self.assertTrue(out_file.is_file())
        self.assertTrue(manifest_file.is_file())

        # Immediately discoverable via /api/local-media and streamable via HTTP 206 Range
        st, _, listing_raw = request(self.port, "/api/local-media")
        self.assertEqual(st, 200)
        ids = [row["id"] for row in json.loads(listing_raw)["sequences"]]
        self.assertIn("sample-v1-max180", ids)

        st, headers, chunk = request(self.port, res["previewUrl"], "GET", {"Range": "bytes=0-7"})
        self.assertEqual(st, 206)
        self.assertEqual(chunk[:4], b"GSEQ")

        # Re-exporting same name without overwrite -> 409 TARGET_EXISTS with suggestedName
        st2, _, body2 = self.post_json({
            "sourceMediaId": "sample-v1",
            "mode": "budget",
            "maxPoints": 180,
            "outputTarget": "local-media",
            "outputName": "sample-v1-max180",
        })
        self.assertEqual(st2, 409)
        err2 = json.loads(body2)
        self.assertEqual(err2["code"], "TARGET_EXISTS")
        self.assertTrue(err2.get("suggestedName"))

        # Self-overwrite always rejected (even with overwrite=True)
        st3, _, body3 = self.post_json({
            "sourceMediaId": "sample-v1",
            "mode": "budget",
            "maxPoints": 180,
            "outputTarget": "local-media",
            "outputName": "sample-v1",
            "overwrite": True,
        })
        self.assertEqual(st3, 400)
        self.assertEqual(json.loads(body3)["code"], "SAME_PATH")

    def test_dist_source_and_upload_and_preview_registry(self):
        # 1. Server-side dist/ source -> dist/cropped/
        status, _, body = self.post_json({
            "sourcePath": "dist/sample_dist.gsseq",
            "mode": "alpha",
            "minAlpha": 0.1,
            "outputTarget": "dist",
            "outputName": "sample_dist_alpha.gsseq",
        })
        self.assertEqual(status, 201, body)
        res = json.loads(body)
        self.assertEqual(res["relativePath"], "dist/cropped/sample_dist_alpha.gsseq")
        self.assertEqual(res["croppedFirstFramePoints"], 200)
        self.assertEqual(res["croppedTotalPoints"], 320)  # (300-100) + (140-20)
        self.assertTrue((self.root / "dist" / "cropped" / "sample_dist_alpha.gsseq").is_file())

        # Range preview via /api/viewer/exported/<id>
        st, _, chunk = request(self.port, res["previewUrl"], "GET", {"Range": "bytes=0-3"})
        self.assertEqual(st, 206)
        self.assertEqual(chunk, b"GSEQ")

        # Unknown export token -> 404
        st_bad, _, _ = request(self.port, "/api/viewer/exported/" + "0" * 24)
        self.assertEqual(st_bad, 404)

        # 2. Direct binary upload (simulating drag-drop / local file picker in browser)
        cfg = {
            "mode": "budget",
            "maxPoints": 150,
            "startFrame": 1,
            "endFrame": 1,
            "outputTarget": "dist",
            "outputName": "uploaded_cropped.gsseq",
            "sourceFileName": "local.gsseq",
        }
        st_up, _, body_up = request(
            self.port,
            "/api/viewer/crop-export",
            "POST",
            {
                "Content-Type": "application/octet-stream",
                "X-Crop-Config": quote(json.dumps(cfg)),
            },
            self.sample_bytes,
        )
        self.assertEqual(st_up, 201, body_up)
        res_up = json.loads(body_up)
        self.assertEqual(res_up["frameCount"], 1)
        self.assertEqual(res_up["croppedFirstFramePoints"], 150)
        self.assertTrue((self.root / "dist" / "cropped" / "uploaded_cropped.gsseq").is_file())

        # 3. Moment-matching merge mode via JSON API (explicit CPU jobs passthrough + auto GPU backend)
        st_m, _, body_m = self.post_json({
            "sourcePath": "dist/sample_dist.gsseq",
            "mode": "merge",
            "backend": "cpu",
            "maxPoints": 160,
            "jobs": 2,
            "outputTarget": "dist",
            "outputName": "sample_dist_merge160.gsseq",
        })
        self.assertEqual(st_m, 201, body_m)
        res_m = json.loads(body_m)
        self.assertEqual(res_m["mode"], "merge")
        self.assertEqual(res_m["backendUsed"], "cpu")
        self.assertEqual(res_m["jobs"], 2)
        self.assertEqual(res_m["croppedFirstFramePoints"], 160)
        self.assertEqual(res_m["croppedTotalPoints"], 160 + 140)
        self.assertTrue((self.root / "dist" / "cropped" / "sample_dist_merge160.gsseq").is_file())

        # Default backend=auto automatically uses GPU when available (or gracefully falls back to CPU)
        st_auto, _, body_auto = self.post_json({
            "sourcePath": "dist/sample_dist.gsseq",
            "mode": "merge",
            "maxPoints": 160,
            "outputTarget": "dist",
            "outputName": "sample_dist_merge160_auto.gsseq",
        })
        self.assertEqual(st_auto, 201, body_auto)
        res_auto = json.loads(body_auto)
        self.assertEqual(res_auto["backendRequested"], "auto")
        self.assertIn(res_auto["backendUsed"], ("gpu", "cpu"))
        self.assertEqual(res_auto["croppedFirstFramePoints"], 160)
        self.assertEqual(res_auto["croppedTotalPoints"], 160 + 140)
        self.assertTrue((self.root / "dist" / "cropped" / "sample_dist_merge160_auto.gsseq").is_file())

        # Invalid backend rejected with 400
        for bad_backend in ("tpu", "metal", 123):
            st_bb, _, _ = self.post_json({
                "sourcePath": "dist/sample_dist.gsseq",
                "mode": "merge",
                "backend": bad_backend,
                "maxPoints": 160,
                "outputTarget": "dist",
                "outputName": "bad_backend.gsseq",
            })
            self.assertEqual(st_bb, 400)

        # Invalid jobs rejected with 400
        for bad_jobs in (0, -2, 65, True, "abc"):
            st_bj, _, _ = self.post_json({
                "sourcePath": "dist/sample_dist.gsseq",
                "mode": "merge",
                "maxPoints": 160,
                "jobs": bad_jobs,
                "outputTarget": "dist",
                "outputName": "bad_jobs.gsseq",
            })
            self.assertEqual(st_bj, 400)

    def test_security_and_boundary_errors(self):
        # Cross-origin CSRF blocked
        st, _, _ = self.post_json(
            {"sourceMediaId": "sample-v1", "mode": "budget", "maxPoints": 100},
            {"Origin": "http://evil.invalid"},
        )
        self.assertEqual(st, 403)

        # Path traversal & disallowed roots blocked
        for bad_src in (
            "../serve.py",
            "dist/../../etc/passwd",
            "ar/viewer/app.js",
            "C:/Windows/win.ini",
            "/etc/passwd",
            ".git/config",
        ):
            st, _, body = self.post_json({"sourcePath": bad_src, "mode": "budget", "maxPoints": 100})
            self.assertEqual(st, 400, f"Expected 400 for {bad_src}, got {st}: {body}")

        for bad_out in ("../escape.gsseq", "sub/file.gsseq", "con.gsseq", ".hidden.gsseq"):
            st, _, body = self.post_json({
                "sourcePath": "dist/sample_dist.gsseq",
                "mode": "budget",
                "maxPoints": 100,
                "outputTarget": "dist",
                "outputName": bad_out,
            })
            self.assertEqual(st, 400, f"Expected 400 for outputName={bad_out}, got {st}: {body}")

        for bad_dir in ("ar/viewer", "../outside", "local-media/sequences/foo"):
            st, _, body = self.post_json({
                "sourcePath": "dist/sample_dist.gsseq",
                "mode": "budget",
                "maxPoints": 100,
                "outputTarget": "dist",
                "outputDir": bad_dir,
                "outputName": "ok.gsseq",
            })
            self.assertEqual(st, 400, f"Expected 400 for outputDir={bad_dir}, got {st}: {body}")

        # Missing source file -> 404
        st, _, body = self.post_json({"sourcePath": "dist/missing.gsseq", "mode": "budget", "maxPoints": 100})
        self.assertEqual(st, 404)
        self.assertEqual(json.loads(body)["code"], "NOT_FOUND")

        # Empty crop (0 points left) -> 400 EMPTY_CROP
        st, _, body = self.post_json({
            "sourcePath": "dist/sample_dist.gsseq",
            "mode": "alpha",
            "minAlpha": 0.999,
            "outputTarget": "dist",
            "outputName": "empty.gsseq",
        })
        self.assertEqual(st, 400)
        self.assertEqual(json.loads(body)["code"], "EMPTY_CROP")
        self.assertFalse((self.root / "dist" / "cropped" / "empty.gsseq").exists())

        # Invalid binary upload (not GSEQ magic) -> 400
        st, _, body = request(
            self.port,
            "/api/viewer/crop-export",
            "POST",
            {
                "Content-Type": "application/octet-stream",
                "X-Crop-Config": quote(json.dumps({"mode": "budget", "maxPoints": 100})),
            },
            b"NOT_A_GSSEQ_FILE_PAYLOAD",
        )
        self.assertEqual(st, 400)
        self.assertEqual(json.loads(body)["code"], "INVALID_INPUT")


if __name__ == "__main__":
    unittest.main(verbosity=2)
