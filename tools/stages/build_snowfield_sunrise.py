"""Snowfield Sunrise. Run with triptych.py snowfield-sunrise --offline."""
from math import cos, pi, sin, tau
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from scenery import V, Y, at
from natural_bake import Venue, ramp, sample
from snow_maps import ice, profiles, snow

PIVOT = (3.78, 0, -2.14)


def lake(b, height):
    n = 176
    radii = np.r_[np.linspace(.14, 2.30, 23), [2.35, 2.42, 2.49, 2.55, 2.68, 2.82],
                  np.linspace(3, 7, 15), np.linspace(7.4, 21.82, 29)]
    a, r = np.meshgrid(np.arange(n)*tau/n, radii)
    x, z = np.sin(a)*r, -np.cos(a)*r
    wind = np.sin(6.3*z+.64*x+.74*np.cos(z*1.47))*np.sin(x*.39+z*1.2)
    chisel = sample(height, x/10, z/8)
    chisel = (chisel-np.percentile(chisel, 1))/np.ptp(chisel)
    ridge = ramp(2.3, 2.49, r)*(1-ramp(2.5, 3.34, r))*(.048+.019*np.sin(a*17)+.013*np.cos(a*11))
    drift = ramp(2.36, 6.7, r)*(.04+.25*chisel+.053*wind)
    drift += ramp(6.6, 16, r)*(.36*chisel+.055*np.sin(z*2+x*.24))
    streak = ramp(2.3, 3.1, r)*.017*wind
    wedge = ramp(2.25, 3.05, -z)*(1-ramp(1.78-.11*z, 2.75-.21*z, abs(x-.1736*z+.23*np.sin(z*2))))
    y = (drift+streak+ridge*(.76+.33*np.sin(a*8)))*(1-wedge)
    y[:23] = 0
    y *= 1-ramp(19., 22., r)*.94
    for part, lo, hi in [('Deck', 0, 23), ('Drifts', 22, len(radii))]:
        disk = part == 'Deck'
        group = b.surface(part, 'Deck' if disk else 'Snow', 0 if disk else 1, smooth=True, uv=True)
        pts = np.stack([x, y, z], axis=-1)[lo:hi].reshape((-1, 3)).tolist()
        quads = [(j*n+i, j*n+(i+1)%n, (j+1)*n+(i+1)%n, (j+1)*n+i) for i in range(n)
                 for j in range(hi-lo-1)]
        if disk:
            center = len(pts)
            pts.append((0, 0, 0))
            quads += [(center, (i+1)%n, i) for i in range(n)]
        group.mesh(pts, quads, '426a82' if disk else 'dae8fb',
                   [(p[0]/1.6, -p[2]/1.6) for p in pts])


def prism(batch, rng, origin, r, h, az, tint, *, lean=(0, 0), sides=6):
    axis = V((lean[0], h, lean[1]))
    tilt = rng.uniform(-.31, .31)
    shape = [(tau*i/sides+az, rng.uniform(.84, 1.13)) for i in range(sides)]
    profile = [(0, 1.08), (.56, 1), (.96, .917), (1, .77)]
    points, faces = [], []
    for level, (f, radius) in enumerate(profile):
        for i, (angle, length) in enumerate(shape):
            side = at(r*length*radius*(1+.037*sin(7*angle+level)), 0, angle)
            peak = tilt*side.x+rng.uniform(-.131, .131)*r
            points.append(origin+axis*f+side+Y*peak*f)
            if level:
                j = (level-1)*sides
                k = (i+1) % sides
                faces.append((j+i, j+i+sides, j+k+sides, j+k))
    faces.append(tuple(reversed(range(3*sides, 4*sides))))
    batch.mesh(points, faces, tint)


def columns(b):
    rng = b.rng
    cliff = b.surface('Jointed basalt', 'Basalt', 2)
    flank = b.surface('Sentinel', 'Basalt', 3)
    for j in range(4):
        for i in range(8-j):
            x = -3.38-.53*i-.27*j
            z = -3.83+.47*j+.055*rng.normal()
            h = max(.48, 3.68-(x+5.17)**2*.81-.64*j+rng.uniform(-.42, .39))
            prism(cliff, rng, V((x, -.08, z)), .331, h, .071+.064*j, '766e69',
                  lean=(rng.normal()*.064, rng.normal()*.065))
    for side in [-1, 1]:
        for i in range(30):
            x = side*rng.uniform(3.45, 6.9)
            z = rng.uniform(-3.9, -.15)
            r = rng.uniform(.04, .265)
            prism(flank if side == 1 else cliff, rng, V((x, -.043, z)), r, 1.87*r+.10,
                  rng.random(), '594f50', lean=(rng.normal()*.14, -.061))
    b.rock('rock_face_01', flank, 3000, 0, (5.13, 1.27, -2.55), (2.53, 3.21, 2.39), .38, '82746f')
    prism(flank, rng, V((4.68, -.2, -2.67)), .517, 3.41, .49, '5e5653', lean=(-.23, .12))
    prism(flank, rng, V((4.76, 1.21, -2.26)), .284, 2.08, .124, '75604c', lean=(-.14, .03))
    prism(flank, rng, V((4.44, 1.44, -2.12)), .19, 1.51, .038, '544348', lean=(-.1, .04))
    prism(flank, rng, V((4.69, 2.41, -2.49)), .202, .75, .14, '493d3f', lean=(-1.06, .36))
    prism(flank, rng, V((4.48, 2.63, -2.39)), .132, .57, .15, '8d8078', lean=(-.65, .29))
    for i in range(7):
        prism(flank, rng, V((4.34+.28*i, .02, -1.65)), .19, rng.uniform(.38, 1.2), 1., '685e60')


