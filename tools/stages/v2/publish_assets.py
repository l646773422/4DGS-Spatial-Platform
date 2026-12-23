"""Merge one authored component in the stage manifest without rebuilding its neighbours."""
from pathlib import Path
import json
from hashlib import sha256
import os

ROOT=Path(__file__).resolve().parents[3]
STAGES=ROOT/'ar/content/stages'

def write_json(path, obj):
    tmp=path.with_suffix(path.suffix+'.part')
    tmp.write_bytes((json.dumps(obj,ensure_ascii=False,indent=2)+'\n').encode('utf8'))
    os.replace(tmp,path)

def register(stage, paths, *, license_path=None, **fields):
    path=STAGES/'catalog.json'
    catalog=json.loads(path.read_bytes())
    entry=next((x for x in catalog['items'] if x['id']==stage),None)
    if entry is None:
        new_model = {"name", "model", "environment", "triangles", "premiere", "show"} <= fields.keys()
        cubemap = fields.get('premiere', {}).get('cubemap') and 'show' in fields
        if not fields.get('procedural') and not new_model and not cubemap:raise ValueError('Incomplete stage registration')
        entry={'id':stage,'resources':[]}
        catalog['items'].append(entry)
    records={r['path']:r for r in catalog['files']}
    for f in paths:
        name=f.resolve().relative_to(STAGES.resolve()).as_posix()
        if not name.startswith(stage+'/'):raise ValueError(name)
        raw=f.read_bytes()
        if not raw:raise ValueError(name)
        records[name]=dict(path=name,bytes=len(raw),sha256=sha256(raw).hexdigest(),license=license_path or stage+'/LICENSE.txt')
        if name not in entry['resources'] and f.name!='LICENSE.txt':entry['resources'].append(name)
    entry.update(fields)
    catalog['files']=list(records.values())
    write_json(path,catalog)



def register_snow_sunrise():
    """The photograph and music are already signed by their source catalogs."""
    stage='snow-sunrise-16k'
    source='snowfield-sunrise'
    catalog=json.loads((STAGES/'catalog.json').read_bytes())
    bank=next(x for x in catalog['items'] if x['id']==source)
    audio=[name for name in bank['resources'] if name.startswith(source+'/audio/')]
    programme=stage+'/show.json'
    register(stage,[STAGES/programme],license_path=source+'/LICENSE.txt',
             name='雪原实景 · 16K',premiere=dict(cubemap='snow-sunrise'),
             show=programme,resources=[programme,*audio])


def register_arena():
    """Sign the procedural venue and explicitly reuse the shipped Prism Nova audio bank."""
    stage='neon-arena'
    root=STAGES/stage
    catalog=json.loads((STAGES/'catalog.json').read_bytes())
    source=next(x for x in catalog['items'] if x['id']=='prism-nova')
    audio=[name for name in source['resources'] if name.startswith('prism-nova/audio/')]
    descriptor=stage+'/manifest.json'
    programme=stage+'/show.json'
    register(stage,[root/'LICENSE.txt',root/'manifest.json',root/'show.json'],
             name='心动竞技场',procedural=descriptor,premiere=dict(procedural=descriptor),
             show=programme,resources=[descriptor,programme,*audio])


if __name__=='__main__':
    register_arena()

