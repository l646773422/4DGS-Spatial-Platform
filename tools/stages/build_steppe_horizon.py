"""Long Wind. Blender metre-space build for the open grassland."""
from math import cos, pi, sin, tau
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from natural_bake import Venue, ramp
from scenery import V, X, Y, Z, at
from steppe_maps import distance, pasture, sky

CAIRN = (4.69, -5.88)
PIVOT = (3.78, 0., -3.57)
CLOTH = ['526f98', 'd9cfae', 'a24a35', '577356', 'd8ab53']


def field(x, z):
    r = np.hypot(x, z)
    close = np.sin(2.7*z+.6*x)+np.sin(2.12*x+z)+.75*np.cos(6.54*z+2.91*x)
    hills = .46+.26*np.sin(.45*x+.16*z)+.18*np.sin(.4*z-.3*x)+.09*np.cos(1.15*x+.76*z)
    return (ramp(2.4, 3.6, r)*(.036+.018*close) + ramp(3.22, 9.1, r)*hills +
            ramp(8.5, 19., r)*(.26+.31*np.sin(.43*x+.26*z)))


def land(b):
    n = 144
    radii = np.r_[np.linspace(.31, 2.4, 12), np.linspace(2.56, 8., 26), np.linspace(8.34, 21.7, 36)]
    a, r = np.meshgrid(np.arange(n)*tau/n, radii)
    x, z = r*np.sin(a), -r*np.cos(a)
    y = field(x, z)
    for name, finish, tint, start, end in [('Deck', 'Deck', '94714c', 0, 12),
                                            ('Steppe', 'Earth', '939141', 11, len(radii))]:
        pts = np.stack([x, y, z], axis=-1)[start:end].reshape((-1, 3)).tolist()
        patch = b.surface(name, finish, 0 if start == 0 else 1, smooth=True, uv=True)
        faces = [(j*n+i, j*n+(i+1)%n, (j+1)*n+(i+1)%n, (j+1)*n+i) for i in range(n)
                 for j in range(end-start-1)]
        if start == 0:
            pts.append((0, 0, 0))
            faces.extend((len(pts)-1, (i+1)%n, i) for i in range(n))
        patch.mesh(pts, faces, tint, [(x/2.85, -z/2.85) for x, y, z in pts])


def grasses(b):
    patch = b.surface('Feather grass', 'Grass', 1, smooth=True, uv=True, no_horizon=True)
    rng = b.rng
    palette = ['887a3c', 'd6c266', '859145', '849848', 'adad56', '78833b', '727536', 'c0a549']
    # Slender ribbons with three bendable sections. Roots sit just below the
    # displaced soil. Keep the sightline from the seat to the shoes open.
    for _ in range(480):
        angle = rng.uniform(-pi, pi)
        if abs(angle) > 2.83:
            angle *= .78
        radius = 2.48+5.39*rng.random()**1.7
        tuft = at(radius, 0, angle)
        size = rng.uniform(.082, .28)*(1-.43*ramp(5., 7.95, radius))
        for j in range(5):
            origin = tuft+at(rng.uniform(.02, .086), 0, rng.uniform(0, tau))
            origin.y = field(origin.x, origin.z)-.031
            h = size*rng.uniform(.74, 1.36)
            a = rng.uniform(0, tau)
            bend = at(h*.75, 0, a)+X*.043
            width = rng.uniform(.008, .019)
            pts, uv = [], []
            for i in range(4):
                f = i/3
                axis = at(width*(1.021-f)*(.73+.28*sin(f*pi)), 0, a+1.57+.53*f)
                p = origin+Y*h*(f+.16*sin(pi*f))+bend*f*f
                pts.extend([p-axis, p+axis])
                uv.extend([(0, 1-f), (1, 1-f)])
            patch.mesh(pts, [(i, i+1, i+3, i+2) for i in (0, 2, 4)], rng.choice(palette), uv)
    assert len(patch.faces)*2 == 14400
    b.receipt['blades'] = len(patch.faces)//3


