"""Map immutable HTTP files onto ZIP32 entries and signed, removable-media chunks."""
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import re
import shutil
import struct
import tempfile
import zipfile

from snapshot import Asset, TARGET, encode, sha256, unique
from signing import apk_identity, identity, sign_apk, sign_manifest, verify_apk, verify_manifest
from build_host import build_shell

MIB = 1 << 20
LIMIT = 1792 * MIB
PIECE = 1024 * MIB
META = ("offline-manifest.json", "offline-manifest.sig", "trusted-key.der")
PREFIX = "assets/offline/"
MEDIA = re.compile(r"^/ar/content/.+\.(gsseq|pcm|ftc|ply|glb|hdr|ogg|m4a|wav|png|jpg|webp|ktx2)$")


def digest_stream(stream, size, output=None, logical=None):
    digest = hashlib.sha256()
    while size:
        chunk = stream.read(min(MIB, size))
        if not chunk:
            raise ValueError("Unexpected end of file while streaming content")
        digest.update(chunk)
        if output is not None:
            output.write(chunk)
        if logical is not None:
            logical.update(chunk)
        size -= len(chunk)
    return digest.hexdigest()


def layout(snapshot, requested):
    unique_files = {file.sha: file.size for file in snapshot.assets.values()}
    total = sum(unique_files.values())
    # Local headers, alignment, central directory, shell, manifest and signing block.
    estimate = total + 8448 * len(unique_files) + MIB
    sequences = len(snapshot.media["sequences"])
    if requested == "apk" and total > LIMIT:
        raise oversized(snapshot)
    mode = requested if requested != "auto" else ("dir" if sequences > 1 or estimate > LIMIT else "apk")
    external = set()
    if mode == "dir":
        fixed = {a.sha for a in snapshot.assets.values() if not MEDIA.fullmatch(a.path)}
        media = [a for a in snapshot.assets.values() if MEDIA.fullmatch(a.path) and a.sha not in fixed]
        external.update(a.sha for a in media if a.path.endswith((".gsseq", ".pcm")))
        remaining = estimate - sum(unique_files[key] for key in external)
        for asset in sorted(media, key=lambda item: -item.size):
            if external and remaining <= LIMIT:
                break
            if asset.sha not in external:
                external.add(asset.sha)
                remaining -= asset.size
        if not external or remaining > LIMIT:
            raise oversized(snapshot)
    return mode, external, estimate


def oversized(snapshot):
    largest = sorted(snapshot.assets.values(), key=lambda file: -file.size)[:4]
    summary = ", ".join(f"{file.path} ({file.size} B)" for file in largest)
    return ValueError(f"Single APK exceeds 1792 MiB. Use --format dir. Largest files: {summary}")


@dataclass
class Blob:
    asset: Asset
    offset: int
    row: dict


def map_files(snapshot, external):
    blobs, files = {}, []
    number = 0
    for asset in sorted(snapshot.assets.values(), key=lambda item: item.path):
        spans = []
        companion = asset.sha in external
        step = PIECE if companion else asset.size
        for start in range(0, asset.size, step):
            size = min(step, asset.size - start)
            digest = asset.sha
            if size < asset.size:
                with asset.open() as source:
                    source.seek(start)
                    digest = digest_stream(source, size)
            if digest not in blobs:
                if companion:
                    number += 1
                    name = f"media-{number:05d}.bin"
                else:
                    name = f"data/{digest}.bin"
                row = dict(id=digest, name=name, storage="media" if companion else "apk",
                           bytes=size, sha256=digest)
                blobs[digest] = Blob(asset, start, row)
            elif not companion and blobs[digest].row["storage"] != "apk":
                raise ValueError("A companion chunk cannot supply executable resources")
            spans.append(dict(logicalStart=start, length=size, blobId=digest, blobOffset=0))
        files.append(dict(path=asset.path, bytes=asset.size, mime=asset.mime, sha256=asset.sha, spans=spans))
    return blobs, files


def aligned(archive, name, size, alignment=4096):
    entry = zipfile.ZipInfo(name)
    entry.compress_type = zipfile.ZIP_STORED
    entry.file_size = size
    pad = -(archive.fp.tell() + 30 + len(name.encode("utf-8"))) % alignment
    if pad:
        if pad < 4:
            pad += alignment
        entry.extra = struct.pack("<HH", 0x4C55, pad - 4) + bytes(pad - 4)
    return archive.open(entry, "w")


