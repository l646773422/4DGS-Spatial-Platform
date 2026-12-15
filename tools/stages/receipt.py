"""Aggregate real M5 logs, cross-check manifests and retain *all* attempts."""
import argparse
from hashlib import sha256
from itertools import product
import json
from pathlib import Path
import shutil
from accept import SETS, cases
from regress import ROOT, RESULTS

OUT = ROOT/'docs/stage-upgrade/evidence/m5'
MODES = ['auto','hybrid','interactive']


def read(path):
    return json.loads(path.read_bytes())


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def write(name,data):
    (OUT/name).write_text(json.dumps(data,indent=2,ensure_ascii=False)+'\n','utf8')


def records(run):
    return [json.loads(line) for line in (run/'index.jsonl').read_bytes().splitlines()]


def need(test,detail):
    if not test:
        raise ValueError(detail)


def legacy(run,version):
    info=read(run/'run.json')
    rows=records(run)
    need(set(info['tests'])=={key for key,_,_ in rows if key.startswith('test-')},run)
    need(len(info['tests'])==60 and all(code==0 for _,code,_ in rows),run)
    need(read(run/'release/release.json')['version']==version,'Regression snapshot not the shipping release')
    return dict(run=run.relative_to(RESULTS).as_posix(),arSHA256=info['arSHA256'],
                scripts=len(info['tests']),records=rows)


def suite(folders):
    attempts=[]
    latest={}
    for f in sorted(folders,key=lambda p:p.name):
        run=read(f/'run.json')
        rows=records(f)
        need(run['tests']==[r['test'] for r in rows],f)
        need(run['catalog']==digest(ROOT/'ar/content/stages/catalog.json'),f)
        for row in rows:
            key=row['test']
            need(row['logDigest']==digest(f/(key+'.log')),key)
            attempts.append(dict(run=f.relative_to(RESULTS).as_posix(),**row))
            latest[key]=(row['exit'],f)
    expected={k for section in ('core','probe','matrix','xr','integration','budget') for k,_,_ in cases(section)}
    need(expected.issubset(latest),sorted(expected-set(latest)))
    need(not any(status for status,_ in latest.values()),[k for k,(code,_) in latest.items() if code])
    return attempts,{k:f for k,(_,f) in latest.items()}


def probes(folder):
    results={}
    for file in sorted((folder/'probe').glob('*.json')):
        d=read(file)
        need(d['glError']==0 and d['errors']==[] and d['sessionErrors']==[],file)
        if file.stem.startswith('desktop'):
            need(d['samples']==360 and not d['interruptions'],file)
        if d['stage']:
            canary=d['diagnostics']['canary']
            need(canary['slots']==30 and not canary['failures'] and min(canary['hits'])>0,file)
        results[file.stem]={k:v for k,v in d.items() if k not in ('trace','intervals')}
    need(len(results)==7,'Missing GL probe')
    write('probes.json',results)


def matrix(runs):
    items=[]
    presets=read(ROOT/'ar/xr/objects/stage/intro.json')['presets']
    expected=set(product(SETS,presets,MODES,['direct','float']))
    for stage,mode in product(SETS,['direct','float']):
        key=stage+'-'+mode
        file=runs[key]/key/'matrix.json'
        rows=read(file)
        need(len(rows)==15,file)
        for row in rows:
            case=(stage,row['preset'],row['mode'],mode)
            need(case in expected and row['stage']==stage and row['path']==mode,case)
            expected.remove(case)
            start=row['first']
            need(start['active'] and start['info']['count']>0 and 'Anchor' in start['info']['actor'],case)
            for phase,kind in [('last','complete'),('skip','skip')]:
                end=row[phase]
                need(not end['active'] and end['phase']=='visible' and end['events'][-1]['kind']==kind,case)
                need(end['reveal']==1 and end['resources']['environmentFallback'] is None,case)
            items.append(dict(stage=stage,mode=row['mode'],preset=row['preset'],path=mode,tier=row['tier'],
                actor=start['info']['actor'],points=start['info']['count'],events=row['last']['events'],
                skipped=row['skip']['events'][-1]['kind']=='skip',calls=end['draws'],triangles=end['triangles']))
    need(not expected,expected)
    write('combinations.json',items)


