"""Cycles production bake options, independent of the legacy preview recipe."""
import bpy
import numpy as np
from math import pi
from pathlib import Path
import json


def configure(scene, args):
    scene.cycles.denoiser='OPENIMAGEDENOISE'
    scene.cycles.use_adaptive_sampling=False
    if args.device=='OPTIX':
        prefs=bpy.context.preferences.addons['cycles'].preferences
        try:
            prefs.compute_device_type='OPTIX'
            prefs.refresh_devices()
            for item in prefs.devices:
                item.use=item.type=='OPTIX'
            names=[d.name for d in prefs.devices if d.use]
            if names:
                scene.cycles.device='GPU'
                return 'OPTIX '+' + '.join(names)
        except (TypeError,RuntimeError) as err:
            print('OPTIX unavailable',err)
    scene.cycles.device='CPU'
    return 'CPU'


def unwrap_surface(obj):
    # Project into the local plane least distorted by foreshortening. The
    # second UV set will still be unwrapped globally for the irradiance atlas.
    mesh=obj.data
    positions=np.empty((len(mesh.vertices),3),'f')
    index=np.empty(len(mesh.loops),'i')
    normals=np.empty((len(mesh.polygons),3),'f')
    counts=np.empty(len(mesh.polygons),'i')
    mesh.vertices.foreach_get('co',positions.ravel())
    mesh.loops.foreach_get('vertex_index',index)
    mesh.polygons.foreach_get('normal',normals.ravel())
    mesh.polygons.foreach_get('loop_total',counts)
    orient=np.argmax(abs(normals),axis=1).repeat(counts)
    axis=np.array([[1,2],[0,2],[0,1]])[orient]
    uv=np.take_along_axis(positions[index],axis,axis=1)
    scale={'Ormolu':.32,'Nickel':.47,'Copper':.34,'Basalt':.65}.get(obj['finish'],.54)
    mesh.uv_layers[0].data.foreach_set('uv',(uv/scale).ravel())


def denoise(build, image, name):
    """Run Blender's compositor OIDN node at the exact bake resolution, in scene-linear space."""
    size=build.args.size
    output=build.output/(name+'-oidn.exr')
    scene=bpy.data.scenes.new('Denoise pass')
    cam=bpy.data.cameras.new('Filter')
    obj=bpy.data.objects.new('Filter',cam)
    scene.collection.objects.link(obj)
    scene.camera=obj
    try:
        scene.render.engine='CYCLES'
        scene.cycles.samples=1
        scene.cycles.use_denoising=False
        scene.render.resolution_x=scene.render.resolution_y=size
        scene.render.resolution_percentage=100
        scene.render.image_settings.file_format='OPEN_EXR'
        scene.render.image_settings.color_depth='32'
        scene.render.filepath=str(output)
        scene.use_nodes=True
        nodes=scene.node_tree.nodes
        nodes.clear()
        src=nodes.new('CompositorNodeImage')
        src.image=image
        node=nodes.new('CompositorNodeDenoise')
        node.use_hdr=True
        out=nodes.new('CompositorNodeComposite')
        scene.node_tree.links.new(src.outputs['Image'],node.inputs['Image'])
        scene.node_tree.links.new(node.outputs['Image'],out.inputs['Image'])
        if 'FINISHED' not in bpy.ops.render.render(scene=scene.name,write_still=True):
            raise ValueError('OIDN failed')
        filtered=bpy.data.images.load(str(output),check_existing=False)
        data=np.empty((size,size,4),'f')
        filtered.pixels.foreach_get(data.ravel())
        bpy.data.images.remove(filtered)
        if not np.isfinite(data).all() or data[:,:,:3].max()<.005:
            raise ValueError('Empty OIDN pass')
        return data
    finally:
        bpy.data.scenes.remove(scene)
        bpy.data.objects.remove(obj,do_unlink=True)
        bpy.data.cameras.remove(cam)


def panorama(build,*,rotation=0,location=(0,0,1.37),samples=32):
    scene=build.scene
    cam=bpy.data.cameras.new('Environment probe')
    cam.type='PANO'
    cam.panorama_type='EQUIRECTANGULAR'
    obj=bpy.data.objects.new('Panorama',cam)
    scene.collection.objects.link(obj)
    obj.location=location
    obj.rotation_euler=(pi/2,0,rotation)
    scene.camera=obj
    scene.render.resolution_x,scene.render.resolution_y=2048,1024
    scene.cycles.samples=min(samples,build.args.samples)
    scene.render.image_settings.file_format='HDR'
    scene.render.filepath=str(build.output/'house.hdr')
    if 'FINISHED' not in bpy.ops.render.render(write_still=True):
        raise ValueError('Panorama failed')
    build.receipt['panorama']={'resolution':[2048,1024],'camera':list(obj.location),'samples':scene.cycles.samples}
    print('PANORAMA',build.receipt['panorama'],flush=True)
    (build.output/'cycles.json').write_text(json.dumps(build.receipt,indent=2)+'\n',encoding='utf8')
    bpy.data.objects.remove(obj,do_unlink=True)
    bpy.data.cameras.remove(cam)

