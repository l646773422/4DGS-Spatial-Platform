"""Publish one Premiere stage. Use the audio-requirements environment for NumPy/SciPy."""
import argparse
import json
import math
from pathlib import Path
from shutil import copyfile
from struct import pack
from subprocess import run
import sys

from publish import ROOT, NAMES, BASIS, TRANSFORM, align, glb, attach
from v2.finishes import FAMILIES, generate
from v2.publish_assets import register, write_json, STAGES

MOTORS={
    'celestial-pavilion':('LotusWheel','LotusGlass',48),
    'prism-nova':('CrownDrive','CrownPrisms',-32),
    'abyssal-aurora':('WhaleSpine','WhaleVeins',64),
    'cyber-observatory':('MinuteWheel','MinuteScale',-24),
}


def compress(folder,name):
    opts=[] if name.endswith('-base') else ['-linear']
    run([str(BASIS),'-file',name+'.png','-ktx2','-uastc','-uastc_level','2',*opts,
         '-mipmap','-ktx2_zstandard_level','15','-output_file',name+'.ktx2'],cwd=folder,check=True)


def triangle_count(doc):
    counts={}
    for mesh in doc['meshes']:
        for part in mesh['primitives']:
            if part.get('mode',4)!=4 or 'indices' not in part:
                raise ValueError('Expected indexed triangles')
            count=doc['accessors'][part['indices']]['count']
            if count%3:raise ValueError('Incomplete triangle')
            name=mesh.get('name','unlabelled')
            counts[name]=counts.get(name,0)+count//3
            if 'occlusionTexture' in doc['materials'][part['material']]:
                if not {'TEXCOORD_0','TEXCOORD_1','COLOR_0'}<=part['attributes'].keys():
                    raise ValueError('Missing UV or finish attribute on '+name)
    return counts


class Model:
    def __init__(self,doc,raw):
        self.doc=doc
        self.raw=bytearray(align(raw))
        self.slots={}
        for key in ['extensionsRequired','extensionsUsed']:
            ids=doc.setdefault(key,[])
            if 'KHR_texture_basisu' not in ids:ids.append('KHR_texture_basisu')

    def append(self,key,entry):
        items=self.doc.setdefault(key,[])
        items.append(entry)
        return len(items)-1

    def view(self,data):
        index=self.append('bufferViews',dict(buffer=0,byteOffset=len(self.raw),byteLength=len(data)))
        self.raw.extend(align(data))
        return index

    def texture(self,folder,name):
        if name in self.slots:return self.slots[name]
        data=(folder/(name+'.ktx2')).read_bytes()
        if not data.startswith(b'\xabKTX 20\xbb\r\n\x1a\n'):raise ValueError(name)
        image=self.append('images',dict(name=name,mimeType='image/ktx2',bufferView=self.view(data)))
        wrap=33071 if name=='bake' else 10497
        sampler=dict(minFilter=9987,magFilter=9729,wrapS=wrap,wrapT=wrap)
        old=self.doc.get('samplers',[])
        idx=old.index(sampler) if sampler in old else self.append('samplers',sampler)
        slot=self.append('textures',dict(sampler=idx,extensions={'KHR_texture_basisu':dict(source=image)}))
        self.slots[name]=slot
        return slot

    def surfaces(self,folder):
        for m in self.doc['materials']:
            name=m['name']
            family=FAMILIES.get(name)
            if not family:continue
            m.pop('doubleSided',None)
            pbr=m.setdefault('pbrMetallicRoughness',{})
            for base,slot,tex in [(pbr,'baseColorTexture','base'),(pbr,'metallicRoughnessTexture','mr'),
                                  (m,'normalTexture','normal')]:
                if slot in base:continue
                base[slot]=dict(index=self.texture(folder,family+'-'+tex))
                if tex=='normal':base[slot]['scale']=.76 if family=='chased' else .63
                if tex=='mr':pbr['roughnessFactor']=min(1,pbr.get('roughnessFactor',1)*1.11)
            m['occlusionTexture']=dict(index=self.texture(folder,'bake'),texCoord=1)

    def motor(self,stage):
        shell,lamps,period=MOTORS[stage]
        nodes=self.doc['nodes']
        roots=self.doc['scenes'][self.doc.get('scene',0)]['nodes']
        children=[i for i in roots if nodes[i].get('name') in (shell,lamps)]
        if len(children)!=2:raise ValueError('Missing gear or inlay')
        for i in children:roots.remove(i)
        # Preserve Meshopt dequantisation under a real parent with a metre-space pivot.
        hub=self.append('nodes',dict(name='ShowSpindle',children=children))
        roots.append(hub)
        def values(rows,kind,**opts):
            data=[x for row in rows for x in row]
            return self.append('accessors',dict(bufferView=self.view(pack('<%df'%len(data),*data)),
                componentType=5126,type=kind,count=len(rows),**opts))
        times=[(i*abs(period)/32,) for i in range(33)]
        angles=[math.pi*t[0]/period for t in times]
        src=values(times,'SCALAR',min=[0],max=[abs(period)])
        out=values([(0,math.sin(t),0,math.cos(t)) for t in angles],'VEC4')
        self.append('animations',dict(name=shell,samplers=[dict(input=src,output=out,interpolation='LINEAR')],
            channels=[dict(sampler=0,target=dict(node=hub,path='rotation'))]))

    def save(self,path):
        self.doc['buffers'][0]['byteLength']=len(self.raw)
        body=align(json.dumps(self.doc,separators=(',',':')).encode(),b' ')
        header=pack('<4sIII4s',b'glTF',2,len(body)+len(self.raw)+28,len(body),b'JSON')
        path.write_bytes(header+body+pack('<I4s',len(self.raw),b'BIN\0')+self.raw)


