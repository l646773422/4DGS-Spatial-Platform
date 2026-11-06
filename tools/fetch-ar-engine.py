"""Fetch the pinned official runtime without running package install scripts."""
import base64
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import tarfile
import urllib.request

root = Path(__file__).resolve().parents[1]
destination = root / "ar" / "vendor" / "xr"
metadata_url = "https://registry.npmjs.org/@8thwall%2fengine-binary/1.0.0"
with urllib.request.urlopen(metadata_url, timeout=60) as response:
    metadata = json.load(response)
with urllib.request.urlopen(metadata["dist"]["tarball"], timeout=120) as response:
    payload = response.read()
algorithm, expected = metadata["dist"]["integrity"].split("-", 1)
if algorithm != "sha512" or base64.b64encode(hashlib.sha512(payload).digest()).decode() != expected:
    raise SystemExit("Runtime integrity mismatch")
destination.mkdir(parents=True, exist_ok=True)
files = []
with tarfile.open(fileobj=io.BytesIO(payload), mode="r:gz") as archive:
    for member in archive.getmembers():
        parts = PurePosixPath(member.name).parts
        if not member.isfile() or ".." in parts:
            continue
        if parts[:2] == ("package", "dist"):
            relative = Path(*parts[2:])
        elif len(parts) == 2 and parts[1].upper().startswith(("LICENSE", "NOTICE")):
            relative = Path("PACKAGE-" + parts[1])
        else:
            continue
        target = destination / relative
        if not target.resolve().is_relative_to(destination.resolve()):
            raise SystemExit("Invalid runtime path")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(archive.extractfile(member).read())
        files.append({"path": relative.as_posix(), "bytes": target.stat().st_size,
                      "sha256": hashlib.sha256(target.read_bytes()).hexdigest()})
manifest = {"name": metadata["name"], "version": metadata["version"], "source": metadata_url,
            "integrity": metadata["dist"]["integrity"], "files": files}
(destination / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
print(json.dumps(manifest, indent=2))