def cobble(group, rng, pos, r):
    h = r*rng.uniform(.77, 1.53)
    rot = rng.random()*tau
    n = 6
    pts = []
    for y, size in [(-.48, .68), (.04, 1.), (.451, .61)]:
        for j in range(n):
            q = at(r*size*rng.uniform(.81, 1.18), (y+.11*rng.normal())*h, rot+tau*j/n)
            q.z *= .83
            pts.append(pos+q)
    faces = [(k+j, k+j+n, k+n+(j+1)%n, k+(j+1)%n) for j in range(n) for k in (0, n)]
    faces.append(tuple(reversed(range(2*n, 3*n))))
    group.mesh(pts, faces, rng.choice(['7e6a55', '917d65', '46403e', '8e8277', '786e65']))


def ovoo(b):
    rng = b.rng
    x, z = CAIRN
    pos = V((x, field(x, z), z))
    group = b.surface('Ovoo', 'Stone', 3)
    b.rock('rock_moss_set_02', group, 1830, 1, pos+Y*.33, (1.96, 1.21, 1.89), .17, '8e8477')
    for level, (count, radius, height, size) in enumerate([(16, 1., .024, .34), (15, .74, .43, .27),
                                                           (10, .49, .83, .222), (7, .29, 1.12, .17)]):
        for j in range(count):
            p = pos+at(radius*rng.uniform(.85, 1.13), height+rng.uniform(-.047, .047), j*tau/count+level)
            cobble(group, rng, p, size*rng.uniform(.78, 1.23))
    for _ in range(15):
        p = pos+at(rng.uniform(1.24, 1.76), 0., rng.random()*tau)
        p.y = field(p.x, p.z)
        cobble(group, rng, p, rng.uniform(.06, .184))
    return pos


def textile(cloth, a, b, length, color, folds=4, scarf=False):
    points, uv, faces = [], [], []
    for j in range(folds+1):
        f = j/folds
        for i in range(4):
            x = i/3.
            tail = length*f*(.95+.05*cos(i*pi))
            p = a.lerp(b, x)-Y*tail
            p += X*tail*(.6 if scarf else .32)+Z*tail*(.15+.22*sin(7*f+4*x))
            if scarf:
                p += Z*(.14*sin(11*f)) + Y*(.07*sin(18*f))
            points.append(p)
            uv.append((x, 1-f))
            if j and i:
                k = j*4+i
                faces.append((k-5, k-4, k, k-1))
    cloth.mesh(points, faces, color, uv)


def flags(b, center):
    poles = b.surface('Larch', 'Timber', 3)
    silk = b.surface('Wind prayers', 'Cotton', 3, uv=True, no_horizon=True)
    top = center+Y*3.41-X*.114
    poles.pipe(center, top, .057, '6f4323', n=10)
    for i in range(6):
        p = top-Y*(.072+.228*i)+X*(.002+.0074*i)
        poles.pipe(p, p-Y*.052, .062, 'a2803d')
    # The front line clears the dancer’s headdress from the centre seat.
    for i, (x, z, height, count) in enumerate([(2.84, -4.73, 1.05, 9), (7.83, -4.39, 1.28, 10),
                                                (7.01, -8.23, 1., 8)]):
        end = V((x, field(x, z), z))
        far = end+Y*height
        poles.pipe(end-Y*.15, far, .024, '6c4023')
        def rope(f):
            return (top-Y*(.15+.28*i)).lerp(far, f)-Y*(.38*sin(pi*f))
        for j in range(count):
            a, c = rope(j/count), rope((j+1)/count)
            poles.pipe(a, c, .006, '806033', n=4, caps=False)
            textile(silk, a.lerp(c, .042), a.lerp(c, .94), b.rng.uniform(.24, .44), CLOTH[(j+2*i)%5])
    for j in range(4):
        p = top+V((-.107, -.26-j*.27, .052))
        textile(silk, p, p+X*.21, 1.48-j*.17, ['2355a1', '497ebf', 'e8d9c9', '244f83'][j], 12, True)
    return poles


