"""Package only a verified static release and the portable loopback launcher."""
from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import argparse
import json
import re
import subprocess
import sys
import tempfile
from regress import ROOT, RESULTS, environment
from review import sources


def digest(path):
    h=sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024*1024),b''):
            h.update(chunk)
    return h.hexdigest()


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',type=Path,default=ROOT/'dist/4dgs')
    parser.add_argument('--test',action='store_true',help='unpack and exercise the portable server in Chromium')
    args=parser.parse_args()
    root=args.root.resolve()
    files,version=sources(root)
    if 'release.json' not in files or not re.fullmatch(r'4dgs-[a-f0-9]{12}',version):
        parser.error('Run the normal package-ar.py build before creating the ZIP.')
    extra={
        'Start-Lumina.cmd':ROOT/'scripts'/'Start-Lumina.cmd',
        'Start-PICO.cmd':ROOT/'scripts'/'Start-PICO.cmd',
        'review.py':ROOT/'tools/stages/review.py',
        'show_http.py':ROOT/'show_http.py',
        'Start-Premiere.cmd':ROOT/'scripts'/'Start-Premiere.cmd',
        'Start-PICO-Premiere.cmd':ROOT/'scripts'/'Start-PICO-Premiere.cmd',
        'README.md':ROOT/'docs/lumina-v2/QUICK-START.md',
        'LEGACY.md':ROOT/'docs/stage-upgrade/QUICK-START.md'
    }
    if 'xr/premiere.html' not in files or any(k.lower().startswith('content/cast-ext/') for k in files):
        parser.error('Missing Premiere or private files in release.')
    if any(p.suffix.lower() in {'.gsseq','.gseq','.blend','.pem','.key'} for p in files.values()):
        parser.error('Local recording or private asset in release.')
    # Recompute the version from the same ordered manifest as package-ar.py.
    release=json.loads(files['release.json'].read_bytes())
    basis=''.join(f"{r['path']}:{r['sha256']}\n" for r in release['files'])
    if version!='4dgs-'+sha256(basis.encode()).hexdigest()[:12]:
        parser.error('Manifest version mismatch')
    entries={**extra,**{'4dgs/'+name:p for name,p in files.items()}}
    launcher=sha256(''.join(name+':'+digest(p)+'\n' for name,p in extra.items()).encode()).hexdigest()[:8]
    target=ROOT/'dist'/f'LUMINA-2.0-Premiere-{version}-{launcher}.zip'
    out=RESULTS/'bundle'/target.stem
    out.mkdir(exist_ok=True,parents=True)
    with tempfile.TemporaryDirectory(prefix='review-',dir=target.parent) as folder:
        tmp=Path(folder).resolve()
        if tmp.parent!=target.parent.resolve():
            raise RuntimeError('Unexpected output directory')
        path=tmp/'archive.zip'
        with ZipFile(path,'w',compression=ZIP_DEFLATED) as archive:
            for name,src in sorted(entries.items()):
                info=ZipInfo(name,(2026,1,1,0,0,0))
                info.create_system=0
                info.external_attr=0x20
                archive.writestr(info,src.read_bytes(),compress_type=ZIP_DEFLATED,compresslevel=5)
        unpacked=tmp/'离线 验收'
        with ZipFile(path) as archive:
            if set(archive.namelist())!=set(entries):
                raise ValueError('Unexpected ZIP contents')
            for name,src in entries.items():
                if sha256(archive.read(name)).hexdigest()!=digest(src):
                    raise ValueError('Invalid ZIP member '+name)
            if args.test:
                archive.extractall(unpacked)
        if args.test:
            subprocess.run([sys.executable,'review.py','--verify'],cwd=unpacked,env=environment(),check=True)
            subprocess.run(['node','tools/stages/test-review-server.cjs','--root='+str(unpacked),'--out='+str(out)],
                           cwd=ROOT,env=environment(),check=True,timeout=240)
            subprocess.run(['node','tools/stages/v2/test-release.cjs','--root='+str(unpacked),'--out='+str(out)],
                           cwd=ROOT,env=environment(),check=True,timeout=240)
        checksum=digest(path)
        if target.exists():
            if digest(target)!=checksum:
                raise RuntimeError('Archive exists with different contents')
        else:
            path.rename(target)
        summary={'version':version,'zip':target.name,'bytes':target.stat().st_size,'sha256':checksum,
                 'entries':len(entries),'manifestFiles':len(release['files']),
                 'manifestBytes':sum(v['bytes'] for v in release['files']),
                 'manifestSha256':digest(files['release.json']),'testedUnpacked':args.test}
        report=json.dumps(summary,ensure_ascii=False,indent=2)+'\n'
        (out/'bundle.json').write_text(report,'utf8')
        print(report)


if __name__=='__main__':
    main()

