"""COS contract checks with an in-memory SDK double; never reads real credentials."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
import serve
from upload_storage import CosSettings, CosUploadStorage, LocalUploadStorage, StorageError

spec = importlib.util.spec_from_file_location("upload_checks", Path(__file__).with_name("test-uploads.py"))
checks = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checks)


class SdkError(Exception):
    def __init__(self, status):
        super().__init__("sensitive SDK request and signature")
        self.status = status

    def get_status_code(self):
        return self.status


class Body:
    def __init__(self, data):
        self.data = data

    def get_raw_stream(self):
        return io.BytesIO(self.data)


class FakeCos:
    def __init__(self):
        self.objects, self.puts, self.ranges = {}, [], []
        self.fail = None

    def put_object(self, Bucket, Key, Body, **kwargs):
        if self.fail and self.fail in Key:
            raise SdkError(403)
        self.objects[Key] = Body.read() if hasattr(Body, "read") else Body
        self.puts.append(Key)
        return {"ETag": "test"}

    def get_object(self, Bucket, Key, **kwargs):
        if self.fail == "get":
            raise SdkError(403)
        if Key not in self.objects:
            raise SdkError(404)
        data = self.objects[Key]
        if kwargs.get("Range"):
            self.ranges.append(kwargs["Range"])
            start, end = serve.byte_range(len(data), kwargs["Range"])
            data = data[start:end+1]
        return {"Body": Body(data)}

    def list_objects(self, Bucket, Prefix, Marker, MaxKeys):
        if self.fail == "list":
            raise SdkError(403)
        keys = sorted(k for k in self.objects if k.startswith(Prefix) and k > Marker)
        # Force pagination regardless of the requested page size.
        return {"Contents": [{"Key": k} for k in keys[:2]], "IsTruncated": str(len(keys)>2).lower(),
                "NextMarker": keys[1] if len(keys)>2 else ""}


class CosStorageTests(unittest.TestCase):
    def setUp(self):
        self.settings = CosSettings("test-id", "test-secret", "test-bucket-123", "ap-shanghai", "development")
        self.client = FakeCos()
        self.storage = CosUploadStorage(self.settings, self.client)

    def test_configuration_is_explicit_and_secrets_are_hidden(self):
        self.assertIsNone(CosSettings.from_env({}))
        env = {"COS_SECRET_ID": "test-id", "COS_SECRET_KEY": "test-secret", "COS_BUCKET": "bucket-123",
               "COS_REGION": "ap-shanghai", "COS_IMAGE_ENV_PREFIX": "development"}
        self.assertEqual(CosSettings.from_env(env).prefix, "4d-editing/development/ftc/")
        self.assertNotIn("test-secret", repr(self.settings))
        for changes in ({"COS_SECRET_KEY": ""}, {"COS_IMAGE_ENV_PREFIX": "../production"},
                        {"COS_REGION": "https://other"}, {"COS_BUCKET": "bucket/other"}):
            with self.assertRaises(ValueError):
                CosSettings.from_env({**env, **changes})

    def test_failed_upload_is_not_published_and_retry_converges(self):
        payload = checks.fixture()
        sha = hashlib.sha256(payload).hexdigest()
        item = {"id": "ftc-"+sha[:32], "sha256": sha, "bytes": len(payload)}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            (path / "model.ftc").write_bytes(payload)
            self.client.fail = "config.json"
            with self.assertRaisesRegex(StorageError, "云端存储暂时不可用") as error:
                self.storage.publish(path, item, {})
            self.assertNotIn("signature", str(error.exception))
            self.assertEqual(self.storage.list_items(), [])
            self.assertIsNone(self.storage.get_item(item["id"]))
            self.client.fail = None
            self.storage.publish(path, item, {})
            self.assertTrue(self.client.puts[-1].endswith("/item.json"))
            self.assertEqual(self.storage.list_items(), [item])
            self.assertTrue(all(k.startswith("4d-editing/development/ftc/") for k in self.client.objects))
            # A different environment never sees development files.
            other = CosUploadStorage(CosSettings("id", "secret", "test-bucket-123", "ap-shanghai", "production"), self.client)
            self.assertEqual(other.list_items(), [])

    def test_sdk_errors_and_corrupt_metadata_are_safe(self):
        self.client.fail = "list"
        with self.assertRaises(StorageError):
            self.storage.list_items()
        self.client.fail = None
        key = self.storage.key("ftc-"+"a"*32, "config.json")
        for raw in (b"invalid-json", b"[]", b"x"*(1024*1024+1)):
            self.client.objects[key] = raw
            with self.assertRaises(StorageError):
                self.storage.get_config("ftc-"+"a"*32)

    def test_http_upload_and_fresh_server_read_entirely_from_cos(self):
        payload = checks.fixture()
        headers = {"Content-Type": "application/octet-stream", "X-File-Name": "dance.ftc"}
        with tempfile.TemporaryDirectory() as directory, patch.object(serve, "UPLOAD_ROOT", Path(directory)/"uploads"):
            server, port = checks.start()
            server.upload_storage = self.storage
            try:
                path = "/ar/api/uploads"
                status, _, body = checks.request(port, path, "POST", payload, headers)
                self.assertEqual(status, 201, body)
                data = json.loads(body)
                self.assertEqual(data["item"]["storage"], "cos")
                self.assertEqual(list(serve.UPLOAD_ROOT.iterdir()), [])
                self.assertEqual(len(self.client.puts), 3)
                self.assertEqual(checks.request(port, path, "POST", payload, headers)[0], 200)
                self.assertEqual(len(self.client.puts), 3)
                self.assertEqual(checks.request(port, path, "POST", b"not a valid FTC file", headers)[0], 400)
                self.assertEqual(len(self.client.puts), 3)
                server.shutdown()
                server.server_close()
                server, port = checks.start()
                server.upload_storage = CosUploadStorage(self.settings, self.client)
                for prefix in ("/ar", "/4dgs"):
                    catalog = json.loads(checks.request(port, prefix+"/content/catalog.json")[2])
                    self.assertEqual(sum(i["id"] == data["item"]["id"] for i in catalog["items"]), 1)
                    model = prefix+"/uploads/"+data["item"]["id"]+"/model.ftc"
                    self.assertEqual(checks.request(port, model)[2], payload)
                    status, result_headers, body = checks.request(port, model, headers={"Range": "bytes=-16"})
                    self.assertEqual((status, body), (206, payload[-16:]))
                    self.assertEqual(result_headers["Content-Length"], "16")
                    etag = result_headers["ETag"]
                    self.assertEqual(checks.request(port, model, "HEAD")[0], 200)
                    self.assertEqual(checks.request(port, model, headers={"If-None-Match": etag})[0], 304)
                    self.assertEqual(checks.request(port, model, headers={"Range": "bytes=999999999-"})[0], 416)
                    status, _, body = checks.request(port, model, headers={"Range": "bytes=0-3", "If-Range": '"old"'})
                    self.assertEqual((status, body), (200, payload))
                self.assertTrue(self.client.ranges)
                self.client.fail = "get"
                status, _, body = checks.request(port, data["downloadUrl"])
                self.assertEqual(status, 502)
                self.assertNotIn(b"signature", body)
            finally:
                server.shutdown()
                server.server_close()


if __name__ == "__main__":
    unittest.main()