def voronoi(points, center):
    poly = [np.array(p) for p in [(-1., -1.), (1., -1.), (1., 1.), (-1., 1.)]]
    for normal in points-center:
        dist = normal @ normal
        if dist < .001 or dist > 6:
            continue
        cut = dist*.5
        vertices = []
        for a, b in zip(poly, poly[1:]+poly[:1]):
            da, db = a @ normal-cut, b @ normal-cut
            if da*db < 0:
                vertices.append(a+(b-a)*(da/(da-db)))
            if db <= 0:
                vertices.append(b)
        poly = vertices
    return poly


def seracs(b):
    group = b.surface('Seracs', 'Glacier', 4)
    rng = b.rng
    for side in [-1, 1]:
        seeds = np.array([(x, y) for y in range(5) for x in range(19)])
        seeds = seeds+rng.uniform(-.43, .43, seeds.shape)
        for center in seeds:
            poly = voronoi(seeds, center)
            x, y = center
            az = side*.99+(x-9)*.052
            dist = 15.92+.89*y
            height = 1.42+.52*sin(az*6.8)+.51*cos(az*14.2)+.37*y+rng.uniform(-.26, .28)
            height *= ramp(.43, 1.03, abs(az))*(1-.51*ramp(1.27, 1.53, abs(az)))
            h = .34+max(.08, height)
            # Faults shear the blocks sideways. Shared cells separate towards
            # the crest, leaving deep blue troughs under the fractured cornice.
            shift = rng.normal(0, .18)
            gradient = rng.uniform(-.44, .44, 2)
            origin = at(dist, -.28, az)
            n = len(poly)
            points, faces = [], []
            for step, (f, scale) in enumerate([(0, 1.09), (.62, 1), (.943, .84), (1, .66)]):
                for i, v in enumerate(poly):
                    along = v[0]*scale+f*(shift+.08*h*sin(az*11))
                    reach = v[1]*scale-.19*f
                    y = f*(h+gradient @ v+rng.uniform(-.06, .06))
                    points.append(origin+V((cos(az)*along+sin(az)*reach, y, sin(az)*along-cos(az)*reach)))
                    if step:
                        j, k = (step-1)*n, (i+1) % n
                        faces.append((j+i, j+k, j+k+n, j+i+n))
            faces.append(tuple(range(n*3, n*4)))
            group.mesh(points, faces, rng.choice(['6399b7', 'b5ddeb', '95cadf', '65a6bf']))


def chimes(b):
    ring = b.surface('IceChimes', 'Chime', 3, no_horizon=True)
    gems = b.surface('ChimePrisms', 'Crystal', 3, no_horizon=True)
    origin = V(PIVOT)
    ring.pipe(origin+Y*2.56, origin+Y*3.135, .012, '91704e')
    ring.band(.244, 2.56, .032, .061, 'ad8043', n=32, center=origin, bevel=.008)
    for i, length in enumerate([.71, .56, .75, 1.03, .81, .59]):
        p = origin+at(.236, 2.56, i*pi/3)
        ring.beam(p, origin+Y*2.56, .013, 'e1af68')
        q = p-Y*(.14+.033*(i%3))
        ring.pipe(p, q, .005, 'e4d7bb')
        ring.pipe(q, q-.04*Y, .042, '926f4e', n=8)
        gems.rail([(.003, -length), (.045, -.65*length), (.053, -.1), (.031, 0)],
                  'a0e3ec', n=6, center=q)
    gems.rail([(.003, 1.3), (.049, 1.49), (.009, 1.75), (.012, 2.56)], 'abddec', n=6, center=origin)


def build():
    b = Venue('snowfield-sunrise', '雪原日出', PIVOT, -10)
    height = snow(b)
    ice(b)
    profiles(b)
    b.finish_map('Deck', 'drift', 'fissures-normal', 'fissures', rough=.14)
    b.finish_map('Snow', 'drift', 'powder-normal', 'powder-mr')
    b.finish_map('Basalt', 'basalt', 'basalt-normal', 'basalt-mr', rough=.81)
    b.finish_map('Glacier', 'summits', 'powder-normal', 'powder-mr', rough=.48)
    b.finish_map('Chime', 'basalt', 'basalt-normal', 'basalt-mr', metal=.86, rough=.28)
    b.finish_map('Crystal', 'drift', 'fissures-normal', 'fissures', rough=.17)
    lake(b, height)
    columns(b)
    seracs(b)
    chimes(b)
    b.complete(hdri='stierberg_sunrise')


if __name__ == '__main__':
    build()
