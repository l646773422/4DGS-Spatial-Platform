"""Unit and contract tests for tools/assets/sync-cos-assets.py, install-git-hooks.py, and cos-assets.manifest.json."""
from __future__ import annotations

import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import subprocess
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

HOOKS_SCRIPT = ROOT / "tools" / "assets" / "install-git-hooks.py"
hspec = importlib.util.spec_from_file_location("install_git_hooks", HOOKS_SCRIPT)
hooks_mod = importlib.util.module_from_spec(hspec)
sys.modules["install_git_hooks"] = hooks_mod
hspec.loader.exec_module(hooks_mod)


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
        self.list_calls: list[str] = []
        self.delete_calls: list[str] = []
        self.corrupt_key: str | None = None
        self.fail_put: bool = False
        self.fail_put_key: str | None = None
        self.head_size_override: dict[str, int] = {}
        self.list_page_size: int = 2

    def head_object(self, Bucket, Key, **kwargs):
        self.head_calls.append(Key)
        if Key not in self.objects:
            raise FakeSdkError(404)
        size = self.head_size_override.get(Key, len(self.objects[Key]))
        headers = {"Content-Length": str(size)}
        if Key in self.meta and "sha256" in self.meta[Key]:
            headers["x-cos-meta-sha256"] = self.meta[Key]["sha256"]
        return headers

    def put_object(self, Bucket, Key, Body, **kwargs):
        if self.fail_put or (self.fail_put_key and self.fail_put_key in Key):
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

    def list_objects(self, Bucket, Prefix="", Marker="", MaxKeys=1000, **kwargs):
        self.list_calls.append(f"{Prefix}|{Marker}")
        keys = sorted(k for k in self.objects if k.startswith(Prefix) and k > Marker)
        page_keys = keys[: self.list_page_size]
        truncated = len(keys) > len(page_keys)
        return {
            "Contents": [
                {
                    "Key": k,
                    "Size": str(len(self.objects[k])),
                    "LastModified": "2027-01-01T00:00:00.000Z",
                }
                for k in page_keys
            ],
            "IsTruncated": "true" if truncated else "false",
            "NextMarker": page_keys[-1] if truncated and page_keys else "",
        }

    def delete_object(self, Bucket, Key, **kwargs):
        self.delete_calls.append(Key)
        raise AssertionError("delete_object must never be called by lifecycle commands")


def _make_manifest(files: dict[str, tuple[str, bytes]], prefix: str = "4d-editing/repo-assets") -> dict:
    entries = []
    for rel, (profile, payload) in sorted(files.items(), key=lambda kv: (kv[1][0], kv[0])):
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


def _git(repo: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", "-C", str(repo), *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=True,
    )


def _init_temp_git_repo(repo: Path) -> None:
    _git(repo, "init")
    _git(repo, "config", "user.name", "Test User")
    _git(repo, "config", "user.email", "test@example.com")


