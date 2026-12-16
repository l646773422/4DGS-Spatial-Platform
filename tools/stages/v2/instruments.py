"""Shared voices and mixing utilities for original stage scores."""
from functools import lru_cache
import numpy as np
from scipy import signal

from audio_tools import R,timeline,stereo,master
TAU=2*np.pi
rng=np.random.default_rng(20261216)

def hz(n):
    return 440*2**((n-69)/12)

def ramp(x):
    q=np.clip(x,0.,1.)
    return q*q*(3-2*q)

def air(t,lo,hi):
    y=signal.sosfilt(signal.butter(2,[lo,hi],btype='band',fs=R,output='sos'),rng.standard_normal(len(t)))
    return y/(np.std(y)+1.e-7)

def finish(t,y,fade=.065):
    return y*ramp((t[-1]-t)/fade)*ramp(t/.0009)

@lru_cache(maxsize=90)
def zheng(n,bend=0,harmonic=False):
    # Modal approximation of a movable-bridge zither. Left hand presses
    # the speaking length after attack. The two polarizations beat slowly.
    t=timeline(2.75)
    f=hz(n)
    pitch=bend*(ramp((t-.155)/.14)-ramp((t-.49)/.32))
    cents=(6*np.sin(TAU*5.31*t)*ramp((t-.28)/.34)+14*np.exp(-55*t))
    phase=TAU*f*np.cumsum(2**((pitch+cents/100)/12))/R
    y=np.zeros_like(t)
    for k in range(1,min(26,int(16600/f))):
        strength=np.sin(np.pi*.137*k)/(k**1.33)
        resonant=1+.43*np.exp(-((k*f-790)/170)**2)+.31*np.exp(-((k*f-2720)/380)**2)
        if harmonic:strength*=1 if k%2==0 else .12
        phi=phase*(k*np.sqrt(1+4.9e-5*k*k))
        wave=np.sin(phi)+.29*np.sin(phi+TAU*.69*t*np.sqrt(k))
        y+=wave*strength*resonant*np.exp(-t*(1.74+.16*k+.026*k*k+.00043*f))
    y+=.12*air(t,900,6500)*np.exp(-t*104)
    for res,a in [(208,.12),(345,.06),(538,.042),(748,.061)]:
        y+=a*np.sin(TAU*res*t)*np.exp(-20*t)
    return finish(t,y,.23)

def xiao(n,dur,fall=.38,up=.23):
    t=timeline(dur)
    phase=TAU*hz(n)*np.cumsum(2**((-.54*np.exp(-t/.029)+.102*np.sin(TAU*(4.62*t+.32*t*t))*ramp((t-.13)/.28)
        -fall*ramp((t-dur+.2)/.2)+up*np.exp(-((t-dur*.59)/.15)**2))/12))/R
    airspeed=ramp(t/.105)*ramp((dur-t)/.18)*(.92+.06*np.sin(phase*.013))
    tone=np.sin(phase)+.26*np.sin(phase*2+.21)+.124*np.sin(phase*3)+.036*np.sin(phase*4)
    return finish(t,tone*airspeed+.052*air(t,1750,4850)*ramp(t/.021)*ramp((dur-t)/.11))

def bell(n,low=False):
    t=timeline(4.2)
    series=(1,1.472,2.097,2.364,2.96,3.97,5.345,6.79) if low else (1,2.011,2.98,4.203,5.219,6.17,8.54)
    y=sum((np.cos(TAU*hz(n)*r*t)+.38*np.cos(TAU*(hz(n)*r+.83)*t))*np.exp(-t*(.83+.27*k))/
          (1+k*.79) for k,r in enumerate(series))
    return finish(t,y*ramp(t/(.044 if low else .003)),.27)

def drum(n=38):
    t=timeline(.77)
    y=np.sin(TAU*(hz(n)*t+3.17*(1-np.exp(-t*47))))*np.exp(-8*t)
    y+=.4*np.sin(TAU*hz(n)*1.496*t)*np.exp(-15*t)
    y+=.118*air(t,320,2950)*np.exp(-74*t)
    return finish(t,np.tanh(y*1.42))

def wash(dur,lo=880,hi=9900):
    t=timeline(dur)
    return finish(t,air(t,lo,hi)*np.exp(-t*4.5/dur)*ramp(t/.014))

def pad(n,dur):
    t=timeline(dur)
    phase=TAU*hz(n)*t+.085*np.sin(4.4*t)
    y=sum(np.sin(phase*k+.75*k+np.sin(t*2.36+k))*(.59+.4*np.sin(t*1.29+k))/
          k**1.69 for k in range(1,7))
    return finish(t,y*ramp(t/.37)*ramp((dur-t)/.59))

def impulse(length,bright,delay):
    t=timeline(length)
    diffuse=np.stack([air(t,160,bright),air(t,160,bright)],axis=1)
    tail=diffuse*np.exp(-7.88*t[:,None]/length)*ramp((t[:,None]-.015)/.062)
    tail*=.52/np.sqrt((tail**2).sum(axis=0))
    for i,dt in enumerate((.021,.031,.047,.058,.083,.097,.119)):
        tail[int(R*delay*dt),i%2]+=.23*(1-i/10.)
    return tail*ramp((length-t[:,None])/.055)

class Arrangement:
    def __init__(self,duration=28):
        self.mix=np.zeros((int(R*duration),2))
    def place(self,when,y,level=1,pan=0):
        i=round(when*R)
        if not 0<=i<len(self.mix):return
        x=y[:len(self.mix)-i]
        self.mix[i:i+len(x)]+=level*(stereo(x,pan) if x.ndim==1 else x)
    def roll(self,t,notes,level=.38,width=.26):
        for i,n in enumerate(notes):
            u=i/len(notes)
            self.place(t+width*u,zheng(n),level*(.65+.34*u),u-.5)
    def chord(self,t,notes,dur,level=.14):
        for i,n in enumerate(notes):
            self.place(t,pad(n,dur),level,[-.54,.28,.58,-.25,0][i%5])
    def render(self,ir):
        y=self.mix.copy()
        for i in range(2):
            y[:,i]+=.39*signal.fftconvolve(self.mix[:,i]*.75+self.mix[:,1-i]*.25,ir[:,i])[:len(y)]
        y*=ramp(np.arange(len(y),0,-1)[:,None]/(R*.58))
        return master(y,-15.2)

