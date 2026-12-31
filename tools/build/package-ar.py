"""Validate and package the AR application as a relocatable static site."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import struct
import tempfile
from urllib.parse import urlsplit

import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from stages.actor_contract import finite_number, sha256, validate_calibration, verify_ftc

ROOT = Path(__file__).resolve().parents[2]
AR_ROOT = (ROOT / "ar").resolve()
CONTENT_ID = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")


SPATIAL_ENV_STAGES = {
    "yangshuo-karst", "xiata-ancient-path", "art-gallery", "heidu-mountain",
    "coastal-retreat", "beachfront-cinema", "madagascar-island", "seychelles-beach",
    "minimalist-black",
}

STAGE_IDS = {"prism-nova", "celestial-pavilion", "abyssal-aurora", "cyber-observatory", "neon-arena", "snowfield-sunrise", "steppe-horizon", "dunhuang-grotto", "snow-sunrise-16k", "panorama-meadow", "basketball-arena", "cycles-alpine", "splat-stage", "cinema-dome", "bistro-plaza", "royal-palace-3d", "mirrored-hall-3d", "sponza-courtyard", "xiata-valley"} | SPATIAL_ENV_STAGES


TRIPTYCH = {"snowfield-sunrise", "steppe-horizon", "dunhuang-grotto"}


def validate_triptych_budget(stages):
    total = 0
    for stage, sizes in stages.items():
        if sizes["cover"] > 200000 or max(sizes.values()) > 13 * 1024**2 // 2:
            raise ValueError(f"Oversized stage file in {stage}")
        if sum(sizes.values()) > 14 * 1024**2:
            raise ValueError(f"Stage exceeds 14 MiB: {stage}")
        total += sum(sizes.values())
    if total > 36 * 1024**2:
        raise ValueError("Stage triptych exceeds 36 MiB")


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
        if "actorContract" in config:
            verify_ftc(asset_path, config)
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


def validate_assets(base, manifest_name, manifest):
    """Every deployed file, including license text, must be in the digest list."""
    if manifest.get("schemaVersion") != 1 or not isinstance(manifest.get("files"), list):
        raise ValueError(f"Invalid asset manifest in {base}")
    files = {}
    for entry in manifest["files"]:
        name = entry.get("path") if isinstance(entry, dict) else None
        if (not isinstance(name, str) or not name or name in files or "%" in name or ":" in name
                or any(not part or part.startswith(".") for part in name.split("/"))):
            raise ValueError(f"Invalid or duplicate path: {name}")
        path = resolve_asset(base, name)
        if (not path.is_relative_to(base) or path.relative_to(base).as_posix() != name
                or type(entry.get("bytes")) is not int or entry["bytes"] <= 0
                or path.stat().st_size != entry["bytes"] or sha256(path) != entry.get("sha256")):
            raise ValueError(f"Asset integrity failure: {name}")
        files[name] = entry
    actual = set()
    for path in base.rglob("*"):
        if path.is_symlink() or not path.resolve().is_relative_to(base):
            raise ValueError(f"Unexpected link: {path}")
        if path.is_file():
            actual.add(path.relative_to(base).as_posix())
    if actual != {manifest_name, *files} or manifest_name in files:
        raise ValueError(f"Unlisted asset in {base}")
    for name, entry in files.items():
        license_name = entry.get("license")
        if (not isinstance(license_name, str) or license_name not in files
                or not (Path(license_name).name == "LICENSE" or license_name.endswith(".txt"))
                or not (base / license_name).read_text(encoding="utf-8").strip()):
            raise ValueError(f"Missing license for {name}")
    return files


def validate_three():
    base = AR_ROOT / "vendor/three"
    lock = base / "manifest.json"
    if sha256(lock) != "046356864e483497485e7cac0de8ec750f66b5277108535e77f3b38b9c6f9274":
        raise ValueError("Unrecognized Three.js lock manifest")
    manifest = json.loads(lock.read_text(encoding="utf-8"))
    files = validate_assets(base, lock.name, manifest)
    for name in files:
        if name.endswith(".js"):
            source = (base / name).read_text(encoding="utf-8")
            if re.search(r"""(?:from\s*|import\s*\(?\s*)['"]three(?:/|['"])""", source):
                raise ValueError(f"Bare Three import: {name}")


def validate_stage_model(path, triangles):
    """Reject external buffers/images even when the container itself is signed."""
    with path.open("rb") as stream:
        raw = stream.read(20)
        if len(raw) != 20:
            raise ValueError(f"Truncated GLB: {path}")
        magic, version, size, count, kind = struct.unpack("<4sIII4s", raw)
        if (magic != b"glTF" or version != 2 or kind != b"JSON" or size != path.stat().st_size
                or count > size - 28 or count % 4):
            raise ValueError(f"Invalid GLB: {path}")
        data = json.loads(stream.read(count))
        bin_size, kind = struct.unpack("<I4s", stream.read(8))
        if kind != b"BIN\0" or 28 + count + bin_size != size:
            raise ValueError(f"Missing GLB binary chunk: {path}")
    for key in ("images", "buffers"):
        if any("uri" in item for item in data.get(key, [])):
            raise ValueError(f"External {key} in GLB: {path}")
    if "EXT_meshopt_compression" not in data.get("extensionsRequired", []):
        raise ValueError(f"Missing Meshopt compression: {path}")
    primitives = [p for mesh in data["meshes"] for p in mesh["primitives"]]
    indices = [p.get("indices") for p in primitives]
    if (not primitives or any(p.get("mode", 4) != 4 for p in primitives)
            or any(type(i) is not int or not 0 <= i < len(data["accessors"]) for i in indices)):
        raise ValueError(f"Expected indexed triangles: {path}")
    if type(triangles) is not int or triangles <= 0 or sum(data["accessors"][i]["count"] for i in indices) != triangles*3:
        raise ValueError(f"Wrong triangle count: {path}")
    return data


def validate_arena(base, item):
    """The runtime generates this set from a signed metre-scale description."""
    name = "neon-arena/manifest.json"
    if (item.get("procedural") != name or name not in item["resources"]
            or item.get("premiere") != {"procedural": name}):
        raise ValueError("Unlisted arena descriptor")
    stage = json.loads((base / name).read_bytes())
    if (stage.get("schemaVersion") != 1 or stage.get("stage") != item["id"]
            or stage.get("renderer") != "neon-arena-v1" or stage.get("units") != "m"
            or stage.get("deck") != {"radii": [2.14, 2.47, 2.8], "rise": .151}
            or stage.get("wall") != {"radius": 5.48, "height": 5.3, "panels": 36}
            or stage.get("halo") != {"radius": 1.93, "position": [0, 1.67, -3.4]}
            or stage.get("rig") != {"radius": 3.51, "height": 3.72, "heads": 16}
            or stage.get("audio") != {"sourceStageId":"prism-nova", "license":"prism-nova/LICENSE.txt"}):
        raise ValueError("Invalid Neon Arena layout")


def validate_premiere(base, item):
    stage=item["id"]
    resources=set(item["resources"])
    if stage in STAGE_IDS and not {"premiere", "show"}.issubset(item):
        raise ValueError(f"Incomplete Premiere assets for {stage}")
    if stage=="neon-arena":
        validate_arena(base,item)
    elif stage == "splat-stage":
        splat_rel = item["premiere"].get("splat")
        if splat_rel != "splat-stage/premiere/scene.4dv" or splat_rel not in resources:
            raise ValueError("Invalid static 3DGS stage resource")
        with (base / splat_rel).open("rb") as stream:
            if stream.read(4) != b"4DV1":
                raise ValueError("Invalid 4DV1 static 3DGS scene")
    elif stage in ("snow-sunrise-16k", "panorama-meadow"):
        expected_env = "snow-sunrise" if stage == "snow-sunrise-16k" else "grasslands-sunset"
        if item["premiere"] != {"cubemap": expected_env}:
            raise ValueError(f"Invalid cubemap environment for {stage}")
        catalog = json.loads((base.parent / "environments/catalog.json").read_bytes())
        sky = next((env for env in catalog["items"] if env["id"] == expected_env), None)
        for face in ("px", "nx", "py", "ny", "pz", "nz"):
            entry = sky and sky["resources"]["faces"].get(face)
            path = f"{expected_env}/{face}.jpg"
            if not entry or entry["path"] != path or entry["size"] != 4096:
                raise ValueError(f"Invalid cubemap face for {stage}")
            image = resolve_asset(base.parent / "environments", path)
            if image.stat().st_size != entry["bytes"] or sha256(image) != entry["sha256"]:
                raise ValueError(f"Cubemap integrity error for {stage}")
    elif "premiere" in item:
        p=item["premiere"]
        model,env=p["model"],p["environment"]
        if (not {model,env}.issubset(resources) or model!=stage+"/premiere/stage.glb"
                or not (env.endswith("/premiere/house.hdr") or (env.startswith("_shared/") and env.endswith(".hdr")))):
            raise ValueError("Invalid Premiere model reference")
        data=validate_stage_model(base/model,p["triangles"])
        if stage in TRIPTYCH:
            if (any(p[key] != item[key] for key in ("model", "environment", "triangles"))
                    or p["triangles"] > 55000 or "KHR_texture_basisu" not in data["extensionsRequired"]):
                raise ValueError(f"Expected one mobile KTX2 stage for {stage}")
        with (base/env).open("rb") as stream:
            header=stream.read(512)
            if not header.startswith(b"#?RADIANCE") or b"-Y 1024 +X 2048" not in header:
                raise ValueError("Expected 2K Radiance environment")
        if stage in ("basketball-arena", "cycles-alpine", "cinema-dome", "bistro-plaza", "royal-palace-3d", "mirrored-hall-3d", "sponza-courtyard", "xiata-valley") or stage in SPATIAL_ENV_STAGES:
            cubemap_map = {"cinema-dome": "cycles-vista", "royal-palace-3d": "royal-palace", "mirrored-hall-3d": "mirrored-hall", "xiata-valley": "alps-peak"}
            if stage in cubemap_map:
                expected_env = cubemap_map[stage]
                if p.get("cubemap") != expected_env:
                    raise ValueError(f"Invalid cubemap environment for {stage}")
                catalog = json.loads((base.parent / "environments/catalog.json").read_bytes())
                sky = next((env for env in catalog["items"] if env["id"] == expected_env), None)
                optional_path = base.parent / "optional-assets.manifest.json"
                optional_envs = set()
                if optional_path.is_file():
                    opt_data = json.loads(optional_path.read_bytes())
                    optional_envs = {e.get("id") for e in opt_data.get("environments", []) if isinstance(e, dict)}
                env_dir_exists = (base.parent / "environments" / expected_env).is_dir()
                for face in ("px", "nx", "py", "ny", "pz", "nz"):
                    entry = sky and sky["resources"]["faces"].get(face)
                    path = f"{expected_env}/{face}.jpg"
                    if not entry or entry["path"] != path or entry["size"] != 4096:
                        raise ValueError(f"Invalid cubemap face for {stage}")
                    if expected_env in optional_envs and not env_dir_exists:
                        continue
                    image = resolve_asset(base.parent / "environments", path)
                    if image.stat().st_size != entry["bytes"] or sha256(image) != entry["sha256"]:
                        raise ValueError(f"Cubemap integrity error for {stage}")
        else:
            if not data.get("animations") or not all(a.get("channels") and a.get("samplers") for a in data["animations"]):
                raise ValueError("Missing stage mechanism")
            surfaces=0
            for mesh in data["meshes"]:
                for part in mesh["primitives"]:
                    m=data["materials"][part["material"]]
                    if stage in TRIPTYCH and ("occlusionTexture" not in m or "TANGENT" not in part["attributes"]):
                        raise ValueError("Missing baked surface or tangent")
                    if "occlusionTexture" not in m:
                        continue
                    surfaces+=1
                    ao=m["occlusionTexture"]
                    if ao.get("texCoord")!=1 or not {"TEXCOORD_0","TEXCOORD_1"}<=part["attributes"].keys():
                        raise ValueError("Missing UV channels")
                    pbr=m["pbrMetallicRoughness"]
                    for slot in (ao,m["normalTexture"],pbr["baseColorTexture"],pbr["metallicRoughnessTexture"]):
                        texture=data["textures"][slot["index"]]
                        if "KHR_texture_basisu" in texture.get("extensions",{}):
                            source=texture["extensions"]["KHR_texture_basisu"]["source"]
                            if data["images"][source]["mimeType"]!="image/ktx2":
                                raise ValueError("Invalid KTX2 reference")
                        elif stage in TRIPTYCH or slot is ao or slot is m["normalTexture"]:
                            raise ValueError("Missing compressed surface")
            if not surfaces:
                raise ValueError("Missing PBR surfaces")
    if "show" in item:
        if item["show"]!=stage+"/show.json" or item["show"] not in resources:
            raise ValueError("Unlisted Premiere show")
        show=json.loads((base/item["show"]).read_bytes())
        audio=show["audio"]
        short=show["shortForm"]
        if (show.get("schemaVersion")!=2 or show["stage"]!=stage or audio["rate"]!=48000 or
                audio["duration"]!=short["duration"] or short["duration"]!=28 or short["bpm"]!=120 or
                len(set(audio["stingers"]))<8 or show["fullSymphony"]["acts"]!=5):
            raise ValueError("Invalid Premiere programme")
        sounds=[stem+ext for stem in [audio["main"],*audio["stingers"]] for ext in (".ogg",".m4a")]
        bank = {
            "neon-arena": "prism-nova", "snow-sunrise-16k": "snowfield-sunrise",
            "panorama-meadow": "steppe-horizon", "cycles-alpine": "steppe-horizon",
            "basketball-arena": "dunhuang-grotto",
            "splat-stage": "steppe-horizon", "cinema-dome": "steppe-horizon",
            "bistro-plaza": "steppe-horizon", "royal-palace-3d": "steppe-horizon",
            "mirrored-hall-3d": "steppe-horizon", "sponza-courtyard": "steppe-horizon",
            "xiata-valley": "steppe-horizon",
            "yangshuo-karst": "steppe-horizon", "xiata-ancient-path": "steppe-horizon",
            "art-gallery": "prism-nova", "heidu-mountain": "snowfield-sunrise",
            "coastal-retreat": "steppe-horizon", "beachfront-cinema": "prism-nova",
            "madagascar-island": "steppe-horizon", "seychelles-beach": "steppe-horizon",
            "minimalist-black": "prism-nova",
        }.get(stage, stage)
        if audio.get("sourceStageId",stage) != bank:
            raise ValueError("Invalid stage audio bank")
        for f in [*sounds,audio["ir"]]:
            if "/" in f or bank+"/audio/"+f not in resources:
                raise ValueError("Unlisted music file "+f)


def validate_stages():
    base = AR_ROOT / "content/stages"
    catalog = json.loads((base / "catalog.json").read_text(encoding="utf-8"))
    files = validate_assets(base, "catalog.json", catalog)
    if not isinstance(catalog.get("items"), list):
        raise ValueError("Missing stage list")
    ids = set()
    for item in catalog["items"]:
        stage = item.get("id")
        if not isinstance(stage, str) or not CONTENT_ID.fullmatch(stage) or stage in ids:
            raise ValueError(f"Invalid stage ID: {stage}")
        ids.add(stage)
        resources = item.get("resources")
        model, environment = item.get("model"), item.get("environment")
        if (not isinstance(resources, list) or not resources
                or any(not isinstance(name, str) or name not in files for name in resources)
                or len(resources) != len(set(resources))):
            raise ValueError(f"Missing stage resources: {stage}")
        if stage in ("neon-arena", "snow-sunrise-16k", "panorama-meadow", "splat-stage"):
            validate_premiere(base,item)
            continue
        if (model not in resources or environment not in resources
                or not model.startswith(stage + "/") or not model.endswith(".glb")
                or not (environment.startswith(stage + "/") or environment.endswith("/premiere/house.hdr") or environment.startswith("_shared/"))
                or not environment.endswith(".hdr")):
            raise ValueError(f"Missing stage resources: {stage}")
        validate_stage_model(base / model, item.get("triangles"))
        validate_premiere(base,item)
        with (base / environment).open("rb") as stream:
            if not stream.read(512).startswith(b"#?RADIANCE"):
                raise ValueError(f"Invalid HDR environment: {environment}")
    budgets = {}
    for stage in ids & TRIPTYCH:
        sizes = {name: entry["bytes"] for name, entry in files.items() if name.startswith(stage + "/")}
        sizes["cover"] = resolve_asset(AR_ROOT, f"xr/review/{stage}.jpg").stat().st_size
        sizes["lock"] = (ROOT / "tools/stages/sources" / stage / "assets.lock.json").stat().st_size
        budgets[stage] = sizes
    validate_triptych_budget(budgets)
    if not STAGE_IDS.issubset(ids):
        raise ValueError(f"Missing stages: {sorted(STAGE_IDS - ids)}")
    font = "_shared/lumina-sc.woff2"
    if font not in files or not (base / font).read_bytes().startswith(b"wOF2"):
        raise ValueError("Missing WOFF2 title font")


# Static ESM edges and literal import() calls under xr/ must resolve at any
# deployment prefix. The browser test also verifies runtime-constructed URLs.
IMPORT_URL = re.compile(r"""(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)["']([^"']+)["']""")


def validate_entries():
    for name in ("index.html", "xr/index.html", "xr/studio.html", "xr/studio/app.js",
                 "xr/objects/app.js", "xr/review.html", "xr/review/app.js", "xr/review/style.css",
                 "xr/objects/stage/intro.json"):
        if not resolve_asset(AR_ROOT, name).stat().st_size:
            raise ValueError(f"Empty release resource: {name}")
    for stage in STAGE_IDS - {"snow-sunrise-16k"}:  # Uses the verified nz cubemap face.
        image = resolve_asset(AR_ROOT, f"xr/review/{stage}.jpg")
        if not image.read_bytes().startswith(b"\xff\xd8\xff"):
            raise ValueError(f"Invalid review thumbnail: {image}")
        if stage == "neon-arena" and image.stat().st_size > 250 * 1024:
            raise ValueError(f"Oversized review thumbnail: {image}")
    for path in AR_ROOT.rglob("*"):
        if path.is_relative_to(AR_ROOT / "content/cast-ext"):
            continue  # This entire optional mount is excluded below.
        if path.suffix.lower() in {".gsseq", ".gseq"}:
            raise ValueError(f"Keep local recordings outside the public ar/ site: {path}")
    for path in (AR_ROOT / "xr").rglob("*.js"):
        for url in IMPORT_URL.findall(path.read_text(encoding="utf-8")):
            if not url.startswith(("./", "../")):
                raise ValueError(f"Non-relative module {url} in {path}")
            resolve_asset(path.parent, url)


def validate_premiere_entries():
    """Enforce the second entry at package time, independent of the classic site."""
    for name in ("xr/premiere.html", "xr/premiere/app.js", "xr/premiere/style.css",
                 "xr/premiere/audio/probe.ogg", "xr/premiere/audio/probe.m4a"):
        if not resolve_asset(AR_ROOT, name).stat().st_size:
            raise ValueError(f"Empty Premiere release resource: {name}")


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
    validate_three()
    validate_stages()
    validate_entries()
    validate_premiere_entries()
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".package-ar-", dir=output.parent) as temporary:
        bundle = Path(temporary) / "bundle"
        ignore = lambda directory, names: {
            name for name in names
            if name.startswith(".") or name == "__pycache__" or (name == "setup" and not include_lan_setup)
            or Path(directory) / name in {AR_ROOT / "relocalize", AR_ROOT / "vendor/web-slam", AR_ROOT / "content/cast-ext"}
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
    except (OSError, ValueError, KeyError, TypeError) as error:
        parser.exit(1, f"Packaging failed: {error}\n")
