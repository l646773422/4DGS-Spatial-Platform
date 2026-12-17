"""Twin double-eaved waterside pavilions. StageRoot metres, Y up, audience on +Z."""
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from scenery import Build, V, X, Y, Z, at, frame, np, tau, pi, sin, cos

b=Build('celestial-pavilion')
for finish,metal,rough,emission in [
    ('Deck',.08,.34,0),('Serpentine',.04,.49,0),('Ormolu',.74,.41,0),
    ('Slate',.08,.57,0),('Lacquer',.06,.43,0),('Glow',.22,.52,1.3)]:
    b.material(finish,metal,rough,emission)

deck=b.add('Moonstone','Deck',0)
rock=b.add('Basalt stairs','Slate',0)
curb=b.add('White marble','Serpentine',1)
wash=b.add('Concealed footlights','Glow',1)
fence=b.add('Cloud balustrade','Serpentine',1)
base=b.add('Waterside plinths','Serpentine',2)
pier=b.add('Abutments','Slate',2)
post=b.add('Vermilion','Lacquer',3)
beam=b.add('Frieze and lattice','Lacquer',3)
metal=b.add('Gilt joinery','Ormolu',3)
roof=b.add('Pan and roll tiles','Slate',4)
eaves=b.add('Rafters','Lacquer',4)
hip=b.add('Ridge ornaments','Ormolu',4)
gallery=b.add('Covered walks','Slate',5)
bench=b.add('Meirenkao','Lacquer',5)
ink,slate,tile='1b2731','435668','354b5b'
jade,marble,pale='556065','a3afaf','c6cac4'
red,vermilion,walnut,teal='662a23','914234','482722','24424a'
brass,bronze,amber='cc9b5b','83532e','ffbd73'

# Three treads. Recess the bronze light channel behind each overhanging nosing.
deck.disk(2.31,0,jade)
for level in range(3):
    r,h=2.46+.236*level,-.13*level
    rock.rail([(r-.038,h-.142),(r-.038,h-.062),(r-.024,h-.056),(r-.024,h-.038)],
              slate,96,closed=False)
    wash.rail([(r-.021,h-.079),(r-.021,h-.063)],amber,96,closed=False)
    curb.rail([(r-.02,h-.053),(r,h-.043),(r,h-.013),(r-.015,h),(r-.15,h)],
              marble if level==0 else jade,96,closed=False)
    if level:
        rock.rail([(r-.149,h),(r-.29,h)],slate,96,closed=False)
    for j in range(32):
        a=tau*(j+level*.5)/32
        rock.mesh([at(x,h+.0009,a+s*.00065) for x,s in
                   [(r-.016,-1),(r-.016,1),(r-.146,1),(r-.146,-1)]],[(0,3,2,1)],jade)

# Open carved stone panels only on the two flanks, leaving a view through to the water.
def stone_rail(sign):
    previous=None
    for i in range(7):
        a=sign*(.665+.206*i)
        p=at(2.528,-.13,a)
        axes=frame(a)
        fence.box(p+Y*.282,(.113,.56,.113),marble,axes,.012)
        fence.box(p+Y*.063,(.177,.126,.168),jade,axes,.019)
        fence.box(p+Y*.438,(.128,.049,.128),pale,axes)
        fence.box(p+Y*.506,(.158,.044,.158),pale,axes,.009)
        fence.rail([(.037,.528),(.075,.577),(.052,.626),(.008,.663)],
                   marble,8,center=p,closed=False)
        if previous is not None:
            for h,w,d,col in [(.112,.117,.092,jade),(.414,.09,.055,marble),(.462,.115,.047,pale)]:
                fence.beam(previous+Y*h,p+Y*h,w,col,depth=d)
            # Pierced diamond with a pair of short returns, solid in both eyes.
            q=(previous+p)*.5+Y*.273
            u=(p-previous).normalized()
            fence.rail([(.091,-.026),(.091,.026),(.067,.026),(.067,-.026)],
                       pale,8,center=q,axes=(u,u.cross(Y),-Y))
            for side in [-1,1]:
                corner=q+u*(side*.151)
                fence.beam(corner,q+Y*.133,.045,marble,depth=.034)
                fence.beam(corner,q-Y*.133,.045,marble,depth=.034)
                fence.beam(corner,q+u*(side*.21),.05,marble)
                fence.box(q+u*(side*.175),(.039,.245,.052),marble,axes)
        previous=p

