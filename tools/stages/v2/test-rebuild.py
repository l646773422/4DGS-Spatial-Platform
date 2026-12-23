"""Rebuild every score in a fresh process, comparing every byte outside the working tree."""
import argparse, json, shutil, subprocess, sys, tempfile
from pathlib import Path
from hashlib import sha256
import publish_assets as assets

def recompose(stage,destination):
    base=assets.STAGES
    target=destination/stage
    target.mkdir()
    if stage!='snow-sunrise-16k':
        shutil.copyfile(base/stage/'LICENSE.txt',target/'LICENSE.txt')
    assets.STAGES=destination
    if stage=='snow-sunrise-16k':
        shutil.copyfile(base/stage/'show.json',target/'show.json')
        assert (destination/'snowfield-sunrise/audio/main.ogg').is_file()
        assets.register_snow_sunrise()
    elif stage=='neon-arena':
        # Its descriptor is authored, not synthesized. Re-sign it against
        # the already rebuilt bank and compare the resulting catalog.
        for name in ('manifest.json','show.json'):
            shutil.copyfile(base/stage/name,target/name)
        manifest=json.loads((target/'show.json').read_bytes())
        assert manifest['audio']['sourceStageId']=='prism-nova'
        assert (destination/'prism-nova/audio/main.ogg').is_file()
        assets.register_arena()
    elif stage in ('snowfield-sunrise', 'steppe-horizon', 'dunhuang-grotto'):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        import triptych_score
        shutil.copyfile(base/stage/'show.json',target/'show.json')
        triptych_score.publish(stage)
        assets.register(stage, sorted((target/'audio').iterdir()))
    else:
        import score
        score.publish(stage)
    for src in sorted(p for p in target.rglob('*') if p.is_file()):
        published=base/src.relative_to(destination)
        assert src.read_bytes()==published.read_bytes(),str(src)
    print(stage,'verified',len(list(target.rglob('*.*'))),'files')

def check():
    with tempfile.TemporaryDirectory() as scratch:
        path=Path(scratch).resolve()
        catalog=assets.STAGES/'catalog.json'
        shutil.copyfile(catalog,path/'catalog.json')
        for item in json.loads(catalog.read_bytes())['items']:
            subprocess.run([sys.executable,__file__,'--stage',item['id'],'--output',str(path)],check=True)
        assert (path/'catalog.json').read_bytes()==catalog.read_bytes()
        print('Manifest SHA256',sha256(catalog.read_bytes()).hexdigest())

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--stage')
    parser.add_argument('--output',type=Path)
    opts=parser.parse_args()
    if opts.stage:
        assert opts.output.parent.resolve()==Path(tempfile.gettempdir()).resolve()
        recompose(opts.stage,opts.output)
    else:
        check()
