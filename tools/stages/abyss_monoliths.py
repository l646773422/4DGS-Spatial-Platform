"""Split columnar basalt, with an inlaid assay and suspended cleavage planes."""
import sys
from pathlib import Path
from random import Random

sys.path.insert(0, str(Path(__file__).resolve().parent))
from scenery import V, Y, at, frame, tau, sin, cos

# Angle, distance, local lower and upper ends, section radius. The two near
# the centre line are deliberately offset in height as well as in depth.
POSITIONS = (
    (.405, 10.7, -3.76, 8.76, 1.06), (.687, 13.14, -2.48, 5.44, 1.22),
    (1.134, 9.73, -3.21, 9.64, 1.05), (1.439, 12.24, -4.23, 6.43, 1.28),
    (1.889, 10.47, -2.04, 7.79, 1.13), (2.171, 13.26, -3.75, 9.08, 1.36),
    (2.622, 9.29, -2.38, 5.49, .97), (2.966, 11.94, -3.22, 8.82, 1.26),
    (-.393, 12.27, -2.88, 5.73, 1.14), (-.702, 9.92, -4.03, 9.47, 1.05),
    (-1.042, 13.15, -3.85, 7.54, 1.36), (-1.531, 10.75, -2.24, 5.32, 1.07),
    (-1.901, 12.69, -3.67, 8.32, 1.24), (-2.273, 9.66, -3.79, 5.92, .98),
    (-2.681, 12.19, -1.96, 9.61, 1.21), (-2.974, 9.57, -3.77, 6.52, .94)
)
ROCK = ('17242e', '24333f', '13212b', '1d3038', '293843', '202d3b')
GOLD, RUST, OXIDE = 'af7949', '795039', '4e3830'
JADE, DEEP, ORE = '58d4b0', '338570', 'b48755'
# Viewed from inside the court, the first edge is the flat face that
# receives the metal inscription. The rest are cut at unequal angles.
SECTION = [(-.48, .71), (.42, .71), (.86, .42), (.98, -.13), (.47, -.68),
           (-.13, -.82), (-.73, -.51), (-.89, .21)]


def loft(batch, rings, color, caps=True):
    n = len(rings[0])
    faces = []
    for j in range(len(rings)-1):
        for i in range(n):
            a, b = j*n+i, j*n+(i+1)%n
            # Fix the diagonal for each cleaved, non-planar facet.
            faces.extend([(a,b,b+n), (a,b+n,a+n)])
    if caps:
        m = n*(len(rings)-1)
        faces.extend([tuple(reversed(range(n))), tuple(range(m,m+n))])
    batch.mesh([p for row in rings for p in row], faces, color)


