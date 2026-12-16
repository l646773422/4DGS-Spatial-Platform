"""Diagnostic only. A sparse repeated Anchor pose and an extended score are not long choreography."""
from pathlib import Path
from hashlib import sha256
from subprocess import run
from tempfile import mkdtemp
import json,struct,sys
from publish_assets import ROOT,write_json

folder=Path(mkdtemp(dir=Path(sys.argv[1])))
with (ROOT/'dist/I3DV_Anchor_690_v3.gsseq').open('rb') as src:
    magic,n=struct.unpack('<4sI',src.read(8))
    key=json.loads(src.read(n))['frames'][0]
    src.seek(key['offset'])
    raw=src.read(key['byteLength'])
count=key['anchors']
indices=list(range(0,count,37))
def select(offset,stride):
    return b''.join(raw[offset+i*stride:offset+(i+1)*stride] for i in indices)
crop=select(32+140*count,40)
points=sum(v>0 for v in crop[::4])
payload=struct.pack('<4s5IfI',b'I3A1',len(indices),points,50,10,0,0,0)
payload+=select(32,12)+select(32+12*count,128)+crop+raw[32+180*count:32+180*count+87040]
row=dict(anchors=len(indices),points=points,byteLength=len(payload),offset=16384)
header=json.dumps(dict(version=3,codec='i3dv-anchor',fps=2,frames=[dict(sourceFrame=i,**row) for i in range(90)])).encode()
assert len(header)<=16376
source=folder/'test.gsseq'
source.write_bytes(struct.pack('<4sI',magic,16376)+header.ljust(16376)+payload)
music=folder/'diagnostic.m4a'
ffmpeg=next((ROOT/'dist/stage-tools').glob('ffmpeg-*/bin/ffmpeg.exe'))
run([str(ffmpeg),'-v','error','-stream_loop','1','-i',str(ROOT/'ar/content/stages/celestial-pavilion/audio/main.m4a'),
     '-t','51','-c:a','aac','-b:a','192k',str(music)],check=True)
metadata=folder/'choreography.json'
write_json(metadata,dict(schemaVersion=1,syntheticTestOnly=True,reviewed=True,bpm=120,musicOffsetSec=6,
  musicSHA256=sha256(music.read_bytes()).hexdigest(),breathsSec=[11,28],climaxSec=30,
  footContacts=[dict(time=t,left=dict(position=[-.12,0,0],confidence=.9),
                     right=dict(position=[.12,0,0],confidence=.9)) for t in (0,.05,.1)]))
run([sys.executable,str(Path(__file__).with_name('pack-v5.py')),str(source),str(folder/'mount'),'diagnostic',
     '--music',str(music),'--choreography',str(metadata)],check=True)
print(folder/'mount')

