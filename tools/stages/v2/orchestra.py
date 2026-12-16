"""Original score parts for the three companion venues. Synthesized without samples."""
from functools import lru_cache
import numpy as np
from instruments import R,TAU,hz,timeline,ramp,finish,air,wash,bell,drum,impulse,Arrangement


def arrange(stage):
    return {'prism-nova':nova,'abyssal-aurora':aurora,'cyber-observatory':meridian}[stage]()


@lru_cache(maxsize=140)
def glass(n):
    t=timeline(1.72)
    phase=TAU*hz(n)*t
    light=.34*np.sin(phase*2.007+.3*np.sin(4.1*t))*np.exp(-5*t)
    body=np.cos(phase+light*2)+.34*np.sin(phase*1.0027)
    strike=np.sin(phase*3.997)*np.exp(-11*t)+.33*air(t,6200,11500)*np.exp(-102*t)
    return finish(t,(body+.43*strike)*np.exp(-3.22*t),.18)


@lru_cache(maxsize=100)
def wire(n):
    t=timeline(1.55)
    phase=TAU*hz(n)*t+1.04
    y=sum(np.sin(phase*k+.25*np.sin(t*15.6+np.sqrt(k)))*np.exp(-t*(2.21+.57*k))/k for k in range(1,11))
    return finish(t,y+.171*air(t,1600,5800)*np.exp(-t*85),.246)


def comet(n,duration,fall=0):
    t=timeline(duration)
    phase=TAU*hz(n)*np.cumsum(2**((.093*np.sin(TAU*4.9*t)-fall*ramp((t-duration*.61)/(duration*.38)))/12))/R
    y=np.zeros_like(t)
    for detune in [-.0041,.0029,0]:
        p=phase*(1+detune)
        y+=.35*sum(np.sin(p*h+.25*h)*np.exp(-t*.45*h)/h for h in range(1,9))
    y*=.82+.18*np.sin(t*8.3)
    return finish(t,y*ramp(t/.028),min(.17,duration*.26))


def sonar(n,duration=1.46,bend=0):
    t=timeline(duration)
    shift=.061*np.sin(22.*t)+bend*ramp(t/(duration*.78))+.45*np.exp(-t*12.)
    phase=TAU*hz(n)*np.cumsum(2**(shift/12))/R
    g=1+.35*np.sin(t*6.5)
    return finish(t,(np.sin(phase+g*.81*np.sin(phase*2.001))+.41*np.sin(phase*.5)+.07*air(t,650,2300))*
      ramp(t/(duration*.18))*ramp((duration-t)/(duration*.37)),.1)


def sub(n,length):
    t=timeline(length)
    p=TAU*hz(n)*t
    return finish(t,np.tanh(.77*np.sin(p)+.36*np.sin(2*p)+.19*np.sin(3*p+.26))*
                  (.25+.75*ramp((t%.5)/.153))*ramp(t/.03),.061)


def clap():
    t=timeline(.29)
    v=sum(np.where(t>u,np.exp(-74*(t-u)),0) for u in (0,.008,.017,.031))
    return finish(t,.38*air(t,1030,7780)*(v+.2*np.exp(-t*13)))


def flourish(voice,pitches,width):
    t=Arrangement(1.47)
    for i,n in enumerate(pitches):
        t.place(i*width/len(pitches),voice(n),.62+.074*i,.45*np.sin(3*i))
    return t.mix.mean(axis=1)


def bank(voice,notes,final):
    return [voice(notes[4]+12),voice(notes[3]),voice(notes[2]),voice(notes[1]),
            flourish(voice,notes,.37),flourish(voice,notes+final,.47),voice(notes[0]+12),voice(notes[0]-12)]


