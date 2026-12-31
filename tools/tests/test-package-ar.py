"""Check release overwrite boundaries without touching source directories."""
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import struct
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from stages import actor_contract as actors

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("package_ar", ROOT / "tools/build/package-ar.py")
package_ar = importlib.util.module_from_spec(spec)
spec.loader.exec_module(package_ar)


def rejects(callback):
    try:
        callback()
    except ValueError:
        return
    raise AssertionError("Unsafe or invalid input was accepted")


def test_contract(scratch):
    example = json.loads((ROOT / "docs/stage-upgrade/evidence/release/v3-example.json").read_text(encoding="utf-8"))
    declaration = example["actorContract"]
    info = dict(version=3, codec="i3dv-anchor", fps=25, duration=.4,
                peakAnchors=39171, peakSplats=374106, slotFloor=7316480)
    actors.validate_contract(example, info)
    for patch in ({"bounds": []}, {"groundingTime": .4}, {"sampledGeometry": [0]},
                  {"footContacts": [{"time": 0, "left": {"confidence": 1.01, "position": [1, 2, 3]}}]},
                  {"footContacts": [{"time": .1}, {"time": .1}]}):
        rejects(lambda: actors.validate_contract({**example, **patch}, info))
    for patch in ({"units": "cm"}, {"up": "Z"}, {"fps": 24}, {"exposureEV": float("nan")},
                  {"loop": [.4, .1]}, {"transfer": "raw"}, {"slotBytes": 1024}, {"version": 2},
                  {"peakAnchors": 1}, {"peakSplats": 10}, {"slots": 0}, {"audioOffset": None}):
        rejects(lambda: actors.validate_contract({**example, "actorContract": {**declaration, **patch}}, info))
    with tempfile.TemporaryDirectory(dir=scratch) as tmp:
        base = Path(tmp)
        # Payload is opaque to the stamping tool. Check offsets, immutable
        # recordings and payload hashes for all existing sequence containers.
        for version, codec in actors.CODECS.items():
            item = {**example, "actorContract": {**declaration, "version": version, "codec": codec}}
            source, dest = base / f"{version}.gsseq", base / f"{version}-tagged.gsseq"
            frames = [dict(offset=1024+40*i, byteLength=40) for i in range(10)]
            data = json.dumps(dict(version=version, codec=codec, fps=25, frames=frames)).encode()
            payload = bytes(range(40))*10
            source.write_bytes(struct.pack("<4sI", b"GSEQ", 1016) + data.ljust(1016) + payload)
            original = source.read_bytes()
            result = actors.embed(source, item, dest)
            assert result["calibrated"] and result["version"] == version
            assert original == source.read_bytes()
            header, offset, _ = actors.sequence_info(dest)
            assert dest.read_bytes()[offset:] == payload
            assert header["frames"][-1]["offset"] == offset + 360
            with dest.open("r+b") as output:
                output.seek(-1, 2)
                output.write(b"X")
            rejects(lambda: actors.inspect(dest))
            source.write_bytes(original[:-1])
            rejects(lambda: actors.inspect(source))

        # A real five-segment asset, ingested into an isolated test catalog.
        src = ROOT / "ar/content/id01"
        config = json.loads((src / "config.json").read_text(encoding="utf-8"))
        model = src / "model.ftc"
        info = actors.ftc_info(model)
        assert info["segments"] == 5 and info["peakSplats"] == 109640
        config["actorContract"] = {**declaration, "codec": info["codec"], "version": 1,
                                   "peakAnchors": 0, "peakSplats": info["peakSplats"], "loop": [0, 10]}
        catalog = base / "catalog.json"
        catalog.write_text(json.dumps({"schemaVersion": 1, "defaultContent": "demo", "items": [{"id": "demo"}]}))
        actors.register(model, config, catalog, "sample", "Sample")
        saved = json.loads((base / "sample/config.json").read_text(encoding="utf-8"))
        assert saved["sha256"] == package_ar.sha256(base / "sample/model.ftc")
        assert json.loads(catalog.read_text())["defaultContent"] == "demo"
        copied = base / "sample/model.ftc"
        with copied.open("r+b") as output:
            output.truncate(copied.stat().st_size - 1)
        rejects(lambda: actors.ftc_info(copied))
        for actor_id in ("../sample", "sample", "demo"):
            rejects(lambda: actors.register(model, config, catalog, actor_id, "Sample"))


