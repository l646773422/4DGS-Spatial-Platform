"""Mineral pigment, lamp-black, spalling and efflorescence, in physical wall coordinates."""
import numpy as np
from natural_bake import bitmap, channels, grid, height_normal, noise, ramp, sample


def blend_normal(*samples):
    n = sum(scale*(tex*2-1) for tex, scale in samples)
    return .5+.5*n/np.linalg.norm(n, axis=2)[:, :, None]


def murals(b):
    rng = np.random.default_rng(937401)
    plaster = b.sources['clay_plaster']
    cracks = b.sources['sandstone_cracks']
    ground = bitmap(plaster['nor_gl'])
    rough = bitmap(plaster['Rough'])[:, :, 0]
    fault = bitmap(cracks['nor_gl'])
    relief = bitmap(cracks['Displacement'])[:, :, 0]
    u, v = grid(1024)
    def grain(scale, persistence):
        return sum(noise(rng, u, v, scale*2**(i+1), scale*2**i)*persistence**i for i in range(7))
    chips = grain(13, .67)
    age = grain(4, .63)
    fissure = ramp(.6, .32, relief)
    # The lead-white mask follows the ink boundaries of the unweathered
    # painting. Preserve the outline where a flesh tone meets the lotus.
    wall = bitmap(b.output/'pipa.png')
    skin = np.linalg.norm(wall-np.asarray([203, 152, 117])/255, axis=2)
    white = 1.-ramp(.012, .044, skin)
    exposure = ramp(-1.14, .64, age+.35*chips)
    oxide = (white[:, 0::2]+white[:, 1::2])*.5*(.58+.42*exposure)
    wear = .79*fissure+.63*chips+.31*age-.43*(rough-.5)
    peel = ramp(.35, .711, wear)
    smoke = ramp(-.5, 1.3, age+.47*chips+.3*grain(7, .73))
    salts = ramp(-.31, .92, grain(8, .72)+.45*chips)*(.78+.22*rough)
    # Smoke diffuses along the wall, salts wick out through damp plaster.
    # Keep the sharp edges of the spalled chips and the pigment stencil.
    for r in (1, 2, 4, 4):
        for axis in (0, 1):
            smoke = .25*(2*smoke+np.roll(smoke, r, axis)+np.roll(smoke, -r, axis))
            salts = .25*(2*salts+np.roll(salts, r, axis)+np.roll(salts, -r, axis))
    decay = channels(peel, oxide, smoke, .067+.92*salts)
    b.png('decay', np.round(decay*31)/31)
    b.png('clay-normal', blend_normal((ground, 1.), (fault, .67), (height_normal(-peel, 1.8), .76)))
    # Separate brush wear from large areas that reveal the substrate. This
    # makes the fine scratches survive mip filtering without black halos.
    u, v = grid(2048, 1024)
    p = sample(wear, u, v)
    tooth = sample(rough, u*2, v)
    grit = noise(rng, u, v, 2039, 1009)
    powder = .42*ramp(.23, 1.21, p+.44*grit)
    undercoat = np.array([.639, .484, .361])
    rgb = wall*(1.-powder[:, :, None])+undercoat*powder[:, :, None]
    fading = .966+.136*grit+.19*(tooth-.5)+.057*sample(age, u, v)
    b.png('mineral', rgb*fading[:, :, None])


def pavement(b):
    slab = b.sources['old_sandstone_02']
    blocks = b.sources['sandstone_blocks_08']
    face = b.sources['worn_rock_natural_01']
    u, v = grid(1024)
    # Sample the interior of one block to avoid introducing mortar seams in sand.
    dx = .233+.28*u
    dy = .436+.102*v
    grains = sample(bitmap(blocks['Diffuse']), dx, dy)
    dust = sample(bitmap(blocks['nor_gl']), dx, dy)
    b.png('pavement', bitmap(slab['Diffuse'])*[1.15, 1.136, 1.21])
    b.png('pavement-normal', bitmap(slab['nor_gl']))
    arm = bitmap(slab['arm'])
    ao = arm[:, :, 0]
    variance = arm[:, :, 1]**2
    for r in (1, 2, 3):
        for axis in (0, 1):
            ao = .25*(2*ao+np.roll(ao, r, axis)+np.roll(ao, -r, axis))
            variance = .25*(2*variance+np.roll(variance, r, axis)+np.roll(variance, -r, axis))
    b.png('pavement-mr', np.round(channels(ao, np.sqrt(variance), 0.)*31)/31)
    b.png('sand', grains)
    # A small fraction of windblown quartz sits in the weathered cliff relief.
    b.png('outcrop', bitmap(face['Diffuse'])*.84+grains*.16)
    b.png('outcrop-normal', blend_normal((bitmap(face['nor_gl']), 1.), (dust, .42)))


def material_library(b):
    murals(b)
    pavement(b)
    for name in ('Deck', 'Pavement', 'Petals'):
        b.finish_map(name, 'pavement', 'pavement-normal', 'pavement-mr')
    b.finish_map('Cliff', 'outcrop', 'outcrop-normal', 'pavement-mr')
    b.finish_map('Dust', 'sand', 'outcrop-normal', 'pavement-mr')
    for name in ('Fresco', 'Niche', 'Coffers', 'Roof', 'Silk', 'Relief'):
        b.finish_map(name, 'mineral', 'clay-normal', 'decay')
    b.finish_map('Gilt', 'mineral', 'clay-normal', 'decay', metal=.83, rough=.33)
    b.finish_map('Bronze', 'mineral', 'clay-normal', 'decay', metal=.65, rough=.37)