def nova():
    a=Arrangement()
    ir=impulse(1.07,8800,.71)
    a.chord(0,[37,49,56,63,68],5.96,.19)
    for i,n in enumerate([80,75,73,68,70,73,75,85]):
        a.place(.45+i*.59,glass(n),.16,.73*np.sin(i*2.8))
    a.place(2.87,wash(3.13,910,9700)[::-1],.156)
    for j in range(12):
        a.place(4.5+j*.125,wire([49,56,61,63,68,75][j%6]),.108+j*.009,.56*(-1)**j)
    # C# minor. Rising double pickups enter on the last sixteenth before the downbeat.
    chords=[[37,56,61,63,64],[33,52,56,59,61],[40,52,56,59,66],[35,51,54,59,61],[37,52,56,63,68]]
    hooks=[(0,73,.42),(.625,76,.2),(.875,80,.62),(1.625,78,.31),
      (2,76,.65),(2.75,73,.26),(3.125,71,.42),(3.63,68,.3),
      (4,71,.36),(4.5,76,.23),(4.875,78,.41),(5.5,80,.52),
      (6.25,78,.31),(6.625,75,.23),(6.875,71,.62),(7.625,75,.375),
      (8,73,1.215),(9.25,68,.49)]
    for rep,start in enumerate([6,18]):
        for j,ch in enumerate(chords):
            s=start+j*2
            a.chord(s-.088,ch,2.21,.143+rep*.11)
            for b in range(4):
                t=s+.5*b
                if t>=26.3:continue
                a.place(t,drum(34),.82 if rep or not b%2 else .38)
                a.place(t+.05,sub(ch[0]+(12 if b==3 else 0),.47),.42+rep*.12)
                a.place(t+.25,wash(.181,6800,15100),.067,.43*(-1)**b)
                a.place(t+.229,wire(ch[2+b%3]),.135,-.43)
                if b%2:a.place(t+.009,clap(),.221,.16)
                if rep:
                    a.place(t+.375,glass(ch[1+(b+j)%4]+12),.143,.55)
                    a.place(t+.127,wash(.139),.033,-.22)
        for t,n,d in hooks:
            s=start+t
            if s>26.7:continue
            a.place(s,comet(n,d),.351 if rep else .236,.074)
            a.place(s,glass(n),.23,-.09)
            a.place(s+.372,glass(n),.062,.58)
            if rep:a.place(s,comet(n-12,d+.16),.187,-.37)
        a.place(start,wash(1.34),.112,-.47)
    a.place(16,glass(85),.29);a.place(16.46,glass(80),.226,.51)
    a.place(16.17,comet(56,1.7,1.5),.26)
    for j in range(6):a.place(17.21+j*.125,drum(43+j),.183+j*.039)
    a.place(16.7,wash(1.3)[::-1],.133);a.place(18,bell(49,True),.21)
    a.place(26.03,glass(85),.26,.22)
    return a.render(ir),ir,bank(glass,[61,64,68,71,73,76],[80,85]),dict(title='折光脉冲',key='C# minor',
        instrument='棱晶合成器 · 低音鼓',acts=['折射','悬停','超新星'],tint=[.956,1.,1.08],gold=[.39,.79,1.28],motif='prism')


