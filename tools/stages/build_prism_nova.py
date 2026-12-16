"""Prism Nova. A black nickel arena constructed in six independently revealed zones."""
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from scenery import Build, V, Matrix, X, Y, Z, at, frame, np, tau, pi, sin, cos

b=Build('prism-nova')
for name,metal,rough,lux in [('Deck',.61,.21,0),('Obsidian',.52,.27,0),
        ('Nickel',.79,.31,0),('Carbon',.59,.45,0),('Glow',.1,.25,3.6),
        ('Video',.31,.35,.52),('Crystal',.74,.16,0)]:
    b.material(name,metal,rough,lux)

ink,black,steel,titanium,chrome,bronze='181d2a','0e121e','394256','626e85','a9bcd8','af8357'
ice,violet,honey,blue='a7ecff','9373ff','ffbf7b','5275ff'
deck=b.add('Mirror','Deck',0)
plinth=b.add('Dais','Obsidian',0)
race=b.add('Racetrack','Glow',0)
stairs=b.add('Access','Nickel',1)
aisle=b.add('Aisle','Glow',1)
towers=b.add('Wings','Carbon',2)
spectrum=b.add('Meters','Glow',2)
cases=b.add('Carriers','Nickel',3)
video=b.add('Ribbon','Video',3)
pixels=b.add('Edge','Glow',3)
bridge=b.add('Bridge','Nickel',4)
gate=b.add('Orrery','Nickel',4)
gate_lights=b.add('Orbit','Glow',4)
iris=b.add('Iris','Crystal',4)
roof=b.add('Grid','Nickel',5)
rig=b.add('MovingHeads','Carbon',5)
spots=b.add('Optics','Glow',5)
bowl=b.add('Gallery','Carbon',5)
audience=b.add('Balcony','Glow',5)

# Circular deck. Three distinct profiles show exposed fillets, shadow gaps
# and the edge of the floating top from the wings and under-stage views.
deck.disk(3.193,0 if b.args.premiere else -.009,'34394e',144)
plinth.band(3.175,-.063,.066,.094,steel,.014,n=144)
plinth.rail([(2.52,-.159),(3.14,-.159),(3.18,-.12),(3.18,-.026),(2.52,-.026)],ink,n=120)
for k in range(3):
    r=3.2+k*.375
    y=-.03-.171*k
    if k:
        plinth.rail([(r-.49,y-.116),(r+.013,y-.116),(r+.013,y-.026),(r-.009,y-.003),(r-.49,y-.003)],steel,n=84)
    plinth.band(r-.064,y-.116,.151,.087,black,n=96)
    race.rail([(r+.017,y-.017),(r+.017,y+.003),(r-.003,y+.003)],ice if not k else blue,n=120,closed=False)
    for i in range(24):
        t=tau*i/24
        start=t+.019
        end=t+tau/24-.014
        plinth.band(r+.002,y-.081,.037,.083,steel if i%4 else titanium,n=3,start=start,end=end)
        race.rail([(r+.023,y-.078),(r+.023,y-.062)],violet if (i+k)%3 else honey,n=2,start=start,end=start+.077,closed=False)
        if k==1:
            plinth.box(at(r+.037,y-.081,t),(.034,.061,.034),bronze,frame(t))
plinth.disk(4.1,-.55,black)
stairs.rail([(3.92,-.69),(14.9,-.69),(14.9,-.58),(3.92,-.58)],ink,n=96)
for r in (4.32,5.8,8.62):
    stairs.band(r,-.561,.118,.039,steel,n=96)
    aisle.rail([(r+.044,-.53),(r+.022,-.53)],blue if r>5 else ice,n=96,closed=False)
for i in range(18):
    t=tau*(i+.5)/18
    if min(t,tau-t)<.46:continue
    stairs.box(at(5.6,-.553,t),(.38,.034,2.78),steel,frame(t))
    for side in (-1,1):
        aisle.box(at(5.6,-.529,t)+side*.145*frame(t)[0],(.011,.009,2.28),violet,frame(t))

# Dual banks of vertical speaker resonators. The core glass is animated in metres.
for sign in (-1,1):
    for i in range(12):
        t=sign*(1.002+.079*i)
        u,v,w=axes=frame(t)
        r=6.91-.43*sin(i*pi/11)
        h=1.96+1.1*cos(i*.46)+.79*(i/11)
        base=at(r,-.54,t)
        towers.box(base+Y*(h/2),(.37,h,.52),ink,axes,.052)
        towers.box(base+Y*(h/2)+w*.28,(.302,h-.16,.066),titanium,axes)
        towers.box(base+Y*(h/2)+w*.33,(.24,h-.22,.05),black,axes)
        for j in range(3):
            spectrum.box(base+w*.365+u*(j-1)*.073+Y*h*.51,(.041,h-.36,.018),
                         (blue,ice,violet)[j],axes)
        for dy in (.14,h-.16):
            towers.box(base+Y*dy+w*.26,(.396,.054,.107),chrome,axes)
        towers.box(base+Y*h,(.43,.12,.575),steel,axes,.035)

