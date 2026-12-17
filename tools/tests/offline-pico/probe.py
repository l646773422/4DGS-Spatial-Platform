"""Opt-in B3110 service and off-screen WebView smoke test for a locally signed delivery."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[2] / "tools/offline-pico"))
from bundle import verify_bundle
from deploy import Device
from signing import EXE, identity, jdk, sdk, sign_apk, verify_apk
from build_host import build_shell


def probe_apk(work, package, target):
    tools, platform = sdk()
    java = jdk()
    # Build the app classes as the compile-time API. Only DeviceProbe.class goes into the test package.
    host = work / "app"
    host.mkdir()
    build_shell(host, target, 1, "1")
    manifest = work / "AndroidManifest.xml"
    manifest.write_text(f"""<manifest xmlns:android="http://schemas.android.com/apk/res/android"
        package="{package}" android:versionCode="1" android:versionName="1">
        <application android:testOnly="true" android:allowBackup="false"/>
        <instrumentation android:name="org.lumina.offline.DeviceProbe" android:targetPackage="{target}"/>
        </manifest>""", "utf-8")
    unsigned = work / "probe.apk"
    subprocess.run([tools / ("aapt2" + EXE), "link", "-o", unsigned, "--manifest", manifest,
                    "-I", platform, "--min-sdk-version", "28", "--target-sdk-version", "34"], check=True)
    classes = work / "classes"
    classes.mkdir()
    subprocess.run([java / ("javac" + EXE), "--release", "17", "-encoding", "UTF-8", "-cp",
                    os.pathsep.join(map(str, [platform, host / "host.jar"])), "-d", classes, HERE / "DeviceProbe.java"],
                   check=True)
    subprocess.run([java / ("java" + EXE), "-cp", tools / "lib/d8.jar", "com.android.tools.r8.D8",
                    "--release", "--lib", platform, "--classpath", host / "host.jar", "--min-api", "28",
                    "--output", work, *classes.rglob("*.class")], check=True)
    with zipfile.ZipFile(unsigned, "a") as apk:
        apk.write(work / "classes.dex", "classes.dex", compress_type=zipfile.ZIP_DEFLATED)
        apk.write(HERE / "webview-probe.js", "assets/webview-probe.js")
    signed = work / "signed.apk"
    sign_apk(identity(), unsigned, signed)
    return signed


def check_boundaries(folder, info, facts):
    manifest = json.loads((folder / "offline-manifest.json").read_bytes())
    pieces = {row["sha256"]: folder / row["name"] for row in info["media"]}
    digest = hashlib.sha256()
    count = 0
    for file in sorted(manifest["files"], key=lambda row: row["path"]):
        if not file["path"].endswith("/actor.gsseq"):
            continue
        for before, after in zip(file["spans"], file["spans"][1:]):
            with pieces[before["blobId"]].open("rb") as first:
                first.seek(-32, 2)
                digest.update(first.read(32))
            with pieces[after["blobId"]].open("rb") as second:
                digest.update(second.read(32))
            count += 1
    if facts.get("crossings") != str(count) or count and facts.get("boundarySha256") != digest.hexdigest():
        raise ValueError("Signed media and on-device boundary responses differ")
    if count:
        print("Verified on-device cross-piece responses:", count)


def run(device, folder, activate, idle, clear):
    info = verify_bundle(folder)
    target = info["packageId"]
    if not target.startswith("org.lumina.offline.") or device.installed_sha(target) != info["apkSha256"]:
        raise ValueError("Install this exact, dedicated Lumina test APK before running instrumentation")
    device.require_idle(target)
    package = target + ".probe" + secrets.token_hex(6)
    with tempfile.TemporaryDirectory(prefix="lumina-instrumentation-") as temp:
        signed = probe_apk(Path(temp), package, target)
        if device.installed(package) or verify_apk(signed) != info["certificateSha256"]:
            raise ValueError("Unexpected probe identity or signer")
        if "Success" not in device.run("install", "-t", signed):
            raise RuntimeError("Cannot install temporary probe")
        try:
            result = device.shell("am", "instrument", "-w", "-e", "activate", str(int(activate)),
                                  "-e", "idle", str(int(idle)), "-e", "clear", str(int(clear)),
                                  package + "/org.lumina.offline.DeviceProbe",
                                  timeout=1350 if idle else 600)
            safe = [line for line in result.splitlines() if line.startswith(("INSTRUMENTATION_RESULT:", "INSTRUMENTATION_CODE:"))]
            for line in safe:
                print(re.sub(r"(?:https?://|/s/)\S+", "[local]", line))
            facts = dict(line.removeprefix("INSTRUMENTATION_RESULT: ").split("=", 1)
                         for line in safe if line.startswith("INSTRUMENTATION_RESULT: ") and "=" in line)
            expected = dict(stopped="true", active="true", newSession="true", picoBrowser="true",
                            release=str(info["release"]), pieces=str(len(info["media"])),
                            selfTest="HEAD 200, JS 200, media 206")
            if "INSTRUMENTATION_CODE: -1" not in safe or not expected.items() <= facts.items():
                raise RuntimeError("Device smoke test failed. Inspect LuminaOffline logcat entries")
            if info["media"]:
                check_boundaries(folder, info, facts)
        finally:
            if "Success" not in device.run("uninstall", package) or device.installed(package):
                raise RuntimeError("Failed to remove temporary test package " + package)
            print("Removed temporary instrumentation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--activate", action="store_true", help="Import this version's staged and signed companion")
    parser.add_argument("--idle", action="store_true", help="Wait for the real ten-minute service idle timeout")
    parser.add_argument("--clear-staging", action="store_true",
                        help="After a new import, remove only matching temporary ADB copies before testing private reads")
    args = parser.parse_args()
    if args.clear_staging and not args.activate:
        parser.error("--clear-staging requires --activate")
    run(Device(args.serial), args.bundle.resolve(), args.activate, args.idle, args.clear_staging)
