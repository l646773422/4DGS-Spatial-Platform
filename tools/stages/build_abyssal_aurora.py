"""The fault. A suspended faceted sanctuary and a well of light below sea level."""
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from scenery import Build, V, X, Y, Z, at, frame, np, tau, pi, sin, cos

b=Build('abyssal-aurora')
for name,m,r,em in [('Deck',.51,.17,0),('Basalt',.52,.34,0),('Magnetite',.69,.245,0),
                    ('Cobalt',.42,.339,0),('Glow',.13,.24,2.23)]:
    b.material(name,m,r,em)
jet,ink,coal,stone,metal='0a1220','162438','1e3141','354958','899993'
ore,azure,sea,ice,ember='a1714b','4981fb','36e8c4','a8ffff','ffab5c'
deck=b.add('Astrolith','Deck',0)
armor=b.add('Cradle','Magnetite',0)
seam=b.add('Asterisms','Glow',0)
prism=b.add('Fault','Cobalt',1)
edge=b.add('Channels','Glow',1)
arches=b.add('Vault','Basalt',2)
lintel=b.add('Fillets','Magnetite',2)
wells=b.add('Signals','Glow',2)
fangs=b.add('Canticle','Cobalt',3)
fin=b.add('Keels','Magnetite',3)
glows=b.add('Intaglio','Glow',3)

def blade(part,rings,color,n=6,offset=.0):
    pts=[]
    for p,rx,rz,slope in rings:
        for j in range(n):
            a=tau*j/n+offset
            pts.append(p+V((rx*sin(a),slope*sin(a),-rz*cos(a))))
    last=(len(rings)-1)*n
    fs=[tuple(range(n)),tuple(reversed(range(last,last+n)))]
    for i in range(len(rings)-1):
        for j in range(n):
            u,v=i*n+j,i*n+(j+1)%n
            fs.append((u,u+n,v+n,v))
    part.mesh(pts,fs,color)

# A single 12-sided top. Twelve folded keystones leave long, dark gaps
# between the upper floor and the suspended mass below.
deck.disk(2.46,0,coal,n=12)
armor.rail([(2.21,-.285),(2.445,-.15),(2.493,-.105),(2.493,-.036),(2.46,0)],stone,12,closed=False)
armor.rail([(.007,-.32),(1.9,-.32),(2.27,-.275)],ink,12,closed=False)
seam.band(2.494,-.052,.009,.009,sea,n=12)
for i in range(12):
    a=tau*(i+.5)/12
    axes=u,_,w=frame(a)
    def q(x,y,r):return at(r,y,a)+u*x
    def slab(part,levels,color):
        pts=[q(x,y,r) for y,r,s in levels for x in (-s,s)]
        n=len(levels)*2
        fs=[tuple(range(0,n,2)),tuple(reversed(range(1,n,2)))]
        for j in range(0,n,2):
            h=(j+2)%n
            fs.append((j,j+1,h+1,h))
        part.mesh(pts,fs,color)
    slab(prism,[(-.11,2.382,.55),(-.22,2.48,.53),(-.79,1.96,.37),(-1.04,1.41,.18),(-.32,1.71,.29)],coal)
    slab(armor,[(-.115,2.394,.427),(-.219,2.497,.398),(-.48,2.26,.146),(-.275,2.29,.291)],ink)
    for side in [-1,1]:
        p=q(side*.493,-.185,2.455);r=q(side*.288,-.76,2.0)
        edge.beam(p,r,.016,sea if i%3 else azure)
        armor.beam(q(side*.517,-.172,2.441),q(side*.322,-.8,1.959),.042,metal)
        armor.beam(r,q(side*.166,-1.02,1.485),.034,ore)
    for j in range(6):
        p=q((j-2.5)*.054,-.19,2.475)
        armor.box(p,(.024,.148,.071),stone,axes)
        seam.box(p-w*.038,(.011,.008+.005*(j%3),.005),ice,axes)
    # Radial keels only appear at floor level or below, keeping the main
    # camera lanes clear enough for a free-flying audience.
    base=at(2.06,-.655,a)
    depth=1.25+.48*cos(3*a)
    blade(prism,[(base-Y*depth-w*.327,.04,.03,.03),(base-Y*.5,.197,.16,.08),(base,.23,.24,0)],stone,5,a)
    edge.pipe(base-Y*.03-w*.226,base-Y*depth-w*.327,.015,azure,5)
    for j in range(3):
        p=at(2.45,-.3-.096*j,a)
        armor.box(p,(.29,.055,.125),metal if j==0 else ink,axes)
        edge.box(p-w*.065,(.095,.012,.02),ember if j==0 else azure,axes)