# Twelve true opaque LED cabinets on a 270 degree arc. The gap at zero
# preserves a quiet silhouette under the rotating orrery.
for i in range(12):
    a=(1 if i>5 else -1)*(.496+(abs(i-5.5)-.5)*.341)
    u,v,w=axes=frame(a)
    r=9.4+(.55 if i in (5,6) else 0)
    h=5.06+1.12*cos(a*4.8)+.45*(i%2)
    foot=-.503
    width=3.02
    o=at(r,foot+h/2,a)
    cases.box(o,(width,h,.32),ink,axes,.17)
    cases.box(o-w*.231,(width-.27,h-.3,.2),steel,axes,.118)
    cases.box(at(r,-.532,a),(width+.06,.114,.87),steel,axes)
    for s in (-1,1):
        p=o+u*s*(width/2-.094)
        cases.box(p,(.16,h+.06,.513),steel,axes,.043)
        cases.box(p+w*.283,(.078,h-.32,.073),chrome,axes)
        pixels.box(p+w*.327,(.022,h-.41,.016),violet if i%3 else ice,axes)
        cases.box(o+Y*s*(h/2-.07),(width-.29,.126,.456),titanium,axes)
        for side in (-1,1):
            p=o+u*(width/2-.25)*side+Y*s*(h/2-.19)
            cases.box(p+w*.212,(.23,.24,.096),bronze,axes,.04)
        rail=o+u*s*1.07-w*.36
        cases.box(rail+Y*(3.7-(foot+h/2)),(.14,8.4,.19),steel,axes)
        pixels.box(o+Y*s*(h/2-.079)+w*.258,(2.45,.026,.017),blue,axes)
    # Width is slightly tapered at the crown. Fractional UVs address the
    # cabinet, while the world position determines choreography.
    for j,(lo,hi) in enumerate(((.18,h-.89),(h-.82,h-.19))):
        points=[at(r,foot+y,a)+u*(x*(1.362-.036*y/h))+w*.214 for x,y in [(-1,lo),(1,lo),(1,hi),(-1,hi)]]
        video.mesh(points,[(0,1,2,3)],'4a48a5',[(0,0),(1,0),(1,1),(0,1)])
    for j in range(5):
        cases.box(o-w*.394+Y*(j-2)*.78,(width-.58,.058,.084),titanium,axes)
        pixels.box(o+Y*(h/2-.859)+w*.214+u*(j-2)*.607,(.37,.019,.018),ice,axes)

# The elevated double ring has two orthogonal drive axes, separate bearings,
# counterweights and illuminated breaks. Back and side faces are solid.
origin=V((0,1.96,-9.13))
for k,(r,body,strip,angle) in enumerate(((2.282,gate,gate_lights,.04),(2.084,iris,iris,-.28))):
    axes=tuple(Matrix.Rotation(angle,3,'Y')@q for q in (X,Z,-Y))
    u,v,w=axes
    body.band(r,0,.105,.18,titanium,.022,n=96,center=origin,axes=axes)
    for sign in (-1,1):
        strip.band(r-.047,.106*sign,.025,.022,ice if k==0 else violet,n=96,center=origin,axes=axes)
    for i in range(24):
        a=tau*i/24
        if k==0:
            body.band(r+.085,0,.078,.12,bronze if i%6==0 else steel,n=3,start=a+.018,end=a+.22,center=origin,axes=axes)
            strip.band(r+.09,.087,.026,.02,honey if i%6==0 else blue,n=2,start=a+.038,end=a+.19,center=origin,axes=axes)
        p=origin+(u*sin(a)-w*cos(a))*(r-.11)
        body.box(p,(.019,.193 if i%3==0 else .068,.158),chrome,
                 (u*cos(a)+w*sin(a),u*sin(a)-w*cos(a),v))
for sign in (-1,1):
    pivot=origin+X*sign*2.489
    bridge.pipe(pivot-X*.244,pivot+X*.24,.232,titanium,12)
    bridge.pipe(pivot-X*.09,pivot+X*.09,.267,bronze,12)
    for z in (-.46,.46):
        q=V((3.07*sign,-.54,-9.16+z))
        bridge.beam(pivot,q,.123,titanium)
        bridge.beam(pivot-X*sign*.078,q+X*.39*sign,.041,bronze)
        bridge.beam(pivot+X*.055*sign,q+X*.055*sign,.028,chrome)
    bridge.box(V((sign*3.07,-.51,-9.16)),(.73,.24,1.86),ink,bevel=.066)


# Recessed portico on a stepped service bridge.
for j in range(4):
    landing=V((0,-.54+j*.108,-6.88-j*.474))
    width=8.51-j*.52
    stairs.box(landing,(width,.136,.57),ink,bevel=.042)
    stairs.box(landing+Y*.034+Z*.296,(width-.043,.051,.04),titanium)
    for sign in (-1,1):
        aisle.box(landing+Y*.051+Z*.327+X*sign*(width/2-.98),(1.79,.018,.018),ice if j==3 else blue)
