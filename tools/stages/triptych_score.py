"""Original 48 kHz programmes. Each five-bar take has a 380 ms pickup for ProgrammeReader."""
from pathlib import Path
from functools import lru_cache
import json
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent/'v2'))
from audio_tools import encode, master, np, pyln, R, signal, sf, timeline
from instruments import Arrangement, air, bell, drum, finish, hz, ramp, TAU, wash, zheng
from publish_assets import STAGES, ROOT, write_json

rng = np.random.default_rng(9702)


def chamber(duration, reflections, top, wet):
    t = timeline(duration)
    ir = np.stack([air(t, 140, top), air(t, 140, top)], axis=1)
    ir *= (ramp((t-.016)/.034)*np.exp(-7.2*t/duration)*ramp((duration-t)/.03))[:, None]
    ir *= wet/np.sqrt((ir**2).sum(axis=0))
    for j, delay in enumerate(reflections):
        ir[round(delay*R), j % 2] += .39/(1+j*.52)
        ir[round((delay+.0009)*R), (j+1) % 2] += .11/(1+j*.52)
    return signal.sosfilt(signal.butter(2, top, fs=R, output='sos'), ir, axis=0)


def render(a, ir, send=.28):
    y = a.mix.copy()
    for i in range(2):
        bus = a.mix[:, i]*.74+a.mix[:, 1-i]*.26
        y[:, i] += send*signal.fftconvolve(bus, ir[:, i])[:len(y)]
    y *= ramp(np.arange(len(y), 0, -1)[:, None]/(R*.025))
    return master(y, -16.1)


@lru_cache(maxsize=128)
def piano(note, length):
    t = timeline(length)
    f = hz(note)
    # Three lightly detuned strings, stiff-string dispersion and a felt hammer.
    y = np.zeros_like(t)
    for k in range(1, min(23, int(15300/f))):
        freq = k*f*np.sqrt(1+.000105*k*k)
        strength = np.sin(np.pi*k*.129)/k**1.46
        phase = TAU*freq*t
        tone = np.sin(phase)+.41*np.sin(phase*1.0013)+.32*np.sin(phase*.99883)
        y += strength*tone*np.exp(-t*(2.96+.21*k+.018*k*k))
    y += .055*air(t, 340, 3850)*np.exp(-t*136)
    return finish(t, y*ramp(t/.004), min(.092, length*.35))


def bajo(note, length):
    t = timeline(length)
    phase = TAU*(hz(note)*t+.047*(1-np.exp(-57*t)))
    y = np.sin(phase)+.39*np.sin(2*phase+.026)+.22*np.sin(3*phase+.19)*np.exp(-9*t)
    y += .07*air(t, 280, 1840)*np.exp(-t*88)
    return finish(t, np.tanh(y*1.31)*np.exp(-t*3.06)*ramp(t/.009))


def wood(f, length, double=False):
    t = timeline(length)
    y = np.sin(TAU*f*t)+.44*np.sin(TAU*f*1.65*t)
    if double:
        y += .6*np.sin(TAU*f*.76*t)+.44*np.sin(TAU*f*2.93*t)
    return finish(t, (y+.21*air(t, 520, 5410))*np.exp(-6.5*t/length), .014)


def conga(f, slap=False):
    t = timeline(.39)
    phase = TAU*(f*t+.29*(1-np.exp(-126*t)))
    y = np.sin(phase)+.43*np.sin(1.493*phase-.14)+.29*np.sin(1.894*phase)
    y = y*np.exp(-t*(23 if slap else 11))+.41*air(t, 1180, 4780)*np.exp(-t*(66 if slap else 124))
    return finish(t, np.tanh(y))


def ice_call(start, end):
    t = timeline(1.16)
    phase = TAU*(end*t+(start-end)*(1-np.exp(-t*11.9))/11.9)
    y = np.sin(phase)+.16*np.sin(phase*1.813)+.14*np.sin(phase*.57)
    y *= np.exp(-t*6.6)*ramp(t/.006)
    return finish(t, y+.24*np.roll(y, 2192)+.12*np.roll(y, 4138))


def wind_sweep(length, lo=285, hi=5400):
    t = timeline(length)
    return air(t, lo, hi)*np.sin(np.pi*t/length)**2*(.59+.41*np.sin(TAU*1.16*t))


