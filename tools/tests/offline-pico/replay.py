"""Replay signed deliveries on the production loopback responder in a fresh Chrome profile."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

from mount import ROOT, apk_rows, serve

sys.path.insert(0, str(ROOT / "tools/offline-pico"))
from bundle import verify_bundle


def replay(folder, source=None, full=False):
    verify_bundle(folder)
    with zipfile.ZipFile(folder / "Show.apk") as apk:
        manifest = json.loads(apk.read("assets/offline/offline-manifest.json"))
    with tempfile.TemporaryDirectory(prefix="offline-replay-") as temp:
        with serve(Path(temp), apk_rows(folder)) as base:
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            files = {row["path"]: row for row in manifest["files"]}
            for path, row in files.items():
                with opener.open(urllib.request.Request(base + path, method="HEAD"), timeout=10) as response:
                    assert response.status == 200 and not response.read(), path
                    assert int(response.headers["Content-Length"]) == row["bytes"], path
                    assert response.headers["Content-Type"] == row["mime"], path
                    assert response.headers["ETag"] == '"' + row["sha256"] + '"', path
                    assert response.headers["Accept-Ranges"] == "bytes", path
                    assert "X-Report-Endpoint" not in response.headers, path
            print("Verified HEAD for", len(files), "signed HTTP routes", flush=True)
            for path in ["/api/shows", "/api/show-default", "/api/local-media", "/ar/content/catalog.json"]:
                with opener.open(base + path, timeout=10) as response:
                    assert response.status == 200 and response.headers["ETag"] == '"' + files[path]["sha256"] + '"'
                    assert hashlib.sha256(response.read()).hexdigest() == files[path]["sha256"]
            for row in manifest["shows"]:
                with opener.open(base + row["path"], timeout=10) as response:
                    assert row["etag"] == response.headers["ETag"]
                    assert json.load(response)["id"] == row["id"]
            for path, item in files.items():
                if len(item["spans"]) < 2 or source is None:
                    continue
                original = source / path.removeprefix("/ar/content/")
                with original.open("rb") as stream:
                    for span in item["spans"][1:]:
                        at = span["logicalStart"]
                        stream.seek(at - 32)
                        req = urllib.request.Request(base + path, headers={"Range": f"bytes={at-32}-{at+31}"})
                        with opener.open(req, timeout=10) as response:
                            assert response.status == 206
                            assert response.read() == stream.read(64)
                        print("PASS: signed split matched source at", at)
            environment = dict(os.environ, LUMINA_BASE=base, LUMINA_SHOWS=json.dumps(manifest["shows"]), LUMINA_FULL=str(int(full)),
                               LUMINA_CLASSIC=str(int(manifest["classic"])))
            subprocess.run(["node", Path(__file__).with_name("replay.cjs")], env=environment, check=True,
                           timeout=120 + (660 if full else 120) * len(manifest["shows"]))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("--source-root", type=Path)
    parser.add_argument("--full", action="store_true", help="Play to the credits or through the authored span and repeats")
    options = parser.parse_args()
    replay(options.bundle.resolve(), options.source_root, options.full)
