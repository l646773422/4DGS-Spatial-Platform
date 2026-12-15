"""Three gimballed meridian circles, in stage metres, Y up."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from scenery import Build, V, Y, sin, cos, tau

CENTER = Y*1.12
# Radius and plane slopes: y-1.12 = sx*x + sz*z. The main sightline to the
# planet passes between A and B, with the elevator's upper station above both.
ORBITS = ((6.9,.51,.448),(8.6,-.496,-.441),(10.3,-.167,.472))
GUN, BLACK, NAVY = '47586c', '192333', '243649'
PEARL, ICE, STEEL = 'd4dad8', 'b3c4cc', '768898'
BRASS, RUST, ORANGE = 'b88355', '704531', 'c55e26'
SIGNAL, PILOT, LOW = 'ff9348', '6bdbff', '91542d'


def instrument(b,index,slopes):
    radius,sx,sz=slopes
    suffix='ABC'[index]
    zone=3+index
    alloy=b.add('Meridian'+suffix,'Titanium',zone)
    marks=b.add('Dial'+suffix,'Glow',zone)
    shuttle=b.add('Carriage'+suffix,'Copper',zone) if index!=1 else None
    n=V((-sx,1,-sz)).normalized()
    u=V((1,sx,0)).normalized()
    w=u.cross(n)
    basis=(u,n,w)
    count=(8,10,12)[index]
    scale=(1,.92,1.13)[index]
    tone=(PEARL,STEEL,ICE)[index]
    handed=1 if index==0 else -1

    def axis(a):
        return u*cos(a)+w*sin(a),n,w*cos(a)-u*sin(a)

    def point(a,h=0,depth=0):
        return CENTER-axis(a)[2]*(radius-depth)+n*h

    def rail(profile,color,segments=100,**kw):
        alloy.rail([(radius+d*scale,h*scale) for d,h in profile],color,n=segments,
                   center=CENTER,axes=basis,**kw)

    def foil(batch,a,b,lo,hi,d,color,segments=1):
        # A thin inlaid strip on a cylindrical face, tessellated along
        # the circle so it never recedes into the machined track.
        vertices=[]
        for j in range(segments+1):
            t=a+(b-a)*j/segments
            vertices.extend([point(t,lo*scale,d*scale),point(t,hi*scale,d*scale)])
        batch.mesh(vertices,[(i,i+2,i+3,i+1) for i in range(0,2*segments,2)],color)

    # Recessed measurement drum and independent shoulder rails. Split
    # sectors expose the blackened backing and countersunk bearing joints.
    rail([(-.129,-.173),(.081,-.173),(.14,-.117),(.14,.117),
          (.081,.173),(-.129,.173)],NAVY)
    for side in (-1,1):
        lo=.184*side-.031
        hi=.184*side+.031
        rail([(-.184,lo),(.072,lo),(.072,hi),(-.184,hi)],tone)
    for i in range(count):
        a=tau*i/count
        step=tau/count
        start,end=a+.058,a+step-.058
        # Individual counterweights on the outer circumference.
        rail([(.137,-.096),(.196,-.096),(.196,.096),(.137,.096)],
             GUN if i%3 else RUST,6,start=start,end=end)
        # One broken power trace, with quiet stretches between contacts.
        foil(marks,start,end,-.106,-.092,.145,SIGNAL if i%4==index else LOW,10)
        foil(marks,start,start+.068,.065,.101,.145,PILOT if i%3==0 else SIGNAL,3)
        foil(alloy,start+.078,end,.084,.108,.143,BRASS,10)
        for j in range(1,18):
            t=a+step*j/18
            if not start+.003<t<end-.003:
                continue
            length=.087 if j==9 else .061 if j%3==0 else .029
            width=(.012 if j%3==0 else .005)/radius
            foil(alloy,t-width,t+width,-.066,-.066+length,.15,PEARL if j%3==0 else STEEL)
        # Paired latches and ceramic breaker blocks.
        for j in (-1,1):
            t=a+step*.5+j*.068
            center=point(t,.21*j*scale,.047*scale)
            alloy.box(center,(.146,.078,.28),ORANGE if j==1 and i%3==0 else GUN,axis(t))
            alloy.box(center+axis(t)[2]*.154,(.081,.053,.032),ICE,axis(t))

    def bearing(batch,a,outer=False):
        tangent,normal,inward=axis(a)
        base=point(a,.721*handed if outer else 0,0)
        def block(dx,h,d,size,finish,bevel=0):
            batch.box(base+dx*tangent+h*normal+d*inward,size,finish,axis(a),bevel)
        def puck(dx,h,d,r,length,color,sides=8,target=None):
            p=base+dx*tangent+h*normal+d*inward
            (target or batch).pipe(p,p+inward*length,r,color,sides)
        block(0,0,.0,(.59,.536,.428),GUN if not outer else RUST,.071)
        block(0,0,.219,(.485,.425,.026),BLACK,.078)
        for side in (-1,1):
            block(side*.299,0,.008,(.094,.484,.452),tone)
            block(side*.299,0,.239,(.057,.263,.027),GUN if not outer else BRASS)
            block(0,side*.269,.012,(.377,.052,.41),STEEL)
            block(0,side*.297,.089,(.131,.033,.217),ORANGE)
        puck(0,0,.227,.19,.048,BRASS,12)
        puck(0,0,.274,.153,.024,NAVY,12)
        puck(0,0,.297,.091,.044,ICE,10)
        puck(0,0,.34,.051,.017,RUST if outer else PILOT,8,batch if outer else marks)
        for j in range(4):
            angle=j*tau/4+.785398
            puck(.239*cos(angle),.215*sin(angle),.231,.022,.022,PEARL,5)
        if not outer:
            for side in (-1,1):
                marks.box(base+tangent*(side*.299)+inward*.256,(.019,.172,.009),SIGNAL,axis(a))

    for i in range(count):
        a=tau*i/count
        if i%2==0:
            bearing(alloy,a)
        else:
            p=point(a)
            alloy.box(p,(.37,.468,.373),GUN,axis(a),.063)
            alloy.box(p+.193*axis(a)[2],(.245,.296,.027),ICE,axis(a),.041)
            alloy.box(p+.211*axis(a)[2],(.144,.266,.017),RUST,axis(a))
            marks.box(p+.223*axis(a)[2],(.029,.189,.009),SIGNAL if i%3 else PILOT,axis(a))

    # Each moving carriage travels on a separate race beyond the fixed
    # trunnions. The offset opposite the ring plane leaves a running gap.
    if shuttle:
        # The copper flange has 24 mm of radial and 18 mm of axial
        # engagement with the polished shoulder. Its outer lip meets the
        # carriage shoes even at the midpoint of each polygon segment.
        lip=.233*handed
        rail([(.048,lip-.036),(.304,lip-.036),(.304,lip+.036),(.048,lip+.036)],BRASS,72)
        for a in (.23+index*.72,.23+index*.72+tau*.5):
            bearing(shuttle,a,True)
            tangent,normal,inward=axis(a)
            hub=point(a,.721*handed)
            for side in (-1,1):
                carriage=hub+tangent*(side*.184)
                shuttle.box(carriage-normal*(handed*.226)-inward*.273,
                            (.15,.575,.167),BRASS,axis(a),.057)
                shuttle.box(carriage-normal*(handed*.169)-inward*.077,
                            (.155,.195,.392),GUN,axis(a))
                shuttle.pipe(carriage-normal*(handed*.30),carriage+normal*(handed*.385),
                             .044,STEEL,n=8)


def build(b):
    for index,slopes in enumerate(ORBITS):
        instrument(b,index,slopes)


if __name__=='__main__':
    check=Build('observatory-rings-check')
    if not check.args.preview:
        raise SystemExit('Run with --preview --no-render for the isolated geometry check.')
    check.material('Titanium',.78,.27)
    check.material('Copper',.73,.32)
    check.material('Glow',.12,.35,1.2)
    build(check)
    check.finish([((0,1.35,4.35),(0,1.32,0),72)])

