"""Raised sandstone and gilded wood reliefs. Axes are stage-local and Y-up."""
from math import cos, pi, sin, tau

from scenery import V, X, Y, Z, at

LAC = '833e29'
CINNABAR = 'b04f2e'
JADE = '486a57'
INDIGO = '365358'
GOLD = 'd2a55b'
OCHRE = 'b8753c'
CREAM = 'dfbe8a'
DARK = '452c25'


def leaf(mesh, start, end, normal, width, height, colour, twist=0., n=6):
    """A lozenge with a convex spine and a slightly swept, asymmetric tip."""
    axis = end-start
    cross = axis.cross(normal).normalized()
    pts, faces = [], []
    for j in range(n+1):
        f = j/n
        swell = sin(pi*f)**.86
        d = max(.025, swell)
        c = start+f*axis+twist*swell*(1.15-2*f)*cross
        side = cross*width*d*(1.43-.89*f)
        pts.extend([c-side, c+normal*(height*d), c+side])
        if j:
            k = (j-1)*3
            faces.extend([(k, k+1, k+4, k+3), (k+1, k+2, k+5, k+4)])
    mesh.mesh(pts, faces, colour)


def oval(mesh, c, u, v, normal, height, tint, n=16):
    pts = [c+u*cos(tau*i/n)+v*sin(tau*i/n) for i in range(n)]
    inner = [c+(p-c)*.72+normal*height*.79 for p in pts]
    pts.extend(inner+[c+normal*height])
    faces = []
    for i in range(n):
        j = (i+1)%n
        faces.extend([(i, j, n+j, n+i), (n+i, n+j, n*2)])
    if u.cross(v).dot(normal)<0:
        faces = [tuple(reversed(f)) for f in faces]
    mesh.mesh(pts, faces, tint)


def shared_ears(mesh, base):
    # Only three ears for the entire group. Each side of this triangle
    # terminates at two different heads. The entire panel turns as one unit.
    eyes = [base+at(.188, 0., i*tau/3) for i in range(3)]
    for i, start in enumerate(eyes):
        end = eyes[(i+1)%3]
        a = tau*i/3
        u, v = at(1., 0, a+pi*.5), at(1., 0, a)
        def q(x, z, rise=.0):
            return start+u*x+v*z-Y*rise
        def bulb(x, z, w, h, angle, rise, tone, depth=.022, sides=16):
            oval(mesh, q(x, z, rise), w*(u*cos(angle)+v*sin(angle)),
                 h*(v*cos(angle)-u*sin(angle)), -Y, depth, tone, sides)
        fur = (CREAM, 'c8ae85', 'd4c198')[i]
        # Running hind legs trail the haunch. The front paw reaches
        # past the nose towards the next animal's back foot.
        bulb(.372, -.203, .09, .033, -1.78, .013, GOLD)
        leaf(mesh, q(.350, -.092), q(.375, -.269), -Y, .037, .024, fur)
        bulb(.327, -.074, .099, .137, .374, .01, GOLD)
        bulb(.312, -.07, .091, .13, .382, .025, fur)
        bulb(.388, -.157, .056, .044, -.67, .05, CREAM)
        bulb(.183, .087, .194, .083, -.294, .012, GOLD)
        bulb(.176, .079, .188, .069, -.29, .031, fur)
        bulb(.285, .024, .104, .077, -.92, .044, fur)
        leaf(mesh, q(.318, .013, .058), q(.175, -.061, .049), -Y, .038, .02, CREAM)
        leaf(mesh, q(.215, -.07, .054), q(.398, -.112, .056), -Y, .018, .016, GOLD)
        leaf(mesh, q(.093, .087, .04), q(-.104, .168, .028), -Y, .03, .01, fur)
        leaf(mesh, q(-.094, .163, .036), q(-.181, .139, .035), -Y, .017, .014, CREAM)
        bulb(.032, .038, .082, .071, .68, .052, fur)
        bulb(-.025, .019, .079, .065, -.30, .061, fur)
        bulb(-.078, .033, .036, .026, -.42, .069, CREAM)
        bulb(-.106, .037, .011, .012, 0., .089, DARK, .009, 8)
        bulb(-.043, .034, .015, .013, 0., .086, DARK, .006, 10)
        bulb(-.048, .036, .004, .004, 0., .093, CREAM, .002, 6)
        leaf(mesh, start-Y*.068, end-Y*.068, -Y, .037, .018, CREAM)
        leaf(mesh, start.lerp(end, .09)-Y*.082, end.lerp(start, .11)-Y*.082, -Y, .016, .009, CINNABAR)


