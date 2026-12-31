"""Unit and contract tests for tools/assets/sync-cos-assets.py and cos-assets.manifest.json."""
from __future__ import annotations

import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
import serve

SYNC_SCRIPT = ROOT / "tools" / "assets" / "sync-cos-assets.py"
spec = importlib.util.spec_from_file_location("sync_cos_assets", SYNC_SCRIPT)
sync_mod = importlib.util.module_from_spec(spec)
sys.modules["sync_cos_assets"] = sync_mod
spec.loader.exec_module(sync_mod)


class FakeSdkError(Exception):
    def __init__(self, status: int, message: str = "sensitive signed request token"):
        super().__init__(message)
        self._status = status

    def get_status_code(self) -> int:
        return self._status


class FakeBody:
    def __init__(self, data: bytes):
        self._data = data

    def get_raw_stream(self):
        return io.BytesIO(self._data)


class FakeCosClient:
    def __init__(self):
        self.objects: dict[str, bytes] = {}
        self.meta: dict[str, dict] = {}
        self.put_calls: list[str] = []
        self.head_calls: list[str] = []
        self.get_calls: list[str] = []
        self.corrupt_key: str | None = None
        self.fail_put: bool = False

    def head_object(self, Bucket, Key, **kwargs):
        self.head_calls.append(Key)
        if Key not in self.objects:
            raise FakeSdkError(404)
        headers = {"Content-Length": str(len(self.objects[Key]))}
        if Key in self.meta and "sha256" in self.meta[Key]:
            headers["x-cos-meta-sha256"] = self.meta[Key]["sha256"]
        return headers

    def put_object(self, Bucket, Key, Body, **kwargs):
        if self.fail_put:
            raise FakeSdkError(403, "Authorization: q-sign-algorithm=sha1&q-ak=SECRET_VALUE")
        raw = Body.read() if hasattr(Body, "read") else bytes(Body)
        self.objects[Key] = raw
        self.meta[Key] = dict(kwargs.get("Metadata") or {})
        self.put_calls.append(Key)
        return {"ETag": '"fake"'}

    def get_object(self, Bucket, Key, **kwargs):
        self.get_calls.append(Key)
        if Key not in self.objects:
            raise FakeSdkError(404)
        data = self.objects[Key]
        if self.corrupt_key == Key:
            data = b"CORRUPTED" + data[9:]
        return {"Body": FakeBody(data)}


def _make_manifest(files: dict[str, tuple[str, bytes]], prefix: str = "4d-editing/repo-assets") -> dict:
    entries = []
    for rel, (profile, payload) in sorted(files.items()):
        digest = hashlib.sha256(payload).hexdigest()
        entries.append({
            "path": rel,
            "profile": profile,
            "bytes": len(payload),
            "sha256": digest,
            "cosKey": sync_mod.build_cos_key(prefix, digest, rel),
        })
    return {
        "schemaVersion": 1,
        "cosPrefix": prefix,
        "profiles": {
            "flagship": "flagship",
            "web": "web",
            "sources": "sources",
            "full": ["flagship", "web"],
            "all": ["flagship", "web", "sources"],
        },
        "files": entries,
        "step2RedundantPaths": [],
    }


