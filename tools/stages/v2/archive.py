"""Verify and collect one real-time Premiere run, preserving raw logs in test-results."""
import argparse, shutil, subprocess
from receipt import ROOT, DOC, read, audit, digest
from publish_assets import write_json

def collect(phase, run, stage):
    root=ROOT/'test-results/lumina-v2'
    target=DOC/phase if phase=='n2' else DOC/phase/stage
    target.mkdir(parents=True,exist_ok=True)
    def store(src,name=None):
        shutil.copyfile(src,target/(name or src.name))
    guard=audit()
    data={}
    for camera in ['desktop','stereo']:
        src=root/run/'cadence'/stage/(camera+'.json')
        row=read(src)
        assert 27.999<=row['time']<=28 and not row['gl'] and not row['errors'] and not row['cold'], row['cold']
        assert row['pcm']['peak']<=24*1024**2
        store(src)
        data[camera]={name:row[name] for name in ('full','steady','pcm')}
    art=root/run/'art'/stage
    frames=read(art/'art.json')
    assert len(frames)==16 and all(f['stage']==stage and f['gl']==0 for f in frames)
    store(art/'art.json')
    for shot in ['0-3.2','0-8.5','0-16.65','0-18.55','1-14.6','2-22.25']:
        store(art/(shot+'.png'))
    paths=[str(art/f"{f['shot']}-{f['time']}.png") for f in frames]
    subprocess.run(['magick','montage',*paths,'-tile','4x','-geometry','480x+1+1','-background','#272636',
                    '-quality','94',str(target/'previews.jpg')],check=True)
    if stage in ['celestial-pavilion','prism-nova']:
        mirror=root/run/'mirror'/stage
        report=read(mirror/'reflection.json')
        assert not report['glError'] and all(report['delta']) and not report['errors']
        for file in ['reflection.json','reflected.png','difference.png','lens.png']:store(mirror/file)
    if phase=='n4':
        production=root/run/'pbr'/stage
        pbr=read(production/'pbr.json')
        assert pbr['delta']>100 and pbr['drift']<10 and not pbr['gl']
        assert pbr['released']==[0,0] and pbr['again']==pbr['before']!=pbr['moved']
        for file in ('close.png','flat.png','pbr.json'):store(production/file)
        published=ROOT/'dist/stage-v2'/stage/'publish.json'
        cycles=read(published)['cycles']
        assert cycles['stage']==stage and cycles['samples']>=256 and cycles['size']>=2048
        store(published)
    rec=root/run/'recording'/stage
    recorded=read(rec/'recording.json')
    assert recorded['clockMax']<40 and not recorded['glError'] and recorded['duration']==28
    assert recorded['rms']>.001 and recorded['pcm']['peak']<=24*1024**2
    assert len(recorded['events'])==4 and recorded['clockSamples']>40
    streams={row['codec_type']:row for row in recorded['streams']}
    assert streams['video']['width']==1920 and streams['video']['height']==1080
    assert int(streams['video']['nb_frames'])>560
    assert streams['audio']['channels']==2 and int(streams['audio']['sample_rate'])==48000
    store(rec/'recording.json')
    store(rec/'show.mp4')
    write_json(target/'receipt.json',dict(guard=guard,stage=stage,timing=data,
        profiles=read(root/'scores.json')[stage],hash=digest(target/'show.mp4'),
        trackedPeak=max(f['ledger']['trackedBytes'] for f in frames)))
    print(target, sum(p.stat().st_size for p in target.glob('*') if p.is_file()))

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('phase',choices=['n2','n4'])
    parser.add_argument('run')
    parser.add_argument('stage')
    args=parser.parse_args()
    collect(args.phase,args.run,args.stage)
