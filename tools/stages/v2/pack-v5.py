"""Repack raw I3A1 v3 frames into an optional same-origin v5 programme, outside ar/."""
import argparse
import json
import math
import re
import shutil
import struct
import subprocess
import tempfile
from hashlib import sha256
from pathlib import Path
from publish_assets import ROOT, write_json

BLOCK=8*1024*1024
WEIGHTS=87040


def digest(path):
    h=sha256()
    with path.open('rb') as stream:
        for block in iter(lambda:stream.read(1024*1024),b''):h.update(block)
    return h.hexdigest()


def pack(source,target):
    previous=None
    frames=[]
    with source.open('rb') as src, tempfile.TemporaryFile(dir=target.parent) as data:
        magic,n=struct.unpack('<4sI',src.read(8))
        if magic!=b'GSEQ' or not 4<=n<=16*1024**2:raise ValueError('Expected GSEQ')
        old=json.loads(src.read(n))
        if old['version']!=3 or old['codec']!='i3dv-anchor' or not 0<old['fps']<=120:
            raise ValueError('Expected original uncompressed v3 Anchor sequence')
        if not 0<len(old['frames'])<=10800:raise ValueError('Invalid duration')
        for index,row in enumerate(old['frames']):
            length=row['byteLength']
            if not WEIGHTS+32<=length<=4*BLOCK or row['offset']<8+n:raise ValueError('Bad frame extent')
            src.seek(row['offset'])
            raw=src.read(length)
            if len(raw)!=length:raise ValueError('Truncated frame')
            tag,anchors,points,features,slots,flags,delta=struct.unpack_from('<4s5If',raw)
            cut=32+180*anchors
            total=cut+WEIGHTS+(4*points if flags&1 and delta>0 else 0)
            if (tag!=b'I3A1' or features!=50 or slots!=10 or total!=length or
                not 0<points<=anchors*10 or not math.isfinite(delta)):raise ValueError('Invalid I3A1')
            h=sha256(raw[cut:cut+WEIGHTS]).hexdigest()
            shared=previous==h
            payload=raw[:cut]+raw[cut+WEIGHTS:] if shared else raw
            frames.append(dict(sourceFrame=row.get('sourceFrame',index),anchors=anchors,points=points,
                offset=data.tell(),byteLength=len(payload),sha256=sha256(raw).hexdigest(),
                weights=h,previous=shared))
            data.write(payload)
            previous=h
        header=dict(version=5,codec='i3dv-anchor',fps=old['fps'],blockBytes=BLOCK,frames=frames)
        raw=json.dumps(header,separators=(',',':')).encode()
        if len(raw)>BLOCK:raise ValueError('Index too large')
        data.seek(0)
        with target.open('xb') as dst:
            dst.write(struct.pack('<4sI',b'GSEQ',len(raw)))
            dst.write(raw)
            shutil.copyfileobj(data,dst,1024*1024)
    return header


def publish(source,folder,ident,music=None,choreography=None):
    if not re.fullmatch('[a-z][a-z0-9-]{0,47}',ident):raise ValueError(ident)
    if folder.resolve().is_relative_to((ROOT/'ar').resolve()):
        raise ValueError('Choose a private directory outside the public tree')
    if bool(music)!=bool(choreography):raise ValueError('Music and choreography must be supplied together')
    catalog=folder/'catalog.json'
    public=json.loads(catalog.read_bytes()) if catalog.exists() else dict(schemaVersion=1,items=[])
    if any(i['id']==ident for i in public['items']):raise ValueError('Duplicate cast id')
    destination=folder/ident
    if destination.exists():raise FileExistsError(destination)
    folder.mkdir(exist_ok=True,parents=True)
    with tempfile.TemporaryDirectory(dir=folder) as scratch:
        temp=Path(scratch)
        header=pack(source,temp/'actor.gsseq')
        if music:
            ext=music.suffix.lower()
            if ext not in ('.ogg','.m4a'):raise ValueError('Use Opus/Ogg or AAC/M4A')
            metadata=json.loads(choreography.read_bytes())
            if metadata['musicSHA256']!=digest(music):
                raise ValueError('Recording and score do not match')
            duration=len(header['frames'])/header['fps']
            offset=metadata['musicOffsetSec']
            if not (45<=duration<=90 and math.isfinite(offset) and -duration<offset<=90):
                raise ValueError('Invalid fullSymphony duration or offset')
            ffmpeg=shutil.which('ffmpeg') or next((ROOT/'dist/stage-tools').glob('ffmpeg-*/bin/ffmpeg.exe'))
            pcm=temp/'score.pcm'
            subprocess.run([str(ffmpeg),'-v','error','-nostdin','-i',str(music),'-vn','-t','181',
                            '-ar','48000','-ac','2','-f','s16le',str(pcm)],check=True)
            if pcm.stat().st_size/192000+0.05<duration+offset:
                raise ValueError('Music ends before the last frame')
            shutil.copyfile(music,temp/('music'+ext))
            shutil.copyfile(choreography,temp/'choreography.json')
        files=[dict(name=f.name,bytes=f.stat().st_size,sha256=digest(f)) for f in sorted(temp.iterdir())]
        destination.mkdir()
        for f in temp.iterdir():f.replace(destination/f.name)
    public['items'].append(dict(id=ident,files=files))
    write_json(catalog,public)
    rows=header['frames']
    print(json.dumps(dict(id=ident,frames=len(rows),duration=len(rows)/header['fps'],bytes=files,
        firstBlock=min(BLOCK,rows[0]['byteLength']),maxBlock=max(min(BLOCK,f['byteLength']) for f in rows),
        references=sum(r['previous'] for r in rows),distinct=len({r['weights'] for r in rows}))))


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('source',type=Path)
    cli.add_argument('folder',type=Path)
    cli.add_argument('ident',metavar='id')
    cli.add_argument('--music',type=Path)
    cli.add_argument('--choreography',type=Path)
    publish(**vars(cli.parse_args()))

