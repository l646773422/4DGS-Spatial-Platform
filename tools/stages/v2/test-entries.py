"""Independent negative tests for Premiere. The classic-only validator is frozen."""
from importlib.util import spec_from_file_location, module_from_spec
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import json, shutil, sys

tools=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(tools))
spec=spec_from_file_location('package_ar',tools/'build'/'package-ar.py')
app=module_from_spec(spec)
spec.loader.exec_module(app)
cases=[]

def reject(name,run,*args):
    try:run(*args)
    except ValueError:
        cases.append(name)
        return
    raise AssertionError('Invalid release accepted '+name)

app.validate_entries()
app.validate_premiere_entries()
with TemporaryDirectory() as tmp:
    base=Path(tmp).resolve()
    files=['xr/premiere.html','xr/premiere/app.js','xr/premiere/style.css',
           'xr/premiere/audio/probe.ogg','xr/premiere/audio/probe.m4a']
    for name in files:
        dest=base/name
        dest.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(app.AR_ROOT/name,dest)
    with patch.object(app,'AR_ROOT',base):
        app.validate_premiere_entries()
        for name in files:
            p=base/name
            original=p.read_bytes()
            p.unlink()
            reject('missing '+name,app.validate_premiere_entries)
            p.touch()
            reject('empty '+name,app.validate_premiere_entries)
            p.write_bytes(original)
root=app.AR_ROOT/'content/stages'
expected=len(cases)
for row in json.loads((root/'catalog.json').read_bytes())['items']:
    app.validate_premiere(root,row)
    for field in ['show','premiere']:
        reject('missing '+row['id']+'/'+field,app.validate_premiere,root,{k:v for k,v in row.items() if k!=field})
        expected+=1
    if row['id'] in ('snow-sunrise-16k','panorama-meadow'):
        reject('unknown cubemap '+row['id'],app.validate_premiere,root,{**row,'premiere':{'cubemap':'unknown'}})
        expected+=1
        geometry=[]
    elif row['id']=='splat-stage':
        geometry=['scene.4dv']
    elif row['id']=='neon-arena':
        geometry=['manifest.json']
    else:
        geometry=['stage.glb','house.hdr']
    for suffix in ['main.ogg','main.m4a','space.wav',*geometry]:
        assets=[name for name in row['resources'] if not name.endswith('/'+suffix)]
        reject('unlisted '+row['id']+'/'+suffix,app.validate_premiere,root,{**row,'resources':assets})
        expected+=1
assert len(cases)==expected
print(json.dumps(dict(rejected=cases,count=len(cases)),indent=2))