def ice_dance():
    a = Arrangement()
    ir = chamber(.45, [.035, .052], 8000, .27)
    t = timeline(28)
    gust = .54+.26*np.sin(.91*t+.4)+.14*np.sin(.43*t-1.1)+.06*np.sin(1.57*t)
    for side in (-1, 1):
        a.place(0, air(t, 150, 1130)*gust*ramp(t/.4), .011, .86*side)
    a.place(.16, ice_call(2120, 284), .085, -.63)
    a.chord(.085, [38, 45, 53, 64], 5.91, .079)
    for at, n, side in [(.54, 81, .5), (1.27, 74, -.28), (2.4, 76, .34), (3.16, 69, -.32)]:
        a.place(at, bell(n), .038, side)
    for i, n in enumerate([62, 65, 69, 72, 74, 76]):
        a.place(3.51+i*.354, piano(n, 1.), .168, -.31+.11*i)
    a.place(4.36, wind_sweep(1.72), .058, .4)
    a.place(5.5, conga(208), .153, -.13)
    a.place(16., bell(62, True), .094, -.41)
    a.place(16.23, ice_call(1920, 337), .089, .32)
    a.place(16.29, wind_sweep(1.74), .048, -.39)
    voicings = [(38, [53, 57, 60, 64]), (43, [53, 58, 62, 65]), (36, [52, 55, 58, 62]),
                (41, [52, 57, 60, 65]), (33, [52, 55, 58, 61])]
    line = [(0., 74, .36), (.75, 69, .21), (1., 72, .38), (1.73, 69, .19),
            (2.26, 67, .37), (2.74, 70, .17), (3., 74, .41), (3.62, 77, .19),
            (4., 76, .43), (4.75, 74, .24), (5.25, 72, .41), (6., 69, .21),
            (6.25, 72, .18), (6.74, 77, .28), (7.49, 76, .21), (7.75, 74, .16),
            (8., 73, .44), (8.75, 76, .22), (9.25, 69, .24)]
    for rep, base in enumerate((6., 18.)):
        for i, pitch in enumerate([57, 61, 64]):
            a.place(base-.365+.121*i, piano(pitch, .28), .21, -.25+i*.17)
        a.place(base-.243, bajo(33, .23), .25)
        a.place(base, bell(81 if rep else 74), .062, .36)
        for bar, (root, chord) in enumerate(voicings):
            s = base+bar*2
            swing = (5*rep+bar) % 2
            for offset in ([0, .75, 1.5] if swing == 0 else [.5, 1.]):
                a.place(s+offset, wood(1860, .107), .192, .37)
            for i in range(8):
                when = s+i*.25+rng.uniform(-.005, .005)
                a.place(when, wash(.101, 5540, 12300), (.026, .05, .03, .055)[i%4], -.52)
            for at, pitch, gain in [(0, 153, .17), (.487, 227, .202), (.75, 194, .074),
                                    (1.246, 157, .116), (1.493, 203, .176), (1.733, 169, .17)]:
                a.place(s+at, conga(pitch, pitch>210), gain, -.24 if pitch>170 else .19)
            for i in range(4):
                a.place(s+i*.5, wood(548 if i%2 else 692, .194, True), .073+.019*rep, .54)
            a.place(s, drum(37), .19)
            a.place(s+1., drum(35), .126)
            for beat, key, length in [(0, root, .48), (.743, root+7, .212),
                                       (1.25, root+12, .194), (1.52, voicings[(bar+1)%5][0], .43)]:
                a.place(s+beat, bajo(key, length), .34)
            for i, offset in enumerate([.01, .254, .747, 1.012, 1.502, 1.752]):
                for j in ([0, 2] if i%2==0 else [1, 3]):
                    a.place(s+offset+.002*j, piano(chord[j]+(12 if i==3 else 0), .25),
                            (.147, .174, .204, .182, .144, .176)[i], -.35+j*.05)
        for i, (dt, pitch, length) in enumerate(line):
            note = pitch+(12 if rep and i in (3, 4, 7, 10) else 0)
            a.place(base+dt, piano(note, length+.15), .33+.026*rep, .17)
            if rep and i%3==0:
                a.place(base+dt+.121, piano(note-12, .21), .21, .34)
    bank = [bell(n) for n in (81, 86, 88)]+[ice_call(2100, 312), ice_call(1775, 273),
            wind_sweep(1.04), wind_sweep(.92, 714, 6200), drum(30)]
    return render(a, ir), ir, bank


