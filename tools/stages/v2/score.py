"""Original, reproducible 48 kHz instruments and short-form score. Times in seconds."""
import argparse
from audio_tools import R,np,sf,signal,pyln,encode
from publish_assets import STAGES,register,write_json
from instruments import Arrangement,impulse,bell,zheng,xiao,wash,drum,finish

def pavilion():
    a=Arrangement()
    ir=impulse(1.43,5950,1.18)
    # D pentatonic over an open fifth. Leave the first two bars spacious.
    a.chord(0,[38,57,64,69],6.38,.119)
    a.place(.055,zheng(62,0,True),.37,-.32)
    a.place(1.16,zheng(57,0,True),.38,.34)
    a.place(2,bell(74),.084,.42)
    a.place(2.13,xiao(69,2.03,.58,-.17),.115,.15)
    for t,n in [(2.5,50),(3.25,57),(3.875,62),(4.25,64),(4.5,66)]:
        a.place(t,zheng(n,.65 if n==66 else 0),.205,-.26)
    a.place(3.91,wash(2.09,440,6550)[::-1],.087,.27)
    a.roll(5.315,[50,57,59,62,64,66,69,71,74,76],.28,.66)
    a.place(5.97,bell(38,True),.25)
    # Five bars per take. Distinct ornamentation in the reprise.
    chords=[[38,50,57,64],[35,54,62,69],[31,50,59,66],[33,52,59,64],[38,50,57,66]]
    melody=[(0,74,0),(.375,76,0),(.5,78,.38),(1.25,76,0),(1.5,69,0),
       (2,71,1.2),(2.75,69,0),(3,66,0),(3.46,64,.5),(3.74,62,0),
       (4,64,0),(4.375,66,0),(4.5,69,1.04),(5.26,71,0),(5.5,74,.65),
       (6,76,0),(6.25,74,0),(6.5,71,.42),(7.25,69,0),(7.5,64,0),
       (8,66,0),(8.5,62,0),(9,57,1.5),(9.51,62,0)]
    for rep,base in enumerate([6.,18.]):
        for bar,chord in enumerate(chords):
            s=base+2*bar
            a.chord(s-.16,chord,2.64,.127+rep*.087)
            for beat in range(4):
                t=s+beat*.5
                g=(1,.26,.57,.35)[beat]*(.46+rep*.24)
                if t>=26.2:g*=.19
                a.place(t,drum(38 if beat!=2 else 41),g)
                a.place(t+.247,wash(.142),.011+rep*.012,.57*(-1)**beat)
                if beat%2:a.place(t,zheng(chord[2]+12,0,True),.105,.53)
                k=(0,2,1,3)[beat]
                a.place(t+.012,zheng(chord[k]+12),.186+rep*.073,-.56)
                if rep and t<26:
                    a.place(t+.249,zheng(chord[(k+1)%4]+12),.158,.41)
                    a.place(t+.372,wash(.095,560,3800),.024,-.55)
            if rep and bar<4:
                a.place(s+1.75,drum(43),.228)
                a.roll(s+1.74,[57,62,64,66,69],.19,.226)
        for i,(beat,n,bend) in enumerate(melody):
            s=base+beat
            level=(.395+.14*rep)*(.77 if beat%1 else 1)*(.42 if s>=26.2 else 1)
            a.place(s,zheng(n,bend),level,.095+.17*np.sin(i))
            if rep and beat<8.2:
                a.place(s+.033,zheng(n-12,bend*.7),level*.64,-.22)
                if i%4==0:a.place(s+.194,zheng(n,0,True),level*.31,.56)
        for t,n,d in [(1.,69,.86),(2,66,1.7),(4,62,.98),(5,64,.81),(6,69,1.85),(8,66,1.63)]:
            a.place(base+t,xiao(n,d),.125+rep*.068,.295)
        a.place(base,wash(1.15),.055+rep*.022,-.42)
    # One bar of suspended breath and a pair of low heart sounds.
    a.place(15.944,xiao(71,1.85,1.9,-.43),.247,-.03)
    for t in (16,17):
        a.place(t,drum(34),.29);a.place(t+.19,drum(32),.16)
    a.place(16.84,wash(1.16,670,11400)[::-1],.113)
    a.roll(17.6,[50,54,57,59,62,64,66,69,71,74],.383,.392)
    a.place(18,bell(50,True),.216)
    for t,n in [(18,86),(20.5,83),(22,81),(24,76),(26,74)]:a.place(t,bell(n),.048,-.36)
    a.roll(25.64,[78,76,74,71,69,66],.27,.341)
    a.place(26,zheng(50),.41)
    a.place(26.24,zheng(62,0,True),.31,.29)
    bank=[bell(86),zheng(74,1.04),zheng(69),xiao(78,1.16),None,None,zheng(81,0,True),bell(62,True)]
    for i,notes in [(4,[62,64,66,69,71,74]),(5,[57,62,66,69,71,74,78,81])]:
        phrase=Arrangement(1.46);phrase.roll(0,notes,.65,.278)
        bank[i]=phrase.mix.mean(axis=1)
    return a.render(ir),ir,bank,dict(title='水月引',key='D major pentatonic',instrument='古筝 · 箫',
        acts=['月下独白','屏息剪影','万象流金'],tint=[1.04,.998,.949],gold=[1,.61,.19])


def publish(stage):
    if stage=='celestial-pavilion':
        y,ir,bank,programme=pavilion()
    else:
        from orchestra import arrange
        y,ir,bank,programme=arrange(stage)
    root=STAGES/stage
    folder=root/'audio'
    encode(folder/'main',y)
    names=[]
    for i,clip in enumerate(bank):
        clip=clip[:int(R*1.46)]
        clip=finish(np.arange(len(clip))/R,clip,.152)
        clip*=min(.65/np.max(abs(clip)),.102/np.sqrt(np.mean(clip**2)))
        names.append(encode(folder/f'phrase-{i+1:02}',clip))
    sf.write(folder/'space.wav',ir,R,subtype='PCM_16')
    line=dict(duration=28,bpm=120,clipPeriod=10,awakenAtSec=6,firstDownbeatSec=6,freezeAtSec=16,
        releaseAtSec=18,dissolveAtSec=26.2,petalAtSec=12,openingDuration=10.5)
    show=dict(schemaVersion=2,stage=stage,programme=programme,shortForm=line,
        audio=dict(main='main',duration=28,stingers=names,ir='space.wav',rate=R,gain=.91),
        fullSymphony=dict(minDuration=45,maxDuration=90,requires='choreography.json',acts=5))
    write_json(root/'show.json',show)
    credit=root/'LICENSE.txt'
    if b'v2/score.py' not in credit.read_bytes():
        with credit.open('ab') as f:
            f.write(b'Original synthesized music, interaction phrases and simulated impulse response by tools/stages/v2/score.py. No external sound samples.\n')
    register(stage,[root/'show.json',credit,*sorted(folder.glob('*'))],show=stage+'/show.json')
    print(stage,'LUFS',pyln.Meter(R).integrated_loudness(y),'dBTP',20*np.log10(abs(signal.resample_poly(y,4,1,axis=0)).max()),'stereo correlation',np.corrcoef(y.T)[0,1])

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('stage',nargs='?',default='celestial-pavilion')
    publish(parser.parse_args().stage)
