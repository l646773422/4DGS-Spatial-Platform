"""Meridian. A calibrated observation instrument suspended at the armillary centre."""
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from scenery import Build,V,X,Y,Z,at,frame,np,pi,tau,sin,cos

b=Build('cyber-observatory')
for name,m,r,em in [('Deck',.48,.2,0),('Titanium',.78,.27,0),('Enamel',.49,.34,0),
                    ('Copper',.73,.32,0),('Glow',.14,.187,2.3)]:
    b.material(name,m,r,em)
dark,navy,steel,silver,white='10131f','20334c','65758b','adbfd3','ecdac5'
gold,copper,burnt='dda266','b46b40','df4b1b'
ice,hot,amber='96eaff','ffa857','ff6d25'
top=b.add('Planisphere','Deck',0)
plate=b.add('Vernier','Titanium',0)
pips=b.add('Chronograph','Glow',0)
lower=b.add('Crankcase','Enamel',1)
gear=b.add('Escapement','Copper',1)
power=b.add('Charger','Glow',1)
outrigger=b.add('Pontoons','Titanium',2)
solar=b.add('Gimbals','Enamel',2)
flash=b.add('Beacons','Glow',2)

# Machined lip and recessed registers. Radius 2.34 m is the boundary of the
# live map shader. Two rows of narrow apertures lie below a pale enamel dial.
top.disk(2.34,0,navy,128)
plate.rail([(2.31,-.081),(2.53,-.081),(2.548,-.028),(2.499,.014),
            (2.362,.014),(2.339,-.005),(2.31,-.005)],silver,128)
pips.band(2.39,.015,.012,.003,hot,n=128)
lower.rail([(1.034,-1.48),(1.26,-1.32),(1.62,-1.276),(2.12,-.706),
            (2.525,-.502),(2.546,-.147),(2.493,-.069)],navy,n=80,closed=False)
lower.disk(1.44,-1.31,dark,64)
# Annular cutaway for the orange power rail. A separate annular groove
# receives the inspection light on the underside of the housing.
power.band(2.544,-.155,.013,.041,amber,n=96)
gear.band(2.38,-.56,.14,.086,copper,n=80)
gear.band(1.285,-1.314,.11,.214,steel,n=64)
power.band(1.331,-1.326,.031,.039,ice,n=64)
lower.rail([(.35,-1.53),(.34,-1.28),(1.061,-1.28),(1.063,-1.53)],dark,n=64)
power.band(.81,-1.533,.125,.011,hot,n=48)
for i in range(24):
    a=tau*i/24
    axes=u,v,w=frame(a)
    def q(x,y,r):return at(r,y,a)+u*x
    # Different socket keys every 90 degrees establish orientation in VR.
    plate.band(2.496,.019,.107,.026,navy if i%6 else burnt,
               n=5,start=a-.119,end=a+.119)
    for side in (-1,1):
        lug=q(side*.179,.027,2.466)
        plate.pipe(lug,lug+Y*.011,.021,silver,6)
        if not i%3:
            plate.beam(q(side*.262,-.029,2.453),q(side*.262,-.113,2.562),.05,gold)
    pips.box(q(0,.035,2.486),(.082,.004,.02),hot if i%3==0 else ice,axes)
    # Curved crown divided into replaceable cartridges.
    lower.band(2.512,-.355,.178,.23,white if i%3 else steel,bevel=.036,
               n=4,start=a-.111,end=a+.111)
    plate.box(q(0,-.336,2.603),(.276,.087,.039),dark,axes)
    pips.box(q(-.04,-.335,2.627),(.117,.018,.013),hot if i%6 else ice,axes)
    if i%2:continue
    for s in (-1,1):
        gear.beam(q(s*.159,-.573,2.374),q(s*.162,-1.328,1.44),.084,silver,depth=.113)
        gear.pipe(q(s*.092,-.612,2.344),q(s*.092,-1.34,1.44),.031,copper,n=6)
    lower.box(q(0,-.652,2.092),(.38,.197,.51),burnt if i%6 else navy,axes,bevel=.05)
    power.box(q(0,-.672,2.35),(.104,.055,.024),hot,axes)

