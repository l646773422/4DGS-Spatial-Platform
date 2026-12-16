"""Run the frozen M0 suite serially, keeping releases, uploads and evidence isolated."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import traceback

ROOT = Path(__file__).resolve().parents[2]
RESULTS = ROOT / "test-results/stage-upgrade"
REFERENCE = ROOT / "docs/stage-upgrade/evidence/regressions.json"
# bench-kernel starts Playwright through another node process.
BROWSER = set("""xr-player-ui anchor-gsseq-v3 xr-objects-ui xr-check-ui ply-sequence-ui
    mobile-gsseq-ar ar-entry-ui ar-human ar-placement ar-release ar bench-kernel compact-ui
    content-retry-ui decode-ui decode-webkit gaussian-clip-ui loading-ui local-ftc-ui mobile-map
    mobile-objects-ui player startup-ui surface-ui upload-paused-ui upload-ui viewer-quality-effects
    xr-room-capture""".split())
FIXTURES = {
    "anchor-gsseq-v3": ("I3DV_Anchor_690_Windows", "I3DV_Anchor_690_v3.gsseq"),
    "bench-kernel": ("Latin_SH3_HairLocked_640_738_v2.gsseq", "latin_250_259.gsseq"),
    "mobile-gsseq-ar": ("I3DV_Anchor_690_v3.gsseq", "latin_250_259.gsseq", "Latin_SOG_690_50_v2.gsseq"),
    "ply-sequence-ui": ("latin_250_259.gsseq", "Latin_SOG_690_50.gsseq", "Latin_SOG_690_50_v2.gsseq"),
    "ply-sequence": ("latin_250_259.gsseq", "Latin_SOG_690_50.gsseq", "Latin_SOG_690_50_v2.gsseq",
                     "Latin_SOG_690_250_v2.gsseq"),
}


def environment():
    env = dict(os.environ, TEST_CONTENT="id01", PYTHONUTF8="1", PYTHON=sys.executable)
    env.pop("NATIVE_WORKER_PATH", None)
    runtime = Path.home() / ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright"
    chrome = Path("C:/Program Files/Google/Chrome/Application/chrome.exe")
    if runtime.is_dir():
        env.setdefault("PLAYWRIGHT_MODULE", str(runtime))
    if chrome.is_file():
        env.setdefault("CHROME_EXECUTABLE", str(chrome))
    env["MAP_CAMERA_FIXTURE"] = str(Path(env.get(
        "MAP_CAMERA_FIXTURE", ROOT / "test-results/web-slam-stage/real-case1/live-case1.y4m")).resolve())
    return env


def snapshot(target, names):
    # Many legacy scripts write to ../test-results relative to __dirname, others
    # use cwd. Give both an isolated copy. Never copy credentials, Git or uploads.
    for name in ("serve.py", "ftc_uploads.py", "upload_storage.py", "4D-Editing-Results.html",
                 "show_store.py", "show_http.py", "show_blueprint.py", "show_media.py", "show_image.py"):
        shutil.copy2(ROOT / name, target / name)
    if "player" in names:
        (target / "backup").mkdir()
        baseline = Path("backup/4D-Editing-Results.original.html")
        shutil.copy2(ROOT / baseline, target / baseline)
    for name in ("tools", "ar", "src"):
        shutil.copytree(ROOT / name, target / name, ignore=shutil.ignore_patterns("__pycache__", "node_modules"))
    for name in ("dist", "test-results"):
        (target / name).mkdir()
    fixtures = {fixture for name in names for fixture in FIXTURES.get(name, ())}
    if names.intersection({"ply-sequence", "ply-sequence-ui"}) and (ROOT / "dist/latin_250_259").is_dir():
        fixtures.add("latin_250_259")
    for name in sorted(fixtures):
        src, dest = ROOT / "dist" / name, target / "dist" / name
        if src.is_dir():
            shutil.copytree(src, dest)
        else:
            shutil.copy2(src, dest)
    digest = hashlib.sha256()
    for path in sorted((target / "ar").rglob("*")):
        if path.is_file():
            digest.update(path.relative_to(target).as_posix().encode() + b"\0")
            with path.open("rb") as stream:
                for block in iter(lambda: stream.read(1048576), b""):
                    digest.update(block)
    return digest.hexdigest()


def invoke(test, cwd, output, env, timeout):
    folder = "build" if test == "package-ar.py" else "tests"
    cmd = [sys.executable if test.endswith(".py") else "node", str(Path("tools", folder, test))]
    if test == "test-upload-ui.cjs":
        cmd.append("ar/content/id01/model.ftc")
    if test == "test-ar.cjs":
        # This original test intentionally verifies the local HTTPS setup.
        # Playwright APIRequestContext runs in Node, outside Chrome's CA store.
        env = dict(env, NODE_USE_SYSTEM_CA="1")
    start = time.monotonic()
    with (output / (Path(test).stem + ".log")).open("xb") as log:
        try:
            result = subprocess.run(cmd, cwd=cwd, env=env, timeout=timeout, stdout=log, stderr=subprocess.STDOUT)
            code = result.returncode
        except subprocess.TimeoutExpired:
            log.write(f'\nTimed out after {timeout} seconds.\n'.encode())
            code = "timeout"
    line = json.dumps([test, code, round(time.monotonic() - start, 2)])
    print(line, flush=True)
    with (output / "index.jsonl").open("a", encoding="utf-8") as index:
        print(line, file=index)
    return code


def run(args):
    reference = json.loads(REFERENCE.read_text(encoding="utf-8"))["post"]
    tests = {Path(name).stem.removeprefix("test-"): name for name in reference}
    if len(tests) != 60 or not BROWSER.issubset(tests) or any(name.endswith("-adb") for name in tests):
        raise ValueError("Unexpected reference suite")
    if args.only:
        wanted = {Path(name).stem.removeprefix("test-") for name in args.only}
        if not wanted.issubset(tests):
            raise ValueError(f"Unknown M0 test(s): {wanted - tests.keys()}")
    else:
        wanted = set(tests)
    if args.phase == "unit":
        wanted -= BROWSER
    elif args.phase == "browser":
        wanted &= BROWSER
    if not wanted:
        raise ValueError("No tests selected")
    env = environment()
    if "mobile-map" in wanted and not Path(env["MAP_CAMERA_FIXTURE"]).is_file():
        raise FileNotFoundError("Set MAP_CAMERA_FIXTURE to a case1 Y4M camera fixture")
    parent = (RESULTS / args.suite).resolve()
    if parent.parent != RESULTS.resolve():
        raise ValueError("Use one directory name for --suite")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    output = parent / (stamp + "-" + args.phase)
    output.mkdir(parents=True, exist_ok=False)
    print("Results:", output, flush=True)
    failures = []
    with tempfile.TemporaryDirectory(prefix="work-", dir=output) as temporary:
        work = Path(temporary).resolve()
        if work.parent != output:
            raise ValueError("Temporary path outside report")
        digest = snapshot(work, wanted)
        info = dict(arSHA256=digest, phase=args.phase, tests=[tests[t] for t in tests if t in wanted],
                    camera=env["MAP_CAMERA_FIXTURE"], timestampUTC=stamp)
        (output / "run.json").write_text(json.dumps(info, indent=2), encoding="utf-8")
        sys.path.insert(0, str(work))
        import serve
        # Browser navigation cancels some pending diagnostic POSTs. Retain
        # request tracebacks separately from the per-test stdout and exit code.
        class LocalServer(serve.ThreadingHTTPServer):
            def handle_error(self, request, client_address):
                with (output / "server.log").open("a", encoding="utf-8") as log:
                    print(datetime.now(timezone.utc).isoformat(), client_address, file=log)
                    traceback.print_exc(file=log)

        server = LocalServer(("127.0.0.1", 0), serve.Handler)
        server.upload_storage = serve.LocalUploadStorage(work / "uploads")
        serve.Handler.log_message = lambda *args: None
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        env["TEST_ORIGIN"] = f"http://127.0.0.1:{server.server_port}"
        try:
            if "ar-release" in wanted and invoke("package-ar.py", work, output, env, args.timeout):
                failures.append("package-ar.py")
                wanted.remove("ar-release")
            for key, test in tests.items():
                if key not in wanted:
                    continue
                server.uploads_enabled = key == "upload-ui"
                # This test deliberately checks the actual .git overwrite guard.
                # It writes to a unique temporary directory and never to .git.
                cwd = ROOT if key == "package-ar" else work
                if invoke(test, cwd, output, env, args.timeout):
                    failures.append(test)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()
            (work / "test-results").rename(output / "artifacts")
            bundle = work / "dist/4dgs"
            if bundle.is_dir():
                bundle.rename(output / "release")
    print("Failed:", failures, flush=True)
    return 1 if failures else 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--phase", choices=("unit", "browser", "all"), default="all")
    parser.add_argument("--suite", default="m1-regress", help="Subdirectory of test-results/stage-upgrade")
    parser.add_argument("--timeout", type=int, default=300, help="Timeout per script, seconds")
    parser.add_argument("--only", nargs="+", help="Selected M0 tests, e.g. test-xr-objects-ui.cjs")
    sys.exit(run(parser.parse_args()))
