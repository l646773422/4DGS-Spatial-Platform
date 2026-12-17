"""Deterministic 48 kHz stereo authoring utilities. No samples are downloaded."""
from pathlib import Path
import json
import os
import subprocess
import numpy as np
import soundfile as sf
from scipy import signal
import pyloudnorm as pyln

ROOT=Path(__file__).resolve().parents[3]
R=48000
FFMPEG=next(Path(os.environ.get('STAGE_TOOLS',ROOT/'dist/stage-tools')).glob('ffmpeg-*/bin/ffmpeg.exe'))
DEST=ROOT/'ar/xr/premiere/audio'
FORMATS={'ogg':['-c:a','libopus','-b:a','192k','-vbr','on','-application','audio'],
         'm4a':['-c:a','aac','-profile:a','aac_low','-b:a','224k','-movflags','+faststart']}

def timeline(seconds):
    return np.arange(round(R*seconds),dtype=float)/R

def stereo(samples,pan=0.):
    phase=(pan+1)*np.pi*.25
    return np.column_stack((np.cos(phase)*samples,np.sin(phase)*samples))

def master(samples,target=-16.0):
    meter=pyln.Meter(R)
    dc=signal.sosfilt(signal.butter(2,25,fs=R,btype='high',output='sos'),samples,axis=0)
    gain=10**((target-meter.integrated_loudness(dc))/20)
    # A gentle, linked soft ceiling applied before encoding.
    x=dc*gain
    peak=np.max(np.abs(x),axis=1,keepdims=True)
    knee=.69
    x*=np.where(peak<=knee,1.,(knee+.18*np.tanh((peak-knee)/.18))/np.maximum(peak,1e-7))
    return x

def encode(base,data,formats=FORMATS):
    base.parent.mkdir(parents=True,exist_ok=True)
    x=np.ascontiguousarray(data,dtype='<f4')
    if x.ndim==1:x=x[:,None]
    assert x.shape[1] in (1,2) and np.isfinite(x).all() and np.max(np.abs(x))<=1
    for ext in formats:
        p=base.with_suffix('.'+ext)
        subprocess.run([str(FFMPEG),'-v','error','-y','-f','f32le','-ar',str(R),'-ac',str(x.shape[1]),
            '-i','pipe:0','-map_metadata','-1','-fflags','+bitexact','-flags:a','+bitexact',
            *FORMATS[ext],str(p)],input=x.tobytes(),check=True)
    return base.name

def calibration():
    encode(DEST/'probe',np.zeros((480,2)))
    # Test data stays out of ar/. The two channels have different pitches.
    test=ROOT/'test-results/lumina-v2/n1/audio'
    t=timeline(28.)
    score=np.column_stack([.042*np.sin(2*np.pi*t*f) for f in (220,330)])
    u=timeline(.35)
    impulse=np.sin(2*np.pi*(112*u+5*(1-np.exp(-22*u))))*np.exp(-15*u)*np.minimum(1,u*1300)
    for i in range(56):
        k=i*(R//2)
        score[k:k+len(u)]+=stereo(impulse*.48,(-1)**i*.28)
    score[-4800:]*=np.linspace(1,0,4800)[:,None]
    encode(test/'main',score)
    for i in range(8):
        t=timeline(.72+.07*i)
        y=.44*np.sin(2*np.pi*t*330*2**(i/12))*np.exp(-5*t)*np.minimum(t/.003,1)
        encode(test/f'note{i}',y)
    t=timeline(1.22)
    ir=np.random.default_rng(1914).normal(size=(len(t),2))*np.exp(-6*t[:,None])*.002
    ir[:480]=0
    sf.write(test/'room.wav',ir,R,subtype='PCM_16')
    (test/'fixture.json').write_bytes(json.dumps(dict(main='main',stingers=[f'note{i}' for i in range(8)],
        ir='room.wav',duration=28,bpm=120,gain=.85)).encode())
    print(test)

if __name__=='__main__':
    calibration()
