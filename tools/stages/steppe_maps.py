"""Steppe soil and pasture, cloud volumes and the horizon beyond the XR clip plane."""
import json
import numpy as np

from natural_bake import bitmap, channels, grid, noise, pack_rings, ramp, sample
from snow_maps import alpine


def pasture(b):
    soil = b.sources['brown_mud_dry']
    grass = b.sources['sparse_grass']
    meadow = b.sources['aerial_grass_rock']
    rock = b.sources['rock_moss_set_02']['gltf']
    b.png('clay', bitmap(soil['Diffuse']))
    b.png('prairie', bitmap(grass['Diffuse']))
    b.png('aerial', bitmap(meadow['Diffuse']))
    b.png('clay-normal', bitmap(soil['nor_gl']))
    near = bitmap(grass['nor_gl'])*2-1
    far = bitmap(meadow['nor_gl'])*2-1
    n = near+.39*far
    b.png('prairie-normal', .5+.5*n/np.linalg.norm(n, axis=2)[:, :, None])
    grain, turf = bitmap(soil['arm']), bitmap(grass['arm'])
    # Average microsurface variance in linear space. At this grazing angle,
    # uncorrelated per-grain roughness produces specular crawling in motion.
    surface = channels(grain[:, :, 0]*turf[:, :, 0],
                       np.sqrt(.5*(grain[:, :, 1]**2+turf[:, :, 1]**2)), 0.)
    # The soil tile covers 2.16 m. Integrate the broad specular lobe over
    # roughly 1 cm rather than counting the normal map's grain twice.
    for step in (1, 1, 2, 2, 3, 3):
        for axis in (0, 1):
            surface = (np.roll(surface, step, axis)+2*surface+np.roll(surface, -step, axis))*.25
    b.png('pasture-mr', np.round(surface*15.)/15.)
    files = json.loads(rock.read_bytes())['images']
    def clast(name):
        path = next(r['uri'] for r in files if name in r['uri'])
        return bitmap(rock.parent/path, 512)
    granite = clast('_diff_')
    grey = granite.mean(axis=2)
    b.png('shale', channels(grey*1.08, grey*1.025, grey*.964))
    b.png('shale-normal', clast('_nor_gl_'))
    b.png('shale-mr', channels(1., np.round(clast('_rough_')[:, :, 1]*31)/31, 0.))


def sky(b):
    # Each resolved column is the union envelope of oblate cumulus lobes.
    # Store the integrated extinction, path length and underside normal. The
    # same field feeds transmission to the pasture, including at grazing angles.
    rng = np.random.default_rng(9138)
    size = 1024
    u, v = grid(size)
    roof = np.full((size, size), -1000, 'f')
    underside = -roof
    def lobe(x, y, z, r, h):
        a, c = r*rng.uniform(.84, 1.25), r*rng.uniform(.76, 1.16)
        dx = np.arange(int(x-a), int(x+a)+2)
        dy = np.arange(int(y-c), int(y+c)+2)
        rr = 1-((dx-x)/a)**2-((dy[:, None]-y)/c)**2
        dz = h*np.sqrt(np.maximum(rr, 0))
        idx = np.ix_(dy % size, dx % size)
        underside[idx] = np.minimum(underside[idx], np.where(rr>0, z-dz, 1000))
        roof[idx] = np.maximum(roof[idx], np.where(rr>0, z+dz, -1000))
    # Preserve a broad crescent of blue sky around the solar direction.
    for i in range(105):
        x, y = rng.random(2)*size
        r = rng.uniform(16., 72.)
        if np.hypot(x-512, y-512)<r+32:
            continue
        z = rng.uniform(-3, 6)
        for j in range(12):
            a = rng.uniform(0, 2*np.pi)
            d = rng.uniform(.14, 1.08)
            xx, yy = x+r*d*np.cos(a)*1.45, y+r*d*np.sin(a)
            s = r*rng.uniform(.32, .74)*(1-.34*d)
            lobe(xx, yy, z+s*.51, s, s*.91)
            for _ in range(7):
                a = rng.uniform(0, 2*np.pi)
                e = s*rng.uniform(.17, .53)
                lobe(xx+s*np.cos(a)*.85, yy+s*np.sin(a)*.85, z+rng.uniform(.02, .49)*s, e, e*.84)
    def fractal():
        return sum(noise(rng, u, v, 24*2**i)*.56**i for i in range(6))
    x, y = u+.0097*fractal(), v+.0097*fractal()
    length = sample(np.clip(roof-underside, 0, 128), x, y)
    floor = sample(np.where(roof<underside, 5., underside), x, y)
    floor += fractal()*3.5
    depth = length*ramp(-2., 6., length) * np.maximum(.35, 1+.22*fractal())
    density = 1-np.exp(-depth*.078)
    for _ in range(2):
        floor = (4*floor+sum(np.roll(floor, d, k) for k in (0, 1) for d in (-1, 1)))*.125
    dy, dx = np.gradient(floor)
    scale = .5*ramp(.0, .064, density)/np.sqrt(.67+dx*dx+dy*dy)
    b.png('cumulus', channels(density, np.sqrt(np.minimum(depth/97., 1)), .5+scale*dx, .5+scale*dy))


def distance(b):
    rng = np.random.default_rng(391)
    u = (np.arange(2048)+.5)/2048
    a = (u-.5)*np.pi*2
    def hill(rate, h):
        return sum(noise(rng, u, 0., rate*2**i, 1)*h*.37**i for i in range(5))
    valley = ramp(.06, .86, abs(a))
    near = 1.02+valley*(1.56+hill(5, 1.78))+.23*np.sin(11*a)
    mid = 3.87+valley*(3.75+hill(7, 5.34))+1.37*np.cos(14*a)
    high = .079+.075*valley+.037*np.cos(9*a)+hill(11, .062)
    profile, relief = alpine(rng, high, 128)
    profile *= .32+.68*ramp(.06, .68, abs(a))
    # A hollow on the western slope leaves the felt roofs and the smoke visible.
    near *= .35+.65*ramp(.09, .28, abs(a+.456))
    pack_rings(b, [near, mid, profile*400, hill(22, .27)])
    b.png('altai', relief)
