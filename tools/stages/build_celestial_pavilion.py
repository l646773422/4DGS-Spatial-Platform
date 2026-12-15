"""Moon court. Six single-column canopies with swept tiled corners over an ink lake."""
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from scenery import Build, V, X, Y, Z, at, frame, np, tau, pi, sin, cos

b=Build('celestial-pavilion')
for name,m,r,em in [('Deck',.19,.28,0),('Serpentine',.18,.36,0),('Ormolu',.77,.32,0),
                    ('Slate',.25,.51,0),('Glow',.48,.21,2.0)]:
    b.material(name,m,r,em)

ink,slate,tile,stone='112334','354654','284252','54757a'
jade,ivory,bronze,gold,leaf='315a67','8aa69c','9e6838','d6a760','ffdc8c'
deck=b.add('Moonstone','Deck',0)
basin=b.add('Lotus','Serpentine',0)
beads=b.add('Collar','Ormolu',1)
halo=b.add('Inlay','Glow',1)
islands=b.add('Path','Serpentine',2)
bases=b.add('Plinths','Serpentine',2)
stem=b.add('Vermilion','Slate',3)
fret=b.add('Filigree','Ormolu',3)
pendant=b.add('Chimes','Glow',3)
roofs=b.add('Pagodas','Slate',4)
ridge=b.add('Spines','Ormolu',4)
trim=b.add('Lanterns','Glow',4)
arcs=b.add('Bridges','Slate',5)
posts=b.add('Balusters','Serpentine',5)
rail=b.add('Coping','Ormolu',5)
# A thick translucent-looking greenstone core. The engraving and the dance
# contact layer stay on the top surface, with no decals fighting the stone.
deck.disk(2.398,0,ivory)
basin.rail([(1.68,-.27),(1.89,-.27),(2.07,-.235),(2.34,-.114),
            (2.424,-.043),(2.424,-.013),(2.398,0)],jade,128,closed=False)
basin.rail([(.01,-.27),(.01,-.32),(1.74,-.32),(1.89,-.266)],stone,96,closed=False)
for r,y,w,h in [(2.424,-.033,.016,.015),(2.336,-.125,.036,.033),(1.87,-.284,.12,.034)]:
    beads.band(r,y,w,h,gold,n=112)
halo.band(2.423,-.014,.01,.005,leaf,n=128)
# Overlapping lobes in relief. Each cast petal tapers to one gilded apex.
for i in range(32):
    a=tau*i/32
    pts=[at(r,y,a+.094*j) for r,y,j in [
         (1.9,-.295,0),(2.15,-.212,-.77),(2.4,-.059,-.79),(2.434,-.043,0),
         (2.4,-.059,.79),(2.15,-.212,.77),(2.333,-.174,0)]]
    basin.mesh(pts,[(j,(j+1)%6,6) for j in range(6)],jade if i%2 else stone)
    for j in [1,5]:
        beads.beam(pts[0],pts[j],.011,bronze)
        beads.beam(pts[j],pts[3],.012,gold)
    beads.beam(pts[0],pts[6],.019,gold)
    beads.beam(pts[6],pts[3],.014,bronze)

# Intermittent stepping stones. Leave both the reflection and the back-lit
# gap behind the soloist completely free of architectural detail.
for side in [-1,1]:
    for i in range(10):
        a=side*(.94+i*.115)
        p=at(3.17+.317*i,-.323+.009*sin(i*1.41),a)
        r=.193+i*.0091
        islands.rail([(r,-.12),(r,-.028),(r-.022,0)],slate,12,center=p,closed=False)
        islands.mesh([p]+[p+at(r-.022,0,tau*j/12) for j in range(12)],
                     [(0,(j+1)%12+1,j+1) for j in range(12)],jade if i%3 else stone)

def canopy(origin,a):
    # Four roofs meet at a shared pyramidal ridge. Roof rows lift as a
    # quadratic, and turn upwards again along the diagonal flying eaves.
    for side in range(4):
        u,_,w=frame(a+side*pi/2)
        def at_tile(x,t):
            z=.115+1.335*t
            h=4.49-1.36*t+.396*t*t+.517*abs(x)**3*t**2
            return origin+Y*h+(x*u+w)*z
        cols,rows=10,5
        verts=[at_tile(2*i/cols-1,j/rows) for j in range(rows+1) for i in range(cols+1)]
        faces=[]
        for j in range(rows):
            for i in range(cols):
                k=j*(cols+1)+i
                faces.append((k,k+cols+1,k+cols+2,k+1))
        roofs.mesh(verts,faces,tile)
        roofs.mesh([p-.088*Y for p in verts],[tuple(reversed(f)) for f in faces],ink)
        # Fold the soffit around the edge and carry the gold lip up the tips.
        for i in range(cols):
            x=2*i/cols-1
            p,q=at_tile(x,1),at_tile(x+2/cols,1)
            roofs.beam(p-Y*.043,q-Y*.043,.07,slate,depth=.098)
            ridge.beam(p+.01*Y,q+.01*Y,.042,gold,depth=.022)
            # The fascia hides the inner wall of this recessed inlay.
            # Keep the underside and outer lip, omit sealed internal triangles.
            lip=w*.038
            trim.mesh([p+lip-.067*Y,p+lip-.076*Y,q+lip-.076*Y,q+lip-.067*Y,
                       p-.076*Y,q-.076*Y],[(0,1,2,3),(1,4,5,2)],leaf)
            if i%2 and i<cols-1:
                for j in range(3):
                    s=at_tile(x,j/3);e=at_tile(x,(j+1)/3)
                    roofs.beam(s+.015*Y,e+.015*Y,.041,slate,depth=.033)
        for j in range(5):
            p=at_tile(1,j/5)
            q=at_tile(1,(j+1)/5)
            ridge.beam(p+Y*.042,q+Y*.042,.086,bronze,depth=.074)
        tip=at_tile(1,1)
        ridge.beam(tip,tip+(w+u)*.105+Y*.222,.068,gold,depth=.045)
        chime=tip-Y*.41
        ridge.pipe(tip,chime,.009,bronze,4,False)
        ridge.rail([(.065,-.089),(.061,-.04),(.027,0),(.003,.012)],gold,8,center=chime,closed=False)
        trim.pipe(chime-Y*.109,chime-Y*.289,.011,leaf,5)
    ridge.rail([(.186,4.43),(.195,4.51),(.064,4.543),(.135,4.677),(.027,4.8),(.004,4.99)],
               gold,10,center=origin,closed=False)
    trim.band(.148,4.49,.095,.021,leaf,center=origin,n=12)

