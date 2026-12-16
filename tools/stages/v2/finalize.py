"""Cross-check independent N4 evidence against the live release, then collect a local receipt."""
import argparse, json, shutil, statistics
from pathlib import Path
from verify import domains, stages, validate_build
from receipt import audit, digest, read, ROOT, DOC
from publish_assets import write_json

def require(ok,message):
    if not ok:raise ValueError(message)

def collect(folder):
    archive=DOC/'n4'
    release=validate_build()
    frozen=audit()
    result=read(archive/'regressions.json')
    require(result['guard']==frozen,'Baseline guard mismatch')
    counts={name:run['passed'] for name,run in result['suites'].items()}
    require(counts==dict(legacy=60,stage=79),'Legacy coverage incomplete')
    checks=read(archive/'verification.json')
    require(checks['sealed']==frozen and checks['version']==release,'Stale V2 checks')
    require(set(checks['domains'])==set(domains) and len(domains)==10,'Invalid domain list')
    base=ROOT/'test-results/lumina-v2/n4/verification'/checks['run']
    for name,runs in checks['domains'].items():
        require(len(runs)==len(domains[name]),name)
        for row,cmd in zip(runs,domains[name]):
            require(row['command'][1:]==cmd[1:] and not row['exit'],row['case'])
            where=base/row['case']
            require(digest(where/'result.log')==row['logSHA256'],str(where))
            for file,sha in row['evidence'].items():require(digest(where/file)==sha,str(where/file))
    bundle=read(archive/'portable-bundle.json')
    require(bundle['testedUnpacked'] and bundle['version']==release,'Stale portable build')
    package=ROOT/'dist'/bundle['zip']
    require(digest(package)==bundle['sha256'],'ZIP digest mismatch')
    require(digest(ROOT/'dist/4dgs/release.json')==bundle['manifestSha256'],'Manifest changed')
    launch=read(archive/'portable-premiere.json')
    require(not launch['errors'] and [s['id'] for s in launch['stages']]==stages,'Portable venue coverage')
    video={}
    for stage in stages:
        path=archive/stage
        receipt=read(path/'receipt.json')
        require(receipt['hash']==digest(path/'show.mp4') and receipt['guard']==frozen,stage)
        require(len(read(path/'art.json'))==16,stage)
        for eye in ['desktop','stereo']:
            trial=read(path/(eye+'.json'))
            require(not trial['cold'] and not trial['gl'] and not trial['errors'] and trial['time']>=27.999,stage)
        record=read(path/'recording.json')
        require(record['clockMax']<40 and len(record['events'])==4,stage)
        video[stage]=dict(sha256=receipt['hash'],frames=record['frames'],maximumClockMs=record['clockMax'],
           pcmBytes=record['pcm']['peak'],gpuBytes=receipt['trackedPeak'])
    data=read(folder/'endurance.json')
    require(not data['probe'] and data['afterWarmupMs']>=1800000,'Needs a full real-time run')
    require(not data['errors'] and not read(folder/'network.json')['errors'],'Browser or GL errors')
    require(data['final']['contexts']==1 and not data['final']['lost'] and not any(data['final']['counts'].values()),'GL resource balance')
    require(data['peakGpu']<=215*1048576 and data['peakPcm']<=24*1048576,'Allocation ceiling')
    rows=data['rows']
    require(rows==[json.loads(line) for line in (folder/'checkpoints.jsonl').read_bytes().splitlines()],'Checkpoint mismatch')
    changes=[r['changeMs'] for r in rows[1:]]
    require(all(r['stage']==stages[i%4] and r['impacts']['grabs']==r['impacts']['throws']==1 for i,r in enumerate(rows)),'Incomplete interaction')
    byVenue={}
    for name in stages:
        sequence=[r for r in rows if r['stage']==name]
        steady=sequence[1:]
        require(len(steady)>=3,name+' too few laps')
        for r in steady:
            for k in ['resources','bodies','colliders','stampVaos']:
                require(r[k]==steady[0][k],name+' unstable '+k)
            require(r['ledger']['trackedBytes']==sequence[0]['ledger']['trackedBytes'],name+' GPU drift')
            require(r['pcm']['total']==sequence[0]['pcm']['total'],name+' PCM drift')
        heap=[r['heap'] for r in steady]
        byVenue[name]=dict(runs=len(sequence),resources=steady[0]['resources'],
           pcmBytes=sequence[0]['pcm']['total'],trackedBytes=sequence[0]['ledger']['trackedBytes'],
           heapBytes=dict(first=heap[0],last=heap[-1],min=min(heap),max=max(heap)))
    summary={k:v for k,v in data.items() if k not in ('rows','after','final')}
    summary.update(venues=byVenue,shows=len(rows),switches=len(changes),medianChangeMs=statistics.median(changes),
        longestChangeMs=max(changes),impacts=sum(r['impacts']['impacts'] for r in rows),
        glBalance=data['final']['counts'],decodedAfterExit=data['after']['total'])
    shutil.copyfile(folder/'endurance.json',archive/'endurance.json')
    write_json(archive/'delivery.json',dict(version=release,automated=counts,sourceAudit=frozen,
              domains={k:len(v) for k,v in domains.items()},media=video,zip=bundle,endurance=summary,
              unverified=['PICO immersive AR and VR with headset worn, 72 Hz and comfort',
                          'Real 45-90 second calibrated performance with matching music']))
    print(json.dumps(summary,indent=2))
    print(package,bundle['sha256'])

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run',type=Path,default=ROOT/'test-results/lumina-v2/n4/soak-full')
    collect(parser.parse_args().run)
