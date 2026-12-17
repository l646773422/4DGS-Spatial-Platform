"""Stage construction in metres, Y up. Run inside the project's Blender LTS."""
import argparse
import math
from pathlib import Path
import sys
from math import sin, cos, pi, tau
import bpy
from mathutils import Vector as V, Matrix
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
X, Y, Z = V((1, 0, 0)), V((0, 1, 0)), V((0, 0, 1))
ZERO = V((0, 0, 0))


def world(p):
    return (p[0], -p[2], p[1])


def at(radius, height, angle):
    return V((radius * sin(angle), height, -radius * cos(angle)))


def frame(angle):
    return V((cos(angle), 0, sin(angle))), Y, V((-sin(angle), 0, cos(angle)))


def srgb(code):
    def linear(value):
        x = int(value, 16) / 255
        return ((x + .055) / 1.055) ** 2.4 if x > .04045 else x / 12.92
    return tuple(linear(code[k:k + 2]) for k in (0, 2, 4))


class Batch:
    """One mesh and one draw per finish per zone. Preserve each zone for the wave."""
    def __init__(self, name, finish, zone):
        self.name, self.finish, self.zone = name, finish, zone
        self.verts, self.faces, self.colors, self.uv = [], [], [], []

    def mesh(self, points, faces, color, uv=None):
        offset = len(self.verts)
        self.verts.extend(world(p) for p in points)
        self.faces.extend(tuple(i + offset for i in face) for face in faces)
        self.colors.extend([(*srgb(color), 1)] * len(points))
        self.uv.extend(uv or [(.5+(p[0]+p[1]*.37)/52, .5+(-p[2]+p[1]*.71)/52) for p in points])

    def box(self, center, size, color, basis=(X, Y, Z), bevel=0):
        x, y, z = [v * (s * .5) for v, s in zip(basis, size)]
        if bevel:
            w, h, d = [s * .5 for s in size]
            b = min(bevel, w * .8, h * .8, d * .8)
            ring = [(-w+b,-h),(w-b,-h),(w,-h+b),(w,h-b),(w-b,h),(-w+b,h),(-w,h-b),(-w,-h+b)]
            verts = [center + basis[0] * i + basis[1] * j + k * z for k in (-1, 1) for i, j in ring]
            faces = [tuple(reversed(range(8))), tuple(range(8,16))]
            faces.extend((i,(i+1)%8,8+(i+1)%8,8+i) for i in range(8))
        else:
            verts = [center + x*i + y*j + z*k for k in (-1,1) for i,j in [(-1,-1),(1,-1),(1,1),(-1,1)]]
            faces = [(3,2,1,0),(4,5,6,7),(0,1,5,4),(1,2,6,5),(2,3,7,6),(3,0,4,7)]
        self.mesh(verts, faces, color)

    def beam(self, start, end, width, color, up=Y, depth=None):
        axis = (end-start).normalized()
        if abs(axis.dot(up)) > .998:
            up = X if abs(axis.x) < .8 else Z
        lateral = up.cross(axis).normalized()
        self.box((start+end)*.5,(width,depth or width,(end-start).length),color,
                 (lateral,axis.cross(lateral),axis))

    def pipe(self, start, end, radius, color, n=6, caps=True):
        axis = (end-start).normalized()
        u = axis.orthogonal().normalized()
        v = axis.cross(u)
        points = [o+radius*(cos(tau*i/n)*u+sin(tau*i/n)*v) for o in (start,end) for i in range(n)]
        faces = [(i,(i+1)%n,(i+1)%n+n,i+n) for i in range(n)]
        if caps:
            faces += [tuple(reversed(range(n))),tuple(range(n,n*2))]
        self.mesh(points,faces,color)

    def rail(self, profile, color, n=96, start=0, end=tau, center=ZERO, axes=(X,Y,Z), closed=True):
        # A lathed cross section. A sector includes end caps when the ring is interrupted.
        u, v, w = axes
        full = abs((end-start)-tau) < .00001
        m = len(profile)
        points = []
        for i in range(n+int(not full)):
            a = start+(end-start)*i/n
            direction = u*sin(a)-w*cos(a)
            points.extend(center+direction*r+v*h for r,h in profile)
        faces = []
        for i in range(n):
            a, b = i*m, ((i+1)*m)%len(points)
            for j in range(m if closed else m-1):
                k = (j+1)%m
                faces.append((a+j,a+k,b+k,b+j))
        if not full and closed:
            faces.extend((tuple(reversed(range(m))),tuple(range(n*m,n*m+m))))
        self.mesh(points,faces,color)

    def band(self, r, h, width, height, color, bevel=0, **kwargs):
        a,b = r-width/2,r+width/2
        lo,hi = h-height/2,h+height/2
        edge = min(width*.44,height*.44,bevel)
        profile = [(a,lo),(b,lo),(b,hi),(a,hi)]
        if edge:
            profile = [(a,lo+edge),(a+edge,lo),(b-edge,lo),(b,lo+edge),
                       (b,hi-edge),(b-edge,hi),(a+edge,hi),(a,hi-edge)]
        self.rail(profile,color,**kwargs)

    def disk(self, r, h, color, n=128):
        self.mesh([V((0,h,0))]+[at(r,h,tau*i/n) for i in range(n)],
                  [(0,(i+1)%n+1,i+1) for i in range(n)], color)

    def make(self, material):
        mesh = bpy.data.meshes.new(self.name)
        mesh.from_pydata(self.verts,[],self.faces)
        mesh.update()
        if mesh.validate(verbose=False):
            print('Validated',self.name)
        colors = mesh.color_attributes.new(name='Finish',type='BYTE_COLOR',domain='POINT')
        colors.data.foreach_set('color',np.asarray(self.colors,dtype=np.float32).reshape(-1))
        mesh.color_attributes.active_color=colors
        layer = mesh.uv_layers.new(name='UVMap')
        index = np.empty(len(mesh.loops),dtype=np.int32)
        mesh.loops.foreach_get('vertex_index',index)
        coords = np.asarray(self.uv,dtype=np.float32)[index]
        layer.data.foreach_set('uv',coords.reshape(-1))
        mesh.materials.append(material)
        obj = bpy.data.objects.new(self.name,mesh)
        bpy.context.collection.objects.link(obj)
        obj['zone']=self.zone
        obj['finish']=self.finish
        return obj


