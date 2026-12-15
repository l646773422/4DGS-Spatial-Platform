"""Cross-check a milestone's real camera frames, videos, actors and offline assets."""
from pathlib import Path
from itertools import product
from hashlib import sha256
import json
import subprocess

ROOT = Path(__file__).resolve().parents[2]
PROBE = next((ROOT/'dist/stage-tools').glob('ffmpeg-*/bin/ffprobe.exe'), 'ffprobe')
SETS = ROOT/'ar/content/stages'
EVIDENCE = ROOT/'docs/stage-upgrade/evidence'
PRESETS = ['wormhole-full', 'wormhole-express', 'holo-totem', 'stage-materialize', 'instant']
MODES = ['auto','hybrid','interactive']
VIEWS = ['cam-1','cam-2','cam-3','cam-4','cam-5','balcony','overhead','reverse','edge']


def probe(path, film=True):
    data = json.loads(subprocess.check_output([PROBE,'-v','error','-show_entries',
        'stream=width,height,codec_type,duration,nb_frames','-of','json',path]))
    streams = {s['codec_type']:s for s in data['streams']}
    v = streams['video']
    assert (v['width'],v['height']) == (1920,1080), path
    if film:
        assert int(v['nb_frames'])>1 and int(streams['audio']['nb_frames'])>0, path
        return float(v['duration'])


def read(path):
    return json.loads(path.read_bytes())


def verify(entry):
    name = entry['id']
    d = EVIDENCE/name
    source = ROOT/'tools/stages/sources'/name/(name+'.blend')
    assert source.stat().st_size>20000 and (source.parents[2]/('build_'+name.replace('-','_')+'.py')).is_file()
    shots = read(d/'shots.json')
    assert len(shots)==len(VIEWS)
    for view, shot in zip(VIEWS,shots):
        probe(d/(view+'.jpg'),False)
        stage=shot['stage']
        assert stage['ready'] and stage['id']==name and stage['calls']<=80
        assert stage['ledger']['environmentFallback'] is None
        assert stage['ledger']['downloadBytes']==sum((SETS/f).stat().st_size for f in entry['resources'])
    assert len(read(d/'wave.json')['steps'])>=7
    matrix = d/'matrix.json'
    if name=='prism-nova' and not matrix.exists():
        matrix = EVIDENCE/'intro/matrix-matrix.json'
    rows = read(matrix)
    assert len(rows)==15
    assert {(r['stage'],r['preset'],r['mode']) for r in rows} == set(product([name],PRESETS,MODES))
    xr = {}
    for path in ['direct','float']:
        p = name+'-'+path+'-'
        for mode in ['vr','mr','restored','reentry']:
            sample=read(d/(p+mode+'.json'))
            eyes=sample['eyes']
            assert len(eyes)==2 and eyes[0]['pixels']!=eyes[1]['pixels']
            for eye in eyes:
                clear=eye['clear']/eye['pixels']
                assert (clear>.60 if mode=='mr' else clear<.2), (p,mode,clear)
            if mode=='vr':
                result=sample['renderer']['stage']
                assert result['ready'] and result['id']==name
                assert result['calls']<=90 and result['triangles']<=180000
                assert result['ledger']['textureBytes']<=35*1024**2
                xr[path]={'drawsPerEye':result['calls']/2,'trianglesPerEye':result['triangles']/2,
                          'trackedBytes':result['ledger']['totalAllocatedBytes']}
    return {'id':name, 'modelTriangles':entry['triangles'],'blendBytes':source.stat().st_size,
            'views':len(shots),'movies':{k:probe(d/(k+'.mp4')) for k in ('tour','switch')},
            'introCases':len(rows),'mockXR':xr}


if __name__=='__main__':
    catalog=read(SETS/'catalog.json')
    for f in catalog['files']:
        data=(SETS/f['path']).read_bytes()
        assert len(data)==f['bytes'] and sha256(data).hexdigest()==f['sha256'],f['path']
        assert (SETS/f['license']).is_file()
    sets=[verify(row) for row in catalog['items']]
    assert {s['id'] for s in sets}=={'prism-nova','celestial-pavilion','abyssal-aurora','cyber-observatory'}
    data={'sets':sets,'introSeconds':{k:probe(EVIDENCE/'intro'/(k+'.mp4')) for k in PRESETS}}
    (EVIDENCE/'deliverables.json').write_text(json.dumps(data,indent=2)+'\n','utf8')
    print('Verified',len(sets),'sets,',sum(r['introCases'] for r in sets),'stage-intro combinations')

