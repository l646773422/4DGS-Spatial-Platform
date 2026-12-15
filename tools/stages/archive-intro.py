"""Export browser-captured opening evidence. Requires film.cjs --clip=intro."""
from archive import ROOT, WORK, FF, PROBE, movie, encode
from pathlib import Path
import sys
import json
import subprocess
import re

src=WORK/'film/intro'
out=ROOT/'docs/stage-upgrade/evidence/intro'
out.mkdir(exist_ok=True,parents=True)
presets=json.loads((ROOT/'ar/xr/objects/stage/intro.json').read_bytes())['presets']
for name in sys.argv[1:] or presets:
    line=presets[name]
    path=out/(name+'.mp4')
    capture=json.loads((src/(name+'.json')).read_bytes())
    raw=src/(name+'.webm')
    leader=capture.get('leader',0)/1000
    times=[float(t) for t in subprocess.check_output([PROBE,'-v','error','-select_streams','v:0',
        '-show_entries','frame=pts_time','-of','csv=p=0',raw]).splitlines() if t]
    stamps=[t for t in times if t>=leader]
    result=movie(raw,path,leader)
    result['sourceTimes']=stamps
    result['maxGap']=max(b-a for a,b in zip(stamps,stamps[1:]))
    print('source count, worst gap',len(stamps),result['maxGap'])
    seconds=float(result['streams'][0]['duration'])
    assert seconds>=line['duration']
    audio=subprocess.run([FF,'-nostdin','-hide_banner','-i',path,'-vn','-af','volumedetect','-f','null','-'],
                         capture_output=True,check=True).stderr.decode(errors='replace')
    peak=float(re.search('max_volume: ([-.0-9]+)',audio).group(1))
    assert -55<peak<=0
    result['peakDb']=peak
    result['capture']=capture
    (out/(name+'.json')).write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
    # Use actual elapsed time for the contact sheet. Select through the act.
    interval=(line['duration']+1.1)/8
    encode(path,'-vf',f'fps={1/interval:.6f},scale=380:-1,tile=4x2','-q:v','2','-frames:v','1',out/(name+'.jpg'))
