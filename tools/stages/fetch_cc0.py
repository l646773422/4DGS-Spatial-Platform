"""Fetch pinned Poly Haven inputs. Only --lock may change an asset digest."""
from argparse import ArgumentParser
from concurrent.futures import ThreadPoolExecutor
from hashlib import md5, sha256
import json
from pathlib import Path, PurePosixPath
import re
import time
from urllib.parse import urlparse
from urllib.request import Request, urlopen

from v2.publish_assets import ROOT, write_json

CACHE = ROOT / "dist/stage-cache/polyhaven"
SOURCES = Path(__file__).parent / "sources"
RECIPES = {
    "snowfield-sunrise": {
        "stierberg_sunrise": "hdri",
        "snow_02": "nor_gl Displacement arm translucent",
        "snow_field_aerial": "nor_gl Displacement",
        "rock_face_03": "Diffuse nor_gl arm",
        "rock_face_01": "gltf",
    },
    "steppe-horizon": {
        "mpumalanga_veld": "hdri",
        "brown_mud_dry": "Diffuse nor_gl arm",
        "sparse_grass": "Diffuse nor_gl arm",
        "aerial_grass_rock": "Diffuse nor_gl",
        "rock_moss_set_02": "gltf",
    },
    "dunhuang-grotto": {
        "clay_plaster": "nor_gl Rough",
        "sandstone_cracks": "nor_gl Displacement",
        "old_sandstone_02": "Diffuse nor_gl arm",
        "sandstone_blocks_08": "Diffuse nor_gl",
        "worn_rock_natural_01": "Diffuse nor_gl",
    },
}


def download(url):
    parsed = urlparse(url)
    if parsed.scheme != "https" or parsed.hostname not in {"api.polyhaven.com", "dl.polyhaven.org"}:
        raise ValueError("Unexpected Poly Haven host " + url)
    for attempt in range(4):
        try:
            with urlopen(Request(url, headers={"User-Agent": "LuminaTriptych/1.0"}), timeout=75) as response:
                return response.read()
        except OSError:
            if attempt == 3:
                raise
            time.sleep(2 ** attempt)


def relative(name):
    if not re.fullmatch(r"[\w.-]+(?:/[\w.-]+)*", name) or ".." in name or name.startswith("."):
        raise ValueError("Unsafe Poly Haven path " + name)
    return name


def discover(spec):
    id_, maps = spec
    info = json.loads(download("https://api.polyhaven.com/info/" + id_))
    files = json.loads(download("https://api.polyhaven.com/files/" + id_))
    records = []

    def add(key, name, source):
        records.append(dict(key=key, path=relative(name), url=source["url"], bytes=source["size"], md5=source["md5"]))

    for key in maps.split():
        res = "2k" if key == "hdri" else "1k"
        formats = files[key][res]
        extension = {"hdri": "hdr", "gltf": "gltf"}.get(key, "png" if "png" in formats else "jpg")
        source = formats[extension]
        add(key, PurePosixPath(source["url"]).name, source)
        for path, extra in sorted(source.get("include", {}).items()):
            add("include", path, extra)
    return dict(id=id_, authors=list(info["authors"]), license="CC0-1.0",
                page="https://polyhaven.com/a/" + id_, resolution=res, files=records)


def fetch(stage, *, lock=False, offline=False):
    path = SOURCES / stage / "assets.lock.json"
    if lock and offline:
        raise ValueError("--offline cannot update the lock")
    with ThreadPoolExecutor(4) as pool:
        if lock:
            assets = list(pool.map(discover, RECIPES[stage].items()))
        else:
            assets = json.loads(path.read_bytes())["assets"]
        if [a["id"] for a in assets] != list(RECIPES[stage]):
            raise ValueError("Unexpected set of source assets")

        def verify(pair):
            asset, row = pair
            dest = CACHE / asset["id"] / relative(row["path"])
            if dest.is_symlink() or not dest.resolve().is_relative_to(CACHE.resolve()):
                raise ValueError(dest)
            if not dest.exists() and offline:
                raise FileNotFoundError(dest)
            raw = dest.read_bytes() if dest.exists() else download(row["url"])
            digest = sha256(raw).hexdigest()
            if (len(raw) != row["bytes"] or md5(raw).hexdigest() != row["md5"]
                    or (not lock and row["sha256"] != digest)):
                raise ValueError("Checksum mismatch " + str(dest))
            row["sha256"] = digest
            if not dest.exists():
                dest.parent.mkdir(exist_ok=True, parents=True)
                temp = dest.with_suffix(dest.suffix + ".part")
                temp.write_bytes(raw)
                temp.replace(dest)
            print(digest, dest.name, flush=True)

        list(pool.map(verify, [(a, row) for a in assets for row in a["files"]]))
    result = {}
    for asset in assets:
        id_ = asset["id"]
        files = asset["files"]
        result[id_] = maps = {r["key"]: CACHE / id_ / r["path"] for r in files if r["key"] != "include"}
        if set(maps) != set(RECIPES[stage][id_].split()) or asset["license"] != "CC0-1.0":
            raise ValueError(id_)
        if "gltf" in maps:
            doc = json.loads(maps["gltf"].read_bytes())
            includes = {relative(x["uri"]) for section in ("images", "buffers") for x in doc[section]}
            if includes != {f["path"] for f in files if f["key"] == "include"}:
                raise ValueError("Unpinned glTF dependencies")
    if lock:
        path.parent.mkdir(parents=True, exist_ok=True)
        write_json(path, dict(stage=stage, source="https://polyhaven.com/license", assets=assets))
    return result


def license_text(stage):
    assets = json.loads((SOURCES / stage / "assets.lock.json").read_bytes())["assets"]
    lines = [stage, "", "Original staging, geometry arrangements, baked lighting, music and sound design by LUMINA.",
             "This work incorporates the following CC0-1.0 materials from Poly Haven.",
             "https://polyhaven.com/license", ""]
    for a in assets:
        lines.append(f"{a['id']} by {', '.join(a['authors'])}  {a['page']}")
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=RECIPES)
    parser.add_argument("--lock", action="store_true", help="Discover files and pin their downloaded bytes")
    parser.add_argument("--offline", action="store_true")
    args = parser.parse_args()
    fetch(**vars(args))