class CosAssetsTests(unittest.TestCase):
    def test_real_repo_manifest_is_valid_and_immutable(self):
        manifest_path = ROOT / "tools" / "assets" / "cos-assets.manifest.json"
        manifest = sync_mod.load_manifest(manifest_path)
        self.assertEqual(manifest["cosPrefix"], "4d-editing/repo-assets")
        by_profile = {"flagship": 0, "web": 0, "sources": 0, "actors": 0}
        for entry in manifest["files"]:
            by_profile[entry["profile"]] += 1
            self.assertTrue(entry["cosKey"].startswith(f"4d-editing/repo-assets/sha256/{entry['sha256']}/"))
        self.assertEqual(by_profile["flagship"], 16)
        self.assertGreaterEqual(by_profile["web"], 120)
        self.assertEqual(by_profile["sources"], 5)
        self.assertEqual(by_profile["actors"], 3)
        self.assertEqual(len(sync_mod.select_entries(manifest, "all")), 148)
        self.assertEqual(len(sync_mod.select_entries(manifest, "actors")), 3)
        self.assertEqual(len(sync_mod.select_entries(manifest, "full")), 151)
        self.assertEqual(manifest.get("step2RedundantPaths", []), [])
        raw_text = manifest_path.read_text(encoding="utf-8")
        self.assertNotIn("COS_SECRET_KEY", raw_text)
        self.assertNotIn("COS_SECRET_ID", raw_text)

    def test_unity_sync_script_matches_cos_manifest_and_has_no_hardcoded_drive(self):
        ps1_path = ROOT / "unity" / "sync-lumina-bundle.ps1"
        ps1_text = ps1_path.read_text(encoding="utf-8")

        # Must not contain hardcoded local machine drive paths.
        self.assertNotRegex(ps1_text, r"[A-Za-z]:\\Projects\\i3DV")
        self.assertNotRegex(ps1_text, r"[A-Za-z]:\\Users\\")
        # -AutoSyncCos must pull both flagship and actors profiles.
        self.assertIn('@("flagship", "actors")', ps1_text)

        # Parse $flagshipShows from unity/sync-lumina-bundle.ps1.
        m_shows = re.search(r"\$flagshipShows\s*=\s*@\((.*?)\)", ps1_text, re.DOTALL)
        self.assertIsNotNone(m_shows, "Failed to parse $flagshipShows from sync-lumina-bundle.ps1")
        flagship_shows = re.findall(r'"([a-z0-9-]+)"', m_shows.group(1))
        self.assertEqual(len(flagship_shows), 8)

        # Parse cross-stage HDR mapping switch ($hdrStageId = switch ($stageId) { ... }).
        m_hdr = re.search(r"\$hdrStageId\s*=\s*switch\s*\(\$stageId\)\s*\{(.*?)\n\s*\}", ps1_text, re.DOTALL)
        self.assertIsNotNone(m_hdr, "Failed to parse $hdrStageId switch from sync-lumina-bundle.ps1")
        hdr_overrides = dict(re.findall(r'"([a-z0-9-]+)"\s*\{\s*"([a-z0-9-]+)"\s*\}', m_hdr.group(1)))
        self.assertIn("basketball-arena", hdr_overrides)

        expected_flagship = set()
        for stage in flagship_shows:
            expected_flagship.add(f"ar/content/stages/{stage}/premiere/stage.glb")
            hdr_stage = hdr_overrides.get(stage, stage)
            expected_flagship.add(f"ar/content/stages/{hdr_stage}/premiere/house.hdr")

        # Parse $bundledActors from unity/sync-lumina-bundle.ps1.
        m_actors = re.search(r"\$bundledActors\s*=\s*@\((.*?)\n\)", ps1_text, re.DOTALL)
        self.assertIsNotNone(m_actors, "Failed to parse $bundledActors from sync-lumina-bundle.ps1")
        actor_files = re.findall(r'file\s*=\s*"([^"]+\.gsseq)"', m_actors.group(1))
        self.assertEqual(len(actor_files), 3)
        expected_actors = {f"dist/{name}" for name in actor_files}

        manifest = sync_mod.load_manifest(ROOT / "tools" / "assets" / "cos-assets.manifest.json")
        actual_flagship = {e["path"] for e in sync_mod.select_entries(manifest, "flagship")}
        actual_actors = {e["path"] for e in sync_mod.select_entries(manifest, "actors")}

        self.assertEqual(actual_flagship, expected_flagship)
        self.assertEqual(actual_actors, expected_actors)

        # build-lumina.ps1 must expose [switch]$AutoSyncCos and pass it through to sync-lumina-bundle.ps1.
        build_ps1_text = (ROOT / "unity" / "build-lumina.ps1").read_text(encoding="utf-8")
        self.assertRegex(build_ps1_text, r"\[switch\]\$AutoSyncCos")
        self.assertIn("AutoSyncCos", build_ps1_text.split("function Invoke-BundleSync", 1)[1].split("if ($Action", 1)[0])

    def test_profile_isolation_all_excludes_actors_while_full_includes_actors(self):
        assets = {
            "ar/content/stages/yangshuo-karst/premiere/stage.glb": ("flagship", b"FLAGSHIP_GLB"),
            "ar/content/id01/model.ftc": ("web", b"WEB_FTC"),
            "tools/stages/font-source/test.ttf": ("sources", b"SRC_FONT"),
            "dist/DH_Solo_PCG_gold_SH0_v4.gsseq": ("actors", b"ACTOR_GSSEQ_HEAVY"),
        }
        manifest = _make_manifest(assets)
        client = FakeCosClient()
        for e in manifest["files"]:
            client.objects[e["cosKey"]] = assets[e["path"]][1]

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # --profile all pulls flagship + web + sources, NOT actors.
            r_all = sync_mod.pull_assets(manifest, root, profile="all", client=client, bucket="b-123")
            self.assertEqual(r_all["downloaded"], 3)
            self.assertFalse((root / "dist/DH_Solo_PCG_gold_SH0_v4.gsseq").exists())

            # status --profile all is clean even without actors present locally.
            st_all = sync_mod.status_assets(manifest, root, profile="all")
            self.assertTrue(st_all["clean"])
            self.assertEqual(st_all["counts"]["ok"], 3)

            # --profile actors pulls ONLY the opt-in actor.
            r_actors = sync_mod.pull_assets(manifest, root, profile="actors", client=client, bucket="b-123")
            self.assertEqual(r_actors["downloaded"], 1)
            self.assertTrue((root / "dist/DH_Solo_PCG_gold_SH0_v4.gsseq").is_file())

            # check --profile full verifies all 4 entries.
            chk = sync_mod.check_assets(manifest, root, profile="full")
            self.assertTrue(chk["ok"])
            self.assertEqual(chk["total"], 4)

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

            r2 = sync_mod.upload_assets(manifest, root, profile="full", workers=2, client=client, bucket="b-123")
            self.assertEqual((r2["uploaded"], r2["skipped"]), (0, 2))
            self.assertEqual(len(client.put_calls), 2)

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
            res1 = sync_mod.pull_assets(
                manifest, dest, profile="flagship", dest=dest, workers=2, client=client, bucket="b-123"
            )
            self.assertEqual(res1["mode"], "cos-sdk")
            self.assertEqual((res1["downloaded"], res1["skipped"]), (1, 0))
            self.assertEqual(
                (dest / "ar/content/stages/a/premiere/stage.glb").read_bytes(),
                assets["ar/content/stages/a/premiere/stage.glb"][1],
            )

            prev_gets = len(client.get_calls)
            res2 = sync_mod.pull_assets(
                manifest, dest, profile="flagship", dest=dest, workers=2, client=client, bucket="b-123"
            )
            self.assertEqual((res2["downloaded"], res2["skipped"]), (0, 1))
            self.assertEqual(len(client.get_calls), prev_gets)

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

            r_fail = sync_mod.check_assets(manifest, wt, profile="flagship", allow_common_repo=False)
            self.assertFalse(r_fail["ok"])
            self.assertEqual(r_fail["missing"], ["ar/content/stages/f/premiere/stage.glb"])

            orig_resolver = sync_mod.resolve_git_common_repo_root
            sync_mod.resolve_git_common_repo_root = lambda _p: common
            try:
                r_ok = sync_mod.check_assets(manifest, wt, profile="flagship", allow_common_repo=True)
                self.assertTrue(r_ok["ok"])
                self.assertEqual((r_ok["ok_local"], r_ok["ok_common"]), (0, 1))
            finally:
                sync_mod.resolve_git_common_repo_root = orig_resolver

            (wt / "tools/assets").mkdir(parents=True)
            (wt / "tools/assets/cos-assets.manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            notice_missing = serve.check_cos_assets_startup_notice(wt)
            self.assertIsNotNone(notice_missing)
            self.assertIn("sync-cos-assets.py pull --profile full", notice_missing)

            (wt / "ar/content/stages/f/premiere").mkdir(parents=True)
            (wt / "ar/content/stages/f/premiere/stage.glb").write_bytes(payload)
            self.assertIsNone(serve.check_cos_assets_startup_notice(wt))

    def test_status_detects_all_five_categories(self):
        ok_bytes = b"OK_STAGE_GLB_V1"
        mod_old = b"MOD_STAGE_HDR_V1"
        mod_new = b"MOD_STAGE_HDR_V2_REBAKED"
        miss_bytes = b"MISSING_STAGE_GLB"
        new_blend = b"NEW_UNTRACKED_BLEND_SOURCE"

        assets = {
            "ar/content/stages/yangshuo-karst/premiere/stage.glb": ("flagship", ok_bytes),
            "ar/content/stages/yangshuo-karst/premiere/house.hdr": ("flagship", mod_old),
            "ar/content/stages/dunhuang-grotto/premiere/stage.glb": ("flagship", miss_bytes),
        }
        manifest = _make_manifest(assets)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "ar/content/stages/yangshuo-karst/premiere").mkdir(parents=True)
            (root / "ar/content/stages/yangshuo-karst/premiere/stage.glb").write_bytes(ok_bytes)
            (root / "ar/content/stages/yangshuo-karst/premiere/house.hdr").write_bytes(mod_new)
            # Temp/backup files must be ignored by UNTRACKED_NEW scanner.
            (root / "ar/content/stages/yangshuo-karst/premiere/house.hdr.local-bak.20270101").write_bytes(b"bak")
            # Untracked new blend source.
            (root / "tools/stages/sources/yangshuo-karst").mkdir(parents=True)
            (root / "tools/stages/sources/yangshuo-karst/yangshuo-karst.blend").write_bytes(new_blend)
            # Optional environment must be ignored when listed in optional-assets.manifest.json.
            (root / "ar/content/optional-assets.manifest.json").write_text(
                json.dumps({"environments": [{"id": "alps-peak"}]}), encoding="utf-8"
            )
            (root / "ar/content/environments/alps-peak").mkdir(parents=True)
            (root / "ar/content/environments/alps-peak/px.jpg").write_bytes(b"opt-jpg")

            # Stage catalog matches stage.glb, but has old hash for house.hdr -> CATALOG_DRIFT!
            catalog = {
                "schemaVersion": 1,
                "items": [],
                "files": [
                    {
                        "path": "yangshuo-karst/premiere/stage.glb",
                        "bytes": len(ok_bytes),
                        "sha256": hashlib.sha256(ok_bytes).hexdigest(),
                        "license": "yangshuo-karst/LICENSE.txt",
                    },
                    {
                        "path": "yangshuo-karst/premiere/house.hdr",
                        "bytes": len(mod_old),
                        "sha256": hashlib.sha256(mod_old).hexdigest(),
                        "license": "yangshuo-karst/LICENSE.txt",
                    },
                ],
            }
            (root / "ar/content/stages/catalog.json").write_text(json.dumps(catalog), encoding="utf-8")

            st = sync_mod.status_assets(manifest, root, profile="all")
            self.assertFalse(st["clean"])
            self.assertEqual(
                st["counts"],
                {"ok": 1, "modifiedLocal": 1, "missingLocal": 1, "untrackedNew": 1, "catalogDrift": 1},
            )
            self.assertEqual(st["ok"][0]["path"], "ar/content/stages/yangshuo-karst/premiere/stage.glb")
            self.assertEqual(st["modifiedLocal"][0]["path"], "ar/content/stages/yangshuo-karst/premiere/house.hdr")
            self.assertEqual(st["modifiedLocal"][0]["localBytes"], len(mod_new))
            self.assertEqual(st["modifiedLocal"][0]["manifestBytes"], len(mod_old))
            self.assertEqual(st["missingLocal"][0]["path"], "ar/content/stages/dunhuang-grotto/premiere/stage.glb")
            self.assertEqual(
                st["untrackedNew"][0]["path"],
                "tools/stages/sources/yangshuo-karst/yangshuo-karst.blend",
            )
            self.assertEqual(st["catalogDrift"][0]["path"], "ar/content/stages/yangshuo-karst/premiere/house.hdr")

    def test_publish_atomic_upload_verify_manifest_and_catalog_sync(self):
        v1_glb = b"STAGE_GLB_VERSION_1"
        v2_glb = b"STAGE_GLB_VERSION_2_IMPROVED_OPTICS"
        v1_hdr = b"STAGE_HDR_VERSION_1"
        new_blend = b"NEW_BLENDER_FILE_V1"

        assets = {
            "ar/content/stages/yangshuo-karst/premiere/stage.glb": ("flagship", v1_glb),
            "ar/content/stages/yangshuo-karst/premiere/house.hdr": ("flagship", v1_hdr),
        }
        manifest = _make_manifest(assets)
        old_glb_key = next(e["cosKey"] for e in manifest["files"] if e["path"].endswith("stage.glb"))

        client = FakeCosClient()
        for e in manifest["files"]:
            client.objects[e["cosKey"]] = assets[e["path"]][1]

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            manifest_path = root / "tools/assets/cos-assets.manifest.json"
            sync_mod.write_manifest_atomic(manifest_path, manifest)

            (root / "ar/content/stages/yangshuo-karst/premiere").mkdir(parents=True)
            (root / "ar/content/stages/yangshuo-karst/premiere/stage.glb").write_bytes(v2_glb)
            (root / "ar/content/stages/yangshuo-karst/premiere/house.hdr").write_bytes(v1_hdr)
            (root / "tools/stages/sources/yangshuo-karst").mkdir(parents=True)
            (root / "tools/stages/sources/yangshuo-karst/yangshuo-karst.blend").write_bytes(new_blend)

            catalog_path = root / "ar/content/stages/catalog.json"
            catalog = {
                "schemaVersion": 1,
                "items": [],
                "files": [
                    {
                        "path": "yangshuo-karst/premiere/stage.glb",
                        "bytes": len(v1_glb),
                        "sha256": hashlib.sha256(v1_glb).hexdigest(),
                        "license": "yangshuo-karst/LICENSE.txt",
                    }
                ],
            }
            catalog_path.write_text(json.dumps(catalog), encoding="utf-8")

            # Dry-run must not mutate COS, manifest, or catalog.
            dry = sync_mod.publish_assets(
                manifest, manifest_path, root, dry_run=True, client=client, bucket="b-123"
            )
            self.assertTrue(dry["dryRun"])
            self.assertEqual(len(dry["published"]), 2)
            self.assertEqual(len(client.put_calls), 0)
            self.assertEqual(sync_mod.load_manifest(manifest_path)["files"], manifest["files"])

            # Targeted publish of ONLY stage.glb must leave untracked blend unpublished.
            res_single = sync_mod.publish_assets(
                manifest,
                manifest_path,
                root,
                paths=["ar/content/stages/yangshuo-karst/premiere/stage.glb"],
                client=client,
                bucket="b-123",
            )
            self.assertEqual(len(res_single["published"]), 1)
            self.assertEqual(res_single["uploaded"], 1)
            self.assertTrue(res_single["manifestUpdated"])
            self.assertEqual(res_single["catalogsUpdated"], ["ar/content/stages/catalog.json"])

            # Old COS object must remain preserved for git checkout rollback!
            self.assertIn(old_glb_key, client.objects)
            self.assertEqual(client.objects[old_glb_key], v1_glb)
            self.assertEqual(client.delete_calls, [])

            # Updated manifest and catalog must match v2_glb.
            m2 = sync_mod.load_manifest(manifest_path)
            glb_entry = next(e for e in m2["files"] if e["path"].endswith("stage.glb"))
            self.assertEqual(glb_entry["bytes"], len(v2_glb))
            self.assertEqual(glb_entry["sha256"], hashlib.sha256(v2_glb).hexdigest())
            self.assertIn(glb_entry["cosKey"], client.objects)
            self.assertNotIn("tools/stages/sources/yangshuo-karst/yangshuo-karst.blend", [e["path"] for e in m2["files"]])

            cat2 = json.loads(catalog_path.read_text(encoding="utf-8"))
            self.assertEqual(cat2["files"][0]["bytes"], len(v2_glb))
            self.assertEqual(cat2["files"][0]["sha256"], hashlib.sha256(v2_glb).hexdigest())

            # Running publish again without explicit paths publishes the remaining untracked blend.
            res_rest = sync_mod.publish_assets(m2, manifest_path, root, client=client, bucket="b-123")
            self.assertEqual(len(res_rest["published"]), 1)
            self.assertEqual(res_rest["published"][0]["kind"], "NEW")
            m3 = sync_mod.load_manifest(manifest_path)
            self.assertEqual(len(m3["files"]), 3)
            # Re-running publish when clean is a no-op.
            res_noop = sync_mod.publish_assets(m3, manifest_path, root, client=client, bucket="b-123")
            self.assertEqual(res_noop["published"], [])
            self.assertFalse(res_noop["manifestUpdated"])

    def test_publish_failure_never_dirty_writes_manifest_or_catalog(self):
        v1 = b"ORIGINAL_STAGE_V1"
        v2 = b"UPDATED_STAGE_V2"
        assets = {"ar/content/stages/yangshuo-karst/premiere/stage.glb": ("flagship", v1)}
        manifest = _make_manifest(assets)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            manifest_path = root / "tools/assets/cos-assets.manifest.json"
            sync_mod.write_manifest_atomic(manifest_path, manifest)
            orig_manifest_text = manifest_path.read_text(encoding="utf-8")

            catalog_path = root / "ar/content/stages/catalog.json"
            catalog_path.parent.mkdir(parents=True)
            catalog_path.write_text(
                json.dumps({
                    "schemaVersion": 1,
                    "items": [],
                    "files": [{
                        "path": "yangshuo-karst/premiere/stage.glb",
                        "bytes": len(v1),
                        "sha256": hashlib.sha256(v1).hexdigest(),
                        "license": "yangshuo-karst/LICENSE.txt",
                    }],
                }),
                encoding="utf-8",
            )
            orig_catalog_text = catalog_path.read_text(encoding="utf-8")

            (root / "ar/content/stages/yangshuo-karst/premiere").mkdir(parents=True)
            (root / "ar/content/stages/yangshuo-karst/premiere/stage.glb").write_bytes(v2)

            # Case 1: Upload fails (HTTP 403)
            client_fail_put = FakeCosClient()
            client_fail_put.fail_put = True
            with self.assertRaises(sync_mod.AssetSyncError):
                sync_mod.publish_assets(manifest, manifest_path, root, client=client_fail_put, bucket="b-123")
            self.assertEqual(manifest_path.read_text(encoding="utf-8"), orig_manifest_text)
            self.assertEqual(catalog_path.read_text(encoding="utf-8"), orig_catalog_text)

            # Case 2: Upload appears to finish, but secondary HEAD returns wrong Content-Length!
            client_bad_head = FakeCosClient()
            v2_key = sync_mod.build_cos_key(
                manifest["cosPrefix"],
                hashlib.sha256(v2).hexdigest(),
                "ar/content/stages/yangshuo-karst/premiere/stage.glb",
            )
            client_bad_head.head_size_override[v2_key] = len(v2) - 1
            with self.assertRaisesRegex(sync_mod.AssetSyncError, "Remote HEAD verification failed"):
                sync_mod.publish_assets(manifest, manifest_path, root, client=client_bad_head, bucket="b-123")
            self.assertEqual(manifest_path.read_text(encoding="utf-8"), orig_manifest_text)
            self.assertEqual(catalog_path.read_text(encoding="utf-8"), orig_catalog_text)

    def test_pull_safe_conflict_backup_force_and_known_version_upgrade_rollback(self):
        rel = "ar/content/stages/yangshuo-karst/premiere/stage.glb"
        v1 = b"STAGE_CONTENT_V1_CLEAN"
        v2 = b"STAGE_CONTENT_V2_CLEAN_UPGRADE"
        local_edit = b"UNPUBLISHED_HAND_EDIT_DO_NOT_CLOBBER"

        m_v1 = _make_manifest({rel: ("flagship", v1)})
        m_v2 = _make_manifest({rel: ("flagship", v2)})

        client = FakeCosClient()
        client.objects[m_v1["files"][0]["cosKey"]] = v1
        client.objects[m_v2["files"][0]["cosKey"]] = v2

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / rel

            # 1. Initial pull of V1 records V1 in cos-synced-state.json.
            r1 = sync_mod.pull_assets(m_v1, root, profile="flagship", client=client, bucket="b-123")
            self.assertEqual(r1["downloaded"], 1)
            self.assertEqual(target.read_bytes(), v1)

            # 2. Manifest upgrades to V2 -> pull auto-upgrades WITHOUT --force!
            r_up = sync_mod.pull_assets(m_v2, root, profile="flagship", client=client, bucket="b-123")
            self.assertEqual(r_up["downloaded"], 1)
            self.assertEqual(r_up["upgraded"], 1)
            self.assertEqual(target.read_bytes(), v2)

            # 3. Roll back manifest to V1 -> pull auto-rolls-back WITHOUT --force!
            r_rb = sync_mod.pull_assets(m_v1, root, profile="flagship", client=client, bucket="b-123")
            self.assertEqual(r_rb["downloaded"], 1)
            self.assertEqual(r_rb["upgraded"], 1)
            self.assertEqual(target.read_bytes(), v1)

            # 4. User makes unpublished local edit -> safe pull MUST refuse overwrite!
            target.write_bytes(local_edit)
            with self.assertRaises(sync_mod.LocalConflictError) as ctx:
                sync_mod.pull_assets(m_v2, root, profile="flagship", client=client, bucket="b-123")
            self.assertEqual(len(ctx.exception.conflicts), 1)
            self.assertEqual(ctx.exception.conflicts[0]["path"], rel)
            self.assertEqual(target.read_bytes(), local_edit)

            # 5. --backup saves .local-bak.<ts> and installs V2.
            r_bak = sync_mod.pull_assets(m_v2, root, profile="flagship", backup=True, client=client, bucket="b-123")
            self.assertEqual(len(r_bak["backed_up"]), 1)
            bak_path = root / r_bak["backed_up"][0]
            self.assertTrue(bak_path.is_file())
            self.assertEqual(bak_path.read_bytes(), local_edit)
            self.assertEqual(target.read_bytes(), v2)

            # 6. Another unpublished edit -> --force overwrites directly.
            target.write_bytes(local_edit)
            r_force = sync_mod.pull_assets(m_v1, root, profile="flagship", force=True, client=client, bucket="b-123")
            self.assertEqual(r_force["forced"], 1)
            self.assertEqual(target.read_bytes(), v1)

    def test_pull_auto_upgrades_via_git_history_without_prior_state_file(self):
        rel = "ar/content/stages/yangshuo-karst/premiere/stage.glb"
        v1 = b"GIT_HISTORY_V1_BYTES"
        v2 = b"GIT_HISTORY_V2_BYTES"
        m_v1 = _make_manifest({rel: ("flagship", v1)})
        m_v2 = _make_manifest({rel: ("flagship", v2)})

        client = FakeCosClient()
        client.objects[m_v1["files"][0]["cosKey"]] = v1
        client.objects[m_v2["files"][0]["cosKey"]] = v2

        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            _init_temp_git_repo(repo)
            mpath = repo / "tools/assets/cos-assets.manifest.json"
            sync_mod.write_manifest_atomic(mpath, m_v1)
            _git(repo, "add", "tools/assets/cos-assets.manifest.json")
            _git(repo, "commit", "-m", "v1 manifest")

            # Simulate user having V1 on disk with NO cos-synced-state.json yet.
            target = repo / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(v1)

            # Commit V2 manifest (like git pull bringing a newer manifest).
            sync_mod.write_manifest_atomic(mpath, m_v2)
            _git(repo, "add", "tools/assets/cos-assets.manifest.json")
            _git(repo, "commit", "-m", "v2 manifest")

            self.assertFalse(sync_mod.resolve_synced_state_path(repo).exists())
            res = sync_mod.pull_assets(m_v2, repo, profile="flagship", client=client, bucket="b-123")
            self.assertEqual(res["upgraded"], 1)
            self.assertEqual(target.read_bytes(), v2)

    def test_pull_stage_filter_and_cross_worktree_common_cache_zero_network(self):
        a_rel = "ar/content/stages/yangshuo-karst/premiere/stage.glb"
        b_rel = "ar/content/stages/dunhuang-grotto/premiere/stage.glb"
        a_bytes = b"YANGSHUO_CACHE_BYTES"
        b_bytes = b"DUNHUANG_CACHE_BYTES"
        manifest = _make_manifest({
            a_rel: ("flagship", a_bytes),
            b_rel: ("flagship", b_bytes),
        })

        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            wt = base / "wt"
            common = base / "main"
            wt.mkdir()
            (common / a_rel).parent.mkdir(parents=True)
            (common / a_rel).write_bytes(a_bytes)
            (common / b_rel).parent.mkdir(parents=True)
            (common / b_rel).write_bytes(b_bytes)

            orig_resolver = sync_mod.resolve_git_common_repo_root
            sync_mod.resolve_git_common_repo_root = lambda _p: common
            try:
                # Zero COS client/credentials needed when common-repo hits cache!
                res = sync_mod.pull_assets(
                    manifest,
                    wt,
                    profile="all",
                    stages=["yangshuo-karst"],
                    client=None,
                    base_url=None,
                )
                self.assertEqual(res["mode"], "common-repo-cache")
                self.assertEqual(res["reused_common"], 1)
                self.assertEqual(res["downloaded"], 0)
                self.assertEqual((wt / a_rel).read_bytes(), a_bytes)
                self.assertFalse((wt / b_rel).exists())
            finally:
                sync_mod.resolve_git_common_repo_root = orig_resolver

    def test_verify_remote_and_audit_remote_readonly_classification(self):
        v1 = b"ACTIVE_OBJECT_A_V1"
        v2 = b"ACTIVE_OBJECT_A_V2_LONGER"
        b_bytes = b"ACTIVE_OBJECT_B"
        rel_a = "ar/content/stages/yangshuo-karst/premiere/stage.glb"
        rel_b = "ar/content/stages/dunhuang-grotto/premiere/stage.glb"

        m_v1 = _make_manifest({rel_a: ("flagship", v1), rel_b: ("flagship", b_bytes)})
        m_v2 = _make_manifest({rel_a: ("flagship", v2), rel_b: ("flagship", b_bytes)})

        key_a_v1 = next(e["cosKey"] for e in m_v1["files"] if e["path"] == rel_a)
        key_a_v2 = next(e["cosKey"] for e in m_v2["files"] if e["path"] == rel_a)
        key_b = next(e["cosKey"] for e in m_v2["files"] if e["path"] == rel_b)

        client = FakeCosClient()
        # Put historical v1, active v2, and active b (3 objects across 2 pages of size 2).
        client.objects[key_a_v1] = v1
        client.objects[key_a_v2] = v2
        client.objects[key_b] = b_bytes

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # verify-remote passes when all active exist with matching sizes.
            v_ok = sync_mod.verify_remote_assets(m_v2, root, client=client, bucket="b-123")
            self.assertTrue(v_ok["passed"])
            self.assertEqual(v_ok["ok"], 2)

            # audit-remote paginates and separates active (2) vs historical (1), never deleting.
            audit = sync_mod.audit_remote_assets(m_v2, root, client=client, bucket="b-123")
            self.assertTrue(audit["readOnly"])
            self.assertEqual(audit["totalObjects"], 3)
            self.assertEqual(audit["activeObjects"], 2)
            self.assertEqual(audit["historicalObjects"], 1)
            self.assertEqual(audit["activeBytes"], len(v2) + len(b_bytes))
            self.assertEqual(audit["historicalBytes"], len(v1))
            self.assertEqual(audit["missingActiveKeys"], [])
            self.assertEqual(client.delete_calls, [])
            self.assertGreaterEqual(len(client.list_calls), 2)

            # Missing active object causes verify-remote to fail and audit-remote to flag it.
            del client.objects[key_b]
            v_fail = sync_mod.verify_remote_assets(m_v2, root, client=client, bucket="b-123")
            self.assertFalse(v_fail["passed"])
            self.assertEqual(len(v_fail["missing"]), 1)
            audit2 = sync_mod.audit_remote_assets(m_v2, root, client=client, bucket="b-123")
            self.assertEqual(len(audit2["missingActiveKeys"]), 1)

    def test_publish_worktree_refreshes_clean_common_cache_only(self):
        rel_clean = "ar/content/stages/yangshuo-karst/premiere/stage.glb"
        rel_dirty = "ar/content/stages/dunhuang-grotto/premiere/stage.glb"
        v1 = b"COMMON_V1"
        v2 = b"COMMON_V2_PUBLISHED"
        main_hand_edit = b"MAIN_REPO_UNPUBLISHED_EDIT"
        manifest = _make_manifest({
            rel_clean: ("flagship", v1),
            rel_dirty: ("flagship", v1),
        })
        client = FakeCosClient()

        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            wt = base / "wt"
            common = base / "main"
            wt.mkdir()
            common.mkdir()
            mpath = wt / "tools/assets/cos-assets.manifest.json"
            sync_mod.write_manifest_atomic(mpath, manifest)

            for rel in (rel_clean, rel_dirty):
                (wt / rel).parent.mkdir(parents=True, exist_ok=True)
                (wt / rel).write_bytes(v2)
            # Common repo has old v1 for rel_clean (safe to refresh) and hand-edit for rel_dirty (must preserve).
            (common / rel_clean).parent.mkdir(parents=True, exist_ok=True)
            (common / rel_clean).write_bytes(v1)
            (common / rel_dirty).parent.mkdir(parents=True, exist_ok=True)
            (common / rel_dirty).write_bytes(main_hand_edit)

            orig_resolver = sync_mod.resolve_git_common_repo_root
            sync_mod.resolve_git_common_repo_root = lambda _p: common
            try:
                res = sync_mod.publish_assets(manifest, mpath, wt, client=client, bucket="b-123")
                self.assertEqual(res["commonCacheRefreshed"], [rel_clean])
                self.assertEqual(res["commonCacheSkipped"], [rel_dirty])
                self.assertEqual((common / rel_clean).read_bytes(), v2)
                self.assertEqual((common / rel_dirty).read_bytes(), main_hand_edit)
            finally:
                sync_mod.resolve_git_common_repo_root = orig_resolver

    def test_cli_status_json_and_pull_conflict_exit_code(self):
        rel = "ar/content/stages/yangshuo-karst/premiere/stage.glb"
        v1 = b"CLI_TEST_V1"
        manifest = _make_manifest({rel: ("flagship", v1)})
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            mpath = root / "tools/assets/cos-assets.manifest.json"
            sync_mod.write_manifest_atomic(mpath, manifest)
            (root / rel).parent.mkdir(parents=True)
            (root / rel).write_bytes(b"CLI_LOCAL_UNPUBLISHED_EDIT")

            res_stat = subprocess.run(
                [sys.executable, str(SYNC_SCRIPT), "--repo-root", str(root), "status", "--profile", "all", "--json"],
                capture_output=True,
                text=True,
                encoding="utf-8",
            )
            self.assertEqual(res_stat.returncode, 0, res_stat.stderr)
            payload = json.loads(res_stat.stdout)
            self.assertEqual(payload["counts"]["modifiedLocal"], 1)

            res_pull = subprocess.run(
                [sys.executable, str(SYNC_SCRIPT), "--repo-root", str(root), "pull", "--profile", "flagship"],
                capture_output=True,
                text=True,
                encoding="utf-8",
            )
            self.assertEqual(res_pull.returncode, 2)
            self.assertIn("CONFLICT_LOCAL_MODIFIED", res_pull.stderr)

    def test_git_hooks_install_check_uninstall_and_guards(self):
        rel = "ar/content/stages/yangshuo-karst/premiere/stage.glb"
        v1 = b"HOOK_STAGE_V1"
        v2 = b"HOOK_STAGE_V2_NEW"
        m_v1 = _make_manifest({rel: ("flagship", v1)})
        m_v2 = _make_manifest({rel: ("flagship", v2)})

        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            _init_temp_git_repo(repo)
            (repo / ".gitignore").write_text("ar/content/stages/*/premiere/*.glb\n", encoding="utf-8")
            mpath = repo / "tools/assets/cos-assets.manifest.json"
            sync_mod.write_manifest_atomic(mpath, m_v1)
            _git(repo, "add", ".gitignore", "tools/assets/cos-assets.manifest.json")
            _git(repo, "commit", "-m", "initial")

            # Preserve an existing custom pre-commit hook during install/uninstall.
            hooks_dir = hooks_mod.resolve_hooks_dir(repo)
            hooks_dir.mkdir(parents=True, exist_ok=True)
            custom_hook = hooks_dir / "pre-commit"
            custom_hook.write_text("#!/bin/sh\necho custom-hook\n", encoding="utf-8")

            self.assertFalse(hooks_mod.check_hooks(repo)["ok"])
            hooks_mod.install_hooks(repo)
            self.assertTrue(hooks_mod.check_hooks(repo)["ok"])
            self.assertIn("echo custom-hook", custom_hook.read_text(encoding="utf-8"))

            # pre-commit blocks force-added ignored binary.
            glb = repo / rel
            glb.parent.mkdir(parents=True)
            glb.write_bytes(v1)
            _git(repo, "add", "-f", rel)
            ok, errs = hooks_mod.run_pre_commit_check(repo)
            self.assertFalse(ok)
            self.assertTrue(any("git add -f" in e for e in errs))
            _git(repo, "reset", "HEAD", "--", rel)

            # pre-commit blocks oversized staged blob (using custom small limit).
            big_file = repo / "big.bin"
            big_file.write_bytes(b"X" * 2048)
            _git(repo, "add", "big.bin")
            ok_big, errs_big = hooks_mod.run_pre_commit_check(repo, max_staged_bytes=1024)
            self.assertFalse(ok_big)
            self.assertTrue(any("超过体积上限" in e for e in errs_big))
            _git(repo, "reset", "HEAD", "--", "big.bin")
            big_file.unlink()

            # pre-commit blocks unsorted manifest, accepts valid sorted manifest.
            m_unsorted = _make_manifest({
                "ar/content/stages/z/premiere/stage.glb": ("web", b"zzz"),
                "ar/content/stages/a/premiere/stage.glb": ("web", b"aaa"),
            })
            m_unsorted["files"] = list(reversed(m_unsorted["files"]))
            sync_mod.write_manifest_atomic(mpath, m_unsorted)
            _git(repo, "add", "tools/assets/cos-assets.manifest.json")
            ok_sort, errs_sort = hooks_mod.run_pre_commit_check(repo)
            self.assertFalse(ok_sort)
            self.assertTrue(any("排序" in e for e in errs_sort))

            # Restore valid sorted m_v2 and commit it.
            sync_mod.write_manifest_atomic(mpath, m_v2)
            _git(repo, "add", "tools/assets/cos-assets.manifest.json")
            ok_valid, errs_valid = hooks_mod.run_pre_commit_check(repo)
            self.assertTrue(ok_valid, errs_valid)
            _git(repo, "commit", "-m", "bump to v2")

            c1 = _git(repo, "rev-parse", "HEAD~1").stdout.strip()
            c2 = _git(repo, "rev-parse", "HEAD").stdout.strip()
            push_stdin = [f"refs/heads/main {c2} refs/heads/main {c1}"]

            # pre-push blocks when local file has MODIFIED_LOCAL AND when COS lacks v2 SHA.
            client = FakeCosClient()
            glb.write_bytes(b"LOCAL_UNPUBLISHED_CHANGE")
            ok_push1, errs_push1 = hooks_mod.run_pre_push_check(
                repo, stdin_lines=push_stdin, client=client, bucket="b-123"
            )
            self.assertFalse(ok_push1)
            self.assertTrue(any("尚未发布到 COS" in e for e in errs_push1))
            self.assertTrue(any("防断链拦截" in e for e in errs_push1))

            # Fix local file to v2 and upload v2 to COS -> pre-push passes!
            glb.write_bytes(v2)
            client.objects[m_v2["files"][0]["cosKey"]] = v2
            ok_push2, errs_push2 = hooks_mod.run_pre_push_check(
                repo, stdin_lines=push_stdin, client=client, bucket="b-123"
            )
            self.assertTrue(ok_push2, errs_push2)

            # Uninstall preserves custom pre-commit hook and removes managed pre-push hook.
            unres = hooks_mod.uninstall_hooks(repo)
            self.assertFalse(hooks_mod.check_hooks(repo)["ok"])
            self.assertTrue(custom_hook.is_file())
            self.assertIn("echo custom-hook", custom_hook.read_text(encoding="utf-8"))
            self.assertNotIn(hooks_mod.MANAGED_START, custom_hook.read_text(encoding="utf-8"))
            self.assertFalse((hooks_dir / "pre-push").exists())
            self.assertEqual(len(unres["preserved"]), 1)
            self.assertEqual(len(unres["removed"]), 1)


if __name__ == "__main__":
    unittest.main()
