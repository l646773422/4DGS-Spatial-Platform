"""A rock-cut chamber, an empty niche and a desert window. Build via triptych.py."""
from math import cos, pi, sin, tau
from pathlib import Path
import sys

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from grotto_carving import caisson, mandorla, leaf, CINNABAR, CREAM, DARK, GOLD, INDIGO, JADE, LAC, OCHRE
from grotto_maps import material_library
from natural_bake import Venue, ramp
from scenery import V, X, Y, Z, at, world

EAVE, FRONT, REAR = 3.68, 5.48, -6.115
WINDOW = (-.235, 1.891, 3.28, 5.267)
SILL = -.08


def mural_wall(wall, base, right, length, crop=(0, 1), height=EAVE-SILL):
    n, m = int(4*length)+1, int(height*4)+1
    pts, uv, faces = [], [], []
    for j in range(m+1):
        y = j/m
        for i in range(n+1):
            x = i/n
            p = base+right*(x*length)+Y*(y*height)
            sag = sin(7.6*x+.61)*sin(11*y+1.4)+.63*sin(20.6*x-.38)*cos(16.7*y-1.1)
            pts.append(p+right.cross(Y)*(.028*sag*sin(pi*x)*sin(pi*y)))
            uv.append((crop[0]+(crop[1]-crop[0])*x, y))
            if i*j:
                q = j*(n+1)+i
                faces.append((q-n-2, q-n-1, q, q-1))
    wall.mesh(pts, faces, 'af744e', uv)


def walls(b, timber, gilt):
    wall = b.surface('Pipa and attendants', 'Fresco', 2, uv=True, smooth=True)
    niche = b.surface('Sanctuary', 'Niche', 2)
    niche.box(V((0, 1.82, REAR-.051)), (5.27, 3.85, .11), 'ae6848')
    for side in (-1, 1):
        z = REAR if side>0 else FRONT
        start, right = V((4*side, SILL, z)), Z*side
        panel = (FRONT-REAR-7.4)*.5
        mural_wall(wall, start, right, panel+.002, (.256, .008))
        mural_wall(wall, start+right*panel, right, 7.402)
        mural_wall(wall, start+right*(panel+7.4), right, panel, (.994, .743))
        x = 2.55 if side>0 else -4
        mural_wall(wall, V((x, SILL, REAR)), X, 1.45, (.762, .988) if side>0 else (.006, .232))
        jamb = 3.89 if side>0 else -1.573
        mural_wall(wall, V((jamb, .32, FRONT-.037)), -X, 2.317,
                   (.398, .787) if side>0 else (.692, .311), height=3.037)
        # Shallow scooped shoulders, not freestanding pillars.
        x = side*2.28
        for j, (w, d, y, h, tint) in enumerate(((.48, .68, 1.76, 3.75, LAC),
                (.39, .14, 1.86, 3.43, JADE), (.297, .086, 1.87, 3.36, CINNABAR))):
            timber.box(V((x, y, REAR+.23+.26*j)), (w, h, d), tint, bevel=.051)
        for y, w, tint in ((.079, .71, INDIGO), (.241, .564, GOLD), (3.19, .58, GOLD),
                           (3.338, .66, JADE), (3.52, .89, LAC), (3.612, 1.02, GOLD)):
            target = gilt if tint==GOLD else timber
            h = .041 if tint==GOLD else .194
            target.box(V((x, y, REAR+.46)), (w, h, .842), tint, bevel=.028)
        for off in (-.137, .137):
            gilt.pipe(V((x+off, .261, -5.316)), V((x+off, 3.184, -5.316)), .017, GOLD)
        for i in range(9):
            y = .346+i*.309
            c = V((x, y, -5.308))
            leaf(gilt, c, c+Y*.239, Z, .06, .024, GOLD, .035, n=4)
        for i in (0, 1):
            v = start+right*(panel+7.4*i)+right.cross(Y)*.017
            timber.box(v+Y*1.889, (.121, 3.776, .124), LAC)
            gilt.pipe(v+right.cross(Y)*.072, v+right.cross(Y)*.072+Y*3.71, .014, GOLD)
        for h, w, tint in ((.115, .293, LAC), (.271, .038, OCHRE), (3.48, .076, INDIGO),
                            (3.547, .063, OCHRE), (3.627, .14, LAC)):
            p = start+Y*(h-SILL)
            timber.beam(p, p+right*(FRONT-REAR), .193, tint, depth=w)
    timber.box(V((0, 3.614, REAR+.02)), (8., .161, .196), LAC)
    for z in (FRONT-.043, REAR+.02):
        for side in (-1, 1):
            timber.box(V((side*3.968, 1.79, z)), (.21, 3.82, .21), LAC)
    mandorla(b, gilt)


