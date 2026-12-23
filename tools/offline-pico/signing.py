"""Keep the installer identity and independent content key outside every release."""
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile

from snapshot import ROOT, TOOLS

sys.path.insert(0, str(ROOT / "android/offline-pico"))
from build_host import EXE, jdk, sdk


def identity():
    configured = os.getenv("LUMINA_SIGNING_DIR")
    directory = Path(configured or Path.home() / ".lumina-offline-pico/keys").resolve()
    if directory.is_relative_to(ROOT):
        raise ValueError("The signing directory must be outside the repository")
    env = os.environ.copy()
    if not directory.exists():
        if configured:
            raise ValueError("LUMINA_SIGNING_DIR must contain a provisioned signing identity")
        directory.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with tempfile.TemporaryDirectory(dir=directory.parent) as staging:
            keys = Path(staging) / "keys"
            keys.mkdir(mode=0o700)
            password = secrets.token_urlsafe(40)
            env["LUMINA_STORE_PASS"] = password
            (keys / "local.pass").write_text(password, "ascii")
            subprocess.run([jdk() / ("keytool" + EXE), "-genkeypair", "-keystore", keys / "apk.p12",
                            "-storetype", "PKCS12", "-alias", "lumina", "-keyalg", "RSA", "-keysize", "3072",
                            "-validity", "10000", "-dname", "CN=Lumina Local Test", "-storepass:env",
                            "LUMINA_STORE_PASS", "-noprompt"], env=env, check=True)
            subprocess.run(["node", TOOLS / "sign.mjs", "init", keys / "content.pem"], env=env, check=True)
            keys.rename(directory)
    if not configured or not env.get("LUMINA_STORE_PASS"):
        env["LUMINA_STORE_PASS"] = (directory / "local.pass").read_text("ascii").strip()
    for name in ("apk.p12", "content.pem"):
        file = directory / name
        if not file.is_file() or file.resolve() != file:
            raise ValueError(f"Incomplete identity: {name}")
    return directory, env


def sign_manifest(identity, work, *, public_only=False):
    keys, env = identity
    subprocess.run(["node", TOOLS / "sign.mjs", "public" if public_only else "sign", keys / "content.pem",
                    work / "offline-manifest.json", work / "offline-manifest.sig", work / "trusted-key.der"],
                   env=env, check=True)


def verify_manifest(work):
    subprocess.run(["node", TOOLS / "sign.mjs", "verify", "-", work / "offline-manifest.json",
                    work / "offline-manifest.sig", work / "trusted-key.der"], check=True)


def apksigner():
    tools, _ = sdk()
    return [jdk() / ("java" + EXE), "-Duser.language=en", "-Dfile.encoding=UTF-8",
            "-jar", tools / "lib/apksigner.jar"]


def sign_apk(identity, unsigned, target):
    keys, env = identity
    subprocess.run([*apksigner(), "sign", "--ks", keys / "apk.p12", "--ks-key-alias", "lumina",
                    "--ks-pass", "env:LUMINA_STORE_PASS", "--v1-signing-enabled", "false",
                    "--v2-signing-enabled", "true", "--v3-signing-enabled", "true",
                    "--v4-signing-enabled", "false", "--out", target, unsigned], check=True, env=env)


def verify_apk(apk):
    result = subprocess.run([*apksigner(), "verify", "--verbose", "--print-certs", apk],
                            encoding="utf-8", capture_output=True)
    if result.returncode or "Verified using v3 scheme (APK Signature Scheme v3): true" not in result.stdout:
        raise ValueError("APK signature verification failed: " + (result.stderr + result.stdout).strip())
    line = next(text for text in result.stdout.splitlines() if "certificate SHA-256 digest:" in text)
    return line.split(":")[-1].strip()


def apk_identity(apk):
    tools, _ = sdk()
    output = subprocess.check_output([tools / ("aapt2" + EXE), "dump", "badging", apk],
                                     encoding="utf-8", errors="replace")
    match = re.search(r"^package: name='([a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+)' versionCode='([0-9]+)'", output)
    if not match:
        raise ValueError("Missing Android package identity")
    return match[1], int(match[2])