# A cantilever on each shore and hooks tied to the beams. Lamp bodies and
# reflections share these suspension points in pavilion-lamps.js.
def hook(x,y,z,top):
    p=V((x,y,z))
    metal.pipe(p+Y*.263,V((x,top,z)),.009,bronze,5,False)
    metal.pipe(p+Y*.255,p+Y*.285,.025,brass,6)

def bank_lamp(sign):
    x,z=sign*2.56,-1.58
    p=V((x,0,z))
    base.box(p-Y*.113,(.295,.616,.295),jade,bevel=.036)
    base.box(p+Y*.19,(.335,.087,.335),marble,bevel=.022)
    post.pipe(p+Y*.22,p+Y*1.56,.053,walnut,8)
    metal.rail([(.082,.22),(.082,.289),(.061,.33),(.057,.42)],bronze,8,center=p,closed=False)
    metal.pipe(p+Y*1.49,p+Y*1.58,.065,brass,8)
    arm=p+Y*1.43
    beam.beam(arm+sign*X*.11,arm-sign*X*.5,.068,red,depth=.065)
    metal.beam(arm-Y*.24,arm-sign*X*.22,.03,brass)
    hook(sign*2.17,.94,z,1.43)

# The long rails lean out from a seated ledge. Interrupted openings align with the walks.
def railing(a,c,out,bays):
    u=(c-a)/bays
    for height,offset,w,d,col in [(.2,0,.075,.067,walnut),(.382,0,.29,.066,red),
                                  (.55,.047,.045,.038,walnut),(.762,.11,.081,.06,vermilion)]:
        q=Y*height+out*offset
        bench.beam(a+q,c+q,w,col,depth=d)
    for j in range(bays+1):
        p=a+j*u
        bench.box(p+Y*.17,(.064,.4,.064),walnut)
        bench.beam(p+Y*.365,p+out*.117+Y*.79,.053,red)
        if j==bays:break
        for side in [-1,1]:
            bench.beam(p+u*(.5+side*.32)+out*.05+Y*.55,p+u*.5+out*.11+Y*.755,.032,walnut)

def foot(p,height,width):
    base.rail([(width*1.62,-.014),(width*1.62,.071),(width*1.32,.104),
               (width*1.22,.173),(width,.201)],marble,10,center=p,closed=False)
    post.rail([(width,.20),(.92*width,height)],red,14,center=p,closed=False)
    for h in [.215,height-.33]:
        metal.pipe(p+Y*h,p+Y*(h+.034),width*1.03,bronze,9,False)

def bracket(p,axes,s):
    # Stacked dou blocks, transverse gong arms and diagonal ang under the purlins.
    u,_,v=axes
    for h,length,width,color in [(0,.26,.26,walnut),(.095,.58,.159,teal),(.197,.86,.165,red)]:
        beam.box(p+Y*h*s,(length*s,.104*s,width*s),color,axes)
        if h:beam.box(p+Y*h*s,(width*s,.106*s,length*s),color,axes)
    for axis in [u,v]:
        for sign in [-1,1]:
            end=p+axis*(sign*.32*s)
            beam.box(end+Y*(.16*s),(.125*s,.12*s,.125*s),vermilion,axes)
            metal.box(end+Y*(.224*s),(.137*s,.02*s,.137*s),brass,axes)
        beam.beam(p-Y*.032*s,p+axis*(.74*s)+Y*.39*s,.115*s,walnut,depth=.125*s)

def roof_face(axes,point,columns,rows,tiles):
    u,_,v=axes
    def grid(cols,bands,soffit):
        verts=[]
        faces=[]
        for j in range(bands+1):
            for i in range(cols+1):
                p=point(2*i/cols-1,j/bands)
                # Alternating pans and rolls share a continuous corrugated clay skin.
                verts.append(p+Y*(-.101 if soffit else .052*(i%2)*(.3+.7*j/bands)))
                if i*j:
                    k=j*(cols+1)+i
                    face=(k-cols-2,k-1,k,k-cols-1)
                    faces.append(tuple(reversed(face)) if soffit else face)
        if soffit:eaves.mesh(verts,faces,walnut)
        else:tiles.mesh(verts,faces,tile)
    grid(2*columns,rows,False)
    grid(10,2,True)
    for i in range(columns):
        x=2*i/columns-1
        a,c=point(x,1),point(x+2/columns,1)
        p=point(x+1/columns,1)
        eaves.mesh([a-Y*.135,c-Y*.135,c,p+Y*.052,a],[(0,1,2,3,4)],vermilion)
        hip.mesh([a+v*.004-Y*.098,c+v*.004-Y*.098,c+v*.004-Y*.079,a+v*.004-Y*.079],
                 [(0,1,2,3)],brass)
        tiles.mesh([p+v*.008+.056*(u*cos(tau*j/6)+Y*sin(tau*j/6)) for j in range(6)],
                   [(0,1,2,3,4,5)],'697985')
        if i%2==0:
            eaves.beam(point(x,.33)-Y*.113,a-Y*.145+v*.013,.079,red,depth=.067)

