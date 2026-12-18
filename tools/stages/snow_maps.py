"""The ice, rime and three cylindrical relief maps are generated inside Blender."""
from math import cos, sin, tau
import numpy as np

from natural_bake import bitmap, channels, height_normal, noise, pack_rings, ramp, sample


def ice(b):
    rng = np.random.default_rng(21711)
    size = 1024
    bubbles = np.zeros((size, size), 'f')
    cracks = np.zeros_like(bubbles)
    # Trapped gas rises in families of discs. Small satellites follow the parent vent.
    for _ in range(105):
        x, y = rng.integers(0, size, 2)
        for j in range(rng.integers(8, 72)):
            r = rng.uniform(.49, 1.32)+rng.exponential(1.02)
            l = int(2*r+2)
            iy, ix = np.mgrid[-l:l+1, -l:l+1]
            d = np.hypot(ix, iy*1.2)/r
            a = ((1-ramp(.71, 1.06, d))*.49+.4*np.exp(-((d-.86)/.27)**2))*rng.uniform(.3, .94)
            pos = (iy+int(y+rng.normal(0, 18))) % size, (ix+int(x+rng.normal(0, 23))) % size
            bubbles[pos] = np.maximum(bubbles[pos], a)

    def fracture(x, y, az, length, width, level):
        count = max(6, int(length*.42))
        shift = rng.normal(0, .18, count) + np.cumsum(rng.normal(0, .012, count))
        for i in range(count):
            phi = az+shift[i]
            x += length/count*cos(phi)
            y += length/count*sin(phi)
            radius = width*(1-i/count)**.32*rng.uniform(.6, 1.35)
            extent = int(radius+2)
            iy, ix = np.mgrid[-extent:extent+1, -extent:extent+1]
            mask = 1-ramp(.15, radius+1.34, np.hypot(ix, iy))
            pos = (iy+int(y)) % size, (ix+int(x)) % size
            cracks[pos] = np.maximum(cracks[pos], mask * (.44+.2*level))
            if level and rng.random() < .011:
                fracture(x, y, az+rng.choice([-1, 1])*rng.uniform(.33, 1.43),
                         length*rng.uniform(.11, .32), width*.6, level-1)
    for _ in range(14):
        fracture(*rng.integers(0, size, 2), rng.random()*tau, rng.uniform(315, 1150), rng.uniform(.4, 2.1), 2)
    data = channels(cracks, bubbles, .5)
    b.png('fissures', data)
    b.png('fissures-normal', height_normal(cracks*1.7, .82))


def snow(b):
    snow = b.sources['snow_02']
    aerial = b.sources['snow_field_aerial']
    basalt = b.sources['rock_face_03']
    arm = bitmap(snow['arm'])
    norm = bitmap(snow['nor_gl'])
    disp = bitmap(snow['Displacement'])[:, :, 0]
    wax = bitmap(snow['translucent'])[:, :, 0]
    b.png('powder-mr', channels(disp, arm[:, :, 1], wax))
    micro = norm*2-1 + .28*(bitmap(aerial['nor_gl'])*2-1)
    b.png('powder-normal', .5+.5*micro/np.linalg.norm(micro, axis=-1)[:, :, None])
    height = bitmap(aerial['Displacement'])[:, :, 0]
    b.png('drift', channels(.63+.34*height, .51+.44*arm[:, :, 0], .33+.55*disp))
    b.png('basalt', bitmap(basalt['Diffuse']))
    b.png('basalt-normal', bitmap(basalt['nor_gl']))
    b.png('basalt-mr', bitmap(basalt['arm'], 512))
    return height