for side in (-1,1):
    for j in range(6):
        p=V((side*(3.4+j*.151),-.551,-9.39+j*.315))
        h=1.28+.24*j
        bridge.box(p+Y*(h*.5),(.094,h,.18),steel)
        pixels.box(p+Y*(h*.5)+Z*.101,(.026,h,.01),honey)
# Suspended trusses with alternating triangulated braces.
for k,(r,h) in enumerate(((6.15,7.65),(8.79,8.45))):
    for dr,dh in ((-.21,-.17),(.21,-.17),(0,.244)):
        roof.band(r+dr,h+dh,.061,.061,titanium,n=72)
    spots.band(r-.2,h-.224,.032,.028,blue if k else violet,n=96)
    for i in range(36):
        a=tau*i/36
        for s in (-1,1):
            roof.beam(at(r+.21*s,h-.17,a),at(r,h+.244,a+pi/36),.047,steel)
            roof.beam(at(r,h+.244,a+pi/36),at(r+.21*s,h-.17,a+tau/36),.047,steel)
        if i%4==2:
            roof.pipe(at(r,h+.19,a),at(r,11.4,a),.025,black,4,False)
for i in range(12):
    a=(i+.5)*tau/12
    u,v,w=axes=frame(a)
    pos=at(6.15,6.85,a)
    roof.beam(at(6.15,7.81,a),at(8.79,8.53,a),.083,titanium)
    rig.box(pos+Y*.496,(.943,.21,.562),steel,axes,.068)
    rig.box(pos+Y*.657,(.512,.162,.39),black,axes)
    for side in (-1,1):
        q=pos+u*.37*side
        rig.box(q+Y*.2,(.113,.53,.259),titanium,axes,.045)
        rig.pipe(q-u*.086,q+u*.086,.136,steel,8)
    axis=(at(2.61,.04,a)-pos).normalized()
    rig.pipe(pos-.38*axis,pos+axis*.082,.295,ink,12)
    for j in range(3):
        q=pos-axis*(.318-j*.072)
        rig.pipe(q,q+axis*.028,.312,steel,10,False)
    rig.pipe(pos+.07*axis,pos+.165*axis,.255,titanium,12)
    spots.pipe(pos+.16*axis,pos+.18*axis,.224,ice if i%3 else violet,10)
    for s in (-1,1):
        p=at(8.48,7.82,a)+u*s*.726
        rig.box(p,(1.07,.39,.395),ink,axes,.071)
        for j in range(4):
            q=p+w*.23+u*(j-1.5)*.224
            spots.box(q,(.153,.14,.021),ice if j%2 else blue,axes)

# Vistas behind and above the cabinets, open at the front. Three tiers
# of lit catwalks avoid a flat backdrop when the spectator walks around.
for k in range(3):
    r=12.8+1.77*k
    h=.5+2.58*k
    bowl.rail([(r-.95,h-.34),(r+1.27,h-.34),(r+1.27,h+1.8),(r-.28,h+.22),(r-.95,h+.18)],steel,n=60)
    for j in range(3):
        audience.rail([(r-.98,h-.206+j*.156),(r-.98,h-.252+j*.156)],blue if j!=1 else violet,n=56,closed=False)
    for i in range(24):
        a=tau*i/24
        bowl.box(at(r-.54,h+.56,a),(.056,.856,.11),titanium,frame(a))
        audience.box(at(r-.624,h+.86,a),(.35,.063,.051),honey if i%6==0 else ice,frame(a))
    bowl.band(r-.54,h+.99,.062,.049,titanium,n=52)

def sky(a,e):
    result=np.zeros(a.shape+(3,))
    result[:]=(.015,.02,.048)
    for heading,tilt,width,height,color in [
        (-.05,.45,.05,.52,(4.,7.,12.)),(pi-.3,.18,.062,.55,(7.,3.,11.)),
        (-pi/2,.4,.352,.028,(2.7,1.5,9.)),(.87,.62,.32,.068,(11.,6.,3.)),
        (-2.28,.35,.38,.086,(3.,6.,14.)),(2.15,.9,.11,.46,(7.,11.,18.)),
        (.45,-.007,.4,.015,(8.,3.,12.))]:
        q=np.exp(-(2*np.sin((a-heading)*.5)/width)**2-((e-tilt)/height)**2)
        result+=q[:,:,None]*color
    result+=np.exp(-((e-.08)/.044)**2)[:,:,None]*np.array([.15,.21,.74])
    return result

b.environment(sky)
b.area((-3.8,5.9,3.1),(0,0,0),3.5,'d5edff',850)
b.area((4.8,4.5,-2.5),(0,1,0),2.6,'a987ff',920)
b.area((-.2,4.6,-7.7),(0,1,0),2.1,'748bff',700)
b.area((-.5,9,3.6),(0,4,-5),5.3,'ffcf99',625)
b.finish([((0,1.6,4.2),(0,1.14,0),72),((4.7,3.3,6.2),(0,1.74,-1),89),
          ((-5.3,1.28,-3.6),(0,1.39,.75),84)])