def fiddle(note, length, slide=0, energy=1):
    t = timeline(length)
    # Slightly detuned double stops and the open skin resonator of a bowed lute.
    motion = ramp(t/.19)*np.sin(TAU*5.24*t+.42*np.sin(7.3*t))
    pitch = note+slide*np.exp(-t*19.)+.125*motion+.067*np.sin(3.45*t)
    cycles = np.cumsum(440*2**((pitch-69)/12))/R
    y = np.zeros_like(t)
    for k in range(1, 29):
        f = hz(note)*k
        body = .28+1.4*np.exp(-((f-358)/136)**2)+.81*np.exp(-((f-921)/231)**2)
        body += .52*np.exp(-((f-2274)/486)**2)
        p = TAU*k*cycles*np.sqrt(1+.000041*k*k)
        y += body*(np.sin(p)+.18*np.sin(p*1.0028+.21))/k**1.23
    bow = .058*air(t, 510, 4110)*(.43+np.exp(-t*13))
    contour = (.84+.13*np.cos(5.1*t)+.051*np.sin(10.3*t))*ramp(t/.068)
    return finish(t, contour*np.tanh((y+bow)*energy), min(.196, length*.36))


def overtone(tonic, length, formants):
    t = timeline(length)
    f = hz(tonic)
    sweep = np.interp(t/length, np.linspace(0., 1., len(formants)), formants)
    phase = TAU*f*t+.068*np.sin(16*t)
    y = .32*np.sin(phase)+.12*np.sin(2*phase)
    for k in range(3, 23):
        filt = np.exp(-((k-sweep)/.775)**2)*.36+.42/k
        y += filt*np.sin(k*phase+.3*np.cos(.5*k))
    y *= (.86+.07*np.sin(TAU*2.3*t)+.021*air(t, 84, 855))*ramp(t/.46)
    return finish(t, y, .55)


def hoof():
    t = timeline(.69)
    y = np.zeros_like(t)
    for at, f in [(0., 314), (.038, 453)]:
        loc = np.maximum(0., t-at)
        impact = np.sin(TAU*f*loc)+.35*np.sin(TAU*f*1.513*loc)
        y += (impact+.41*air(t, 710, 2440))*np.exp(-loc*69)*ramp(loc/.001)
    return finish(t, y+.29*np.roll(y, 22922))


def cry(length, start, end):
    t = timeline(length)
    phase = np.cumsum(start+(end-start)*ramp(t/length)+23*np.sin(TAU*8.4*t))/R
    y = np.sin(TAU*phase)+.35*np.sin(TAU*phase*2.004)+.11*air(t, 770, 2900)
    return finish(t, y*ramp(t/.042)*np.sin(t/length*np.pi)**1.25, .14)