def aurora():
    a=Arrangement()
    ir=impulse(1.57,4380,1.46)
    a.chord(0,[29,41,60,67,76],5.97,.162)
    a.place(.14,sonar(48,4.27,4),.19,-.42)
    for i,n in enumerate([84,79,76,72,67,64]):
        a.place(.64+.79*i,bell(n),.066,.667*np.cos(i*1.9))
    a.place(2.72,wash(3.28,220,4560)[::-1],.095,.36)
    a.place(5.78,drum(36),.239)
    chords=[[29,48,57,64,67],[33,52,60,67,71],[28,47,55,62,67],[26,45,53,60,67],[29,48,57,64,71]]
    motif=[(0,69,1.23,2),(.99,72,1.25,4),(2,76,1.93,-2),(3.84,71,1.27,1),
           (5,67,1.14,2),(6,65,1.91,-3),(7.89,64,1.97,1)]
    for rep,start in enumerate([6,18]):
        for bar,ch in enumerate(chords):
            s=start+bar*2
            a.chord(s-.34,ch,2.9,.23+rep*.088)
            a.place(s,sub(ch[0],1.89),.36)
            a.place(s,drum(31),.542+rep*.22)
            a.place(s+.75,drum(43),.187)
            a.place(s+1.5,drum(38),.257)
            a.place(s+.43,wash(1.51,430,4590),.062,-.52)
            for j in range(8):
                if j%2==0 and not rep:continue
                n=ch[[2,3,1,4,3,2,4,1][j]]
                a.place(s+j*.25,glass(n+12),.128+.041*rep,.71*np.sin(j*2.24))
            if rep:
                a.place(s+1,bell(ch[2]),.075,.51)
                a.place(s+1.265,wash(.735,280,8800)[::-1],.047,.21)
        for i,(t,n,d,b) in enumerate(motif):
            a.place(start+t,sonar(n,d,b),.32+rep*.13,.19*np.sin(i))
            a.place(start+t+.097,sonar(n-12,d*1.07,b),.124+.071*rep,-.36)
            if rep:a.place(start+t,bell(n+12),.084,.53)
    a.place(16,bell(53,True),.221,-.33)
    a.place(16.17,sonar(48,1.8,-4),.235,.45)
    a.place(16.77,wash(1.23,210,5640)[::-1],.14)
    a.place(17.66,drum(39),.34);a.place(18,drum(30),.41)
    a.place(26,sonar(60,1.97,5),.18);a.place(26.4,bell(84),.12,.47)
    return a.render(ir),ir,bank(sonar,[53,57,60,64,67,71],[72,76]),dict(title='洄游的光',key='F Lydian',
        instrument='鲸鸣滑音 · 玻璃泛音',acts=['下潜','无重','潮汐回旋'],tint=[.86,1.075,1.055],gold=[.19,1.03,.83],motif='tide')


def meridian():
    a=Arrangement()
    ir=impulse(.853,10800,.62)
    a.chord(0,[38,50,57,65,69],5.81,.147)
    for k in range(12):
        a.place(k*.5,wire(86 if k%2==0 else 81),.092,.54*(-1)**k)
        a.place(k*.5,wash(.054,976,7800),.135,.51*(-1)**k)
    a.place(2.47,flourish(wire,[50,57,62,65,69],.892),.24)
    a.place(4.6,wash(1.4)[::-1],.085)
    chords=[[38,50,57,65,69],[34,50,53,60,65],[36,52,55,62,67],[33,49,52,58,64],[38,53,57,62,69]]
    lead=[[74,77,81,84,81],[82,81,77,74,70],[72,76,79,84,86],[85,81,76,73,69],[74,81,77,76,74]]
    for rep,start in enumerate([6.,18.]):
        for bar,ch in enumerate(chords):
            s=start+2*bar
            a.chord(s-.094,ch,2.32,.114+.093*rep)
            a.place(s,sub(ch[0],1.52),.39)
            for n,t in enumerate((0,.375,.75,1.25,1.5)):
                a.place(s+t,drum(34 if n==0 else 46),[.64,.21,.42,.24,.4][n]*(1+.26*rep))
                a.place(s+t,wire(lead[bar][n]),.367+rep*.128,-.062)
                a.place(s+t+.246,wire(lead[bar][n]-12),.163,.44)
                if rep:a.place(s+t,glass(lead[bar][n]),.214,-.28)
            for j,k in enumerate([1,2,3,4,2,4,1,3]):
                a.place(s+.25*j,wire(ch[k]),.153+.046*rep,.56*(-1)**j)
                a.place(s+.25*j+.12,wash(.063,3100,11700),.052,.69*(-1)**j)
                if rep and j in [2,6]:a.place(s+.25*j,clap(),.24)
            if rep:a.place(s+.254,comet(ch[3],1.47),.17,.17)
    a.place(16,bell(57,True),.174)
    for i in range(10):
        a.place(16+i*.17,wire(69+i),.116,.78*np.cos(i))
    a.place(16.6,wash(1.4,333,8000)[::-1],.166)
    a.place(17.5,drum(31),.38)
    a.place(18,bell(62),.244)
    a.place(26.23,bell(74),.221)
    return a.render(ir),ir,bank(wire,[50,57,62,65,69,74],[77,81]),dict(title='子午线的钟摆',key='D harmonic minor',
        instrument='拨弦键盘 · 铜钟',acts=['擒纵','时停','星历合相'],tint=[1.069,1,.925],gold=[1.1,.46,.119],motif='orbit')