def canopy(center,upper):
    start,end=(.035,1.82) if upper else (.89,2.47)
    bottom=3.91 if upper else 2.82
    rise=1.06 if upper else .81
    for face in range(4):
        axes=frame(face*pi/2)
        u,_,v=axes
        def point(x,t):
            extent=start+(end-start)*t
            curl=(.46 if upper else .54)*abs(x)**3.1*t**1.85
            return center+(v+x*u)*extent+Y*(bottom+rise*(1-t)**1.68+curl)
        roof_face(axes,point,16 if upper else 22,4,roof)
        # One rolled ridge at each hip, shadow gap, then a curling bronze finial.
        for k in range(4):
            p=point(1,k/4);q=point(1,(k+1)/4)
            roof.beam(p+Y*.081,q+Y*.081,.154,slate,depth=.171)
            hip.beam(p+Y*.176,q+Y*.176,.075,bronze,depth=.044)
        tip=point(1,1)
        previous=tip+Y*.17
        for distance,height,width in [(.132,.248,.094),(.219,.363,.067),(.259,.496,.035)]:
            q=tip+(u+v)*distance+Y*height
            hip.beam(previous,q,width,brass,depth=1.36*width)
            previous=q
        bell=tip-Y*.364
        hip.pipe(tip-Y*.05,bell,.008,bronze,4,False)
        hip.rail([(.068,-.084),(.047,-.052),(.031,0),(.008,.019)],brass,7,center=bell,closed=False)
        hip.pipe(bell-Y*.052,bell-Y*.19,.01,bronze,4,False)

def pavilion(sign):
    center=V((sign*5.72,0,-7.8))
    for level,h,w,col in [(-.272,.39,3.83,jade),(-.082,.086,3.96,marble),
                          (.026,.14,3.67,jade),(.124,.083,3.87,pale)]:
        base.box(center+Y*level,(w,h,w),col,bevel=.025)
    for face in range(4):
        axes=frame(face*pi/2)
        u,_,v=axes
        p=center+v*1.36
        corner=p+u*1.36
        foot(corner+Y*.161,2.15,.121)
        bracket(corner+Y*2.22,axes,1.)
        for height,width,thickness,length,color in [
                (2.16,.19,.174,3.07,teal),(2.288,.18,.074,3.07,vermilion),
                (2.55,.22,.119,3.56,walnut),(2.659,.277,.102,3.91,red)]:
            beam.box(p+Y*height,(length,thickness,width),color,axes)
        for h in (2.085,2.229):
            metal.box(p+Y*h,(2.73,.017,.199),brass,axes)
        for j in range(-3,4):
            beam.box(p+u*(j*.32)+Y*2.412,(.045,.205,.091),red,axes)
            if j%2==0:metal.box(p+u*(j*.32)+Y*2.154,(.128,.084,.205),bronze,axes)
        for side in [-1,1]:
            beam.beam(p+side*u*1.3+Y*1.751,p+side*u*.912+Y*2.136,.109,red,depth=.077)
            beam.beam(p+side*u*1.3+Y*1.865,p+side*u*.74+Y*2.125,.097,walnut)
        if face%2==1:
            q=p+.22*v+Y*.164
            railing(q-u*1.548,q+u*1.548,v,6)
        # Clerestory tucked inside the upper roof, each bay divided by mullions.
        neck=center+v*.882
        beam.box(neck+Y*3.63,(1.93,.60,.161),teal,axes)
        for j in range(-4,5):
            beam.box(neck+v*.102+Y*3.64+u*(j*.206),(.044,.52,.066),vermilion,axes)
        for h in (3.51,3.794):
            metal.box(neck+Y*h,(2.02,.045,.253),bronze,axes)
        bracket(neck+u*.872+Y*3.522,axes,.72)
    canopy(center,False)
    canopy(center,True)
    hip.rail([(.165,4.91),(.196,5.014),(.092,5.07),(.132,5.145),
              (.092,5.22),(.031,5.276),(.006,5.512)],brass,12,center=center,closed=False)
    for dx,dz in [(-1.72,0),(0,1.72)]:
        hook(sign*(5.72+dx),2.06,-7.8+dz,2.93)