def caisson(b, gilt, roof):
    beams = b.surface('Interlocking squares', 'Coffers', 4)
    def rim(r, h, angle, width, depth, tone, group):
        points = [at(r*2**.5, h, angle+pi/4+i*pi/2) for i in range(4)]
        for i, p in enumerate(points):
            group.beam(p, points[(i+1)%4], width, tone, depth=depth)
    def square(r, h, parity):
        return [at(r*(2**.5 if i%2!=parity else 1), h, pi*i/4) for i in range(8)]
    # The upper aperture is the square inscribed in the previous course.
    outer = square(1.91, 5.38, 0)
    for i, radius in enumerate((1.91, 1.33, .934)):
        a, y = i*pi/4, 5.38+i*.26
        inner = square(radius-.008, y+.253, i%2)
        roof.mesh(outer+inner, [(k, (k+1)%8, 8+(k+1)%8, 8+k) for k in range(8)], INDIGO)
        rim(radius, y, a, .135, .159, LAC, beams)
        rim(radius-.066, y-.043, a, .024, .043, GOLD, gilt)
        rim(radius+.041, y-.084, a, .035, .025, OCHRE, gilt)
        rim(radius-.018, y+.12, a, .054, .107, JADE, beams)
        rim(radius-.055, y+.173, a, .024, .026, GOLD, gilt)
        for side in range(4):
            out, tangent = at(1, 0, a+side*pi/2), at(1, 0, a+(side+1)*pi/2)
            count = (21, 15, 11)[i]
            for j in range(count):
                c = out*radius+Y*(y-.079)+tangent*((2*j+1)/count-1)*radius
                leaf(gilt, c-tangent*.066, c+tangent*.066, -Y, .037, .029, GOLD if j%2 else CREAM, n=3)
        if i<2:
            top = square((1.33, .934)[i], y+.26, 1-i%2)
            for k in range(8):
                m = (k+1)%8
                foot = top[k].lerp(top[m], .5)
                roof.mesh([inner[k], inner[m], top[m], top[k]], [(0, 1, 2, 3)], (JADE, LAC)[i])
                if k%2:
                    leaf(gilt, foot-Y*.038, (inner[k]+inner[m])*.5-Y*.04, -Y, .15, .04, GOLD)
            outer = top
    roof.box(Y*6.196, (1.98, .008, 1.98), INDIGO)
    lotus = b.surface('CaissonLotus', 'Gilt', 4)
    hares = b.surface('ThreeHares', 'Relief', 4, smooth=True)
    lotus.band(.896, 6.137, .053, .065, GOLD, n=72)
    lotus.band(.522, 6.118, .053, .038, GOLD, n=72)
    hares.rail([(.002, 6.139), (.512, 6.139), (.515, 6.15)], JADE, n=72, closed=False)
    for i in range(24):
        a = i*tau/24
        leaf(lotus, at(.541, 6.149, a), at(.881, 6.151, a), -Y, .101, .08,
             CREAM if i%2 else GOLD)
        leaf(hares, at(.576, 6.07, a), at(.833, 6.09, a), -Y, .046, .022,
             CINNABAR if i%2 else JADE)
        leaf(hares, at(.56, 6.134, a+.131), at(.862, 6.15, a+.131), -Y, .074, .039, LAC)
        c = at(.918, 6.111, a)
        oval(lotus, c, X*.018, Z*.018, -Y, .025, GOLD, n=8)
    shared_ears(hares, Y*6.122)


def mandorla(b, gilt):
    carving = b.surface('Flame relief', 'Relief', 2)
    # The lower almond and the head nimbus deliberately frame an empty niche.
    axes = (X, Z, -Y)
    rear = V((0, 1.61, -6.071))
    for r, w, z, colour in [(1.57, .073, .022, OCHRE), (1.519, .024, .032, GOLD),
                             (1.482, .045, .021, JADE), (1.449, .015, .022, CREAM)]:
        target = gilt if colour in (GOLD, OCHRE) else carving
        target.band(r, z, w, .04, colour, n=96, center=rear, axes=axes)
    for i in range(44):
        a = i*tau/44
        radial = X*sin(a)+Y*cos(a)
        cross = X*cos(a)-Y*sin(a)
        origin = rear+radial*1.56+Z*.034
        tip = origin+radial*(.67 if i%2==0 else .436)+cross*(.16 if i%2 else .09)+Z*.081
        if tip.y<.14:
            continue
        leaf(carving, origin, tip, Z, .164, .07, CINNABAR, .137)
        leaf(gilt, origin.lerp(tip, .02)+Z*.068, tip+Z*.034, Z, .069, .041, GOLD, .079)
    head = V((0, 2.209, -5.955))
    for radius, width, depth, colour in [(.77, .07, .026, LAC), (.798, .021, .042, GOLD),
                                         (.726, .023, .042, CREAM), (.692, .024, .023, GOLD)]:
        target = gilt if colour==GOLD else carving
        target.band(radius, depth, width, .021, colour, n=72, center=head, axes=axes)
    for i in range(24):
        a = i*tau/24
        d = X*sin(a)+Y*cos(a)
        leaf(gilt, head+d*.8, head+d*1.026, Z, .073, .046, GOLD)
        c = head+d*.759+Z*.057
        oval(carving, c, X*.031, Y*.031, Z, .029, INDIGO, 8)
    for r, h, w, d, col in [(1.495, .021, .26, .29, OCHRE), (1.383, .149, .14, .114, LAC),
                             (1.407, .215, .041, .047, GOLD)]:
        target = gilt if col==GOLD else carving
        target.box(V((0, h, -5.727)), (r*2, w, d), col, bevel=.021)
    for i in range(13):
        x = (i-6)*.192
        leaf(gilt, V((x, .012, -5.529)), V((x, .211, -5.543)), Z, .092, .052, GOLD)
