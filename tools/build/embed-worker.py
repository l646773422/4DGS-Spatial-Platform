"""Embed the readable worker source into the standalone offline player."""
import json
from pathlib import Path

root = Path(__file__).resolve().parents[2]
player = root / "4D-Editing-Results.html"
html = player.read_text(encoding="utf-8")
prefix = "const OFFLINE_WORKER_URL = "
lines = html.splitlines(keepends=True)
matches = [i for i, line in enumerate(lines) if line.startswith(prefix)]
if len(matches) != 1:
    raise SystemExit("Expected exactly one embedded worker")
worker = root / "src" / "worker.js"
source = worker.read_text(encoding="utf-8")
gzip_start = source.find('// BEGIN VENDORED GZIP')
if gzip_start >= 0:
    gzip_end = source.index('// END VENDORED GZIP\n', gzip_start) + len('// END VENDORED GZIP\n')
    source = source[:gzip_start] + source[gzip_end:]
vendor = (root / 'src/vendor/pako-inflate-2.2.0.min.js').read_text(encoding='utf-8').rstrip()
licenses = '\n\n'.join((root / 'src/vendor' / name).read_text(encoding='utf-8').rstrip() for name in ['PAKO-LICENSE', 'PAKO-NOTICE.txt'])
gzip_module = '// BEGIN VENDORED GZIP\n/*\n' + licenses + '\n*/\nmodules["gzip"] = (() => {\nconst exports = {}, module = {exports};\n' + vendor + '\nreturn module.exports;\n})();\n// END VENDORED GZIP\n'
source = source.replace('modules["decompress"] = ', gzip_module + 'modules["decompress"] = ', 1)
simd_start = source.find('// BEGIN VENDORED SORT SIMD')
if simd_start >= 0:
    simd_end = source.index('// END VENDORED SORT SIMD\n', simd_start) + len('// END VENDORED SORT SIMD\n')
    source = source[:simd_start] + source[simd_end:]
simd_path = root / 'src/vendor/sort-simd.js'
if simd_path.is_file():
    simd_vendor = simd_path.read_text(encoding='utf-8').rstrip()
    simd_module = '// BEGIN VENDORED SORT SIMD\nmodules["sort-simd"] = (() => {\nconst module = {exports: {}};\n' + simd_vendor + '\nreturn module.exports;\n})();\n// END VENDORED SORT SIMD\n'
    source = source.replace('modules["decompress"] = ', simd_module + 'modules["decompress"] = ', 1)
local_start = source.find('// BEGIN FTC CALIBRATION')
if local_start >= 0:
    local_end = source.index('// END FTC CALIBRATION\n', local_start) + len('// END FTC CALIBRATION\n')
    source = source[:local_start] + source[local_end:]
local_module = '// BEGIN FTC CALIBRATION\n' + (root / 'src/ftc-calibration.js').read_text(encoding='utf-8').rstrip() + '\n// END FTC CALIBRATION\n'
source = source.replace('modules["decompress"] = ', local_module + 'modules["decompress"] = ', 1)
start = source.find('// Inserted into worker.js by tools/embed-worker.py.')
if start < 0:
    start = source.index('modules["frame-sort"] = ')
end = source.index('modules["worker"] = ', start)
source = source[:start] + (root / "src" / "frame-sort.js").read_text(encoding="utf-8") + "\n" + source[end:]
worker.write_text(source, encoding="utf-8", newline="\n")
lines[matches[0]] = prefix + "URL.createObjectURL(new Blob([" + json.dumps(source, ensure_ascii=True) + '], {type:"text/javascript"}));\n'
player.write_text("".join(lines), encoding="utf-8", newline="\n")
print("Embedded src/worker.js")