# Two distant broken colonnades descend into the gorge. Graded tiers and
# intermittent veins provide depth cues when looking over the edge.
for i in range(32):
    a=tau*i/32
    if min(i,32-i)<3:continue
    axes=frame(a)
    r=9.86+1.52*cos(a*3)
    top=-1.41+.49*cos(a*5)
    p=at(r,top,a)
    blade(arches,[(p-Y*9,.28,.61,.16),(p-Y*.31,.76,.86,.116),(p,.63,.65,.112)],ink,6,a)
    lintel.box(p+Y*.08,(.8,.137,1.),coal,axes)
    wells.beam(p+axes[2]*.72-Y*.69,p+axes[2]*.72-Y*(3.6+2*sin(a*5)),.037,azure)
    if i%3==0:
        lintel.box(p+Y*.138,(.39,.052,.58),ore,axes)
        wells.box(p+Y*.18,(.3,.034,.28),ember,axes)
    for j in range(3):
        k=i-.41+j*.333
        v=at(4.43+.19*cos(k*1.35),-1.16+.274*sin(k*.86),tau*k/32)
        lintel.box(v,(.56,.094,.91),ink if j else coal,axes,bevel=.045)
        wells.box(v+axes[2]*.455,(.415,.018,.014),sea,axes)
for i in range(21):
    a=tau*i/21
    r=5.3+.25*cos(a*6)
    p=at(r,-.88+.39*sin(a*4),a)
    blade(arches,[(p-Y*5.7,.07,.15,.03),(p-Y*.21,.43,.91,.09),(p,.38,.71,.07)],jet,5,a)
    for j in range(3):
        lintel.box(p-Y*(.36+.197*j),(1.01,.047,1.31),stone,frame(a))

# Lower sacrificial well and two halves of a shattered ogive. One shaft of
# light shoots between them. Avoid painting lines through the dancer's face.
well=V((0,-1.35,-7.15))
blade(arches,[(well-Y*10,.22,.22,0),(well-Y*1.4,1.21,1.21,0),
              (well-Y*.25,1.66,1.66,0),(well,1.60,1.60,0)],coal,12)
for j in range(4):
    lintel.band(1.52-j*.11,-.18-j*.225,.142,.06,stone,n=12,center=well)
    wells.band(1.43-j*.126,.009,.033,.009,ice,n=12,center=well)
for sign in [-1,1]:
    for j in range(4):
        def p(x,y,z=0):return V((sign*(x+j*1.15),y,z-7.79+j*.42))
        top=4.24-j*.87
        c=p(2.12,-2.14)
        d=p(3.96,top)
        blade(fangs,[(p(2.21,-7.4),.41,.35,0),(c,.741,.87,.158),
           (p(2.76,.51-j*.31),.58,.69,sign*.355),(d-Y*.75,.378,.42,sign*.64),
           (d,.14,.14,sign*.33)],stone if j==0 else coal,6)
        for k in range(3):
            lo=p(1.54+k*.151,-2.21,.73)
            hi=p(3.67+k*.128,top-.4+k*.134,.27)
            mid=p(2.21+k*.117,.54-j*.31,.615)
            for v,w in [(lo,mid),(mid,hi)]:
                fin.beam(v,w,.058,ore if k==0 else metal,depth=.084)
                glows.beam(v+Z*.064,w+Z*.064,.018,sea if k!=1 else ice)
        for k in range(5):
            q=p(2.54+.095*k,-.51+k*.31-j*.32,.716)
            fin.box(q,(.56+.077*k,.083,.14),ink)
            glows.box(q+Z*.078,(.172,.016,.026),ember if k==1 else sea)
        for k in range(4):
            z=p(3.02+k*.16,top-2.32+k*.31,.675)
            blade(fin,[(z-Y*.161,.006,.007,0),(z,.083,.049,0),(z+Y*.216,.008,.01,0)],ore,4)
    # A deep stepped angle, visible between the stone pillars on lateral views.
    for j in range(10):
        v=V((sign*(2.25+.23*j),-1.09-.176*j,-3.9-.382*j))
        fin.box(v,(1.01,.237,.476),coal,bevel=.064)
        glows.box(v+Y*.092+Z*.243,(.813,.025,.016),azure)
        for side in [-1,1]:
            fin.box(v+side*X*.438+Y*.14,(.078,.097,.426),stone)

from abyss_monoliths import build
build(b)

def sky(a,e):
    res=np.zeros(a.shape+(3,))+np.array([.004,.009,.024])
    for side in [1,-1]:
        wave=.72+.39*np.sin(2*a+.7*side)+.08*np.cos(a*5)
        q=np.exp(-((e-wave)/.18)**2)*(.66+.33*np.cos(a*3))
        res+=q[:,:,None]*np.array([.055,.84,.635] if side==1 else [.146,.232,.67])
    for direction,span,color in [(-pi/2,.103,(3.74,18.,16.)),(1.6,.21,(1.3,1.8,4.2)),(.41,.053,(5.,2.,.6))]:
        res+=np.exp(-((a-direction)/span)**2-((e-.28)/.71)**2)[:,:,None]*color
    return res

b.environment(sky)
b.area((0,3,-6.9),(0,0,0),3,'91ffea',1870)
b.area((0,1,-7.52),(.1,1.6,-10),2,'95dcfb',1750)
b.area((-3,6,2),(0,0,0),5,'837fc8',672)
b.area((1,1,-4.3),(0,-2,-7.35),2,'b3fcef',482)
b.finish([((0,1.1,4.4),(0,1.45,0),75),((3.1,5.3,7.85),(0,1,-1),84),
          ((-4.6,1.63,-3.81),(0,1.25,1.29),87)])
