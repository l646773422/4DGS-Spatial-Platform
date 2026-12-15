"""Run a stage through the production renderers. Use --suite all for serial runs."""
import argparse
import os
from pathlib import Path
import json
import shutil
import subprocess
from datetime import datetime

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT/'test-results/stage-upgrade'
EVIDENCE = ROOT/'docs/stage-upgrade/evidence'

def run(stage, suite):
    archive = EVIDENCE/stage
    archive.mkdir(exist_ok=True, parents=True)
    env = os.environ.copy()
    env.pop('STUDIO_OUT',None)
    def test(script,*options):
        command=['node','tools/'+script+'.cjs','--stage='+stage,*options]
        print(datetime.now().isoformat(timespec='seconds'), ' '.join(command), flush=True)
        subprocess.run(command,env=env,cwd=ROOT,check=True)
    if suite in ('all','switch'):
        path = WORK / 'switch' / stage
        env['STAGE_SWITCH_OUT']=str(path)
        test('test-stage-switch')
        for src in path.glob('*.json'):
            shutil.copy2(src,archive)
    if suite in ('all','wave','media'):
        test('test-stage-reconstruction')
        shutil.copy2(WORK/'reconstruction'/stage/'wave.json',archive)
    if suite in ('all','media'):
        for clip in ['stills','tour','switch']:
            test('stages/film','--clip='+clip,'--actor=v3')
        subprocess.run(['python','tools/stages/archive.py',stage],cwd=ROOT,check=True)
    if suite in ('all','budget'):
        for cap in ['vsync','uncapped']:
            path=WORK/'budget'/(stage+'-'+cap)
            env['STUDIO_OUT']=str(path)
            test('test-stage-budget',*(['--vsync'] if cap=='vsync' else []))
            shutil.copy2(path/'report.json',archive/(cap+'.json'))
            env.pop('STUDIO_OUT')
    if suite in ('all','matrix'):
        test('test-intro-presets')
        data=WORK/'intro-matrix'/stage/'matrix.json'
        assert len(json.loads(data.read_bytes()))==15
        shutil.copy2(data,archive/'matrix.json')

if __name__=='__main__':
    catalog=json.loads((ROOT/'ar/content/stages/catalog.json').read_bytes())
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('stage',choices=[d['id'] for d in catalog['items']])
    p.add_argument('--suite',choices=['all','budget','switch','media','wave','matrix'],default='all')
    args=p.parse_args()
    run(args.stage,args.suite)