def long_wind():
    a = Arrangement()
    ir = chamber(.77, [.087], 4130, .024)
    ir[round(.4*R)] = [10**(-22/20), .028]
    ir[round(.417*R)] = [.024, 10**(-22/20)]
    t = timeline(28)
    gust = .54+.26*np.sin(.91*t+.4)+.14*np.sin(.43*t-1.1)+.06*np.sin(1.57*t)
    for side in (-.72, .72):
        a.place(0., finish(t, air(t, 110, 1570)*(.24+gust)*.037, .7), 1., side)
    a.place(.57, cry(1.29, 517, 317), .068, -.62)
    a.place(.28, fiddle(38, 5.67, .04), .21, .28)
    for at, n, length, glide in [(.82, 57, 2.21, -2), (2.9, 62, 1.6, -1.), (4.4, 61, .63, 1), (4.89, 57, 1.08, .68)]:
        a.place(at, fiddle(n, length, glide), .41, -.23)
    a.place(4.46, wind_sweep(1.53), .084, .46)
    a.place(16.17, cry(1.06, 1302, 811), .056, .65)
    a.place(15.98, fiddle(50, 1.96, -.71), .23, .16)
    a.place(16.6, wind_sweep(1.29), .034, -.26)
    notes = [(0., 62, .91), (.83, 64, .49), (1.24, 66, .84), (2., 69, 1.54), (3.37, 66, .61),
             (3.92, 64, .72), (4.51, 62, 1.06), (5.49, 57, .53), (5.96, 59, 1.1),
             (6.98, 62, .51), (7.36, 64, .82), (8.046, 57, .86), (8.86, 62, 1.12)]
    for rep, start in enumerate((6., 18.)):
        a.place(start-.32, fiddle(57, .418, -1.41), .32, -.16)
        a.place(start-.334, hoof(), .13, .27)
        a.place(start, overtone(38, 4.77, [5, 5, 6, 8, 8, 9, 10]), .286, .2)
        a.place(start+4.54, overtone(33, 5.4, [8, 9, 12, 12, 11, 9, 8, 8]), .217, -.11)
        for i, (dt, key, length) in enumerate(notes):
            if rep and i in (2, 4, 8, 9, 10):
                key = {2:69, 4:71, 8:52, 9:57, 10:59}[i]
            a.place(start+dt, fiddle(key, length, -.97 if i%4==0 else .38), .46, -.22)
            if i%3==0:
                a.place(start+dt+.026, fiddle(key-12, length*.91, -.66), .21, .53)
        for i, root in enumerate([38, 33, 35, 31, 38]):
            s = start+i*2
            a.place(s, fiddle(root, 2.02, .32, .74), .234, .17)
            for j in range(4):
                when = s+.5*j
                a.place(when, drum(root), .308 if j%2==0 else .19)
                a.place(when+.328, drum(root+7), .063)
                for k, amp in enumerate([.111, .049, .093]):
                    a.place(when+k/6+rng.uniform(-.007, .006), hoof(), amp, (-.32, .18, .41)[k])
                a.place(when+.166, wash(.124, 4440, 10840), .034, -.46)
            a.place(s+1.335, conga(133), .116, .11)
            a.place(s+1.669, conga(145), .151, -.19)
    bank = [fiddle(69, .87, -1.), fiddle(62, 1.12, -.6), cry(.95, 1512, 937),
            cry(1.19, 469, 251), wind_sweep(1.16), wind_sweep(.97, 788, 6710), hoof(), drum(38)]
    return render(a, ir, .18), ir, bank


def pipa(note, length=.83, stroke=1, bend=0):
    # A near-bridge plectrum alternates direction. The soundboard excites
    # its own modes on impact, separately from the bent string.
    t = timeline(length)
    f = hz(note)
    pitch = .18*np.exp(-t*86)+bend*(ramp((t-.06)/.1)-ramp((t-.22)/.12))
    phase = TAU*f*np.cumsum(2**(pitch/12))/R
    tone = np.zeros_like(t)
    for k in range(1, min(32, int(13900/f))):
        power = np.sin(k*np.pi*(.101+.023*stroke))/k**1.23
        power *= 1+.61*np.exp(-((f*k-1680)/660)**2)
        tone += power*np.sin(phase*k*np.sqrt(1+.000158*k*k))*np.exp(-t*(5.8+.77*k+.024*k*k))
    nail = air(t, 2100, 8850)*np.exp(-t*382)
    body = sum(np.sin(TAU*g*t)*np.exp(-w*t) for g, w in ((181, 29), (339, 46), (463, 51), (956, 65)))
    return finish(t, np.tanh(.93*tone+.081*nail+.074*body), .038)


def bronze(note, length=3.24, bowl=False):
    t = timeline(length)
    series = [1, 2.674, 4.975, 7.968, 11.38] if bowl else [1, 1.542, 2.143, 3.216, 4.032, 6.54]
    y = np.zeros_like(t)
    for i, ratio in enumerate(series):
        phase = TAU*hz(note)*ratio*t
        buzz = .62 if bowl else 1.88
        y += (np.cos(phase)+.61*np.cos(phase+TAU*buzz*t))*np.exp(-(1.22+i*.72)*t)/(1+i)**1.31
    attack = .068 if bowl else .0075
    return finish(t, y*ramp(t/attack)+.094*air(t, 620, 6120)*np.exp(-t*162), .24)


