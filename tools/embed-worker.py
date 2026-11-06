"""Embed the readable worker source into the standalone offline player."""
import json
from pathlib import Path

root = Path(__file__).resolve().parents[1]
player = root / "4D-Editing-Results.html"
html = player.read_text(encoding="utf-8")
prefix = "const OFFLINE_WORKER_URL = "
lines = html.splitlines(keepends=True)
matches = [i for i, line in enumerate(lines) if line.startswith(prefix)]
if len(matches) != 1:
    raise SystemExit("Expected exactly one embedded worker")
worker = root / "src" / "worker.js"
source = worker.read_text(encoding="utf-8")
start = source.index('modules["frame-sort"] = ')
end = source.index('modules["worker"] = ', start)
source = source[:start] + (root / "src" / "frame-sort.js").read_text(encoding="utf-8") + "\n" + source[end:]
worker.write_text(source, encoding="utf-8", newline="\n")
lines[matches[0]] = prefix + "URL.createObjectURL(new Blob([" + json.dumps(source, ensure_ascii=True) + '], {type:"text/javascript"}));\n'
player.write_text("".join(lines), encoding="utf-8", newline="\n")
print("Embedded src/worker.js")
