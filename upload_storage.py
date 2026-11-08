"""Upload persistence: local directories or a private Tencent COS namespace."""
from contextlib import contextmanager
from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import re
import time

from ftc_uploads import UPLOAD_ID


class StorageError(Exception):
    """A storage failure with a message safe to return to the browser."""


class ProgressReader:
    def __init__(self, stream, total, callback):
        self.stream, self.total, self.callback = stream, total, callback
        self.updated = 0

    def read(self, size=-1):
        data = self.stream.read(size)
        now = time.monotonic()
        if self.callback and now-self.updated >= .15:
            self.callback(self.stream.tell(), self.total)
            self.updated = now
        return data

    def __getattr__(self, name):
        return getattr(self.stream, name)


@dataclass(frozen=True)
class CosSettings:
    secret_id: str = field(repr=False)
    secret_key: str = field(repr=False)
    bucket: str
    region: str
    environment: str

    @property
    def prefix(self):
        return f"4d-editing/{self.environment}/ftc/"

    @classmethod
    def from_env(cls, env):
        names = ("COS_SECRET_ID", "COS_SECRET_KEY", "COS_BUCKET", "COS_REGION")
        values = [str(env.get(name) or "").strip() for name in names]
        if not any(values):
            return None
        missing = [name for name, value in zip(names, values) if not value]
        if missing:
            raise ValueError("COS 配置不完整：" + ", ".join(missing))
        secret_id, secret_key, bucket, region = values
        environment = str(env.get("COS_IMAGE_ENV_PREFIX") or env.get("APP_ENV") or env.get("ENV") or "development").strip()
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", environment):
            raise ValueError("COS_IMAGE_ENV_PREFIX 只能包含字母、数字、下划线和连字符。")
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*-\d+", bucket) or not re.fullmatch(r"[a-z][a-z0-9-]{1,63}", region):
            raise ValueError("COS_BUCKET 或 COS_REGION 格式不正确。")
        return cls(secret_id, secret_key, bucket, region, environment)


class LocalUploadStorage:
    kind = "local"

    def __init__(self, root):
        self.root = Path(root)

    def get_item(self, content_id):
        path = self.root / content_id / "item.json"
        return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else None

    def list_items(self):
        if not self.root.is_dir():
            return []
        return [self.get_item(path.name) for path in sorted(self.root.iterdir())
                if re.fullmatch(UPLOAD_ID, path.name) and path.is_dir()]

    def get_config(self, content_id):
        path = self.root / content_id / "config.json"
        return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else None

    def model_path(self, content_id):
        source = (self.root / content_id / "model.ftc").resolve()
        return source if source.is_relative_to(self.root.resolve()) and source.is_file() else None

    def publish(self, directory, item, config, on_progress=None):
        (directory / "config.json").write_text(json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8")
        (directory / "item.json").write_text(json.dumps(item, ensure_ascii=False, indent=2), encoding="utf-8")
        os.rename(directory, self.root / item["id"])
        if on_progress:
            on_progress(item["bytes"], item["bytes"])


class CosUploadStorage:
    kind = "cos"

    def __init__(self, settings, client=None):
        self.settings = settings
        if client is None:
            from qcloud_cos import CosConfig, CosS3Client
            client = CosS3Client(CosConfig(Region=settings.region, SecretId=settings.secret_id,
                SecretKey=settings.secret_key, Scheme="https", Timeout=60))
        self.client = client

    def key(self, content_id, name):
        return self.settings.prefix + content_id + "/" + name

    def call(self, operation, **kwargs):
        try:
            return getattr(self.client, operation)(Bucket=self.settings.bucket, **kwargs)
        except Exception as error:
            # SDK exceptions can contain signed requests; never return those details.
            if operation == "get_object" and getattr(error, "get_status_code", lambda: None)() == 404:
                return None
            raise StorageError("云端存储暂时不可用，请稍后重试。") from None

    @contextmanager
    def open_model(self, content_id, range_header=None):
        kwargs = {"Key": self.key(content_id, "model.ftc")}
        if range_header:
            kwargs["Range"] = range_header
        response = self.call("get_object", **kwargs)
        if response is None:
            raise StorageError("云端素材缺失，请重新上传。")
        stream = response["Body"].get_raw_stream()
        try:
            yield stream
        finally:
            stream.close()

    def read_json(self, content_id, name):
        response = self.call("get_object", Key=self.key(content_id, name))
        if response is None:
            return None
        stream = response["Body"].get_raw_stream()
        try:
            raw = stream.read(1024 * 1024 + 1)
            if len(raw) > 1024 * 1024:
                raise ValueError()
            data = json.loads(raw)
            if not isinstance(data, dict):
                raise ValueError()
            return data
        except (ValueError, OSError):
            raise StorageError("云端内容配置损坏，请重新上传。") from None
        finally:
            stream.close()

    def get_item(self, content_id):
        return self.read_json(content_id, "item.json")

    def get_config(self, content_id):
        return self.read_json(content_id, "config.json")

    def list_items(self):
        items, marker = [], ""
        pattern = re.compile(re.escape(self.settings.prefix) + "(" + UPLOAD_ID + r")/item\.json")
        while True:
            response = self.call("list_objects", Prefix=self.settings.prefix, Marker=marker, MaxKeys=1000)
            if response is None:
                raise StorageError("云端存储桶不存在或不可访问。")
            for entry in response.get("Contents", []):
                match = pattern.fullmatch(entry["Key"])
                if match:
                    item = self.get_item(match[1])
                    if item:
                        items.append(item)
            if str(response.get("IsTruncated", "false")).lower() != "true":
                return items
            next_marker = response.get("NextMarker")
            if not next_marker or next_marker == marker:
                raise StorageError("云端内容列表读取失败。")
            marker = next_marker

    def publish(self, directory, item, config, on_progress=None):
        # The item is the commit marker: incomplete uploads never enter the catalog.
        with (directory / "model.ftc").open("rb") as stream:
            self.call("put_object", Key=self.key(item["id"], "model.ftc"), Body=ProgressReader(stream,item["bytes"],on_progress),
                ContentType="application/octet-stream", CacheControl="public, max-age=31536000, immutable",
                Metadata={"sha256": item["sha256"]})
        for name, data in (("config.json", config), ("item.json", item)):
            self.call("put_object", Key=self.key(item["id"], name),
                Body=json.dumps(data, ensure_ascii=False).encode("utf-8"),
                ContentType="application/json; charset=utf-8", CacheControl="no-cache")
        if on_progress:
            on_progress(item["bytes"], item["bytes"])


def storage_from_environment(root):
    env_file = Path(root) / ".env"
    if env_file.is_file():
        try:
            from dotenv import load_dotenv
        except ImportError:
            raise ValueError("请先安装依赖：python3 -m pip install -r requirements.txt") from None
        load_dotenv(env_file, override=False, interpolate=False)
    settings = CosSettings.from_env(os.environ)
    if settings is None:
        return LocalUploadStorage(Path(root) / "uploads")
    try:
        return CosUploadStorage(settings)
    except ImportError:
        raise ValueError("请先安装 COS 依赖：python3 -m pip install -r requirements.txt") from None
