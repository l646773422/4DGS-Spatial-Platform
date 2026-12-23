"""Run the production JVM server against physical offsets supplied by an independent reader."""
import contextlib
import json
from pathlib import Path
import struct
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[3]
CORE = ROOT / "android/offline-pico/app/src/main/java/org/lumina/offline"
sys.path.insert(0, str(ROOT / "android/offline-pico"))
from build_host import jdk


@contextlib.contextmanager
def serve(tmp, rows, director=None, discovery_port=None, relay=False):
    home = jdk()
    (tmp / "routes.tsv").write_text("".join("\t".join(map(str, row)) + "\n" for row in rows), "utf-8")
    sources = [CORE / (name + ".java") for name in ("LogicalFile", "DirectorRelay", "HttpRequest", "LoopbackServer")]
    subprocess.run([home / "javac", "-encoding", "UTF-8", "-d", tmp, *sources, Path(__file__).with_name("Mount.java")],
                   check=True)
    cmd = [home / "java", "-cp", tmp, "org.lumina.offline.Mount", tmp]
    if relay:
        cmd.append("--relay")
    if director:
        cmd.extend(["--director", director])
    if discovery_port:
        cmd.extend(["--discovery-port", str(discovery_port)])
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as process:
        try:
            url = process.stdout.readline().strip()
            if not url.startswith("http://127.0.0.1:"):
                raise RuntimeError("Server failed to bind")
            yield url
        finally:
            process.stdin.close()
            try:
                process.wait(5)
            except subprocess.TimeoutExpired:
                process.kill()
                raise
            if process.returncode:
                raise RuntimeError(f"JVM exited with {process.returncode}")


def apk_rows(bundle):
    apk = bundle / "Show.apk"
    with zipfile.ZipFile(apk) as archive, apk.open("rb") as stream:
        manifest = json.loads(archive.read("assets/offline/offline-manifest.json"))
        for blob in manifest["blobs"]:
            if blob["storage"] == "apk":
                entry = archive.getinfo("assets/offline/" + blob["name"])
                stream.seek(entry.header_offset + 26)
                name, extra = struct.unpack("<HH", stream.read(4))
                base = stream.tell() + name + extra
                assert entry.compress_type == zipfile.ZIP_STORED and base % 4096 == 0
                yield ("blob", blob["id"], apk, base, entry.file_size)
            else:
                yield ("blob", blob["id"], bundle / blob["name"], 0, blob["bytes"])
        for file in manifest["files"]:
            row = ["file", file["path"], file["bytes"], file["mime"], file["sha256"]]
            for span in file["spans"]:
                row.extend(span[k] for k in ("blobId", "logicalStart", "length", "blobOffset"))
            yield row
