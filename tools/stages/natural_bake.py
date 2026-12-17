"""Authored metre-space meshes and production lightmaps for the three venues. Run in Blender."""
from base64 import b64encode
import json
from math import atan2, cos, pi, radians, sin, tau

import bpy
import bmesh
from mathutils.bvhtree import BVHTree
import numpy as np

from fetch_cc0 import fetch
from scenery import Build, V
from v2.cycles_bake import panorama

F = np.float32


def ramp(lo, hi, x):
    a = np.clip((x-lo)/(hi-lo), 0, 1)
    return a*a*(3-2*a)


def sample(array, u, v):
    h, w = array.shape[:2]
    x, y = np.asarray(u)*w-.5, np.asarray(v)*h-.5
    i, j = np.floor(x).astype('i'), np.floor(y).astype('i')
    a, b = (x-i).astype('f'), (y-j).astype('f')
    if array.ndim == 3:
        a, b = a[..., None], b[..., None]
    return ((1-b)*((1-a)*array[j%h, i%w]+a*array[j%h, (i+1)%w])+
            b*((1-a)*array[(j+1)%h, i%w]+a*array[(j+1)%h, (i+1)%w]))


def noise(rng, u, v, w, h=None):
    grid = rng.uniform(-1, 1, (h or w, w)).astype('f')
    return sample(grid, u, v)


def grid(width, height=None):
    u, v = np.meshgrid((np.arange(width, dtype='f')+.5)/width,
                       (np.arange(height or width, dtype='f')+.5)/(height or width))
    return u, v


def channels(*values):
    return np.stack(np.broadcast_arrays(*values), axis=-1).astype('f')


def bitmap(path, size=None):
    image = bpy.data.images.load(str(path), check_existing=False)
    image.colorspace_settings.name = 'Non-Color'
    if size:
        image.scale(size, size)
    w, h = image.size
    raw = np.empty((h, w, 4), dtype='f')
    image.pixels.foreach_get(raw.ravel())
    bpy.data.images.remove(image)
    return raw[:, :, :3]


def height_normal(height, scale):
    dx = (np.roll(height, 1, axis=1)-np.roll(height, -1, axis=1))*scale
    dy = (np.roll(height, 1, axis=0)-np.roll(height, -1, axis=0))*scale
    return .5+.5*channels(dx, dy, 1)/np.sqrt(1+dx*dx+dy*dy)[..., None]


def pack_rings(build, rows):
    if np.shape(rows) != (4, 2048):
        raise ValueError("Four circular profiles of 2048 samples required")
    raw = np.asarray(rows, dtype='<f2')
    if not np.isfinite(raw).all():
        raise ValueError("Nonfinite skyline")
    (build.output/'rings.json').write_text(json.dumps(b64encode(raw.tobytes()).decode('ascii')))


def horizon(objects, azimuth, pos):
    """Orthographic digital surface model aligned to the sun, then a maximum slope scan."""
    a = radians(azimuth)
    c, s = cos(a), sin(a)
    size = 2048
    step = 44/size
    verts, faces = [], []
    for obj in objects:
        if obj.get('noHorizon'):
            continue
        base = len(verts)
        for p in obj.data.vertices:
            x, y, z = p.co
            verts.append((c*x-s*y, s*x+c*y, z))
        faces.extend(tuple(base+i for i in p.vertices) for p in obj.data.polygons)
    tree = BVHTree.FromPolygons(verts, faces)
    coords = (np.arange(size)+.5)*step-22
    def ray(x, y):
        p = tree.ray_cast((x, y, 23), (0, 0, -1))[0]
        return p.z if p is not None else -20
    z = np.fromiter((ray(x, y) for y in coords for x in coords), F).reshape(size, size)
    slope = np.zeros_like(z)
    offsets = np.unique(np.geomspace(1, size-1, 128).round().astype(int))
    for d in offsets:
        np.maximum(slope[:-d], (z[d:]-z[:-d]-.006)/(d*step), out=slope[:-d])
    i = np.clip(((pos[:, :, 0]*c-pos[:, :, 1]*s+22)/step).astype(int), 0, size-1)
    j = np.clip(((pos[:, :, 0]*s+pos[:, :, 1]*c+22)/step).astype(int), 0, size-1)
    angle = np.arctan(slope[j, i]) * ramp(.008, .055, .063-abs(pos[:, :, 2]-z[j, i]))
    limit = .1 if azimuth == -10 else .56
    return np.clip(angle / limit, 0, 1)


