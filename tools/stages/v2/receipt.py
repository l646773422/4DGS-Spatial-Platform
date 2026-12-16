"""Audit frozen sources and actual per-test receipts. Retries remain visible."""
from pathlib import Path
from collections import defaultdict
from hashlib import sha256
import argparse, json, sys

ROOT = Path(__file__).resolve().parents[3]
DOC = ROOT/'docs/lumina-v2/evidence'
RUNS = ROOT/'test-results/stage-upgrade'
BASE = ROOT/'test-results/lumina-v2/n0/baseline/test-results/stage-upgrade'
sys.path.insert(0,str(ROOT/'tools/stages'))
from accept import cases

def read(p):
    return json.loads(p.read_bytes())

def digest(p):
    return sha256(p.read_bytes()).hexdigest()

def audit():
    before=read(DOC/'n0/baseline.json')
    sealed=('ar/xr/index.html','ar/xr/review.html','Start-Lumina.cmd','Start-PICO.cmd','tools/stages/canary.js')
    hashes={**before['tests'],**{p:before['hashes'][p] for p in sealed}}
    dirty=[p for p,h in hashes.items() if not (ROOT/p).exists() or digest(ROOT/p)!=h]
    if dirty:
        raise ValueError(f'Frozen contract changed {dirty}')
    return dict(legacySources=len(before['tests']),entrances=list(sealed),changed=dirty)

def collect(expected,locations):
    records=defaultdict(list)
    for p in sorted((f for folder in locations for f in folder.glob('*/index.jsonl')),key=lambda f:f.parent.name):
        meta=read(p.parent/'run.json')
        for line in p.read_bytes().splitlines():
            row=json.loads(line)
            if isinstance(row,list):
                name,status,seconds=row
                log=p.parent/(Path(name).stem+'.log')
            else:
                name,status,seconds=row['test'],row['exit'],row['seconds']
                log=p.parent/(name+'.log')
                if row['logDigest']!=digest(log):
                    raise ValueError(f'Log mismatch {log}')
            if name=='package-ar.py':
                if status:raise ValueError('Unable to build isolated release')
                continue
            if name not in meta['tests'] or name not in expected:
                raise ValueError(f'Unexpected case {name}')
            record=dict(run=p.parent.name,status=status,seconds=seconds,logSHA256=digest(log))
            if 'arSHA256' in meta:record['arSHA256']=meta['arSHA256']
            records[name].append(record)
    missing=sorted(set(expected)-records.keys())
    bad=sorted(n for n,v in records.items() if v[-1]['status']!=0)
    return dict(total=len(expected),passed=len(records)-len(bad),missing=missing,failed=bad,
                retried=sorted(n for n,v in records.items() if len(v)>1),cases=dict(sorted(records.items())))

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('phase',choices=['n0','n4'])
    args=parser.parse_args()
    prefix='v2-'+args.phase
    legacy=set(read(ROOT/'docs/stage-upgrade/evidence/regressions.json')['post'])
    stage={name for group in ('core','probe','matrix','xr','integration','budget') for name,_,_ in cases(group)}
    if len(legacy)!=60 or len(stage)!=79:raise ValueError('Frozen inventory mismatch')
    baseline=args.phase=='n0'
    targets=[RUNS/(prefix+'-legacy')]
    if baseline:targets.append(BASE/(prefix+'-legacy'))
    results={
        'legacy':collect(legacy,targets),
        'stage':collect(stage,[(BASE if baseline else RUNS)/(prefix+'-stage')])
    }
    if baseline:
        expected={f'test-{name}.cjs' for name in ('xr-player-ui','anchor-gsseq-v3','ply-sequence-ui',
          'mobile-gsseq-ar','ar-release','gaussian-clip-ui','content-retry-ui','local-ftc-ui','decode-ui','viewer-quality-effects')}
        results['actorsAfter']=collect(expected,[RUNS/'v2-n0-shared'])
        results['hybridAfter']=collect({'stage-fallback','stage-grounding','adaptive-webgl','hybrid'},[RUNS/'v2-n0-refactor'])
    for key,result in results.items():
        print(key,{k:v for k,v in result.items() if k!='cases'})
    data={'guard':audit(),'suites':results}
    ok=all(x['passed']==x['total'] for x in results.values())
    dest=DOC/args.phase/'regressions.json' if ok else ROOT/'test-results/lumina-v2'/args.phase/'partial.json'
    dest.parent.mkdir(parents=True,exist_ok=True)
    dest.write_bytes((json.dumps(data,ensure_ascii=False,indent=2)+'\n').encode('utf8'))
    if not ok:raise SystemExit('Incomplete or failed regression set')

if __name__=='__main__':
    main()