def vault(b, wood, gilt):
    roof = b.surface('Painted vault', 'Roof', 3)
    low = [V((x, EAVE, z)) for x, z in ((-4, REAR), (4, REAR), (4, FRONT), (-4, FRONT))]
    top = [V((x, 5.38, z)) for x, z in ((-1.91, -1.91), (1.91, -1.91), (1.91, 1.91), (-1.91, 1.91))]
    for i in range(4):
        j = (i+1)%4
        if i!=2:
            roof.mesh([low[i], low[j], top[j], top[i]], [(0, 1, 2, 3)], '79513a')
        d = top[i]-low[i]
        wood.beam(low[i], top[i], .175, LAC, depth=.18)
        gilt.beam(low[i]-Y*.089, top[i]-Y*.089, .05, GOLD, depth=.065)
        for j in (1, 2):
            c = low[i]+d*(j/3)
            wood.box(c, (.268, .238, .282), INDIGO, bevel=.041)
            gilt.box(c-Y*.095, (.305, .031, .326), OCHRE, bevel=.016)
    # A deep, raised reveal keeps the shaft clear above the viewer.
    left, right = WINDOW[:2]
    for i, x in ((3, left), (2, right)):
        p = V((x, EAVE, FRONT))
        q = V((x, 5.38, 1.91))
        e = V((x, 5.38, FRONT))
        roof.mesh([low[i], p, q, top[i]], [(0, 1, 2, 3)], INDIGO)
        roof.mesh([p, e, q], [(0, 1, 2)], LAC)
        wood.beam(p, q, .121, LAC)
        wood.beam(q, e, .12, LAC)
    roof.box(V(((left+right)/2, 5.407, 3.695)), (right-left+.05, .059, 3.594), INDIGO)
    caisson(b, gilt, roof)


def doorway(b, wood, gilt):
    wall = b.surface('Passage', 'Cliff', 3)
    left, right, bottom, top = WINDOW
    def masonry(x1, x2, y1, y2):
        wall.box(V(((x1+x2)/2, (y1+y2)/2, FRONT+.23)), (x2-x1, y2-y1, .46), 'b07853')
    masonry(-4, -1.113, SILL, 2.53)
    masonry(1.113, 4, SILL, 2.53)
    masonry(-4, 4, 2.53, bottom)
    masonry(-4, left, bottom, EAVE+.024)
    masonry(right, 4, bottom, EAVE+.024)
    masonry(left, right, top, 5.415)
    for x in (left, right):
        wood.box(V((x, (top+bottom)*.5, FRONT-.044)), (.154, top-bottom, .173), LAC)
    for y in (top, bottom):
        wood.box(V(((left+right)/2, y, FRONT-.044)), (right-left+.26, .156, .207), LAC)
        gilt.box(V(((left+right)/2, y, FRONT-.153)), (right-left+.17, .028, .017), OCHRE)
    for side in (-1, 1):
        frame = V((1.129*side, 1.254, FRONT-.084))
        wood.box(frame, (.233, 2.683, .309), LAC, bevel=.039)
        wood.box(frame-X*.107*side-Z*.126, (.056, 2.685, .099), DARK)
        gilt.box(frame+Z*(-.161), (.033, 2.689, .028), GOLD)
        wood.box(V((1.121*side, .045, FRONT-.082)), (.364, .244, .455), INDIGO, bevel=.04)
        for i in range(4):
            wood.box(V((1.279*side, 2.315+i*.094, FRONT-.115)), (.275+i*.133, .089, .41), (JADE, LAC)[i%2])
    for y, w, colour in ((.0, .093, LAC), (2.62, .237, INDIGO), (2.787, .097, OCHRE),
                         (2.892, .124, LAC), (2.983, .044, JADE)):
        wood.box(V((0, y, FRONT-.058)), (3.486, w, .438), colour, bevel=.021)
    for i in range(16):
        c = V((-.5*15*.197+i*.197, 2.511, FRONT-.288))
        leaf(gilt, c, c+Y*.197, -Z, .081, .031, GOLD, n=4)
    # Deep reveals with a narrow painted eave. The opening is brighter
    # than the interior, so keep the silhouette of the lattice legible.
    for x in (left+.197, right-.197):
        for shift in (-.065, .065):
            wood.box(V((x+shift, (bottom+top)*.5, FRONT+.013)), (.027, top-bottom, .07), DARK)
    for k in range(11):
        c = V((left+.096+(right-left-.19)*k/10, top-.135, FRONT-.033))
        wood.beam(c-X*.101, c-Y*.128, .038, DARK)
        wood.beam(c-Y*.128, c+X*.101, .038, DARK)
    for side in (-1, 1):
        for j in range(4):
            c = V((side*2.692, 1.43+.488*j, FRONT-.074))
            for i in range(8):
                d = X*sin(i*tau/8)+Y*cos(i*tau/8)
                leaf(wood, c+d*.07, c+d*.197, -Z, .045, .043, JADE if j%2 else CINNABAR, n=3)
            wood.pipe(c-Z*.047, c+Z*.065, .068, OCHRE, n=10)
        wood.box(V((side*2.692, .144, FRONT-.032)), (2.62, .35, .13), LAC)
        wood.box(V((side*2.692, 3.367, FRONT-.047)), (2.62, .107, .151), LAC)
        for x in (1.62, 3.77):
            wood.box(V((side*x, 1.811, FRONT-.032)), (.092, 3.504, .126), INDIGO)
    desert(b)


