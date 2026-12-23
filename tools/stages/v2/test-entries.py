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
for row in json.loads((root/'catalog.json').read_bytes())['items']:
    app.validate_premiere(root,row)
    for field in ['show','premiere']:
        reject('missing '+row['id']+'/'+field,app.validate_premiere,root,{k:v for k,v in row.items() if k!=field})
    if row['id']=='snow-sunrise-16k':
        reject('unknown cubemap',app.validate_premiere,root,{**row,'premiere':{'cubemap':'unknown'}})
        geometry=[]
    else:
        geometry=['manifest.json'] if row['id']=='neon-arena' else ['stage.glb','house.hdr']
    for suffix in ['main.ogg','main.m4a','space.wav',*geometry]:
        assets=[name for name in row['resources'] if not name.endswith('/'+suffix)]
        reject('unlisted '+row['id']+'/'+suffix,app.validate_premiere,root,{**row,'resources':assets})
assert len(cases)==44+6+7*len(app.STAGE_IDS & app.TRIPTYCH)
print(json.dumps(dict(rejected=cases,count=len(cases)),indent=2))