# An instrument cradle, with exposed truss and three pairs of stabilising
# motors. No walkable bridge intersects the artist or the rotating armillary.
for i in range(6):
    a=tau*i/6+pi/6
    axes=u,v,w=frame(a)
    def q(x,y,r):return at(r,y,a)+u*x
    for s in (-1,1):
        outrigger.beam(q(s*.162,-.583,2.22),q(s*.253,-1.06,4.05),.149,steel,depth=.19)
        outrigger.beam(q(s*.215,-1.23,1.59),q(s*.247,-1.22,4.15),.109,silver,depth=.156)
        for j in range(3):
            lo=q(s*.209,-1.21,2.22+j*.591)
            hi=q(s*.187,-.7-j*.14,2.46+j*.591)
            outrigger.beam(lo,hi,.047,copper)
            outrigger.beam(hi,lo-w*.591,.047,steel)
    solar.box(q(0,-1.067,3.95),(.94,.547,1.164),navy,axes,bevel=.128)
    solar.box(q(0,-.814,3.88),(.661,.134,.895),white,axes,bevel=.052)
    solar.box(q(0,-.739,3.88),(.532,.052,.616),dark,axes)
    for j in range(5):
        outrigger.box(q(0,-.705,3.664+j*.11),(.426,.066,.036),silver,axes)
    for side in (-1,1):
        p=q(side*.458,-.982,4.115)
        outrigger.pipe(p-u*.109,p+u*.109,.294,steel,12)
        solar.pipe(p-u*.128,p+u*.128,.219,burnt,12)
        flash.pipe(p+u*.129*side,p+u*.141*side,.136,hot,12)
        flash.box(q(side*.317,-.766,4.28),(.044,.017,.178),ice,axes)
    # Interrupted circular track. Stagger panels and cooling fins.
    a0,a1=a+.108,a+pi/3-.108
    outrigger.band(4.17,-1.09,.254,.182,steel,n=12,start=a0,end=a1)
    flash.band(4.142,-.992,.042,.019,ice,n=12,start=a0,end=a1)
    for j in range(3):
        centre=a0+(a1-a0)*(j+.5)/3
        solar.band(4.34,-1.06,.336,.237,white if j==1 else navy,
                   n=4,start=centre-.114,end=centre+.114)
        for k in range(5):
            az=centre+(k-2)*.038
            outrigger.box(at(4.327,-.932,az),(.033,.023,.21),steel,frame(az))
        flash.box(at(4.491,-.917,centre),(.47,.023,.031),amber if j==1 else hot,frame(centre))

if not b.args.preview or (Path(__file__).parent/'observatory_rings.py').exists():
    from observatory_rings import build
    build(b)

def sky(a,e):
    # Broad blue planetary albedo and a narrow, amber solar arc. These are
    # lighting lobes only. The visible globe is rendered in binocular space.
    res=np.zeros(a.shape+(3,))+np.array([.026,.035,.056])
    arc=-.41+.19*np.cos(a+.5)
    glow=np.exp(-((e-arc)/.18)**2)
    res+=glow[:,:,None]*np.array([.286,.7,1.24])
    edge=np.exp(-((e-arc+.063)/.018)**2)
    res+=edge[:,:,None]*np.array([1.7,2.1,4.])
    for az,el,w,h,color in [(-1.94,.214,.463,.18,(1.85,2.11,3.04)),(-2.1,.344,.051,.08,(61,36,18)),
            (-.62,.08,.061,.74,(4.,6.,9.)),(.937,.3,.42,.237,(2.4,.94,.39)),(2.54,.73,.247,.68,(1.38,2.,3.38))]:
        res+=np.exp(-((a-az)/w)**2-((e-el)/h)**2)[:,:,None]*color
    return res

b.environment(sky)
b.area((-9,5.6,-7),(0,0,0),4.7,'ffd59c',2390)
b.area((5,.9,-6),(0,0,0),3.6,'a6c7ff',1640)
b.area((-1,6,1.2),(0,0,0),6.1,'cae7ff',673)
b.area((-3,-4,4.5),(0,-.6,0),2.7,'ffb372',931)
b.finish([((0,1.35,4.35),(0,1.32,0),75),((3.1,4.3,4.2),(0,.7,-.87),85),
          ((-3,.017,-3.51),(0,-.28,.19),79)])