def test_triptych_budget():
    mib = 1024**2
    stages = {name: {"stage.glb": 6 * mib, "house.hdr": 4 * mib, "score": mib, "cover": 200000}
              for name in package_ar.TRIPTYCH}
    package_ar.validate_triptych_budget(stages)
    def over(name, size):
        entries = {key: dict(value) for key, value in stages.items()}
        entries["snowfield-sunrise"][name] = size
        return entries
    rejects(lambda: package_ar.validate_triptych_budget(over("stage.glb", 13*mib//2 + 1)))
    rejects(lambda: package_ar.validate_triptych_budget(over("cover", 200001)))
    rejects(lambda: package_ar.validate_triptych_budget({"snowfield-sunrise": over("score", 4*mib)["snowfield-sunrise"]}))
    rejects(lambda: package_ar.validate_triptych_budget(over("score", 7*mib//2)))


def main():
    test_triptych_budget()
    package_ar.validate_objects()
    package_ar.validate_three()
    package_ar.validate_stages()
    base = ROOT / "ar/content/stages"
    snow = next(item for item in json.loads((base / "catalog.json").read_bytes())["items"]
                if item["id"] == "snow-sunrise-16k")
    rejects(lambda: package_ar.validate_premiere(base, dict(snow, premiere={"cubemap": "unknown"})))
    rejects(lambda: package_ar.validate_premiere(base, dict(snow, resources=[snow["show"]])))
    package_ar.validate_entries()
    rejects(lambda: package_ar.validate_stage_model(ROOT / "ar/content/stages/prism-nova/premiere/stage.glb", 1))
    config = json.loads((ROOT / "ar/content/id01/config.json").read_text(encoding="utf-8"))
    package_ar.validate_calibration(config, "id01")
    for changes in ({"referenceHeight": 0}, {"pivot": [0, float("nan"), 0]},
                    {"sourceUp": config["sourceRight"]}, {"groundingTime": -1}):
        rejects(lambda: package_ar.validate_calibration({**config, **changes}, "invalid"))
    rejects(lambda: package_ar.validate_output(ROOT / "tools"))
    rejects(lambda: package_ar.validate_output(ROOT / ".git"))
    scratch = ROOT / "test-results"
    scratch.mkdir(exist_ok=True)
    test_contract(scratch)
    # TemporaryDirectory only removes this verified workspace child on exit.
    with tempfile.TemporaryDirectory(prefix="package-check-", dir=scratch) as temporary:
        target = Path(temporary).resolve()
        assert target.is_relative_to(scratch.resolve())
        package_ar.validate_output(target)
        asset = target / "app.js"
        asset.write_text("generated code", encoding="utf-8")
        rejects(lambda: package_ar.validate_output(target))
        release = {"schemaVersion": 1, "files": [{"path": "app.js", "bytes": asset.stat().st_size,
                                                "sha256": package_ar.sha256(asset)}]}
        (target / "release.json").write_text(json.dumps(release), encoding="utf-8")
        package_ar.validate_output(target)
        sentinel = target / "user-notes.txt"
        sentinel.write_text("keep this", encoding="utf-8")
        rejects(lambda: package_ar.validate_output(target))
        assert sentinel.read_text(encoding="utf-8") == "keep this"
        sentinel.unlink()
        asset.write_text("manual edit", encoding="utf-8")
        rejects(lambda: package_ar.validate_output(target))
        assert asset.read_text(encoding="utf-8") == "manual edit"
    with tempfile.TemporaryDirectory(dir=scratch) as tmp:
        save = package_ar.AR_ROOT
        try:
            base = Path(tmp).resolve()
            package_ar.AR_ROOT = base
            (base / "catalog.json").write_text("{}")
            for name in ("ring.glb", "LICENSE"):
                (base / name).write_bytes(b"demo")
            rows = [dict(path=n, bytes=4, sha256=package_ar.sha256(base / n), license="LICENSE")
                    for n in ("ring.glb", "LICENSE")]

            def check(**patch):
                return package_ar.validate_assets(base, "catalog.json",
                    dict(schemaVersion=1, files=[{**rows[0], **patch}, rows[1]]))

            check()
            for path in ("../ring.glb", "https://example.org/a.glb", "%2e%2e/a", "./ring.glb", "/ring.glb"):
                rejects(lambda: check(path=path))
            rejects(lambda: check(license="missing.txt"))
            rejects(lambda: check(bytes=5))
            rejects(lambda: check(sha256="0"*64))
            (base / "unlisted.ktx2").touch()
            rejects(check)
            rejects(lambda: package_ar.validate_stage_model(base / "ring.glb", 42))
            for name in ("index.html", "xr/index.html", "xr/studio.html", "xr/studio/app.js", "xr/objects/app.js",
                         "xr/review.html", "xr/review/app.js", "xr/review/style.css", "xr/objects/stage/intro.json"):
                (base / name).parent.mkdir(exist_ok=True, parents=True)
                (base / name).write_text("demo")
            rejects(package_ar.validate_entries)
            for stage in package_ar.STAGE_IDS:
                (base / f"xr/review/{stage}.jpg").write_bytes(b"\xff\xd8\xff")
            package_ar.validate_entries()
            local = base / "private.gsseq"
            local.touch()
            rejects(package_ar.validate_entries)
            local.unlink()
            for url in ("./missing.js", "https://example.org/remote.js", "/ar/content.js", "three"):
                (base / "xr/review/app.js").write_text(f"import('{url}')")
                rejects(package_ar.validate_entries)
        finally:
            package_ar.AR_ROOT = save
    subprocess.run(["node", str(ROOT / "tools/tests/test-xr-perf-guards.cjs")], check=True)
    print("Package boundaries, actor contracts, stage integrity, review assets and offline imports: PASS")


if __name__ == "__main__":
    main()