def walk(sign,z0,z1):
    center=V((sign*5.72,0,(z0+z1)*.5))
    length=z1-z0
    for h,d,w,col in [(-.153,.203,2.37,jade),(.024,.146,2.18,slate),(.128,.078,2.42,marble)]:
        base.box(center+Y*h,(w,d,length+.03),col)
    for j in range(4):
        q=center+Z*((j/3-.5)*length)
        for side in [-1,1]:
            p=q+X*(.9*side)
            pier.box(p-Y*.314,(.356,.315,.413),slate)
            foot(p+Y*.164,1.92,.086)
            beam.box(p+Y*2.175,(.465,.108,.253),teal)
            beam.box(p+Y*2.288,(.23,.104,.582),vermilion)
            for s in [-1,1]:
                beam.beam(p+Y*1.861,p+Y*2.192+Z*(s*.326),.076,red,depth=.063)
        beam.box(q+Y*2.319,(2.48,.149,.129),red)
    for side in [-1,1]:
        p=center+X*(.9*side)
        for h,w,d,col in [(2.069,.17,.182,red),(2.164,.214,.041,bronze),(2.327,.153,.107,teal)]:
            beam.box(p+Y*h,(w,d,length+.14),col)
        q=center+X*side+Y*.161
        railing(q-Z*length*.5,q+Z*length*.5,side*X,8)
        # Shallow swept barrel roof. End screens close the triangular gables.
        axes=frame(pi*.5*side)
        u,_,v=axes
        def point(x,t):
            return center+u*x*(length*.5+.02)+v*t*1.295+Y*(2.63-.47*t+.26*t*t+.118*abs(x)**5*t)
        roof_face(axes,point,24,3,gallery)
        for j in [-1,1]:
            points=[point(j,i/3) for i in range(4)]
            face=[points[0]-Y*.33,*points]
            if j<0:face.reverse()
            gallery.mesh(face,[(0,1,2,3,4)],ink)
    gallery.box(center+Y*2.657,(.132,.124,length+.14),slate)
    for j in range(3):
        hook(sign*4.68,1.74,z0+(j+.5)*length/3,2.38)

for side in [-1,1]:
    stone_rail(side)
    bank_lamp(side)
    pavilion(side)
    walk(side,-6.,1.2)
    walk(side,-16.8,-9.6)

def sky(a,e):
    fog=np.exp(-((e+.02)/.164)**2)
    out=fog[:,:,None]*np.array([.135,.22,.317])+np.array([.013,.023,.045])
    for heading,pitch,w,h,color in [(-1.8,.18,.115,.096,(6.,7.4,9.)),
            (-1.94,.53,.66,.26,(.58,.78,1.11)),(.35,.91,.4,.45,(.31,.43,.75))]:
        out+=np.exp(-((a-heading)/w)**2-((e-pitch)/h)**2)[:,:,None]*color
    return out

b.environment(sky)
if b.args.premiere:
    # Save the lightweight environment before the production panorama replaces it.
    (b.output/'classic.hdr').write_bytes((b.output/'house.hdr').read_bytes())
b.area((-3.4,7.5,-9),(0,0,0),5.5,'b6d9ff',1550)
b.area((1.2,6.8,2.5),(0,0,0),5,'bdd8f1',405)
for sign in [-1,1]:
    b.area((4.5*sign,2.2,-5),(5.72*sign,2.86,-7.8),2.4,'ffac5b',155)
    b.area((3.9*sign,1.4,-8),(5.72*sign,1.68,-8),1.4,'ffb56a',112)
    b.area((4.1*sign,1.7,-1.7),(5.72*sign,2.4,-3),2.2,'ffb269',89)
b.finish([((0,1.55,4.2),(0,1.25,0),76),((0,4.4,8.12),(0,.63,0),78),
          ((-2.1,1.28,-3.6),(-5.7,2.21,-7.8),84)])