def alpine(rng, heights, rows, icefall=False):
    """Project a ridged heightfield onto a vertical cylinder, keeping the front-most face."""
    width = len(heights)
    u = (np.arange(width, dtype='f')+.5)/width
    radial = np.linspace(.55, 1.08, 320, dtype='f')[:, None]
    v = (radial-1)/tau
    crest = .99+.047*noise(rng, u, 0., 17, 1)+.013*noise(rng, u, 0., 70, 1)
    flow = noise(rng, u, v, 18)*.0038 + noise(rng, u, v, 102)*.0014
    flow += v*noise(rng, u, .5, 10, 1)*.61
    s = u+flow
    peak = sample(heights[None, :], s, 0.)
    slope = .85+.32*noise(rng, s, v, 57)
    elevation = peak-slope*abs(crest-radial)
    grooves = np.zeros_like(elevation)
    for i in range(6):
        freq = 44*2**i
        folds = np.abs(noise(rng, s+v*.24, v*.75, freq))
        grooves += (.32-folds)*.53**i
    elevation += (.072 if icefall else .088)*grooves
    elevation += .007*noise(rng, s+v*.39, v, 268)
    # Compute the snow line from the facet angle, with sheltered crevices and
    # transverse layers of darker rock on near-vertical faces.
    dx = (np.roll(elevation, -1, 1)-np.roll(elevation, 1, 1))/(2*radial*tau/width)
    dz = np.gradient(elevation, axis=0)/(radial[1]-radial[0])
    scale = np.sqrt(1+dx*dx+dz*dz)
    strata = np.sin(426*elevation + 9*noise(rng, u, v, 32))*.066
    coverage = ramp(.345, .75, 1/scale+.23*grooves+strata+.35*elevation)
    aspect = .5-.5*dx/scale
    ao = np.clip(.61+.78*grooves+.09*noise(rng, s, v, 364)+.19/scale, 0, 1)
    if icefall:
        coverage = .18+.82*coverage
    rock = channels(coverage, aspect, ao)
    columns = np.maximum.accumulate(elevation/radial, axis=0)
    projected = np.empty((rows, width, 3), 'f')
    for i in range(width):
        y = columns[:, i]
        height = np.linspace(0, max(y[-1], .005), rows)
        j = np.minimum(np.searchsorted(y, height), len(y)-1)
        projected[:, i] = rock[j, i]
    return np.maximum(.001, columns[-1]), projected


def profiles(b):
    rng = np.random.default_rng(4981)
    u = (np.arange(2048)+.5)/2048
    az = (u-.5)*360
    def distance(bearing):
        return abs((az-bearing+180) % 360-180)

    peaks = [(-180, 1), (-154, 8), (-140, 14), (-127, 5), (-104, 13),
             (-78, 8), (-56, 9), (-45, 16), (-37, 11), (-30, 14), (-25, 8),
             (-22, 9), (-13, 1), (-10, .3), (1, 3), (11, 7), (15, 6),
             (21, 13), (23, 11), (29, 17), (37, 9), (51, 13), (66, 7),
             (80, 10), (93, 7), (103, 13), (120, 8), (139, 10), (166, 2), (180, 1)]
    heights = np.tan(np.radians(np.interp(az, *zip(*peaks))))
    high, summit = alpine(rng, heights, 256)
    mid, foothill = alpine(rng, .092+.068*noise(rng, u, 0, 17, 1), 128)
    low, glacier = alpine(rng, .066+.041*noise(rng, u, 0, 42, 1), 128, True)
    gap = distance(-10)
    west = ramp(8, 30, distance(170))
    high = (.6+180*high)*ramp(2.7, 13, gap)*(.04+.96*west)
    debris = .61*noise(rng, u, 0., 97, 1)+.23*noise(rng, u, 0., 300, 1)
    mid = (.864+4.8*ramp(.7, 5.95, gap)+ramp(1.8, 6., gap)*debris
           +ramp(5., 24., gap)*(90*mid-4.5))*(.18+.82*west)
    low = (.24+39*low*ramp(11., 34., gap))*(.11+.89*west)
    pack_rings(b, [low, mid, high, np.zeros_like(u)])
    b.png('summits', np.concatenate([glacier, foothill, summit]))
