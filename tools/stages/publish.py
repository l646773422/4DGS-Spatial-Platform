"""Build a self-contained, locally verified stage release from Blender output."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import shutil
import struct
from subprocess import run

ROOT = Path(__file__).resolve().parents[2]
TOOLS = ROOT/'dist/stage-tools'
BASE = ROOT/'ar/content/stages'
TRANSFORM = TOOLS/'node_modules/.bin/gltf-transform.cmd'
BASIS = TOOLS/'node_modules/@gpu-tex-enc/basis/bin/win32-x64/basisu.exe'
NAMES = {'prism-nova':'星穹棱镜竞技场','celestial-pavilion':'天宫镜水·流金浮台','abyssal-aurora':'深渊极光圣殿','cyber-observatory':'赛博星轨天文台'}
PACKED = ('Nickel','Carbon','Obsidian','Serpentine','Ormolu','Slate','Basalt','Magnetite','Cobalt','Titanium','Enamel','Copper','Lacquer')


def align(data, fill=b'\0'):
    return data + fill * (-len(data)%4)


def glb(path):
    data=path.read_bytes()
    magic,version,size,n,typ=struct.unpack_from('<4s4I',data)
    assert magic==b'glTF' and version==2 and size==len(data) and typ==0x4e4f534a
    doc=json.loads(data[20:n+20])
    length,typ=struct.unpack_from('<I4s',data,n+20)
    assert typ==b'BIN\0' and len(data)==n+28+length
    return doc,data[n+28:]


def attach(path,texture,out):
    doc,binary=glb(path)
    assert 'EXT_meshopt_compression' in doc['extensionsRequired']
    assert not doc.get('textures') and not doc.get('images')
    index=len(doc['bufferViews'])
    data=texture.read_bytes()
    assert data.startswith(b'\xabKTX 20\xbb\r\n\x1a\n')
    binary=align(binary)
    doc['bufferViews'].append({'buffer':0,'byteOffset':len(binary),'byteLength':len(data)})
    doc['images']=[{'name':'AO and irradiance','mimeType':'image/ktx2','bufferView':index}]
    doc['samplers']=[{'minFilter':9987,'magFilter':9729,'wrapS':33071,'wrapT':33071}]
    doc['textures']=[{'sampler':0,'extensions':{'KHR_texture_basisu':{'source':0}}}]
    for key in ('extensionsRequired','extensionsUsed'):
        doc[key].append('KHR_texture_basisu')
    binary+=align(data)
    doc['buffers'][0]['byteLength']=len(binary)
    for mat in doc['materials']:
        mat.pop('doubleSided',None)
        if mat['name'] in PACKED:
            mat['occlusionTexture']={'index':0,'texCoord':1}
    counts={}
    for mesh in doc['meshes']:
        for part in mesh['primitives']:
            if 'occlusionTexture' in doc['materials'][part['material']]:
                assert 'TEXCOORD_1' in part['attributes'],mesh['name']
            assert 'COLOR_0' in part['attributes']
            counts[mesh['name']]=doc['accessors'][part['indices']]['count']//3
    body=align(json.dumps(doc,separators=(',',':')).encode(),b' ')
    head=struct.pack('<4sIII4s',b'glTF',2,len(body)+len(binary)+28,len(body),b'JSON')
    out.write_bytes(head+body+struct.pack('<I4s',len(binary),b'BIN\0')+binary)
    return counts


def publish(name):
    work=ROOT/'dist/stage-build'/name
    out=BASE/name
    out.mkdir(exist_ok=True)
    run([str(TRANSFORM),'meshopt','house.glb','compressed.glb','--level','high',
         '--quantize-position','16','--quantize-texcoord','15'],cwd=work,check=True)
    run([str(BASIS),'-file','bake.png','-ktx2','-uastc','-uastc_level','2','-linear',
         '-mipmap','-ktx2_zstandard_level','15','-output_file','bake.ktx2'],cwd=work,check=True)
    counts=attach(work/'compressed.glb',work/'bake.ktx2',work/'stage.glb')
    for filename in ['stage.glb','house.hdr']:
        shutil.copyfile(work/filename,out/filename)
    notice=out/'LICENSE.txt'
    notice.write_text('Original production assets for the i3DV 4D-Editing-Results project.\n'
        'Scene: '+name+'\n'
        'Created procedurally in Blender from tools/stages/build_'+name.replace('-','_')+'.py.\n'
        'Geometry, Cycles lighting, ambient occlusion and HDR panorama were generated for this project.\n'
        'These project assets may be used, modified and distributed with the project.\n'
        'No external models, image packs or third-party performance recordings are included.\n',
        encoding='utf8')
    catalog=BASE/'catalog.json'
    manifest=json.loads(catalog.read_bytes())
    files=[f for f in manifest['files'] if not f['path'].startswith(name+'/')]
    for path in [out/'stage.glb',out/'house.hdr',notice]:
        files.append(dict(path=path.relative_to(BASE).as_posix(),bytes=path.stat().st_size,
                          sha256=sha256(path.read_bytes()).hexdigest(),license=name+'/LICENSE.txt'))
    manifest['files']=files
    content=[i for i in manifest['items'] if i['id']!=name]
    content.append(dict(id=name,name=NAMES[name],model=name+'/stage.glb',environment=name+'/house.hdr',
                        resources=[name+'/stage.glb',name+'/house.hdr'],triangles=sum(counts.values())))
    manifest['items']=sorted(content,key=lambda entry:list(NAMES).index(entry['id']))
    catalog.write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
    print(json.dumps(dict(scene=name,geometry=counts,triangles=sum(counts.values()),bytes=(out/'stage.glb').stat().st_size)))


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('name',choices=NAMES.keys())
    publish(p.parse_args().name)

