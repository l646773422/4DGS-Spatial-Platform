"""Exercise actual startup, token rotation and the Windows launcher in isolation."""
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory, TemporaryFile
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[2]


def copy_runtime(root):
    files = ["serve.py", "director_hub.py", "show_store.py", "show_blueprint.py", "show_media.py", "show_image.py", "show_http.py",
             "ftc_uploads.py", "upload_storage.py", "start-lan.ps1", "stop-lan.ps1", "ar/xr/show-blueprint.schema.json",
             "ar/xr/show-defaults.json", "ar/xr/editor/index.html"]
    files.extend(p.relative_to(ROOT) for p in (ROOT / "ar/content/stages").glob("*/show.json"))
    for rel in files:
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / rel, path)


def session(root):
    return json.loads((root / "test-results/editor-session.json").read_bytes())


def verify(info, old=None):
    url = info["url"]
    port = info["port"]
    token = url.partition("#token=")[2]
    assert re.fullmatch(r"[a-f0-9]{32}", token) and token != old
    base = f"http://127.0.0.1:{port}"
    assert url == f"{base}/ar/xr/editor/#token={token}"
    with urlopen(url, timeout=4) as response:
        assert b'id="workbench"' in response.read()
    for candidate in [token, old]:
        headers = {"Authorization": "Bearer " + candidate} if candidate else {}
        with urlopen(Request(base + "/api/shows", headers=headers), timeout=4) as response:
            library = json.load(response)
            assert library["writeEnabled"] == (candidate == token)
            stages = json.loads((ROOT / "ar/xr/show-defaults.json").read_bytes())["stages"]
            assert sorted(item["id"] for item in library["items"]) == sorted(stages)
    return token


def direct(root, old):
    cmd = [sys.executable, "-u", "serve.py", "--host", "127.0.0.1", "--port", "0", "--local-storage"]
    with subprocess.Popen(cmd, cwd=root, stdout=subprocess.PIPE) as server:
        try:
            server.stdout.readline()
            link = server.stdout.readline().decode().split()[-1]
            info = session(root)
            assert info["pid"] == server.pid and info["url"] == link
            return verify(info, old)
        finally:
            server.terminate()
            server.wait(timeout=5)


def windows(root, old):
    def run(script, *args):
        cmd = ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
               "-File", str(root / script), *args]
        with TemporaryFile() as out:
            proc = subprocess.run(cmd, cwd=root, stdout=out, stderr=subprocess.STDOUT, timeout=25)
            out.seek(0)
            result = out.read().decode("ascii", "replace")
        if proc.returncode:
            raise RuntimeError(re.sub(r"[a-f0-9]{32}", "REDACTED", result))
        return result

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    try:
        first = run("start-lan.ps1", "-Loopback", "-Port", str(port))
        second = run("start-lan.ps1", "-Loopback", "-Port", str(port))
        info = session(root)
        assert first.count(info["url"]) == second.count(info["url"]) == 1
        assert "already running" in second and "already running" not in first
        assert info["port"] == port and info["pid"] == int((root / "server.pid").read_text("ascii"))
        token = verify(info, old)
        assert token.encode() not in (root / "server.log").read_bytes()
    finally:
        if (root / "server-process.json").exists():
            run("stop-lan.ps1")


if __name__ == "__main__":
    with TemporaryDirectory(prefix="show launch ") as folder:
        root = Path(folder)
        copy_runtime(root)
        previous = direct(root, None)
        current = direct(root, previous)
        print("PASS · 128-bit editor link, rotation and rejection of the previous token")
        if os.name == "nt":
            windows(root, current)
            print("PASS · start-lan launch, reuse, isolated port and token-free server log")