def lute_at_dawn():
    # 8 m between the walls. Every extra traverse of the chamber returns
    # a quieter tap on the other side. The bass lasts beyond the nail noise.
    ir = chamber(1.8, [.014, .021, .029, .034, .052, .063, .097], 6660, .52)
    for i in range(1, 16):
        ir[round((.008+i*8/343)*R), i%2] += .163*.79**i
    ir += .54*signal.sosfilt(signal.butter(2, 352, fs=R, output='sos'), ir, axis=0)
    a = Arrangement()
    a.place(.092, bronze(66), .174, -.31)
    a.place(.66, bronze(38, 5.04, True), .12, .27)
    a.place(3.18, zheng(57, .52), .189, .38)
    a.place(3.94, zheng(62, harmonic=True), .23, .36)
    a.place(4.75, zheng(69), .166, .42)
    a.place(16., bronze(45, 6, True), .21, -.31)
    a.place(16.27, bronze(78), .065, .55)
    a.place(17.1, zheng(50, .9), .167, .4)
    for start, length in ((.002, 5.92), (16.18, 1.77)):
        t = timeline(length)
        a.place(start, air(t, 240, 1270)*np.sin(t*np.pi/length)**2, .0054, -.43)
        for dt in np.arange(.11, length-.15, .19):
            if rng.random() < .26:
                a.place(start+dt, wash(.061, 490, 4840), .016, -.65)

    # Two pentatonic answers. The second has a tremolo above the zither
    # while the first leaves the same notes suspended under the vault.
    theme = [(0., 74), (.5, 71), (.75, 69), (1.25, 66), (1.5, 69),
             (2., 71), (2.375, 69), (2.5, 66), (3., 64), (3.5, 62),
             (4., 57), (4.75, 62), (5., 64), (5.25, 66), (5.75, 69),
             (6., 71), (6.5, 74), (6.75, 76), (7., 78), (7.75, 76),
             (8., 74), (8.5, 69), (8.75, 66), (9., 62)]
    for take, start in enumerate((6., 18.)):
        a.roll(start-.366, [50, 57, 62, 66, 69], .216, .341)
        for bar, root in enumerate([38, 35, 40, 33, 38]):
            s = start+2*bar
            a.place(s, drum(root), .243)
            a.place(s+.75, drum(root+7), .091, -.16)
            a.place(s+1.5, wood(912, .094, True), .104, .37)
            a.place(s+.18, zheng(root+12), .21, .42)
            a.place(s+1.01, zheng(root+19, .34), .196, .52)
            if bar in (1, 3):
                a.place(s, bronze(root+36), .062, .67)
            for i, n in enumerate([45, 50, 57, 62]):
                a.place(s+.019*i, pipa(n, .578, -1), .231-.022*i, -.34+.095*i)
        for i, (dt, note) in enumerate(theme):
            if take and i in (3, 8, 11, 15, 22):
                note = {3:64, 8:69, 11:66, 15:74, 22:64}[i]
            when = start+dt
            turn = i in (0, 5, 8, 18, 20, 23)
            if turn and take:
                for j in range(5):
                    a.place(when+j*.075, pipa(note, .208, (-1)**j), .276+.08*np.cos(j*1.38), -.21)
            else:
                a.place(when, pipa(note, stroke=(-1)**i, bend=1.9 if turn and i>0 else 0), .438, -.21)
            if turn:
                a.place(when+.112, zheng(note-12, .72, harmonic=True), .211, .6)
    bank = [bronze(69), bronze(74), bronze(45, bowl=True), bronze(50, bowl=True),
            bell(83), bell(88), pipa(69, 1.03, -1), zheng(62, .58)]
    return render(a, ir, .33), ir, bank


SCORES = {'snowfield-sunrise': ice_dance, 'steppe-horizon': long_wind, 'dunhuang-grotto': lute_at_dawn}


def publish(stage):
    song, ir, bank = SCORES[stage]()
    info = json.loads((STAGES/stage/'show.json').read_bytes())['audio']
    folder = STAGES/stage/'audio'
    assert song.shape == (R*28, 2) and len(info['stingers']) == len(bank) == 8
    encode(folder/info['main'], song)
    for stem, phrase in zip(info['stingers'], bank):
        note = phrase[:round(R*1.23)]
        note = finish(np.arange(len(note))/R, note, .13)
        note *= min(.69/abs(note).max(), .092/np.sqrt(np.mean(note**2)))
        assert .59*R <= len(note) <= 1.5*R
        encode(folder/stem, note)
    sf.write(folder/info['ir'], ir, R, subtype='PCM_16')
    stats = dict(lufs=pyln.Meter(R).integrated_loudness(song),
                 truePeakDb=20*np.log10(abs(signal.resample_poly(song, 4, 1, axis=0)).max()),
                 stereoCorrelation=np.corrcoef(song.T)[0, 1], irSeconds=len(ir)/R)
    metrics = ROOT/'dist/stage-v2'/stage
    metrics.mkdir(parents=True, exist_ok=True)
    write_json(metrics/'music.json', stats)
    print(stage, stats)


if __name__ == '__main__':
    publish(sys.argv[1])
