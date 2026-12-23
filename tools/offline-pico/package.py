"""Build a signed PICO show, or validate an existing delivery with --verify."""
import argparse
import json
from pathlib import Path
import struct
import subprocess
import sys
import time
import zipfile

from bundle import build, layout, verify_bundle
from snapshot import ROOT, TARGET, collect


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--show", action="append", help="Saved or built-in show ID. Repeat to add shows")
    parser.add_argument("--default", help="First selected ID by default")
    parser.add_argument("--format", choices=("auto", "apk", "dir"), default="auto")
    parser.add_argument("--target", choices=[TARGET["name"]], default=TARGET["name"])
    parser.add_argument("--source-root", type=Path, default=ROOT,
                        help="Read local-shows and local-media here. Runtime code comes from this checkout")
    parser.add_argument("--output", type=Path, help="New release directory outside either repository")
    parser.add_argument("--check-only", action="store_true", help="Read and validate all selected content without signing")
    parser.add_argument("--classic", action="store_true", help="Include the classic WebXR experience and its stages")
    parser.add_argument("--application-id", default="org.lumina.offline")
    parser.add_argument("--title", help="Custom Android launcher title (default: 星穹剧场 for multi-show)")
    parser.add_argument("--director", help="Optional default LAN Director Hub URL (e.g. http://192.168.0.100:8765)")
    parser.add_argument("--release", type=int, default=int(time.time()), help="Increasing Android versionCode")
    parser.add_argument("--verify", type=Path, metavar="DIR", help="Recheck an existing signed APK and all media")
    args = parser.parse_args(argv)
    if args.verify:
        if args.show or args.output or args.check_only:
            parser.error("--verify takes only a release directory")
        report = verify_bundle(args.verify.resolve())
    else:
        if not args.show:
            parser.error("select at least one --show")
        source = args.source_root.resolve(strict=True)
        output = args.output.resolve() if args.output else None
        if not source.is_dir():
            parser.error("--source-root must be a directory")
        if not output and not args.check_only:
            parser.error("choose a new --output directory outside the repository")
        if output and (output.is_relative_to(ROOT) or output.is_relative_to(source)):
            parser.error("release output must stay outside both repositories")
        snapshot = collect(source, args.show, args.default or args.show[0], args.classic, args.release)
        mode, external, estimate = layout(snapshot, args.format)
        if args.check_only:
            report = dict(format=mode, files=len(snapshot.assets), estimateBytes=estimate,
                          companionFiles=len(external), checks=snapshot.reports, target=TARGET)
        else:
            report = build(snapshot, output, args.format, args.application_id, args.release, args.classic, args.title, args.director)
            report["directory"] = str(output)
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, TypeError, KeyError, OverflowError, struct.error, zipfile.BadZipFile,
            zipfile.LargeZipFile, subprocess.CalledProcessError) as error:
        sys.exit(f"Offline package rejected: {error}")