class CosAssetsTests(unittest.TestCase):
    def test_real_repo_manifest_is_valid_and_immutable(self):
        manifest_path = ROOT / "tools" / "assets" / "cos-assets.manifest.json"
        manifest = sync_mod.load_manifest(manifest_path)
        self.assertEqual(manifest["cosPrefix"], "4d-editing/repo-assets")
        by_profile = {"flagship": 0, "web": 0, "sources": 0}
        for entry in manifest["files"]:
            by_profile[entry["profile"]] += 1
            self.assertTrue(entry["cosKey"].startswith(f"4d-editing/repo-assets/sha256/{entry['sha256']}/"))
        self.assertEqual(by_profile["flagship"], 16)
        self.assertGreaterEqual(by_profile["web"], 120)
        self.assertEqual(by_profile["sources"], 5)
        self.assertGreaterEqual(len(manifest.get("step2RedundantPaths", [])), 30)
        # Ensure manifest text never embeds secret-like keys.
        raw_text = manifest_path.read_text(encoding="utf-8")
        self.assertNotIn("COS_SECRET_KEY", raw_text)
        self.assertNotIn("COS_SECRET_ID", raw_text)

    def test_manifest_validation_rejects_bad_keys_and_path_traversal(self):
        payload = b"hello-stage-glb"
        valid = _make_manifest({"ar/content/stages/a/premiere/stage.glb": ("flagship", payload)})
        self.assertEqual(len(sync_mod.validate_manifest(valid)["files"]), 1)

        bad_key = json.loads(json.dumps(valid))
        bad_key["files"][0]["cosKey"] = "4d-editing/repo-assets/mutable/stage.glb"
        with self.assertRaises(sync_mod.AssetSyncError):
            sync_mod.validate_manifest(bad_key)

        bad_path = json.loads(json.dumps(valid))
        bad_path["files"][0]["path"] = "../escape.glb"
        with self.assertRaises(sync_mod.AssetSyncError):
            sync_mod.validate_manifest(bad_path)

        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(sync_mod.AssetSyncError):
                sync_mod.resolve_safe_dest(Path(tmp), "../../etc/passwd")

    def test_upload_is_idempotent_and_sanitizes_sdk_errors(self):
        assets = {
            "ar/content/stages/a/premiere/stage.glb": ("flagship", b"stage-glb-bytes-123456"),
            "ar/content/id01/model.ftc": ("web", b"ftc-bytes-abcdef"),
        }
        manifest = _make_manifest(assets)
        client = FakeCosClient()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for rel, (_, data) in assets.items():
                p = root / rel
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_bytes(data)

            r1 = sync_mod.upload_assets(manifest, root, profile="full", workers=2, client=client, bucket="b-123")
            self.assertEqual((r1["uploaded"], r1["skipped"]), (2, 0))
            self.assertEqual(len(client.put_calls), 2)

            # Second run must skip everything via head_object.
            r2 = sync_mod.upload_assets(manifest, root, profile="full", workers=2, client=client, bucket="b-123")
            self.assertEqual((r2["uploaded"], r2["skipped"]), (0, 2))
            self.assertEqual(len(client.put_calls), 2)

            # Error sanitization: never leak SDK signed strings.
            client2 = FakeCosClient()
            client2.fail_put = True
            with self.assertRaises(sync_mod.AssetSyncError) as ctx:
                sync_mod.upload_assets(manifest, root, profile="flagship", workers=1, client=client2, bucket="b-123")
            self.assertNotIn("SECRET_VALUE", str(ctx.exception))
            self.assertIn("HTTP 403", str(ctx.exception))

    def test_pull_private_sdk_atomic_and_corruption_cleanup(self):
        assets = {
            "ar/content/stages/a/premiere/stage.glb": ("flagship", b"0123456789ABCDEF" * 4),
            "tools/stages/font-source/test.ttf": ("sources", b"FONT_BYTES_XYZ"),
        }
        manifest = _make_manifest(assets)
        client = FakeCosClient()
        for entry in manifest["files"]:
            rel = entry["path"]
            client.objects[entry["cosKey"]] = assets[rel][1]

        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp)
            # Pull flagship via private SDK
            res1 = sync_mod.pull_assets(
                manifest, dest, profile="flagship", dest=dest, workers=2, client=client, bucket="b-123"
            )
            self.assertEqual(res1["mode"], "cos-sdk")
            self.assertEqual((res1["downloaded"], res1["skipped"]), (1, 0))
            self.assertEqual((dest / "ar/content/stages/a/premiere/stage.glb").read_bytes(), assets["ar/content/stages/a/premiere/stage.glb"][1])

            # Second pull must skip without hitting COS get_object again.
            prev_gets = len(client.get_calls)
            res2 = sync_mod.pull_assets(
                manifest, dest, profile="flagship", dest=dest, workers=2, client=client, bucket="b-123"
            )
            self.assertEqual((res2["downloaded"], res2["skipped"]), (0, 1))
            self.assertEqual(len(client.get_calls), prev_gets)

            # Corrupt remote payload must fail SHA-256 check and leave no .part file or target.
            src_entry = next(e for e in manifest["files"] if e["profile"] == "sources")
            client.corrupt_key = src_entry["cosKey"]
            with self.assertRaises(sync_mod.AssetSyncError):
                sync_mod.pull_assets(
                    manifest, dest, profile="sources", dest=dest, workers=1, client=client, bucket="b-123"
                )
            self.assertFalse((dest / src_entry["path"]).exists())
            leftover_parts = list(dest.rglob("*.part.*"))
            self.assertEqual(leftover_parts, [])

    def test_pull_public_https_mirror_routing(self):
        payload = b"PUBLIC_HTTPS_STAGE_PAYLOAD_999"
        assets = {"ar/content/stages/p/premiere/stage.glb": ("flagship", payload)}
        manifest = _make_manifest(assets)
        cos_key = manifest["files"][0]["cosKey"]
        served = {"/" + cos_key: payload}

        class MirrorHandler(BaseHTTPRequestHandler):
            def do_GET(self):
                data = served.get(self.path)
                if data is None:
                    self.send_response(404)
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, format, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), MirrorHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            base_url = f"http://127.0.0.1:{server.server_address[1]}"
            with tempfile.TemporaryDirectory() as tmp:
                dest = Path(tmp)
                res = sync_mod.pull_assets(
                    manifest, dest, profile="flagship", dest=dest, workers=1, base_url=base_url
                )
                self.assertEqual(res["mode"], "public-https")
                self.assertEqual((res["downloaded"], res["skipped"]), (1, 0))
                chk = sync_mod.check_assets(manifest, dest, profile="flagship", dest=dest)
                self.assertTrue(chk["ok"])
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_check_common_repo_fallback_and_serve_startup_notice(self):
        payload = b"FALLBACK_ASSET_BYTES"
        assets = {"ar/content/stages/f/premiere/stage.glb": ("flagship", payload)}
        manifest = _make_manifest(assets)

        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            wt = base / "worktree"
            common = base / "main-repo"
            wt.mkdir()
            (common / "ar/content/stages/f/premiere").mkdir(parents=True)
            (common / "ar/content/stages/f/premiere/stage.glb").write_bytes(payload)

            # Without common-repo fallback, worktree check fails.
            r_fail = sync_mod.check_assets(manifest, wt, profile="flagship", allow_common_repo=False)
            self.assertFalse(r_fail["ok"])
            self.assertEqual(r_fail["missing"], ["ar/content/stages/f/premiere/stage.glb"])

            # With common-repo fallback mocked to common, check passes.
            orig_resolver = sync_mod.resolve_git_common_repo_root
            sync_mod.resolve_git_common_repo_root = lambda _p: common
            try:
                r_ok = sync_mod.check_assets(manifest, wt, profile="flagship", allow_common_repo=True)
                self.assertTrue(r_ok["ok"])
                self.assertEqual((r_ok["ok_local"], r_ok["ok_common"]), (0, 1))
            finally:
                sync_mod.resolve_git_common_repo_root = orig_resolver

            # serve.py startup notice: warns when missing, silent when present.
            (wt / "tools/assets").mkdir(parents=True)
            (wt / "tools/assets/cos-assets.manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            notice_missing = serve.check_cos_assets_startup_notice(wt)
            self.assertIsNotNone(notice_missing)
            self.assertIn("sync-cos-assets.py pull --profile full", notice_missing)

            (wt / "ar/content/stages/f/premiere").mkdir(parents=True)
            (wt / "ar/content/stages/f/premiere/stage.glb").write_bytes(payload)
            self.assertIsNone(serve.check_cos_assets_startup_notice(wt))


if __name__ == "__main__":
    unittest.main()
