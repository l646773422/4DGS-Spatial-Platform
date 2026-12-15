"""Build the offline r170 runtime. --archive reads a local, pinned npm tarball."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import posixpath
import re
import tarfile
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'ar/vendor/three'
VERSION = '0.170.0'
SHA = '4a608a355dcaba72e0e5383cdc814303f5b6060b43c238cdf6932dceb699238d'
URL = f'https://registry.npmjs.org/three/-/three-{VERSION}.tgz'
CORE = 'build/three.module.min.js'
ADDONS = (
    'loaders/GLTFLoader.js', 'loaders/KTX2Loader.js', 'loaders/RGBELoader.js',
    'utils/BufferGeometryUtils.js', 'utils/WorkerPool.js', 'math/ColorSpaces.js',
    'libs/meshopt_decoder.module.js', 'libs/ktx-parse.module.js', 'libs/zstddec.module.js',
    'libs/basis/basis_transcoder.js', 'libs/basis/basis_transcoder.wasm',
)
LICENSES = {'basis/': 'Basis.txt', 'ktx-parse.': 'ktx-parse.txt', 'zstddec.': 'zstddec.txt'}
NOTICE = """Three.js r170, MIT. Local changes replace bare ESM imports with relative paths.
Meshoptimizer 0.18, copyright 2016-2022 Arseny Kapoulkine, MIT (see LICENSE).
ktx-parse and zstddec by Don McCurdy, MIT. See licenses/ for license texts.
Basis Universal by Binomial LLC, Apache-2.0, licenses/Basis.txt.
"""


def build(archive):
    if hashlib.sha256(archive).hexdigest() != SHA:
        raise ValueError('Unexpected three archive SHA-256')
    data = {'NOTICE': NOTICE.encode()}
    with tarfile.open(fileobj=io.BytesIO(archive), mode='r:gz') as package:
        for name in ['LICENSE', CORE, *('examples/jsm/' + a for a in ADDONS)]:
            raw = package.extractfile('package/' + name).read()
            if name.startswith('examples/') and name.endswith('.js'):
                spec = posixpath.relpath(CORE, posixpath.dirname(name))
                raw = re.sub(rb"""(['"])three\1""", lambda m: b"'" + spec.encode() + b"'", raw)
            data[name] = raw
    for license_name in LICENSES.values():
        data['licenses/' + license_name] = (ROOT / 'tools/stages/licenses' / license_name).read_bytes()
    entries = []
    for name, raw in sorted(data.items()):
        license_file = next(('licenses/' + v for k, v in LICENSES.items() if '/libs/' + k in name), 'LICENSE')
        entries.append(dict(path=name, bytes=len(raw), sha256=hashlib.sha256(raw).hexdigest(),
                            license=name if name.startswith('licenses/') else license_file))
    manifest = dict(schemaVersion=1, version=VERSION, archiveSha256=SHA, files=entries)
    data['manifest.json'] = (json.dumps(manifest, indent=2) + '\n').encode()
    for name, raw in data.items():
        file = OUT / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(raw)
    print(f'Three.js {VERSION}, {len(entries)} files, manifest SHA-256 {hashlib.sha256(data["manifest.json"]).hexdigest()}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive', type=Path)
    args = parser.parse_args()
    if args.archive:
        build(args.archive.read_bytes())
    else:
        with urlopen(URL, timeout=180) as response:
            build(response.read())
