"""Validate and package the AR application as a relocatable static site."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import shutil
import tempfile
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
AR_ROOT = (ROOT / "ar").resolve()
CONTENT_ID = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")


def finite_number(value):
    return type(value) in (int, float) and math.isfinite(value)


def validate_calibration(config, content_id):
    if not isinstance(config, dict):
        raise ValueError(f"Calibration must be an object: {content_id}")
    if not finite_number(config.get("referenceHeight")) or config["referenceHeight"] <= 0:
        raise ValueError(f"Invalid referenceHeight: {content_id}")
    for name in ("pivot", "sourceRight", "sourceUp", "sourceFront"):
        values = config.get(name)
        if not isinstance(values, list) or len(values) != 3 or not all(map(finite_number, values)):
            raise ValueError(f"Invalid {name}: {content_id}")
    axes = [config[name] for name in ("sourceRight", "sourceUp", "sourceFront")]
    dot = lambda a, b: sum(x * y for x, y in zip(a, b))
    for i in range(3):
        for j in range(i, 3):
            if abs(dot(axes[i], axes[j]) - (1 if i == j else 0)) > .001:
                raise ValueError(f"Calibration axes must be orthonormal: {content_id}")
    r, u, f = axes
    cross = [r[1]*u[2]-r[2]*u[1], r[2]*u[0]-r[0]*u[2], r[0]*u[1]-r[1]*u[0]]
    if dot(cross, f) < .999:
        raise ValueError(f"Calibration axes must be right-handed: {content_id}")
    if "groundingTime" in config and (not finite_number(config["groundingTime"]) or config["groundingTime"] < 0):
        raise ValueError(f"Invalid groundingTime: {content_id}")


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def resolve_asset(base, value):
    if not isinstance(value, str) or not value or "\\" in value:
        raise ValueError(f"Invalid asset path: {value!r}")
    parsed = urlsplit(value)
    if parsed.scheme or parsed.netloc or parsed.query or parsed.fragment or value.startswith("/"):
        raise ValueError(f"Asset must be a local relative URL: {value}")
    path = (base / value).resolve()
    if not path.is_relative_to(AR_ROOT) or not path.is_file():
        raise ValueError(f"Asset is missing or outside ar/: {value}")
    return path


def validate_catalog():
    catalog_path = AR_ROOT / "content/catalog.json"
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    if catalog.get("schemaVersion") != 1 or not isinstance(catalog.get("items"), list) or not catalog["items"]:
        raise ValueError("content/catalog.json must use schemaVersion 1 and contain items")
    ids = set()
    for item in catalog["items"]:
        content_id = item.get("id")
        if not isinstance(content_id, str) or not CONTENT_ID.fullmatch(content_id) or content_id in ids:
            raise ValueError(f"Invalid or duplicate content ID: {content_id!r}")
        ids.add(content_id)
        if item.get("type") not in ("4dgs", "cube") or not isinstance(item.get("name"), str) or not item["name"].strip():
            raise ValueError(f"Invalid content type or name: {content_id}")
        if item["type"] != "4dgs":
            continue
        if not finite_number(item.get("defaultHeight")) or item["defaultHeight"] <= 0:
            raise ValueError(f"Invalid defaultHeight: {content_id}")
        config_path = resolve_asset(catalog_path.parent, item.get("config"))
        config = json.loads(config_path.read_text(encoding="utf-8"))
        validate_calibration(config, content_id)
        asset_path = resolve_asset(config_path.parent, config.get("asset"))
        actual_hash = sha256(asset_path)
        if config.get("sha256") != actual_hash:
            raise ValueError(f"SHA-256 mismatch for {content_id}: expected {config.get('sha256')}, got {actual_hash}")
    if catalog.get("defaultContent") not in ids:
        raise ValueError("defaultContent is not registered")
    return catalog


def validate_engine():
    engine_root = AR_ROOT / "vendor/xr"
    manifest = json.loads((engine_root / "manifest.json").read_text(encoding="utf-8"))
    for entry in manifest["files"]:
        path = (engine_root / entry["path"]).resolve()
        if not path.is_relative_to(engine_root) or not path.is_file():
            raise ValueError(f"Missing XR engine file: {entry['path']}")
        if path.stat().st_size != entry["bytes"] or sha256(path) != entry["sha256"]:
            raise ValueError(f"XR engine integrity check failed: {entry['path']}")


def validate_objects():
    catalog_path = AR_ROOT / 'content/objects/catalog.json'
    catalog = json.loads(catalog_path.read_text(encoding='utf-8'))
    if catalog.get('schemaVersion') != 1 or not catalog.get('items'):
        raise ValueError('Invalid static object catalog')
    ids = set()
    for item in catalog['items']:
        content_id = item['id']
        if not CONTENT_ID.fullmatch(content_id) or content_id in ids or not item['name']:
            raise ValueError(f'Invalid static object ID or name: {content_id}')
        ids.add(content_id)
        validate_calibration({**item, 'referenceHeight': item['size']},content_id)
        if not finite_number(item['scale']) or item['scale'] <= 0:
            raise ValueError(f'Invalid scale: {content_id}')
        for key in ('ply','obj','physics','collider'):
            resource = item['resources'][key]
            file = resolve_asset(catalog_path.parent, resource['path'])
            if not file.is_relative_to(catalog_path.parent) or sha256(file) != resource['sha256']:
                raise ValueError(f'Static object SHA-256 mismatch: {resource["path"]}')
    vendor = AR_ROOT / 'vendor/objects'
    manifest = json.loads((vendor / 'manifest.json').read_text(encoding='utf-8'))
    for resource in manifest['files']:
        file = resolve_asset(vendor, resource['path'])
        if not file.is_relative_to(vendor) or sha256(file) != resource['sha256']:
            raise ValueError(f'Static object dependency SHA-256 mismatch: {resource["path"]}')


def validate_output(output):
    if output == ROOT or output in AR_ROOT.parents or output.is_relative_to(AR_ROOT):
        raise ValueError("Output must be separate from the source ar/ directory")
    if not output.exists():
        return
    if not output.is_dir():
        raise ValueError("Refusing to replace an existing file with a package")
    if not any(output.iterdir()):
        return
    # Only replace an unchanged previous package. Never recursively erase an
    # arbitrary source directory or additional user files chosen via --output.
    try:
        release = json.loads((output / "release.json").read_text(encoding="utf-8"))
        if release.get("schemaVersion") != 1 or not isinstance(release.get("files"), list):
            raise ValueError("Not a generated release")
        expected = {"release.json"}
        for entry in release["files"]:
            name = entry["path"]
            path = (output / name).resolve()
            if not isinstance(name, str) or name in expected or not path.is_relative_to(output) or not path.is_file():
                raise ValueError("Invalid release file")
            if path.stat().st_size != entry["bytes"] or sha256(path) != entry["sha256"]:
                raise ValueError("Release has been modified")
            expected.add(name)
        actual = {path.relative_to(output).as_posix() for path in output.rglob("*") if path.is_file()}
        if actual != expected or any(path.is_symlink() for path in output.rglob("*")):
            raise ValueError("Unlisted files or links in output")
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise ValueError("Refusing to overwrite a non-package or modified output; choose a new output directory") from error


def package(output, include_lan_setup, requested_version):
    validate_output(output)
    catalog = validate_catalog()
    validate_engine()
    validate_objects()
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".package-ar-", dir=output.parent) as temporary:
        bundle = Path(temporary) / "bundle"
        ignore = lambda directory, names: {
            name for name in names
            if name.startswith(".") or name == "__pycache__" or (name == "setup" and not include_lan_setup)
            or Path(directory) / name in {AR_ROOT / "relocalize", AR_ROOT / "vendor/web-slam"}
        }
        shutil.copytree(AR_ROOT, bundle, ignore=ignore)
        files = []
        for path in sorted(item for item in bundle.rglob("*") if item.is_file()):
            files.append({"path": path.relative_to(bundle).as_posix(), "bytes": path.stat().st_size, "sha256": sha256(path)})
        version_source = "".join(f"{item['path']}:{item['sha256']}\n" for item in files).encode()
        version = requested_version or "4dgs-" + hashlib.sha256(version_source).hexdigest()[:12]
        release = {"schemaVersion": 1, "version": version, "defaultContent": catalog["defaultContent"], "files": files}
        (bundle / "release.json").write_text(json.dumps(release, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        if output.exists():
            if output.is_dir():
                shutil.rmtree(output)
            else:
                output.unlink()
        bundle.replace(output)
    print(json.dumps({"output": str(output), "version": version, "files": len(files),
                      "bytes": sum(item["bytes"] for item in files)}, ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist/4dgs")
    parser.add_argument("--version")
    parser.add_argument("--include-lan-setup", action="store_true")
    args = parser.parse_args()
    try:
        package(args.output.resolve(), args.include_lan_setup, args.version)
    except (OSError, ValueError, KeyError, json.JSONDecodeError) as error:
        parser.exit(1, f"Packaging failed: {error}\n")
