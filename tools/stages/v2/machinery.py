"""Moving metalwork. Separate meshes keep reveal chunks and real bearing centres."""
from scenery import at, frame, X, Y, Z, V, pi, tau, sin, cos

def machinery(build):
    if build.name=='celestial-pavilion':
        frame_ring=build.add('LotusWheel','Ormolu',1)
        inlay=build.add('LotusGlass','Glow',1)
        frame_ring.band(2.492,-.179,.024,.028,'bb7943',.004,n=144)
        for i in range(36):
            a=tau*i/36
            root=at(2.49,-.18,a)
            tip=at(2.676,-.132 if i%3==0 else -.183,a+.023)
            for side in [-1,1]:
                knuckle=at(2.586,-.155,a+side*.028)
                frame_ring.beam(root,knuckle,.012,'ffd58a')
                frame_ring.beam(knuckle,tip,.009,'eca952')
            inlay.pipe(root,tip,.006,'f8cf8f',n=5)
            if i%3==0:
                frame_ring.pipe(tip,tip-Y*.114,.004,'b17b46')
                inlay.box(tip-Y*.115,(.022,.053,.022),'ffb64d',frame(a),.005)
    elif build.name=='prism-nova':
        rim=build.add('CrownDrive','Nickel',4)
        neon=build.add('CrownPrisms','Glow',4)
        rim.band(5.32,5.63,.082,.092,'6683af',.018,n=144)
        for i in range(48):
            a=tau*i/48
            length=.56 if i%4==0 else .31
            root=at(5.31,5.61,a)
            p=at(5.2-length,5.26,a+.044)
            q=at(5.19,5.45,a+.071)
            rim.mesh([root,p,q,root+Y*.058],[(0,1,2),(3,2,1),(3,1,0),(0,2,3)],'c5dcff')
            neon.beam(p,q,.025,'ffc684' if i%4==0 else '85cfff')
            rim.beam(root,q,.046,'414678')
    elif build.name=='abyssal-aurora':
        rib=build.add('WhaleSpine','Basalt',3)
        veins=build.add('WhaleVeins','Glow',3)
        # Three luminous, jointed fins ride above the basalt arches.
        for school in range(3):
            for j in range(28):
                a=tau*school/3+.038*j
                t=j/27
                w=.52*sin(pi*t)**.7+.027
                h=5.82-.51*sin(5.83*t)
                nose=at(7.6,h,a)
                tail=at(7.62,h-.055,a+.041)
                apex=at(7.71+w,h+.45*w,a+.096)
                inner=at(7.53-w,h+.39*w,a+.063)
                rib.mesh([nose,apex,tail,inner,nose-Y*.13],[(0,1,2),(0,2,3),(4,2,1),(4,3,2),(4,1,0),(4,0,3)],'497d83')
                veins.beam(nose-Y*.129,inner,.012,'3df3d8')
                veins.beam(nose-Y*.129,tail-Y*.074,.023,'94e4f4')
                if j%3==1:veins.pipe(inner,inner-Y*(w*.41),.007,'79b4fb',n=5)
    elif build.name=='cyber-observatory':
        wheel=build.add('MinuteWheel','Copper',1)
        scale=build.add('MinuteScale','Glow',1)
        wheel.band(2.606,-.27,.029,.092,'b66e3b',.008,n=180)
        wheel.band(2.576,-.236,.015,.011,'f9c171',n=180)
        for i in range(120):
            a=tau*i/120
            axes=frame(a)
            major=i%10==0
            wheel.box(at(2.617,-.273,a),(.055,.091 if major else .051,.028),
                      'dbb06b' if major else '442e38',axes,.005)
            scale.box(at(2.633,-.27,a),(.022 if major else .011,.068 if major else .024,.006),
                      '69cbff' if major else 'ffc15b',axes)
            if major:wheel.pipe(at(2.59,-.22,a),at(2.643,-.22,a),.012,'ffbd6a',n=7)
    else:
        raise ValueError('No moving set for '+build.name)

