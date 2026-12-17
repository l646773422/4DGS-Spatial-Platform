"""Seamless micro-relief, reflectance and gloss for stage metalwork and stone."""
import struct, zlib
import numpy as np
from scipy.ndimage import gaussian_filter

FAMILIES={
    'Ormolu':'chased','Copper':'chased','Titanium':'brushed','Nickel':'brushed',
    'Obsidian':'glass','Carbon':'glass','Magnetite':'brushed','Basalt':'basalt',
    'Enamel':'glass','Serpentine':'jade','Slate':'basalt','Cobalt':'jade','Lacquer':'lacquer'
}


def rgb_png(path, image):
    def chunk(tag,data):
        return struct.pack('>I',len(data))+tag+data+struct.pack('>I',zlib.crc32(tag+data))
    raw=np.uint8(np.clip(np.rint(255*image),0,255))
    pixel_rows=b''.join(b'\x00'+row.tobytes() for row in raw)
    path.write_bytes(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',image.shape[1],image.shape[0],8,2,0,0,0))+
                     chunk(b'IDAT',zlib.compress(pixel_rows,6))+chunk(b'IEND',b''))


def tiles(root, family, size=512):
    rng=np.random.default_rng(1393+sum(map(ord,family)))
    v,u=np.indices((size,size))/size
    def grain(width):
        a=gaussian_filter(rng.standard_normal(u.shape),width,mode='wrap')
        return a/max(a.std(),1e-8)
    def stroke(distance,width):
        return np.exp(-(distance/width)**2)
    fine=grain(.72)
    cloud=grain(26)
    silk=grain((.84,12))
    relief=.072*fine
    albedo=.94+.016*cloud
    gloss=.88+.026*fine
    metallic=.986+cloud*.005
    if family=='chased':
        # Double fillet around an embossed eight-petal rosette, curled volutes between medallions.
        x=(u*4)%1-.5
        y=(v*4)%1-.5
        a=np.arctan2(y,x)
        r=np.hypot(x,y)
        edge=.275+.081*np.cos(a*8)
        shape=stroke(r-edge,.013)+.7*stroke(r-edge*.79,.009)+.82*stroke(r-.415,.012)
        shape+=stroke(r-.068,.014)+.78*stroke(r-.455,.008)+.6*stroke(np.hypot(.5-abs(x),.5-abs(y))-.103,.015)
        relief+=1.38*shape+.071*silk
        albedo+=.05*shape+.013*silk
        gloss-=.19*shape+.04*silk
    if family=='brushed':
        relief+=.18*silk+.081*grain((1.5,39))
        albedo+=.033*silk
        gloss+=.09*silk
    if family=='glass':
        cuts=np.zeros_like(u)
        for _ in range(90):
            a=rng.uniform(-3.14,3.14)
            x=(u-rng.random()+.5)%1-.5
            y=(v-rng.random()+.5)%1-.5
            cuts+=stroke(x*np.cos(a)+y*np.sin(a),.0011)*stroke(x*np.sin(a)-y*np.cos(a),rng.uniform(.014,.068))
        relief=relief*.38-.52*cuts
        gloss+=.24*cuts+.059*cloud
        albedo+=.047*cuts
    if family=='basalt':
        pits=np.maximum(grain(1.3)-1.49,0)
        relief+=.27*grain(2.1)-.87*pits
        albedo+=.029*fine-.23*pits
        gloss+=.13*pits
    if family=='lacquer':
        # Long wood fibres below a translucent lacquer, rubbed through at tiny pores.
        grain_axis=grain((29,1.5))+.32*grain((12,.62))
        pores=np.maximum(grain((4,.6))-1.42,0)
        bands=np.sin(2*np.pi*u*19+1.32*cloud+.27*grain_axis)
        relief=.085*grain_axis+.032*fine+.06*bands-.31*pores
        albedo=.88+.052*cloud+.023*grain_axis+.026*bands-.079*pores
        gloss=.91+.064*cloud+.03*grain_axis+.12*pores
    if family=='jade':
        vein=stroke(grain(39)+.32*grain(9)+.081*grain(2),.093)
        relief+=.29*vein+.125*grain(3)
        gloss+=.044*cloud-.147*vein
        albedo+=.07*vein+.02*cloud
    def slope(axis):
        return (np.roll(relief,1,axis)-np.roll(relief,-1,axis))*.66
    normal=np.stack([slope(1),-slope(0),np.ones_like(u)],axis=2)
    normal/=np.linalg.norm(normal,axis=2,keepdims=True)
    tint={'chased':[1,.975,.914],'jade':[.95,1,.98]}.get(family,[1,1,1])
    return {'normal':.5+.5*normal,'base':albedo[:,:,None]*np.array(tint),
            'mr':np.stack([np.ones_like(u),gloss,metallic],axis=2)}


def generate(root, family):
    for slot,pixels in tiles(root,family).items():
        rgb_png(root/(family+'-'+slot+'.png'),pixels)

