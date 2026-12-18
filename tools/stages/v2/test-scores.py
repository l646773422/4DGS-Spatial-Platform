"""Verify both delivered encodings, decoded sample counts and worst-case PCM."""
from audio_tools import FFMPEG,R,pyln,np,sf,signal
from publish_assets import STAGES,ROOT
import argparse,json,os,subprocess
from pathlib import Path
def audio(p,n):
    raw=subprocess.check_output([str(FFMPEG),'-loglevel','error','-i',str(p),'-f','f32le','pipe:1'])
    return np.frombuffer(raw,dtype='<f4').reshape(-1,n)
def test(stage):
    root=STAGES/stage
    manifest=json.loads((root/'show.json').read_bytes())
    spec=manifest['audio']
    folder=STAGES/spec.get('sourceStageId',stage)/'audio'
    ir,sr=sf.read(folder/spec['ir'],dtype='float32')
    assert sr==R and ir.shape[1]==2 and len(ir)<=R*(1.8 if stage=='dunhuang-grotto' else 1.6)
    result={}
    for ext in ['ogg','m4a']:
        bed=audio(folder/(spec['main']+'.'+ext),2)
        assert abs(len(bed)-R*28)<1500
        loudness=pyln.Meter(R).integrated_loudness(bed)
        peak=20*np.log10(abs(signal.resample_poly(bed,4,1,axis=0)).max())
        stereo=np.corrcoef(bed.T)[0,1]
        stings=[audio(folder/(n+'.'+ext),1) for n in spec['stingers']]
        assert 8<=len(stings)<=12 and all(R*.6<=len(s)<=1.5*R and .006<np.std(s)<.22 for s in stings)
        total=bed.nbytes+sum(s.nbytes for s in stings)+ir.nbytes+230400
        metrics=dict(lufs=loudness,truePeakDb=float(peak),correlation=stereo,decodedBytes=total,frames=len(bed),
          sections=[float(np.std(bed[int(a*R):int(b*R)])) for a,b in [(0,6),(6,16),(16,18),(18,26.2),(26.2,28)]])
        print(stage,ext,metrics,flush=True)
        assert -18<loudness<-13 and peak<-.05 and -.2<stereo<.99 and total<24*1048576
        assert min(metrics['sections'])>.004
        result[ext]=metrics
    return result
if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('stages',nargs='*')
    args=parser.parse_args()
    stages=args.stages or [s['id'] for s in json.loads((STAGES/'catalog.json').read_bytes())['items']]
    stats={s:test(s) for s in stages}
    dest=Path(os.environ.get('STUDIO_OUT',ROOT/'test-results/lumina-v2'))/'scores.json'
    dest.parent.mkdir(exist_ok=True,parents=True)
    dest.write_text(json.dumps(stats,indent=2)+'\n','utf8')
