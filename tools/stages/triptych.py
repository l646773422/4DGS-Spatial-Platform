"""Rebuild one natural-light venue, including score, from the pinned source files."""
from argparse import ArgumentParser
import json
import os
from pathlib import Path
from subprocess import run
import sys

from fetch_cc0 import RECIPES, fetch, license_text
from v2.publish_assets import ROOT, STAGES, register

HERE = Path(__file__).resolve().parent


def tools_dir(option):
    if option:
        return Path(option).resolve(strict=True)
    choices = [ROOT / "dist/stage-tools"]
    if (ROOT / ".git").exists():
        common = run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"],
                     cwd=ROOT, check=True, capture_output=True, text=True).stdout.strip()
        choices.append(Path(common).parent / "dist/stage-tools")
    for folder in choices:
        if (folder / "node_modules/.bin/gltf-transform.cmd").is_file():
            return folder
    raise FileNotFoundError("Provide --tools-dir with Blender, Basis, glTF Transform, ffmpeg and lumina-audio")


def release(stage):
    directory = STAGES / stage
    info = json.loads((ROOT / "dist/stage-v2" / stage / "publish.json").read_bytes())
    show = json.loads((directory / "show.json").read_bytes())
    if show["stage"] != stage:
        raise ValueError("Incorrect programme")
    audio = show["audio"]
    paths = [directory / "audio" / (stem + ext)
             for stem in (audio["main"], *audio["stingers"]) for ext in (".ogg", ".m4a")]
    paths.extend([directory / "audio" / audio["ir"], directory / "show.json"])
    for key in ("model", "environment"):
        paths.append(STAGES / info[key])
    (directory / "LICENSE.txt").write_bytes(license_text(stage).encode("utf8"))
    paths.append(directory / "LICENSE.txt")
    geometry = {key: info[key] for key in ("model", "environment", "triangles")}
    register(stage, paths, name=info["name"], show=f"{stage}/show.json", premiere=geometry, **geometry)


def build(stage, tools, device, offline, steps):
    env = dict(os.environ, STAGE_TOOLS=str(tools), PYTHONUTF8="1")
    if "bake" in steps:
        fetch(stage, offline=offline)
        if stage == 'dunhuang-grotto':
            run(['node', HERE / 'grotto-art.cjs'], cwd=ROOT, env=env, check=True)
        blender = next(tools.glob("blender-4.5.*/blender.exe"))
        script = HERE / ("build_" + stage.replace("-", "_") + ".py")
        run([blender, "--background", "--factory-startup", "--disable-autoexec", "--python-exit-code", "1",
             "--python", script, "--", "--premiere", "--no-render", "--device", device,
             "--size", "2048", "--samples", "256"], cwd=ROOT, env=env, check=True)
    if "pack" in steps:
        run([sys.executable, HERE / "publish-v2.py", stage, "--tools-dir", tools],
            cwd=ROOT, env=env, check=True)
    if "music" in steps:
        run([tools / "lumina-audio/Scripts/python.exe", HERE / "triptych_score.py", stage],
            cwd=ROOT, env=env, check=True)
    if "register" in steps:
        release(stage)


if __name__ == "__main__":
    cli = ArgumentParser(description=__doc__)
    cli.add_argument("stage", choices=RECIPES)
    cli.add_argument("--offline", action="store_true")
    cli.add_argument("--device", choices=["OPTIX", "CPU"], default="OPTIX")
    cli.add_argument("--tools-dir", default=os.getenv("STAGE_TOOLS"))
    parts = ["bake", "pack", "music", "register"]
    cli.add_argument("--steps", nargs="+", choices=parts, default=parts)
    args = cli.parse_args()
    build(args.stage, tools_dir(args.tools_dir), args.device, args.offline, args.steps)