def grotto_irradiance(ao, bands):
    # Keep local gradients and seams, smooth residual uncorrelated Monte
    # Carlo noise only on contiguous areas of a lightmap chart.
    light = channels(ao, bands[:, :, 0], bands[:, :, 1])
    for _ in range(4):
        avg = sum(np.roll(light, dx, axis) for dx in (-1, 1) for axis in (0, 1))*.25
        light = np.where(abs(light-avg)<.043, (avg+light)*.5, light)
    steps = np.asarray([31, 47, 47], dtype='f')
    light = np.round(light*steps)/steps
    return channels(light[:, :, 0], light[:, :, 1], light[:, :, 2], 1)


class Venue(Build):
    def __init__(self, stage, title, pivot, azimuth=None):
        super().__init__(stage)
        if not self.args.premiere:
            raise ValueError('Build via triptych.py or pass --premiere')
        self.sources = fetch(stage, offline=True)
        self.azimuth = azimuth
        self.receipt.update(name=title, pivot=pivot, materials={})
        self.smooth = set()
        self.uv = set()
        self.skip_horizon = set()
        self.rng = np.random.default_rng(64372)

    def png(self, name, values):
        h, w, n = values.shape
        image = bpy.data.images.new(name, w, h, alpha=(n == 4))
        image.colorspace_settings.name = 'Non-Color'
        if n == 3:
            values = np.concatenate((values, np.ones((h, w, 1), 'f')), axis=2)
        image.pixels.foreach_set(np.clip(values, 0, 1).astype('f').ravel())
        image.filepath_raw = str(self.output/(name+'.png'))
        image.file_format = 'PNG'
        image.save()
        bpy.data.images.remove(image)

    def finish_map(self, name, base, normal, mr, *, metal=0, rough=.68, emission=0):
        self.material(name, metal, rough, emission)
        self.receipt['materials'][name] = dict(base=base, normal=normal, mr=mr)

    def surface(self, name, finish, zone, *, smooth=False, uv=False, no_horizon=False):
        if smooth:
            self.smooth.add(name)
        if uv:
            self.uv.add(name)
        if no_horizon:
            self.skip_horizon.add(name)
        return self.add(name, finish, zone)

    def rock(self, asset, target, faces, index, center, size, angle, stone):
        bpy.ops.import_scene.gltf(filepath=str(self.sources[asset]['gltf']))
        new = list(bpy.context.selected_objects)
        stones = [o for o in new if o.type == 'MESH']
        ob = stones[index % len(stones)]
        ob.data.calc_loop_triangles()
        if len(ob.data.loop_triangles) > faces:
            mod = ob.modifiers.new(name='Outcrop', type='DECIMATE')
            mod.ratio = faces/len(ob.data.loop_triangles)
        dg = bpy.context.evaluated_depsgraph_get()
        mesh = ob.evaluated_get(dg).data
        mesh.calc_loop_triangles()
        pts = np.array([ob.matrix_world @ v.co for v in mesh.vertices])
        p = (pts-pts.min(axis=0))/np.ptp(pts, axis=0)-.5
        p = p[:, [0, 2, 1]] * np.array([size[0], size[1], -size[2]])
        x, z = p[:, 0].copy(), p[:, 2].copy()
        p[:, 0], p[:, 2] = x*cos(angle)+z*sin(angle), z*cos(angle)-x*sin(angle)
        target.mesh(p+np.array(center), [tuple(t.vertices) for t in mesh.loop_triangles], stone)
        self.receipt[asset] = dict(triangles=len(mesh.loop_triangles), source=ob.name)
        for item in new:
            bpy.data.objects.remove(item, do_unlink=True)

    def outdoor_probe(self, path):
        sky = bpy.data.images.load(str(path))
        w, h = sky.size
        pixels = np.empty((h, w, 4), 'f')
        sky.pixels.foreach_get(pixels.ravel())
        y, x = np.unravel_index(np.argmax(pixels[:, :, :3].mean(axis=2)), (h, w))
        angle = (.5-(x+.5)/w)*tau-(pi/2-radians(self.azimuth))
        nodes, links = self.scene.world.node_tree.nodes, self.scene.world.node_tree.links
        coord = nodes.new('ShaderNodeTexCoord')
        rotate = nodes.new('ShaderNodeMapping')
        rotate.inputs['Rotation'].default_value[2] = angle
        env = nodes.new('ShaderNodeTexEnvironment')
        env.image = sky
        links.new(coord.outputs['Generated'], rotate.inputs['Vector'])
        links.new(rotate.outputs['Vector'], env.inputs['Vector'])
        links.new(env.outputs[0], nodes['Background'].inputs[0])
        level = np.median(pixels[h//2:, :, :3])
        nodes['Background'].inputs[1].default_value = float(.32/max(.001, level))
        self.receipt['sky'] = dict(source=path.name, sunTexel=[int(x), int(y)], rotation=angle,
                                   azimuth=self.azimuth, exposure=float(.32/max(.001, level)))

    def complete(self, *, hdri=None, interior=None, eye=(0, 0, 1.37)):
        objects = [b.make(self.materials[b.finish]) for b in self.parts if b.faces]
        radius = max(v.co.length for o in objects for v in o.data.vertices)
        total = 0
        for o in objects:
            bm = bmesh.new()
            bm.from_mesh(o.data)
            bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts)>4])
            bm.to_mesh(o.data)
            bm.free()
            o.data.update()
            if o.name in self.smooth:
                o.data.polygons.foreach_set('use_smooth', np.ones(len(o.data.polygons), dtype=bool))
            if o.name in self.uv:
                o['authoredUV'] = True
            if o.name in self.skip_horizon:
                o['noHorizon'] = True
            o.data.calc_loop_triangles()
            total += len(o.data.loop_triangles)
            print('Mesh', o.name, len(o.data.loop_triangles), flush=True)
        if radius > 22 or total > 55000:
            raise ValueError((radius, total))
        self.receipt.update(maxRadius=radius, triangles=total)
        scene = self.scene
        bg = scene.world.node_tree.nodes['Background']
        bg.inputs[0].default_value = (1, 1, 1, 1)
        bg.inputs[1].default_value = 1
        scene.cycles.diffuse_bounces = 0
        if interior:
            interior()
            scene.cycles.diffuse_bounces = 2
        def pack(ao, sky, pos):
            if self.azimuth is None:
                # Store the two ends of the colour-temperature range. Square root
                # encoding keeps the dim recesses distinct from unlit corners.
                light = np.sqrt(np.clip(sky[:, :, (2, 0)]*.25, 0, 1))
                return grotto_irradiance(np.clip(ao[:, :, 0], 0, 1), light)
            print('STEP horizon', self.azimuth, flush=True)
            occlusion = np.clip(ao[:, :, 0], 0, 1)
            visibility = np.clip(sky[:, :, 1], 0, 1)
            # Regularize the correlated illumination noise, retaining sky occlusion
            # differences and the discontinuities between lightmap charts.
            x = (occlusion+visibility)*.5
            diff = (occlusion-visibility)*.5
            for _ in range(3):
                y = (np.roll(x, 1, 0)+np.roll(x, -1, 0)+np.roll(x, 1, 1)+np.roll(x, -1, 1)+4*x)/8
                x = np.where(abs(x-y)<.063, y, x)
            angle = horizon(objects, self.azimuth, pos)
            return channels(np.round((x+diff)*31)/31, np.round((x-diff)*31)/31, np.round(angle*63)/63, 1)
        self.bake(objects, pack_light=pack)
        scene.cycles.diffuse_bounces = 2
        self.select(objects)
        if 'FINISHED' not in bpy.ops.export_scene.gltf(filepath=str(self.output/'house.glb'), use_selection=True,
                export_format='GLB', export_yup=True, export_texcoords=True, export_normals=True,
                export_tangents=True, export_vertex_color='ACTIVE', export_all_vertex_colors=True,
                export_extras=True, export_animations=False, export_cameras=False, export_lights=False):
            raise ValueError('glTF export failed')
        if hdri:
            self.outdoor_probe(self.sources[hdri]['hdri'])
        panorama(self, rotation=-pi/2, location=eye, samples=64)
        bpy.context.preferences.filepaths.save_version = 0
        bpy.ops.wm.save_as_mainfile(filepath=str(self.output/(self.name+'.blend')), compress=True)