class Build:
    def __init__(self, name):
        parser = argparse.ArgumentParser()
        parser.add_argument('--preview',action='store_true')
        parser.add_argument('--size',type=int,default=1536)
        parser.add_argument('--samples',type=int,default=8)
        parser.add_argument('--no-render',action='store_true')
        parser.add_argument('--premiere',action='store_true')
        parser.add_argument('--device',choices=('CPU','OPTIX'),default='CPU')
        args = sys.argv[sys.argv.index('--')+1:] if '--' in sys.argv else []
        self.args = parser.parse_args(args)
        self.name = name
        self.output = ROOT/('dist/stage-v2' if self.args.premiere else 'dist/stage-build')/name
        self.output.mkdir(parents=True,exist_ok=True)
        self.sources = self.output if self.args.premiere else ROOT/'tools/stages/sources'/name
        self.sources.mkdir(parents=True,exist_ok=True)
        bpy.ops.wm.read_factory_settings(use_empty=True)
        scene = self.scene = bpy.context.scene
        scene.render.engine='CYCLES'
        scene.cycles.device='CPU'
        scene.cycles.samples=self.args.samples
        scene.cycles.use_denoising=True
        if self.args.premiere or self.args.device!='CPU':
            from v2.cycles_bake import configure
            self.receipt=dict(device=configure(scene,self.args),samples=self.args.samples,size=self.args.size,
                              blender=bpy.app.version_string,stage=name,passes={})
            print('DEVICE',self.receipt,flush=True)
        scene.cycles.max_bounces=3
        scene.cycles.diffuse_bounces=2
        scene.render.resolution_percentage=100
        scene.render.film_transparent=False
        scene.world=bpy.data.worlds.new('House')
        scene.world.use_nodes=True
        self.parts, self.materials = [], {}

    def add(self,name,finish,zone):
        batch = Batch(name,finish,zone)
        self.parts.append(batch)
        return batch

    def material(self,name,metal,rough,emission=0):
        mat=bpy.data.materials.new(name)
        mat.use_nodes=True
        nodes,links=mat.node_tree.nodes,mat.node_tree.links
        p=nodes['Principled BSDF']
        p.inputs['Metallic'].default_value=metal
        p.inputs['Roughness'].default_value=rough
        vertex=nodes.new('ShaderNodeVertexColor')
        vertex.layer_name='Finish'
        vertex.location=(-490,200)
        links.new(vertex.outputs['Color'],p.inputs['Base Color'])
        if emission:
            links.new(vertex.outputs['Color'],p.inputs['Emission Color'])
            p.inputs['Emission Strength'].default_value=emission
        self.materials[name]=mat
        return mat

    def area(self,position,target,size,color,power):
        lamp=bpy.data.lights.new('Softbox','AREA')
        lamp.shape='DISK'
        lamp.size=size
        lamp.color=srgb(color)
        lamp.energy=power
        ob=bpy.data.objects.new('Wash',lamp)
        bpy.context.collection.objects.link(ob)
        ob.location=world(position)
        ob.rotation_euler=(V(world(target))-ob.location).to_track_quat('-Z','Y').to_euler()

    def environment(self, sky):
        # Linear floating-point panorama for the actual runtime PMREM.
        w,h=512,256
        a,el=np.meshgrid(np.linspace(-pi,pi,w,endpoint=False),np.linspace(-pi/2,pi/2,h))
        rgb=sky(a,el)
        rgba=np.ones((h,w,4),dtype=np.float32)
        rgba[:,:,:3]=np.clip(rgb,0,128)
        image=bpy.data.images.new('House panorama',w,h,float_buffer=True)
        image.pixels.foreach_set(rgba.reshape(-1))
        image.filepath_raw=str(self.output/'house.hdr')
        image.file_format='HDR'
        image.save()
        nodes=self.scene.world.node_tree.nodes
        tex=nodes.new('ShaderNodeTexEnvironment')
        tex.image=image
        tex.location=(-360,100)
        self.scene.world.node_tree.links.new(tex.outputs[0],nodes['Background'].inputs[0])
        nodes['Background'].inputs['Strength'].default_value=.46
        image.pack()

    def select(self,objects):
        bpy.ops.object.select_all(action='DESELECT')
        for ob in objects:
            ob.select_set(True)
        bpy.context.view_layer.objects.active=objects[0]


    def bake(self,architecture,*,pack_light=None):
        scene=self.scene
        size=self.args.size
        scene.render.bake.margin=3
        for obj in architecture:
            if self.args.premiere and not obj.get('authoredUV'):
                from v2.cycles_bake import unwrap_surface
                unwrap_surface(obj)
            uv=obj.data.uv_layers.new(name='Lightmap',do_init=False)
            obj.data.uv_layers.active=uv
            uv.active_render=True
        self.select(architecture)
        print('STEP unwrap',len(architecture),size,flush=True)
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.uv.smart_project(angle_limit=.99,rotate_method='AXIS_ALIGNED',
            margin_method='ADD',island_margin=1.75/size,area_weight=.34,scale_to_bounds=True)
        bpy.ops.object.mode_set(mode='OBJECT')
        # Evaluate white diffuse irradiance independently of the metal BRDF.
        mat=bpy.data.materials.new('Matte reference')
        mat.use_nodes=True
        nodes=mat.node_tree.nodes
        target=nodes.new('ShaderNodeTexImage')
        nodes.active=target
        nodes['Principled BSDF'].inputs['Base Color'].default_value=(1,1,1,1)
        original=[o.data.materials[0] for o in architecture]
        for ob in architecture:
            ob.data.materials[0]=mat
        def pass_pixels(name,kind):
            print('STEP Cycles',kind,flush=True)
            image=bpy.data.images.new(name,size,size,alpha=False,float_buffer=True)
            image.colorspace_settings.name='Non-Color'
            target.image=image
            opts={'pass_filter':{'DIRECT','INDIRECT'}} if kind=='DIFFUSE' else {}
            status=bpy.ops.object.bake(type=kind,margin=3,margin_type='EXTEND',
                use_clear=True,uv_layer='Lightmap',**opts)
            if 'FINISHED' not in status:
                raise ValueError('Cycles bake failed')
            data=np.empty(size*size*4,dtype=np.float32)
            image.pixels.foreach_get(data)
            data=data.reshape(size,size,4)
            if not np.isfinite(data).all() or np.max(data[:,:,0])<.005:
                raise ValueError('Empty bake '+kind)
            print('Baked',name,np.mean(data[:,:,:3]),np.max(data[:,:,:3]),flush=True)
            image.filepath_raw=str(self.output/(name+'.exr'))
            image.file_format='OPEN_EXR'
            image.save()
            target.image=None
            if self.args.premiere and kind!='EMIT':
                from v2.cycles_bake import denoise
                filtered=denoise(self,image,name)
                rms=float(np.sqrt(np.mean((data[:,:,:3]-filtered[:,:,:3])**2)))
                self.receipt['passes'][name]=dict(denoiser='OIDN',rms=rms,mean=float(filtered[:,:,:3].mean()))
                if not rms>0: raise ValueError('Missing denoise')
                print('OIDN',name,rms,flush=True)
                data=filtered
            bpy.data.images.remove(image)
            return data
        ao=pass_pixels('occlusion','AO')
        irradiance=pass_pixels('irradiance','DIFFUSE')
        packed=np.ones_like(ao)
        packed[:,:,0]=np.clip(ao[:,:,0],0,1)
        # Two irradiance bands. Square-root encoding protects dark gradients.
        packed[:,:,1]=np.sqrt(np.clip(irradiance[:,:,2]*.25,0,1))
        packed[:,:,2]=np.sqrt(np.clip(irradiance[:,:,0]*.25,0,1))
        if pack_light:
            position=nodes.new('ShaderNodeNewGeometry')
            encode=nodes.new('ShaderNodeVectorMath')
            encode.operation='MULTIPLY_ADD'
            encode.inputs[1].default_value=(1/44,)*3
            encode.inputs[2].default_value=(.5,)*3
            emit=nodes.new('ShaderNodeEmission')
            links=mat.node_tree.links
            links.new(position.outputs['Position'],encode.inputs[0])
            links.new(encode.outputs[0],emit.inputs[0])
            links.new(emit.outputs[0],nodes['Material Output'].inputs[0])
            nodes.active=target
            locations=pass_pixels('positions','EMIT')
            packed=pack_light(ao,irradiance,(locations[:,:,:3]-.5)*44)
        atlas=bpy.data.images.new('Surface light',size,size,alpha=False)
        atlas.colorspace_settings.name='Non-Color'
        atlas.pixels.foreach_set(packed.reshape(-1))
        atlas.filepath_raw=str(self.output/'bake.png')
        atlas.file_format='PNG'
        atlas.save()
        atlas.pack()
        atlas.use_fake_user=True
        for ob,material in zip(architecture,original):
            ob.data.materials[0]=material
            ob.data.uv_layers.active_index=0
            ob.data.uv_layers[0].active_render=True
        bpy.data.materials.remove(mat)
        for material in set(original):
            nodes=material.node_tree.nodes
            image=nodes.new('ShaderNodeTexImage')
            image.image=atlas
            image.label='R occlusion / G sky / B horizon' if pack_light else 'R occlusion / G blue light / B red light'
            image.location=(-550,-280)
            uv=nodes.new('ShaderNodeUVMap')
            uv.uv_map='Lightmap'
            uv.location=(-800,-280)
            material.node_tree.links.new(uv.outputs[0],image.inputs[0])

    def finish(self,views):
        from time import monotonic
        t=monotonic()
        if self.args.premiere:
            from v2.machinery import machinery
            machinery(self)
        objects=[b.make(self.materials[b.finish]) for b in self.parts if b.faces]
        for ob in objects:
            ob.data.calc_loop_triangles()
            print(ob.name,len(ob.data.loop_triangles))
        print('STEP triangles',sum(len(o.data.loop_triangles) for o in objects),flush=True)
        if not self.args.preview:
            self.bake([ob for ob in objects if ob['finish'] not in ('Glow','Video','Deck','Crystal')])
        self.select(objects)
        result=bpy.ops.export_scene.gltf(filepath=str(self.output/'house.glb'),use_selection=True,
            export_format='GLB',export_yup=True,export_texcoords=True,export_normals=True,
            export_vertex_color='ACTIVE',export_extras=True,export_animations=False,
            export_cameras=False,export_lights=False,export_apply=True)
        if 'FINISHED' not in result:
            raise ValueError('glTF export failed')
        print('STEP glTF',round(monotonic()-t,2),flush=True)
        if self.args.premiere and not self.args.preview:
            from v2.cycles_bake import panorama
            panorama(self)
        cameras=[]
        for i,(eye,target,fov) in enumerate(views):
            cam=bpy.data.cameras.new('Inspection')
            cam.angle=math.radians(fov)
            ob=bpy.data.objects.new('Camera '+str(i+1),cam)
            bpy.context.collection.objects.link(ob)
            ob.location=world(eye)
            ob.rotation_euler=(V(world(target))-ob.location).to_track_quat('-Z','Y').to_euler()
            cameras.append(ob)
        self.scene.camera=cameras[0]
        self.scene.render.resolution_x=960
        self.scene.render.resolution_y=540
        self.scene.cycles.samples=max(self.args.samples,6)
        self.scene.render.image_settings.file_format='PNG'
        if not self.args.preview:
            bpy.context.preferences.filepaths.save_version=0
            bpy.ops.wm.save_as_mainfile(filepath=str(self.sources/(self.name+'.blend')),compress=True)
        if not self.args.no_render:
            for i,ob in enumerate(cameras):
                self.scene.camera=ob
                self.scene.render.filepath=str(self.output/('inspection-'+str(i)+'.png'))
                bpy.ops.render.render(write_still=True)
        print('STEP completed',round(monotonic()-t,2),flush=True)