def write_package(shell, dex, work, out, blobs):
    unsigned = work / "unsigned.apk"
    with zipfile.ZipFile(shell) as base, zipfile.ZipFile(unsigned, "w", allowZip64=False) as apk:
        for entry in base.infolist():
            with base.open(entry) as source, aligned(apk, entry.filename, entry.file_size, 4) as target:
                shutil.copyfileobj(source, target)
        with dex.open("rb") as source, aligned(apk, "classes.dex", dex.stat().st_size, 4) as target:
            shutil.copyfileobj(source, target)
        for name in META:
            data = (work / name).read_bytes()
            with aligned(apk, PREFIX + name, len(data)) as target:
                target.write(data)
        for blob in blobs.values():
            name, size = blob.row["name"], blob.row["bytes"]
            target = (out / name).open("xb") if blob.row["storage"] == "media" else aligned(apk, PREFIX + name, size)
            with target, blob.asset.open() as source:
                source.seek(blob.offset)
                if digest_stream(source, size, target) != blob.row["sha256"]:
                    raise ValueError(f"Source changed during packaging: {blob.asset.path}")
    return unsigned


def normalize_director_url(raw):
    if not raw:
        return None
    text = raw.strip()
    if not text:
        return None
    if not text.startswith(("http://", "https://")):
        text = "http://" + text
    from urllib.parse import urlsplit
    import ipaddress
    parts = urlsplit(text)
    if parts.scheme != "http" or parts.username or parts.password or parts.query or parts.fragment or parts.path not in ("", "/"):
        raise ValueError("--director must be a private LAN http://<ip>:<port> URL")
    try:
        ip = ipaddress.IPv4Address(parts.hostname or "")
    except ValueError as err:
        raise ValueError("--director must use an IPv4 address") from err
    if not (ip.is_private or ip.is_loopback):
        raise ValueError("--director must use a private LAN or loopback IPv4 address")
    port = parts.port or 8765
    return f"http://{ip}:{port}"


def build(snapshot, output, requested, package_id, release, classic, app_title=None, director_url=None):
    director = normalize_director_url(director_url)
    if output.exists() and (not output.is_dir() or any(output.iterdir())):
        raise ValueError("Output must be a new or empty directory. Existing releases are never overwritten")
    output.parent.mkdir(parents=True, exist_ok=True)
    keys = identity()
    with tempfile.TemporaryDirectory(prefix=".lumina-", dir=output.parent) as temp:
        work = Path(temp)
        out = work / "delivery"
        out.mkdir()
        label_title = (app_title.strip() if app_title and app_title.strip()
                       else ("星穹剧场" if len(snapshot.shows) > 1 else "星穹剧场 · " + snapshot.shows[0]["title"][:20]))
        shell, dex = build_shell(work, package_id, release, "1." + str(release), label_title)
        sign_manifest(keys, work, public_only=True)
        mode, external, estimate = layout(snapshot, requested)
        while True:
            blobs, files = map_files(snapshot, external)
            manifest = dict(schemaVersion=1, packageId=package_id, release=release, runtimeApi=1,
                            keyId=sha256(work / META[2]), format=mode, classic=classic, targets=[TARGET],
                            defaultShowId=snapshot.shows[0]["id"], shows=snapshot.shows,
                            blobs=[blob.row for blob in blobs.values()], files=files)
            if director:
                manifest["directorUrl"] = director
            data = encode(manifest)
            if len(data) > 4 * MIB:
                raise ValueError("Manifest exceeds 4 MiB")
            (work / META[0]).write_bytes(data)
            sign_manifest(keys, work)
            verify_manifest(work)
            if mode == "dir":
                for name in META[:2]:
                    shutil.copyfile(work / name, out / name)
            unsigned = write_package(shell, dex, work, out, blobs)
            apk = out / "Show.apk"
            sign_apk(keys, unsigned, apk)
            if apk.stat().st_size <= LIMIT:
                break
            if mode == "dir" or requested != "auto":
                raise oversized(snapshot)
            apk.unlink()
            mode, external, _ = layout(snapshot, "dir")
        checks = verify_bundle(out, expected_manifest=data)
        receipt = dict(checks, estimateBytes=estimate, checks=snapshot.reports, references=snapshot.provenance)
        (out / "receipt.json").write_bytes(encode(receipt))
        if output.exists():
            output.rmdir()
        out.rename(output)
        return receipt


def data_offset(stream, entry):
    stream.seek(entry.header_offset)
    local = stream.read(30)
    if len(local) != 30 or local[:4] != b"PK\x03\x04":
        raise ValueError("Invalid ZIP local header")
    name_len, extra = struct.unpack_from("<HH", local, 26)
    if stream.read(name_len) != entry.filename.encode("utf-8"):
        raise ValueError("Mismatched ZIP filename")
    return stream.tell() + extra


