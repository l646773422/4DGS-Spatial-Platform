"""Collect a set's measured browser renders in the review folder. Keep raw recordings."""
import argparse
from pathlib import Path
import json
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / 'test-results/stage-upgrade'
FF = next((ROOT / 'dist/stage-tools').glob('ffmpeg-*/bin/ffmpeg.exe'), 'ffmpeg')
PROBE = Path(FF).with_name('ffprobe.exe') if isinstance(FF, Path) else 'ffprobe'

def encode(src, *args):
    subprocess.run([FF, '-nostdin', '-v', 'error', '-y', '-i', src, *args], check=True)

def movie(src, dst, leader=0):
    encode(src, '-ss',str(leader),'-vf', 'fps=30', '-c:v', 'libx264', '-preset', 'veryfast', '-threads', '4',
           '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', dst)
    data = json.loads(subprocess.check_output([PROBE, '-v', 'error', '-show_entries',
        'stream=codec_type,codec_name,width,height,nb_frames,duration', '-of', 'json', dst]))
    streams = {s['codec_type']: s for s in data['streams']}
    assert float(streams['video']['duration']) > .3 and int(streams['audio']['nb_frames']) > 0
    print(dst.name, dst.stat().st_size, streams)
    return data

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('stage',nargs='?')
    parser.add_argument('--show',action='store_true',help='archive the continuous four-stage review')
    parser.add_argument('--stills-only', action='store_true')
    a = parser.parse_args()
    if a.show:
        src=WORK/'m5-film'
        out=ROOT/'docs/stage-upgrade/evidence/m5'
        out.mkdir(exist_ok=True,parents=True)
        data=json.loads((src/'show.json').read_bytes())
        assert len({v.get('stage') for v in data['actions'] if v.get('stage')})==4
        movie(src/'show.webm',out/'show.mp4',data['leader']/1000)
        shutil.copy2(src/'show.json',out)
        encode(out/'show.mp4','-vf','fps=1/2,scale=320:180,tile=5x5','-frames:v','1','-q:v','2',out/'show.jpg')
        return
    if not a.stage or a.stage not in ('prism-nova','celestial-pavilion','abyssal-aurora','cyber-observatory'):
        parser.error('Supply a stage id or --show')
    src = WORK / 'film' / a.stage
    out = ROOT / 'docs/stage-upgrade/evidence' / a.stage
    out.mkdir(exist_ok=True, parents=True)
    for shot in ['cam-1','cam-2','cam-3','cam-4','cam-5','balcony','overhead','reverse','edge']:
        encode(src / (shot+'.png'), '-q:v','2',out / (shot+'.jpg'))
    for frame in (ROOT / 'dist/stage-build'/a.stage).glob('inspection-*.png'):
        encode(frame,'-q:v','3',out / (frame.stem+'.jpg'))
    for p in (WORK / 'reconstruction' / a.stage).glob('wave-*.png'):
        encode(p,'-q:v','3',out / (p.stem+'.jpg'))
    for p in [src/'shots.json',WORK/'reconstruction'/a.stage/'wave.json']:
        shutil.copy2(p,out)
    if not a.stills_only:
        records={}
        for clip in ['tour','switch']:
            leader=json.loads((src/(clip+'.json')).read_bytes()).get('leader',0)/1000
            records[clip] = movie(src/(clip+'.webm'), out/(clip+'.mp4'),leader)
            shutil.copy2(src/(clip+'.json'),out)
        (out/'streams.json').write_text(json.dumps(records,indent=2)+'\n', encoding='utf-8')

if __name__=='__main__':
    main()