def wheel(b, poles):
    x, _, z = PIVOT
    y = float(field(x, z))
    base = V((x, y, z))
    bronze = b.surface('PrayerWheel', 'BellMetal', 3, no_horizon=True)
    plume = b.surface('WindHorse', 'Horse', 3, no_horizon=True)
    poles.rail([(.01, -.12), (.184, -.12), (.145, .07), (.076, .16), (.066, .57),
                (.131, .61), (.105, .68), (.041, .69), (.029, 1.52)], '755233', n=12, center=base)
    bronze.rail([(.013, .71), (.196, .71), (.225, .753), (.22, 1.216), (.24, 1.261),
                 (.097, 1.336), (.042, 1.394), (.021, 1.51)], 'bd8242', n=28, center=base)
    for i, h in enumerate([.747, .819, .986, 1.16, 1.231]):
        bronze.band(.224, h, .017, .024 if i%2==0 else .011, 'cc9955', n=28, center=base)
    for i in range(15):
        a = tau*i/15
        p = base+at(.224, .997, a)
        u = V((cos(a), 0, sin(a)))
        for j in (-1, 1):
            bronze.beam(p-Y*.131, p+u*(j*.038), .012, 'f3bd6a')
            bronze.beam(p+Y*.127, p+u*(j*.038), .012, 'e2ae61')
    # A cut brass horse on the rotating vane, with two forked streamers.
    contour = [(-.31, .07), (-.19, .12), (-.08, .076), (.025, .082), (.117, .217), (.141, .254),
               (.152, .209), (.244, .165), (.224, .123), (.148, .14), (.146, .017), (.262, -.021),
               (.253, -.106), (.23, -.101), (.21, -.053), (.138, -.054), (.174, -.146), (.153, -.174),
               (.074, -.046), (-.063, -.043), (-.134, -.132), (-.25, -.12), (-.195, -.082), (-.169, -.093),
               (-.137, .025), (-.194, .074), (-.302, .035)]
    pts = [base+V((x, 1.586+h, depth)) for depth in (-.007, .007) for x, h in contour]
    n = len(contour)
    faces = [tuple(range(n)), tuple(reversed(range(n, 2*n)))]
    faces += [(i, i+n, n+(i+1)%n, (i+1)%n) for i in range(n)]
    plume.mesh(pts, faces, 'daa251')
    for i, h in enumerate((1.374, 1.418)):
        plume.beam(base+Y*h, base+Y*(h-.21)-X*(.37+.07*i), .024, '307791', depth=.05)


def build():
    b = Venue('steppe-horizon', '辽阔草原', PIVOT, -35)
    pasture(b)
    sky(b)
    distance(b)
    b.finish_map('Deck', 'clay', 'clay-normal', 'pasture-mr')
    b.finish_map('Earth', 'prairie', 'prairie-normal', 'pasture-mr')
    b.finish_map('Grass', 'aerial', 'prairie-normal', 'pasture-mr')
    b.finish_map('Stone', 'shale', 'shale-normal', 'shale-mr')
    b.finish_map('Timber', 'shale', 'shale-normal', 'shale-mr')
    b.finish_map('Cotton', 'clay', 'prairie-normal', 'pasture-mr')
    b.finish_map('BellMetal', 'altai', 'shale-normal', 'shale-mr', metal=.87, rough=.35)
    b.finish_map('Horse', 'shale', 'shale-normal', 'cumulus', metal=.83, rough=.36)
    land(b)
    grasses(b)
    wheel(b, flags(b, ovoo(b)))
    b.complete(hdri='mpumalanga_veld')


if __name__ == '__main__':
    build()
