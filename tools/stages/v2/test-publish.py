"""Publish a second time into a private copy. Legacy files and unrelated catalog data must survive."""
from pathlib import Path
from unittest.mock import patch
from tempfile import TemporaryDirectory
import importlib.util
import json, shutil, sys

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from v2 import publish_assets
from publish import glb, ROOT

spec=importlib.util.spec_from_file_location('publish_v2',ROOT/'tools/stages/publish-v2.py')
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
base=publish_assets.STAGES
stage='celestial-pavilion'
doc,raw=glb(base/stage/'premiere/stage.glb')
model=module.Model(doc,raw)
mat=next(m for m in doc['materials'] if 'normalTexture' in m)
pbr=mat['pbrMetallicRoughness']
previous=(pbr['baseColorTexture'],mat['normalTexture'],pbr['metallicRoughnessTexture'])
model.surfaces(ROOT/'dist/stage-v2'/stage)
assert (pbr['baseColorTexture'],mat['normalTexture'],pbr['metallicRoughnessTexture'])==previous
assert mat['occlusionTexture']['texCoord']==1 and mat['occlusionTexture']['index']>max(e['index'] for e in previous)
count=sum(module.triangle_count(doc).values())
part=doc['meshes'][0]['primitives'][0]
doc['meshes'][0]['primitives'].append(part)
assert sum(module.triangle_count(doc).values())==count+doc['accessors'][part['indices']]['count']//3

def metadata(path):
    data=json.loads((path/'catalog.json').read_bytes())
    files={i['path']:i for i in data['files'] if not i['path'].startswith(stage+'/premiere/')}
    return files,data['items']

with TemporaryDirectory() as folder:
    test=Path(folder)
    shutil.copyfile(base/'catalog.json',test/'catalog.json')
    before=metadata(test)
    with patch.object(module,'STAGES',test),patch.object(publish_assets,'STAGES',test):
        module.publish(stage)
    after=metadata(test)
    assert before==after
    assert (test/stage/'premiere/house.hdr').is_file()
    assert next(item for item in after[1] if item['id']==stage)['show']==stage+'/show.json'
    print(json.dumps(dict(unchangedRecords=len(after[0]),items=len(after[1]),triangles=count,
          priorTextures=[v['index'] for v in previous],ao=mat['occlusionTexture'])))

