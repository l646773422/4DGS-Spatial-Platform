"""Install one verified delivery on a specified B3110. Never change device settings."""
import argparse
import os
from pathlib import Path
import re
import subprocess
import sys
import time

from bundle import verify_bundle, META
from signing import EXE
from snapshot import sha256


class Device:
    def __init__(self, serial):
        home = os.getenv("ANDROID_HOME") or os.getenv("ANDROID_SDK_ROOT")
        if not home or not serial:
            raise ValueError("Set ANDROID_HOME and specify --serial")
        self.adb = [Path(home) / "platform-tools" / ("adb" + EXE), "-s", serial]
        if self.run("get-state") != "device":
            raise ValueError("The selected device is not authorized and online")
        model = self.shell("getprop", "ro.product.model")
        abi = self.shell("getprop", "ro.product.cpu.abi")
        if model != "B3110" or abi != "arm64-v8a":
            raise ValueError(f"Expected B3110 arm64-v8a, got {model} {abi}")

    def run(self, *args, timeout=300):
        result = subprocess.run([*self.adb, *args], capture_output=True, encoding="utf-8",
                                errors="replace", timeout=timeout)
        if result.returncode:
            raise RuntimeError((result.stderr or result.stdout or "ADB command failed").strip())
        return result.stdout.strip()

    def shell(self, *args, **kwargs):
        return self.run("shell", *args, **kwargs)

    def installed(self, package):
        return "package:" + package in self.shell("pm", "list", "packages", package).splitlines()

    def require_idle(self, package):
        if "ShowService" in self.shell("dumpsys", "activity", "services", package):
            raise ValueError("Stop the current performance in the launcher before continuing")

    def installed_sha(self, package):
        path = self.shell("pm", "path", package).removeprefix("package:")
        if not re.fullmatch(r"/data/app/[a-zA-Z0-9_./~+=-]+/base\.apk", path):
            raise ValueError("Unexpected installed APK or additional splits")
        return self.file_sha(path)

    def file_sha(self, path):
        return self.shell("sha256sum", path).split()[0]

    def stage(self, bundle, info):
        package = info["packageId"]
        folder = f"/sdcard/Android/data/{package}/files/import/{info['release']}"
        # A shell-created directory on Swan is owned by UID 2000 and mode 2770.
        # The launcher creates its own import directory with the installed app's UID.
        activity = package + "/org.lumina.offline.LauncherActivity"
        self.shell("am", "start", "-W", "-n", activity)
        for _ in range(40):
            if self.shell("test", "-d", folder, "&&", "echo", "ready", "||", "echo", "pending") == "ready":
                break
            time.sleep(.25)
        else:
            raise RuntimeError("Launcher did not prepare an import directory. Use the system picker")
        uid = self.shell("stat", "-c", "%u", folder)
        if not uid.isdigit() or int(uid) < 10000 or uid != self.shell("stat", "-c", "%u", folder.rsplit("/", 1)[0]):
            raise RuntimeError("The app does not own its staging directory. Use a new version or the system picker")
        names = [item["name"] for item in info["media"]] + [META[1], META[0]]
        for name in names:
            path, remote = bundle / name, folder + "/" + name
            digest = sha256(path)
            if self.shell("test", "-e", remote, "&&", "echo", "exists", "||", "echo", "new") == "new":
                self.run("push", path, remote, timeout=1800)
            if self.file_sha(remote) != digest:
                raise ValueError(f"Staged file differs. Refusing to replace {name}")
            print("Verified on device", name)
        self.shell("am", "start", "-W", "-n", activity)
        print("Staged. Open the app and select 导入电脑已传送的演出 to activate this release.")


def deploy(device, bundle):
    info = verify_bundle(bundle)
    package, release = info["packageId"], info["release"]
    device.require_idle(package)
    exists = device.installed(package)
    same = exists and device.installed_sha(package) == info["apkSha256"]
    if exists and not same:
        current = re.search(r"\bversionCode=([0-9]+)", device.shell("dumpsys", "package", package))
        if not current or int(current[1]) >= release:
            raise ValueError("Refusing a downgrade or different build of the same version")
    reserve = 128 * 1048576 + 2 * (sum(item["bytes"] for item in info["media"]) + info["apkBytes"])
    free = int(device.shell("df", "-k", "/data").splitlines()[-1].split()[3]) * 1024
    if free < reserve:
        raise ValueError(f"Need {reserve} free bytes for installation and import, have {free}")
    if not same:
        # Android enforces signer continuity on -r. Never fall back to uninstall.
        result = device.run("install", *(["-r"] if exists else []), bundle / "Show.apk", timeout=1800)
        if "Success" not in result or device.installed_sha(package) != info["apkSha256"]:
            raise ValueError("APK installation or installed SHA-256 verification failed")
    print("Verified installed APK", package, release, info["apkSha256"])
    if info["media"]:
        device.stage(bundle, info)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial", required=True)
    parser.add_argument("--bundle", type=Path, required=True)
    options = parser.parse_args()
    try:
        deploy(Device(options.serial), options.bundle.resolve())
    except (ValueError, OSError, RuntimeError, subprocess.SubprocessError) as error:
        sys.exit(f"Deployment stopped: {error}")