def pillar(stone, rune, index, data):
    a, radius, bottom, top, r = data
    rng = Random(14291+index*271)
    rand = rng.uniform
    x, _, z = frame(a+rand(-.22,.22))
    origin = at(radius,0,a)
    up = Y+x*rand(-.041,.041)+z*rand(-.024,.024)

    def point(u,h,v):
        return origin+x*(r*u)+up*h+z*(r*v)

    def ring(y,scale=1,slope=0,broken=0,dx=0):
        return [point(scale*u+dx,y+u*slope+broken*rand(-1,1),scale*v) for u,v in SECTION]

    # Core and floating crown share a slanted fracture. The copper lining
    # under the cap remains visible from floor height.
    mount = rand(.59,1.69)
    seam = top-rand(1.27,1.78)
    skew = rand(.36,.72)*(-1 if index%2 else 1)
    # Clamp the shoulder heights before varying their tilt. On the
    # shortest columns the geometric planes must still occur in order.
    seam=max(seam,mount+2.2+abs(skew))
    seam=min(seam,top-.97-.42*abs(skew))
    foot=min(bottom+rand(1.4,1.87),mount-2.08)
    shaft = [ring(bottom,.34,-.21,.13,.19),ring(foot-.5,.74,-.17,.12,.12),
             ring(foot,.942,.14,.12),ring(mount-1.54),ring(mount+1.52),
             ring(seam-.31,.978,skew*.74,.09),ring(seam,.935,skew)]
    loft(stone,shaft,ROCK[index%len(ROCK)])
    loft(stone,[ring(seam+.14,.91,skew),ring(seam+.31,.956,skew),
                ring(top-.431,.82,skew*.67,.137),ring(top,.45,skew*.5,.131,-.17)],'263845')
    loft(stone,[ring(seam+.115,.83,skew),ring(seam+.15,.88,skew)],RUST)
    loft(rune,[ring(seam+.019,.696,skew),ring(seam+.091,.696,skew)],DEEP,False)
    # Two thin, discontinuous assay collars follow the irregular perimeter.
    for side in (-1,1):
        y = mount+side*1.47
        loft(stone,[ring(y-.076,.985),ring(y-.049,1.036),
                    ring(y+.052,1.036),ring(y+.077,.985)],OXIDE,False)
        loft(stone,[ring(y-.009,1.04),ring(y+.012,1.04)],GOLD,False)
        for j in (0,2,6):
            u,v = SECTION[j]
            p,q = SECTION[(j+1)%len(SECTION)]
            def edge(t,h):
                return point((u+(p-u)*t)*1.046,y+h,(v+(q-v)*t)*1.046)
            rune.mesh([edge(.23,-.014),edge(.77,-.014),edge(.77,.014),edge(.23,.014)],
                      [(0,1,2,3)],JADE if j==0 else DEEP)

    # Intergrown, vertically striated sister crystals with independent
    # fractures. A subset of the shorter ends has detached into suspension.
    def shard(u,v,y0,y1,width,n,color,tilt):
        h=y1-y0
        phase=rand(0,tau)
        corners=[(sin(tau*i/n+phase)*rand(.81,1.13),cos(tau*i/n+phase)*rand(.8,1.19)) for i in range(n)]
        rows=[]
        for height,scale,noise in [(0,.32,.026),(.135,.89,.034),(.64,1,.068),(.89,.92,.041),(1,.44,.045)]:
            rows.append([point(u+width*du*scale+tilt*(height-.5),
                               y0+h*(height+noise*rand(-1,1)),v+width*dv*scale)
                         for du,dv in corners])
        loft(stone,rows,color)
    for j,(u,v) in enumerate([(-.83,.14),(.87,.08),(-.58,-.55),(.47,-.61),(-.83,-.31),(.66,.48)]):
        lo=bottom+rand(.08,2.48)
        hi=top-rand(.23,2.31)
        shard(u,v,lo,hi,rand(.168,.35),6 if j<4 else 5,ROCK[(index+j+1)%len(ROCK)],rand(-.11,.13))
    for j in (-1,1):
        sy=rand(bottom+.44,top-2.39)
        shard(j*rand(1.33,1.49),rand(-.5,.4),sy,sy+rand(.7,1.68),rand(.084,.179),5,'354452',rand(-.28,.31))

    def face(u,y,depth=.768):
        return point(u,mount+y,depth)

    # Mortised plate with bevelled bronze lip and a diamond-shaped emerald.
    def profile(w,h,d):
        return [face(u,v,d) for u,v in [(-w,-h+.22),(-w*.32,-h),(w*.34,-h),(w,-h+.22),
                                          (w,h-.22),(w*.32,h),(-w*.32,h),(-w,h-.22)]]
    loft(stone,[profile(.266,1.31,.694),profile(.267,1.32,.738),profile(.238,1.27,.759)],RUST)
    loft(stone,[profile(.218,1.247,.758),profile(.2,1.224,.766)],'10252a')
    center = .38 if index%3 else -.24
    def diamond(width,height,depth):
        return [face(u,center+y,depth) for u,y in [(0,-height),(width,0),(0,height),(-width,0)]]
    loft(stone,[diamond(.204,.39,.765),diamond(.156,.305,.803)],GOLD)
    loft(rune,[diamond(.112,.249,.804),diamond(.069,.14,.84)],JADE)

    def etch(path,width,ink,depth=.773):
        for (u,v),(p,q) in zip(path,path[1:]):
            d=max(.0001,((q-v)**2+(p-u)**2)**.5)
            du,dv=(q-v)*width/d,(u-p)*width/d
            rune.mesh([face(u+du,v+dv,depth),face(p+du,q+dv,depth),
                       face(p-du,q-dv,depth),face(u-du,v-dv,depth)],[(0,1,2,3)],ink)
    for side in (-1,1):
        h=center+side*.423
        etch([(0,h),(0,side*.91),(.103*side,side*1.03),(0,side*1.155)],.011,JADE)
        etch([(-.07*side,h),(-.07*side,side*.873)],.006,DEEP)
        etch([(-.165,side*.88),(-.165,side*.19)],.009,ORE)
        for j in range(3+index%4):
            y=side*(.66+.069*j)
            etch([(.082,y),(.162,y+.034*side)],.009,JADE if j==0 else DEEP)
        stone.beam(face(side*.306,-1.12,.732),face(side*.306,1.12,.732),.063,OXIDE,up=z,depth=.072)
        rune.beam(face(side*.306,-.94,.777),face(side*.306,.49+.13*side,.777),.018,DEEP,up=z,depth=.012)


def build(b):
    for j, suffix in enumerate('ABCD'):
        zone=4+j%2
        stone=b.add('Monolith'+suffix,'Basalt',zone)
        rune=b.add('Rune'+suffix,'Glow',zone)
        for index in range(j,len(POSITIONS),4):
            pillar(stone,rune,index,POSITIONS[index])


if __name__=='__main__':
    from scenery import Build
    check=Build('monolith-check')
    if not check.args.preview:
        raise SystemExit('Run this geometry check with --preview --no-render')
    check.material('Basalt',.52,.34)
    check.material('Glow',.1,.4,1.3)
    build(check)
    check.finish([((0,1.6,4.4),(0,1.12,0),66)])

