"""Build the unsigned Android shell entirely from an installed SDK, without Maven."""
import argparse
import os
from pathlib import Path
import re
import subprocess
import tempfile
import zipfile
from xml.sax.saxutils import quoteattr

PROJECT = Path(__file__).resolve().parent
SOURCE = PROJECT / "app/src/main"
EXE = ".exe" if os.name == "nt" else ""


def jdk():
    explicit = os.getenv("LUMINA_JAVA_HOME")
    homes = [Path(explicit)] if explicit else [
        *sorted((Path.home() / ".jdks").glob("*17*")),
        *([Path(os.environ["JAVA_HOME"])] if "JAVA_HOME" in os.environ else []),
        *sorted((Path.home() / ".jdks").glob("*24*")),
    ]
    for home in homes:
        release = home / "release"
        if (home.joinpath("bin", "javac" + EXE).is_file() and release.is_file()
                and re.search(r'^JAVA_VERSION="(?:17|24)(?:[."]|$)', release.read_text("utf-8"), re.M)):
            return home.resolve() / "bin"
    raise ValueError("Set LUMINA_JAVA_HOME to a JDK 17 or 24 directory")


def sdk():
    home = os.getenv("ANDROID_HOME") or os.getenv("ANDROID_SDK_ROOT")
    if not home:
        raise ValueError("Set ANDROID_HOME to an Android SDK with platform 34 and build-tools 34.0.0")
    tools = Path(home).resolve() / "build-tools/34.0.0"
    platform = Path(home).resolve() / "platforms/android-34/android.jar"
    for path in (platform, tools / ("aapt2" + EXE), tools / "lib/d8.jar", tools / "lib/apksigner.jar"):
        if not path.is_file():
            raise ValueError(f"Missing Android SDK component: {path}")
    return tools, platform


def build_shell(work, package_id, release, label, title=None):
    if not re.fullmatch(r"[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+", package_id) or not 1 <= release <= 2100000000:
        raise ValueError("Invalid Android package ID or versionCode")
    tools, platform = sdk()
    java = jdk()
    aapt = tools / ("aapt2" + EXE)
    classes, generated = work / "classes", work / "gen"
    classes.mkdir()
    generated.mkdir()
    xml = (SOURCE / "AndroidManifest.xml").read_text("utf-8")
    if title:
        xml = xml.replace('"@string/app_name"', quoteattr("星穹剧场 · " + title[:20]))
    (work / "AndroidManifest.xml").write_text(xml.replace("<manifest ", '<manifest package="org.lumina.offline" '), "utf-8")
    resources = work / "res.zip"
    shell = work / "shell.apk"
    subprocess.run([aapt, "compile", "--dir", SOURCE / "res", "-o", resources], check=True)
    subprocess.run([aapt, "link", "-o", shell, "--manifest", work / "AndroidManifest.xml", "-I", platform,
                    "--java", generated, "--min-sdk-version", "28", "--target-sdk-version", "34",
                    "--rename-manifest-package", package_id, "--version-code", str(release),
                    "--version-name", label, resources], check=True)
    sources = sorted((SOURCE / "java").rglob("*.java")) + sorted(generated.rglob("*.java"))
    subprocess.run([java / ("javac" + EXE), "--release", "17", "-encoding", "UTF-8", "-cp", platform,
                    "-d", classes, *sources], check=True)
    jar = work / "host.jar"
    with zipfile.ZipFile(jar, "w") as output:
        for path in sorted(classes.rglob("*.class")):
            output.write(path, path.relative_to(classes).as_posix())
    subprocess.run([java / ("java" + EXE), "-cp", tools / "lib/d8.jar", "com.android.tools.r8.D8",
                    "--release", "--lib", platform, "--min-api", "28", "--output", work, jar], check=True)
    return shell, work / "classes.dex"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="lumina-host-") as directory:
        shell, dex = build_shell(Path(directory), "org.lumina.offline", 1, "1.1")
        print(f"Android shell OK: {shell.stat().st_size} bytes, DEX {dex.stat().st_size} bytes")