def desert(b):
    cliff = b.surface('Wind cut bluffs', 'Cliff', 3, smooth=True)
    # Fluted loess ridges. Strata are continuous along the whole arroyo.
    for side in (-1, 1):
        pts, faces = [], []
        for i in range(43):
            z = 6.38+i*.264
            fold = cos(z*2.13+side)+.42*cos(z*4.04)+.31*sin(z*8.31)
            height = 2.92+.49*side+1.51*cos((z-6.)*.381+side*.73)+.39*fold+.128*sin(z*5.12)
            for j in range(22):
                f = min(1., j/19)
                y = -.476+max(1.12, height+1.6)*f-.108*max(0, j-19)**2
                strata = .131*sin(4.1*y+z*.23)+.067*cos(13.18*y+.37*z)
                x = 2.14+.241*(z-6)+.416*fold+.93*f+.32*f**7+strata
                x += .423*abs(cos(z*4.1+.3*y))**7*f+.027*b.rng.normal()+.78*max(0, j-19)
                x += 1.17*ramp(14.79, 17.46, z)
                pts.append((x*side, y, z))
                if i*j:
                    k = len(pts)-1
                    face = (k-23, k-22, k, k-1)
                    faces.append(tuple(reversed(face)) if side>0 else face)
        cliff.mesh(pts, faces, 'b4754a')
    pts, faces = [], []
    for row in range(32):
        for col in range(55):
            x, z = -8.1+col*.3, FRONT+.1+row*.406
            y = -.27+.333*sin(.76*x+.58*z)+.288*sin(1.104*z+.3*x)
            y += .22*sin(1.147*x-1.093*z)+.044*sin(7.14*x-.61*z)
            y += .886*ramp(10., 16., z)
            pts.append((x, SILL-.008+ramp(0., 11., row)*y, z))
            if row*col:
                j = len(pts)-1
                faces.append((j-56, j-1, j, j-55))
    cliff.mesh(pts, faces, 'd29c5b')


def floor(b):
    tiles = b.surface('Pavement', 'Pavement', 0, uv=True)
    pts = [V((x, SILL, z)) for z in (REAR, FRONT+.48) for x in (-4.05, 4.05)]
    tiles.mesh(pts, [(0, 2, 3, 1)], 'aa7751', [(p.x/2.31, -p.z/2.31) for p in pts])
    platform = b.surface('Deck', 'Deck', 0, uv=True)
    pts = [at(2.166, 0., i*tau/144) for i in range(144)]+[V((0, 0, 0))]
    platform.mesh(pts, [(144, (i+1)%144, i) for i in range(144)], 'be8752',
                  [(p.x/2.72, -p.z/2.72) for p in pts])
    edge = b.surface('Lotus pedestal', 'Petals', 0, smooth=True)
    edge.rail([(2.047, SILL-.02), (2.21, SILL), (2.207, -.063), (2.172, -.052),
               (2.17, -.024), (2.181, -.009), (2.165, .0), (2.128, -.001)],
              'ac7852', n=144, closed=False)
    for i in range(84):
        a = i*tau/84
        radial = at(1, 0, a)
        leaf(edge, radial*2.164-Y*.01, radial*2.212-Y*.083, radial, .077, .031, 'cca16b', n=4)
    dust = b.surface('Blown quartz', 'Dust', 0, smooth=True)
    for side in (-1, 1):
        pts, faces = [], []
        for j in range(46):
            z = REAR+(FRONT-REAR)*j/45
            extent = .475+.265*sin(.83*z+side)+.193*sin(2.275*z)+.21
            for i in range(6):
                f = i/5
                x = side*(4.08-extent*f)
                y = SILL+.109*(1-f)**1.74*(1+.34*sin(z*2.31))-.016*f
                pts.append((x, y, z))
                if i*j:
                    k = len(pts)-1
                    faces.append((k-7, k-6, k, k-1) if side>0 else (k-7, k-1, k, k-6))
        dust.mesh(pts, faces, 'e3ba83')


