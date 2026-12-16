"""Serial V2 checks on Windows. Each attempt gets a fresh directory and retains all logs."""
from datetime import datetime, timezone
import shutil, subprocess, sys, time
from receipt import ROOT, DOC, RUNS, audit, digest, read
from regress import environment
from publish_assets import write_json

prefix='tools/stages/v2/'
py=sys.executable
synth=ROOT/'dist/stage-tools/lumina-audio/Scripts/python.exe'
stages=['celestial-pavilion','prism-nova','abyssal-aurora','cyber-observatory']
def node(name,*args):
    ext='mjs' if name in ('transport','mirror','measurement','input') else 'cjs'
    return ['node',prefix+'test-'+name+'.'+ext,*args]

domains={
  'actor-slots':[node('codecs'),node('variants')],
  'mirror':[node('mirror'),*(node('reflection',stage) for stage in stages[:2])],
  'depth-lens-canary':[node('optics')],
  'audio':[[str(synth),prefix+'test-rebuild.py'],[str(synth),prefix+'test-scores.py'],node('audio')],
  'clocks':[node('transport'),node('measurement')],
  'input':[node('input'),node('input-xr')],
  'interaction':[node('premiere'),node('relic')],
  'stream':[[py,prefix+'test-range.py'],node('stream'),node('symphony')],
  'stage':[[str(synth),prefix+'test-publish.py'],*(node('pbr',s) for s in stages)],
  'portable':[[py,'tools/stages/bundle.py','--test'],node('review')]
}

def validate_build():
    base=ROOT/'dist/4dgs'
    release=read(base/'release.json')
    for row in release['files']:
        if row['sha256']!=digest(ROOT/'ar'/row['path']) or row['sha256']!=digest(base/row['path']):
            raise RuntimeError('Stale release '+row['path'])
    return release['version']

def main():
    if not __debug__:raise RuntimeError('Checks require Python assertions')
    version=validate_build()
    run=datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
    dest=ROOT/'test-results/lumina-v2/n4/verification'/run
    dest.mkdir(parents=True)
    print(dest,flush=True)
    report={'run':run,'version':version,'sealed':audit(),'domains':{}}
    env=environment()
    failures=[]
    for domain,commands in domains.items():
        records=report['domains'][domain]=[]
        for i,cmd in enumerate(commands):
            case=domain+'-'+str(i+1)
            out=dest/case
            out.mkdir()
            start=time.monotonic()
            log=out/'result.log'
            with log.open('wb') as stream:
                try:
                    code=subprocess.run(cmd,cwd=ROOT,env={**env,'STUDIO_OUT':str(out)},
                          stdout=stream,stderr=subprocess.STDOUT,timeout=520).returncode
                except subprocess.TimeoutExpired:
                    code='timeout'
            seconds=round(time.monotonic()-start,3)
            normalized=['python' if cmd[0]==py else 'audio-python' if cmd[0]==str(synth) else cmd[0],*cmd[1:]]
            item=dict(case=case,command=normalized,exit=code,seconds=seconds,logSHA256=digest(log),
                      evidence={p.name:digest(p) for p in out.glob('*.json')})
            if code:failures.append(case)
            records.append(item)
            print(case,normalized[1:],code,seconds,flush=True)
            write_json(dest/'result.json',report)
    if failures:raise SystemExit('Failed '+str(failures))
    assert validate_build()==version and audit()==report['sealed']
    bundles=[f for f in (RUNS/'bundle').glob('LUMINA-2.0-Premiere-'+version+'-*/bundle.json')
             if f.parent.name in (dest/'portable-1/result.log').read_text('utf8')]
    assert len(bundles)==1
    portable=read(bundles[0])
    assert portable['testedUnpacked'] and digest(ROOT/'dist'/portable['zip'])==portable['sha256']
    archive=DOC/'n4'
    for name in ['bundle.json','launcher.json','premiere.json']:
        shutil.copyfile(bundles[0].with_name(name),archive/('portable-'+name))
    for group in report['domains'].values():
        for row in group:
            for name in row['evidence']:
                if name=='network.json':continue
                copy=archive/'checks'/row['case']
                copy.mkdir(exist_ok=True,parents=True)
                shutil.copyfile(dest/row['case']/name,copy/name)
    write_json(archive/'verification.json',report)
    print('PASS',len(domains),'domains',sum(map(len,domains.values())),'runs',version)
if __name__=='__main__':main()
