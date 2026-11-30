"""Prepare the local web-slam runtime and case1 map for the camera probe."""

import argparse
import json
from pathlib import Path
import shutil
from tempfile import NamedTemporaryFile


ROOT = Path(__file__).resolve().parents[1]
SLAM = ROOT / "web-slam"
RUNTIME = ("relocalizer.js", "worker.js", "core.js", "metrics.js")
OPENCV = {"opencv.js": "opencv.js", "opencv-js.LICENSE": "LICENSE"}


def copy(source, destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=destination.parent, delete=False) as stream:
        temporary = Path(stream.name)
    try:
        shutil.copyfile(source, temporary)
        temporary.replace(destination)
    finally:
        temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--case-map", type=Path, required=True)
    parser.add_argument("--opencv-dir", type=Path, default=SLAM / "vendor")
    args = parser.parse_args()
    map_file = args.case_map
    try:
        data = json.loads(map_file.read_text(encoding="utf-8"))
        if data.get("version") != 1 or not data.get("keyframes") or not isinstance(data.get("camera"), dict):
            raise ValueError("expected a version 1 web-slam map")
        target = ROOT / "ar/vendor/web-slam"
        entries = [(SLAM / name, target / name) for name in RUNTIME]
        entries.extend((args.opencv_dir / source, target / "vendor" / destination)
                       for source, destination in OPENCV.items())
        for source, _ in entries:
            if not source.is_file():
                raise ValueError(f"{source} is missing. Initialize web-slam and run npm ci in it.")
        for source, destination in entries:
            copy(source, destination)
        copy(map_file, ROOT / "ar/relocalize/maps/case1.json")
    except (OSError, ValueError, AttributeError) as error:
        parser.exit(1, f"Could not prepare case1: {error}\n")
    print(f"case1 ready with {len(data['keyframes'])} keyframes at /ar/relocalize/")


if __name__ == "__main__":
    main()
