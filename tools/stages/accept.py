"""Run production WebGL2/XR stage checks. The frozen M0 suite is in regress.py."""
from pathlib import Path
from datetime import datetime, timezone
import argparse
import hashlib
import json
import os
import subprocess
import time
from regress import environment, ROOT, RESULTS

SETS=[row['id'] for row in json.loads((ROOT/'ar/content/stages/catalog.json').read_bytes())['items']]
CORE=['stage-preset','stage-jitter','stage-director','show-clock','show-clock-ui','stage-assets','stage-fallback',
      'desktop-target','studio','stage-grounding','adaptive-quality','adaptive-webgl','intro-timeline',
      'intro-recovery','intro-book','intro-title','intro-vault','nova-atmosphere','pavilion-lamps',
      'pavilion-water','pavilion-sky','abyss-stones','abyss-sky','abyss-light','observatory-rings',
      'observatory-sky','observatory-lift','stage-review']


def cases(section):
    if section=='core':
        yield 'actor-contract', ['node','tools/stages/test-actor-contract.cjs'],{}
        for name in CORE:
            yield name,['node',f'tools/test-{name}.cjs'],{}
    if section=='integration':
        yield 'release-scripts',['python','tools/stages/test-review.py'],{}
        yield 'release-server',['python','tools/stages/bundle.py','--test'],{}
        yield 'stage-review',['node','tools/test-stage-review.cjs'],{'STUDIO_OUT':'stage-review'}
        yield 'stage-import',['node','tools/test-stage-import.cjs'],{'STUDIO_OUT':'stage-import'}
        yield 'stage-studio',['node','tools/test-studio.cjs'],{'STUDIO_OUT':'stage-studio'}
        yield 'depth-proxy',['node','tools/test-depth-proxy.cjs'],{}
        yield 'intro-input',['node','tools/test-intro-timeline.cjs'],{}
        yield 'pico-launch',['node','tools/stages/soak-check.cjs'],{}
        for stage in SETS:
            tag=stage+'-live'
            yield tag,['node','tools/test-intro-presets.cjs','--stage='+stage,'--live'],{'STUDIO_OUT':tag}
    if section=='budget':
        for stage in SETS:
            for locked in [True,False]:
                tag=stage+'-budget-'+('vsync' if locked else 'uncapped')
                yield tag,['node','tools/test-stage-budget.cjs','--stage='+stage,
                         *(['--vsync'] if locked else [])],{'STUDIO_OUT':tag}
    if section=='probe':
        yield 'baseline',['node','tools/test-three-hybrid.cjs','--baseline'],{}
        yield 'hybrid',['node','tools/test-three-hybrid.cjs'],{}
        yield 'jitter-browser',['node','tools/test-stage-jitter.cjs','--browser'],{}
    if section=='matrix':
        for tier,render in [('high','float'),('lite','direct')]:
            for stage in SETS:
                tag=f'{stage}-{render}'
                yield tag,['node','tools/test-intro-presets.cjs','--stage='+stage,'--tier='+tier,
                           '--path='+render],{'STUDIO_OUT':tag}
    if section=='xr':
        for stage in SETS:
            flag='--stage='+stage
            yield stage+'-switch',['node','tools/test-stage-switch.cjs',flag],{'STAGE_SWITCH_OUT':stage+'-switch'}
            yield stage+'-intro',['node','tools/test-intro-xr.cjs',flag],{'STUDIO_OUT':stage+'-intro'}
            yield stage+'-wave',['node','tools/test-stage-reconstruction.cjs',flag],{'STUDIO_OUT':stage+'-wave'}
            for mode in ['direct','float']:
                tag=stage+'-pill-'+mode
                full=['--venues'] if stage==SETS[0] else []
                yield tag,['node','tools/test-stage-pill.cjs',flag,'--path='+mode,'--spatial',*full],{'STAGE_PILL_OUT':tag}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--suite',default='m5-stage')
    p.add_argument('--section',nargs='+',default=['core','probe','matrix','xr'],choices=['core','probe','matrix','xr','integration','budget'])
    p.add_argument('--only',nargs='+')
    args=p.parse_args()
    destination=(RESULTS/args.suite).resolve()
    if destination.parent!=RESULTS.resolve():
        p.error('choose one subfolder name')
    output=destination/datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
    output.mkdir(parents=True)
    env=environment()
    env['STAGE_PROBE_OUT']=str(output/'probe')
    ff=next((ROOT/'dist/stage-tools').glob('ffmpeg-*/bin/ffmpeg.exe'),None)
    if ff:
        env['FFMPEG']=str(ff)
    failures=[]
    tests=[(name,cmd,opts) for section in args.section for name,cmd,opts in cases(section)]
    # An integration-only invocation can re-run the release launcher in isolation.
    tests=list({name:(name,cmd,opts) for name,cmd,opts in tests}.values())
    if args.only:
        remaining=set(args.only)-{t[0] for t in tests}
        if remaining:
            p.error('unknown test '+str(remaining))
        tests=[t for t in tests if t[0] in args.only]
    print(output,len(tests),'cases',flush=True)
    info={'environment':'Windows Chrome, desktop WebGL2 + simulated XR', 'sections':args.section,
          'catalog':hashlib.sha256((ROOT/'ar/content/stages/catalog.json').read_bytes()).hexdigest(),
          'tests':[name for name,_,_ in tests]}
    (output/'run.json').write_text(json.dumps(info,indent=2)+'\n','utf8')
    for key,cmd,opts in tests:
        start=time.monotonic()
        file=output/(key+'.log')
        with file.open('xb') as log:
            try:
                code=subprocess.run(cmd,cwd=ROOT,env={**env,**{k:str(output/v) for k,v in opts.items()}},
                            stdout=log,stderr=subprocess.STDOUT,timeout=210).returncode
            except subprocess.TimeoutExpired:
                code='timeout'
        if code:
            failures.append(key)
        entry={'test':key,'command':cmd,'exit':code,'seconds':round(time.monotonic()-start,2),
               'logDigest':hashlib.sha256(file.read_bytes()).hexdigest()}
        print(key,code,entry['seconds'],flush=True)
        with (output/'index.jsonl').open('a',encoding='utf8') as index:
            index.write(json.dumps(entry)+'\n')
    print('Failed:',failures,flush=True)
    return int(bool(failures))


if __name__=='__main__':
    raise SystemExit(main())