for i in range(6):
    a=tau*(i+.5)/6
    p=at(7.4,0,a)
    axes=u,_,w=frame(a)
    for y,side,h in [(-.265,1.206,.48),(.01,1.10,.093),(.129,.97,.145),(.232,1.04,.078)]:
        bases.box(p+Y*y,(side,h,side),stone if y<.05 else slate,axes,bevel=.032)
    for level,width in [(-.217,1.217),(-.048,1.176),(.25,1.05)]:
        fret.box(p+Y*level,(width,.022,width),bronze,axes,bevel=.01)
    for j in range(4):
        f=frame(a+pi*.5*j)
        q=p+f[2]*.604-Y*.208
        bases.box(q,(.78,.235,.021),ink,f,bevel=.05)
        fret.box(q+f[2]*.018,(.204,.204,.026),gold,f,bevel=.073)
        bases.box(q+f[2]*.035,(.162,.162,.017),jade,f,bevel=.058)
    fret.rail([(.364,.25),(.364,.325),(.28,.339),(.215,.47),(.206,.564)],bronze,16,center=p,closed=False)
    stem.rail([(.205,.274),(.184,2.52),(.217,3.3)],'412426',24,center=p,closed=False)
    for y,r,h in [(.48,.217,.027),(.539,.21,.012),(2.59,.208,.037),(2.725,.227,.115),
                  (2.897,.233,.025),(3.071,.287,.093)]:
        fret.band(r,y,.049,h,gold if h<.05 else bronze,n=16,center=p)
    for j in range(4):
        axis=frame(a+j*tau/4)
        v=axis[0]
        fret.pipe(p+v*.207+Y*.539,p+v*.198+Y*2.62,.008,bronze,4,False)
        # Cross-grain corbels and stacked wooden brackets, not a floating roof.
        q=p+v*.38
        stem.beam(p+Y*2.91,p+Y*3.49+v*.95,.098,ink,depth=.14)
        fret.beam(p+Y*2.862,p+Y*3.43+v*.965,.043,bronze)
        stem.box(q+Y*3.225,(.22,.24,.16),slate,axis)
        fret.box(q+Y*3.373,(.35,.067,.267),gold,axis)
        stem.box(p+v*.915+Y*3.456,(.13,.111,1.93),ink,axis)
        pendant.beam(p+v*.984-axis[2]*.91+Y*3.425,p+v*.984+axis[2]*.91+Y*3.425,.016,leaf)
    for j in range(4):
        side=.49+.212*j
        stem.box(p+Y*(3.077+.147*j),(side,.15,side),ink if j%2 else slate,axes)
    canopy(p,a)

# Twin shallow moon bridges receding along the two sides of the lake.
for sign in [-1,1]:
    def path(x,side):
        return V((sign*(11.04+side*.91),.76-1.194*x*x,x*8.37))
    for side in [-1,1]:
        last=None
        for i in range(13):
            t=i/6-1
            p=path(t,side)
            posts.box(p+Y*.27,(.134,.54,.134),stone)
            posts.box(p+Y*.566,(.17,.072,.17),ivory)
            if last is not None:
                arcs.beam(last-Y*.186,p-Y*.186,.31,slate,depth=.4)
                rail.beam(last+Y*.442,p+Y*.442,.079,bronze,depth=.08)
                posts.beam(last+Y*.16,p+Y*.16,.073,stone,depth=.106)
                if side==1:arcs.beam(last-X*(sign*.91)-Y*.091,p-X*(sign*.91)-Y*.091,1.8,ink,depth=.16)
            last=p

def sky(a,e):
    fog=np.exp(-((e+.02)/.153)**2)
    out=fog[:,:,None]*np.array([.133,.267,.36])+np.array([.014,.029,.045])
    for heading,pitch,w,h,color in [(-1.8,.12,.095,.1,(13.,10.1,5.67)),
            (-1.94,.53,.66,.26,(.52,1.14,1.98)),(.35,.91,.4,.45,(.29,.53,.95))]:
        out+=np.exp(-((a-heading)/w)**2-((e-pitch)/h)**2)[:,:,None]*color
    for j in range(8):
        spot=np.exp(-(2*np.sin((a-tau*j/8)*.5)/.053)**2-((e-.13)/.143)**2)
        out+=spot[:,:,None]*np.array([4.,1.9,.43])
    return out

b.environment(sky)
b.area((-3.4,5.5,-8),(0,0,0),4.8,'accff6',1510)
b.area((1.2,6.8,2.5),(0,0,0),5,'bdd8f1',473)
for sign in [-1,1]:
    b.area((3.9*sign,2,-2.8),(5*sign,2,-6.2),2,'ffbe64',165)
b.finish([((0,1.6,4.2),(0,1.14,0),72),((0,4.4,8.12),(0,.63,0),78),
          ((-5.3,1.28,-3.6),(0,1.39,.75),84)])
