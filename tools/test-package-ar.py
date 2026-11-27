"""Check release overwrite boundaries without touching source directories."""
import importlib.util
import json
from pathlib import Path
import tempfile

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("package_ar", ROOT / "tools/package-ar.py")
package_ar = importlib.util.module_from_spec(spec)
spec.loader.exec_module(package_ar)


def rejects(callback):
    try:
        callback()
    except ValueError:
        return
    raise AssertionError("Unsafe or invalid input was accepted")


def main():
    package_ar.validate_objects()
    config = json.loads((ROOT / "ar/content/id01/config.json").read_text(encoding="utf-8"))
    package_ar.validate_calibration(config, "id01")
    for changes in ({"referenceHeight": 0}, {"pivot": [0, float("nan"), 0]},
                    {"sourceUp": config["sourceRight"]}, {"groundingTime": -1}):
        rejects(lambda: package_ar.validate_calibration({**config, **changes}, "invalid"))
    rejects(lambda: package_ar.validate_output(ROOT / "tools"))
    rejects(lambda: package_ar.validate_output(ROOT / ".git"))
    scratch = ROOT / "test-results"
    scratch.mkdir(exist_ok=True)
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
    print("Package overwrite boundaries, calibration and object dependency digests: PASS")


if __name__ == "__main__":
    main()
