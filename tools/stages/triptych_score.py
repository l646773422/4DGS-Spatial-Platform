"""Original 48 kHz programmes. Each five-bar take has a 380 ms pickup for ProgrammeReader."""
from pathlib import Path
from functools import lru_cache
import json
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent/'v2'))
from audio_tools import encode, master, np, pyln, R, signal, sf, timeline
from instruments import Arrangement, air, bell, drum, finish, hz, ramp, TAU, wash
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


SCORES = {'snowfield-sunrise': ice_dance}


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
    write_json(ROOT/'dist/stage-v2'/stage/'music.json', stats)
    print(stage, stats)


if __name__ == '__main__':
    publish(sys.argv[1])