def publish(stage,also_classic=False):
    folder=ROOT/'dist/stage-v2'/stage
    receipt=json.loads((folder/'cycles.json').read_bytes())
    if receipt['samples']<256 or receipt['stage']!=stage or receipt['panorama']['resolution']!=[2048,1024]:
        raise ValueError('Not a production bake')
    if not all(receipt['passes'][p]['denoiser']=='OIDN' for p in ['occlusion','irradiance']):
        raise ValueError('Missing denoising pass')
    run([str(TRANSFORM),'meshopt','house.glb','compressed.glb','--level','high',
         '--quantize-position','16','--quantize-texcoord','15'],cwd=folder,check=True)
    doc,binary=glb(folder/'compressed.glb')
    if 'EXT_meshopt_compression' not in doc['extensionsRequired']:raise ValueError('Meshopt unavailable')
    compress(folder,'bake')
    for family in sorted({FAMILIES[m['name']] for m in doc['materials'] if m['name'] in FAMILIES}):
        generate(folder,family)
        for tex in ('base','normal','mr'):compress(folder,family+'-'+tex)
    model=Model(doc,binary)
    model.surfaces(folder)
    model.motor(stage)
    counts=triangle_count(doc)
    model.save(folder/'stage.glb')
    if stage=='celestial-pavilion' and (sum(counts.values())>65000 or (folder/'stage.glb').stat().st_size>8*1024**2):
        raise ValueError('Pavilion exceeds the mobile geometry or download budget')
    classic={}
    if also_classic:
        if stage!='celestial-pavilion' or not (folder/'classic.hdr').is_file():
            raise ValueError('Build the pavilion and its lightweight environment first')
        # Reuse exactly the same geometry, but only the baked lightmap in the classic player.
        low=attach(folder/'compressed.glb',folder/'bake.ktx2',folder/'classic.glb')
        classic['triangles']=sum(low.values())
    target=STAGES/stage/'premiere'
    target.mkdir(parents=True,exist_ok=True)
    paths=[]
    for filename in ('stage.glb','house.hdr'):
        copyfile(folder/filename,target/filename)
        paths.append(target/filename)
    base=stage+'/premiere/'
    info=dict(model=base+'stage.glb',environment=base+'house.hdr',triangles=sum(counts.values()))
    if also_classic:
        for extension in ('glb','hdr'):
            dest=target.parent/('stage.glb' if extension=='glb' else 'house.hdr')
            copyfile(folder/('classic.'+extension),dest)
            paths.append(dest)
    register(stage,paths,premiere=info,**classic)
    result=dict(cycles=receipt,**info,parts=counts,slots=model.slots,animations=[a['name'] for a in doc['animations']])
    write_json(folder/'publish.json',result)
    print(json.dumps(result))


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('stage',choices=NAMES)
    cli.add_argument('--also-classic',action='store_true',help='Rebuild the matching lightweight pavilion')
    args=cli.parse_args()
    publish(args.stage,args.also_classic)