def lamps(b):
    bronze = b.surface('Twelve offerings', 'Bronze', 1, smooth=True)
    # One batch. Carry the wick positions in glTF scene extras so the
    # analytical light pools and their flames cannot drift from the bowls.
    b.receipt['lamps'] = []
    for i in range(12):
        side, index = (-1 if i%2==0 else 1), i//2
        x, z, y = [(2.446, .148, .64), (3.514, 3.64, .91), (3.475, 1.725, .86),
                   (3.482, -.936, .93), (3.465, -3.085, .813), (2.964, -5.029, 1.01)][index]
        c = V((side*x, 0, z))
        bronze.rail([(.021, SILL), (.185, SILL), (.193, -.048), (.143, -.011),
                      (.084, .013), (.035, .125), (.029, y-.163), (.076, y-.144),
                      (.11, y-.097), (.162, y-.067), (.174, y-.036), (.147, y-.043),
                      (.085, y-.083), (.008, y-.083)], '91623a', n=10, center=c, closed=False)
        bronze.pipe(c+Y*(y-.084), c+Y*(y-.028), .012, DARK, n=5)
        b.receipt['lamps'].append([x*side, y, z])


def ribbons(b):
    silk = b.surface('Flying silk', 'Silk', 3, smooth=True, uv=True)
    for side, tint in ((-1, 'a5472a'), (1, '487875')):
        pts, uv, faces = [], [], []
        for i in range(97):
            f = i/96
            w = pi*(5.43*f+side*.21)
            x = side*(2.626+.65*cos(f*9.56)+.41*sin(16*f))
            y = 3.102+.29*sin(f*8.1+side*1.7)+.12*cos(w)+.47*(abs(2*f-1)**8)
            z = -5.283+8.412*f
            a = .53*sin(9*f)+w
            for j in range(4):
                q = j/3-.5
                p = V((x+.174*q*cos(a), y+.21*q*sin(a)+.017*cos(j*2.41+w), z+.021*cos(q*4)))
                pts.append(p)
                uv.append((j/3, f))
                if i*j:
                    k = len(pts)-1
                    faces.append((k-5, k-4, k, k-1))
        silk.mesh(pts, faces, tint, uv)


def lighting(b):
    bg = b.scene.world.node_tree.nodes['Background']
    bg.inputs[0].default_value = (1., .902, .72, 1.)
    bg.inputs[1].default_value = .72
    b.area((.856, 4.257, 5.32), (0, .8, 0), 1.8, 'ffedcb', 442)
    b.area((0, 1.42, 5.81), (0, .68, -2), 1.51, 'ffc78d', 118)
    b.area((0, .166, .05), (0, 4.826, -1.), 3.068, 'fdd399', 103)
    for wick in b.receipt['lamps']:
        light = bpy.data.lights.new('Oil light', 'POINT')
        light.color, light.energy, light.shadow_soft_size = (1., .455, .106), 8.1, .069
        flame = bpy.data.objects.new('Offering', light)
        flame.location = world(wick)
        bpy.context.collection.objects.link(flame)


if __name__ == '__main__':
    b = Venue('dunhuang-grotto', '盛唐敦煌', [0., 6.123, 0.])
    material_library(b)
    timber = b.surface('Lacquered beams', 'Coffers', 2)
    gilt = b.surface('Worn gold leaf', 'Gilt', 2)
    floor(b)
    walls(b, timber, gilt)
    vault(b, timber, gilt)
    doorway(b, timber, gilt)
    lamps(b)
    ribbons(b)
    b.complete(interior=lambda: lighting(b))