def verify_bundle(folder, expected_manifest=None):
    apk = folder / "Show.apk"
    if not apk.is_file() or apk.resolve() != apk or apk.stat().st_size > LIMIT:
        raise ValueError("Missing, linked or oversized APK")
    certificate = verify_apk(apk)
    with zipfile.ZipFile(apk) as archive, apk.open("rb") as raw, tempfile.TemporaryDirectory() as temp:
        directory = Path(temp)
        entries = archive.namelist()
        if len(entries) != len(set(entries)) or not {"classes.dex", "AndroidManifest.xml", "resources.arsc"} <= set(entries):
            raise ValueError("Unexpected ZIP structure")
        for name in META:
            item = archive.getinfo(PREFIX + name)
            if (item.file_size > 4 * MIB or item.compress_type != zipfile.ZIP_STORED
                    or data_offset(raw, item) % 4096):
                raise ValueError("Invalid APK metadata size, compression or alignment")
            (directory / name).write_bytes(archive.read(item))
        verify_manifest(directory)
        data = (directory / META[0]).read_bytes()
        if expected_manifest is not None and data != expected_manifest:
            raise ValueError("Embedded manifest does not match source")
        doc = json.loads(data, object_pairs_hook=unique)
        if doc["keyId"] != sha256(directory / META[2]) or doc["schemaVersion"] != 1 or doc["runtimeApi"] != 1:
            raise ValueError("Unknown manifest or signing key")
        if apk_identity(apk) != (doc["packageId"], doc["release"]) or doc["format"] not in ("dir", "apk"):
            raise ValueError("Manifest disagrees with the Android application ID, version or delivery format")
        if doc["format"] == "dir":
            for name in META[:2]:
                copy = folder / name
                if (copy.resolve() != copy or copy.stat().st_size != (directory / name).stat().st_size
                        or copy.read_bytes() != (directory / name).read_bytes()):
                    raise ValueError(f"Wrong companion {name}")
        blobs, media = {}, []
        for row in doc["blobs"]:
            key, name, size = row["id"], row["name"], row["bytes"]
            if key in blobs or key != row["sha256"] or not re.fullmatch("[a-f0-9]{64}", key) or size <= 0:
                raise ValueError("Invalid blob metadata")
            if row["storage"] == "apk":
                if name != f"data/{key}.bin":
                    raise ValueError("Invalid APK data path")
                info = archive.getinfo(PREFIX + name)
                offset = data_offset(raw, info)
                if info.compress_type != zipfile.ZIP_STORED or offset % 4096 or info.file_size != size:
                    raise ValueError(f"APK resource not stored and 4096-byte aligned: {name}")
                source = apk
            elif row["storage"] == "media" and re.fullmatch(r"media-[0-9]{5}\.bin", name):
                source, offset = folder / name, 0
                if doc["format"] != "dir" or size > PIECE or source.stat().st_size != size or source.is_symlink():
                    raise ValueError(f"Invalid media size or path: {name}")
                media.append({"name": name, "bytes": size, "sha256": key})
            else:
                raise ValueError("Unknown storage type")
            blobs[key] = (source, offset, size)
        if bool(media) != (doc["format"] == "dir") or len({row["name"] for row in media}) != len(media):
            raise ValueError("Missing or duplicate companion blobs")
        seen, paths = set(), set()
        for entry in doc["files"]:
            path = entry["path"]
            if (path.casefold() in paths or not re.fullmatch(r"/(?:ar|api)/[a-zA-Z0-9_./~-]+", path)
                    or "/." in path or "//" in path or not 0 < entry["bytes"] < 2**53):
                raise ValueError(f"Repeated or invalid path: {path}")
            paths.add(path.casefold())
            logical = hashlib.sha256()
            at = 0
            for span in entry["spans"]:
                key = span["blobId"]
                source, offset, size = blobs[key]
                if (span["logicalStart"] != at or span["length"] != size or span["blobOffset"] != 0
                        or source != apk and not MEDIA.fullmatch(path)):
                    raise ValueError(f"Invalid spans for {path}")
                with source.open("rb") as stream:
                    stream.seek(offset)
                    if digest_stream(stream, size, logical=logical) != key:
                        raise ValueError(f"Blob SHA-256 mismatch for {path}")
                at += size
                seen.add(key)
            if at != entry["bytes"] or logical.hexdigest() != entry["sha256"]:
                raise ValueError(f"Logical SHA-256 mismatch for {path}")
        if seen != set(blobs):
            raise ValueError("Unreferenced data")
        checks = dict(packageId=doc["packageId"], release=doc["release"], format=doc["format"],
                      apkBytes=apk.stat().st_size, apkSha256=sha256(apk), certificateSha256=certificate,
                      manifestSha256=hashlib.sha256(data).hexdigest(), signatureSha256=sha256(directory / META[1]),
                      files=len(paths), storedAligned=len(blobs) - len(media), media=media)
        receipt = folder / "receipt.json"
        if receipt.exists():
            if receipt.resolve() != receipt or receipt.stat().st_size > 4 * MIB:
                raise ValueError("Invalid release receipt")
            actual = json.loads(receipt.read_bytes(), object_pairs_hook=unique)
            for key in checks:
                if checks[key] != actual.get(key):
                    raise ValueError("Release receipt mismatch: " + key)
        return checks