def stage_evidence(runs,stage):
    item={}
    key=stage+'-wave'
    wave=read(runs[key]/key/'wave.json')
    need(len(wave['steps'])==7 and wave['identical'] and len(wave['after']['zones'])==6,stage)
    item['pausedWave']=[{'reveal':s['reveal'],'programs':s['programs'],'zones':s['zones']} for s in wave['steps']]
    key=stage+'-live'
    sync=read(runs[key]/key/'alignment.json')
    marks=[dict(preset=s['preset'],**r) for s in sync for r in s['rows']]
    need(len(marks)==14 and all(t['source']=='audio' and t['energy']>0 and
         max(abs(t['driftMs']),abs(t['sampleDriftMs']))<=40 for t in marks),key)
    item['sound']=marks
    for mode in ['float','direct']:
        key=stage+'-switch'
        states={}
        for state in ['vr','mr','restored','reentry']:
            d=read(runs[key]/key/(stage+'-'+mode+'-'+state+'.json'))
            need(d['glError']==0 and not d['sessionErrors'] and len(d['eyes'])==2,key)
            st=d['renderer']['stage']
            need(st['id']==stage and st['ready'] and st['calls']<=160 and st['triangles']<=180000,key)
            states[state]=dict(eyes=d['eyes'],stage=st,ledger=d['renderer']['ledger'])
        key=stage+'-intro'
        intro=read(runs[key]/key/(mode+'.json'))
        need({'card','title','performer'}.issubset({v['label'] for v in intro}),key)
        need(all(len(s['eyes'])==2 and s['glError']==0 and not s['sessionErrors'] for s in intro),key)
        key=stage+'-pill-'+mode
        path=runs[key]/key
        controls=read(path/(stage+'-controls.json'))
        spatial=read(path/(stage+'-spatial.json'))
        need(controls['held']['actor']==controls['frozen']['actor'] and
            controls['held']['time']==controls['frozen']['time'],key)
        data=dict(states=states,opening=[s['label'] for s in intro],controls=controls,spatial=spatial)
        if stage=='prism-nova':
            data['changes']=read(path/(stage+'-rotation.json'))
            data['heldLoad']=read(path/(stage+'-clock-gap.json'))
            need(len(data['changes'])==4 and all(t==external==actual and pending
                 for _,t,external,actual,pending in data['heldLoad']),key)
        item[mode]=data
    for mode in ['vsync','uncapped']:
        key=stage+'-budget-'+mode
        d=read(runs[key]/key/'report.json')
        need(len(d['shots'])==5 and (mode=='vsync' or d['target']),key)
        item[mode]={k:d[k] for k in ('width','height','tier','actor','gpu','browser','target','completion')}
        item[mode]['cameras']=[{k:s[k] for k in ['hz','p50','p95','p99','max','wall','ids','displays']} for s in d['shots']]
    return item


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--regress',required=True,type=Path)
    parser.add_argument('--runs',required=True,nargs='+',type=Path)
    parser.add_argument('--bundle',required=True,type=Path)
    args=parser.parse_args()
    OUT.mkdir(parents=True,exist_ok=True)
    archive=read(args.bundle/'bundle.json')
    version=archive['version']
    need(archive['testedUnpacked'] and digest(ROOT/'dist'/archive['zip'])==archive['sha256'],'ZIP')
    need(digest(ROOT/'dist/4dgs/release.json')==archive['manifestSha256'],'Manifest mismatch')
    release=read(ROOT/'dist/4dgs/release.json')
    for f in release['files']:
        need(f['sha256']==digest(ROOT/'ar'/f['path'])==digest(ROOT/'dist/4dgs'/f['path']),f['path'])
    check=read(ROOT/'test-results/ar-release.json')
    need(check['result']=='PASS' and check['bundle']['version']==version,'Release test mismatch')
    need(len(check['results'])==3 and all(not r['external'] and r['mobileStageRequests']==0 and
         len(r['renders'])==4 for r in check['results']),'Deployment targets')
    for name in ['bundle.json','launcher.json']:
        shutil.copy2(args.bundle/name,OUT/name)
    write('release.json',check)
    history,latest=suite([path.resolve() for path in args.runs])
    old=legacy(args.regress.resolve(),version)
    probes(latest['hybrid'])
    matrix(latest)
    write('scenes.json',{stage:stage_evidence(latest,stage) for stage in SETS})
    write('tests.json',dict(legacy=old,finalCases=len(latest),attempts=history,version=version))
    print('PASS',version,old['scripts'],'legacy,',len(latest),'stage cases,',len(history),
          'stage attempts, 120 opening checks, 56 audio cues, 40 camera samples')


if __name__=='__main__':
    main()

