"""Build mobile object assets from the original paired PLY and OBJ exports.

Requires numpy, scipy, trimesh, rtree, coacd and pillow. Run from any cwd.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil

import coacd
import numpy as np
from PIL import Image, ImageDraw
from scipy.spatial.transform import Rotation
import trimesh

ROOT = Path(__file__).resolve().parents[2]
PRESETS = {
    'yes_hand': (.15, [0, 1, 0], [0, 0, 1]),
    'Jake': (.14, [-.70, .20, -.69], [0, 1, 0]),
    'Kunkun': (.12, [-.64, .10, -.76], [0, -1, 0]),
    'Shiba': (.12, [.19, .15, .97], [0, 1, 0]),
    'Squirtle': (.13, [0, 1, 0], [-1, 0, 0]),
}


def unit(a):
    return a / np.linalg.norm(a)


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':'))+'\n', encoding='utf-8')


def read_ply(path):
    with path.open('rb') as stream:
        header = []
        for line in stream:
            if line.strip() == b'end_header':
                break
            header.append(line.strip().decode('ascii'))
        if header[:2] != ['ply', 'format binary_little_endian 1.0']:
            raise ValueError(f'Unsupported PLY header in {path}')
        count = int(next(line.split()[2] for line in header if line.startswith('element vertex ')))
        fields = [re.fullmatch(r'property float (\w+)', line)[1] for line in header if line.startswith('property ')]
        data = np.frombuffer(stream.read(), '<f4').reshape(count, len(fields))
    return data[:, [fields.index(k) for k in 'xyz']], data[:, [fields.index(f'f_dc_{k}') for k in range(3)]]


def stats(mesh):
    counts = np.bincount(mesh.edges_unique_inverse)
    return dict(vertices=len(mesh.vertices), faces=len(mesh.faces), bounds=mesh.bounds.tolist(),
                openEdges=int(sum(counts==1)), nonManifoldEdges=int(sum(counts>2)),
                degenerateFaces=int(sum(~mesh.nondegenerate_faces())), winding=bool(mesh.is_winding_consistent))


def repair(mesh, name):
    if name == 'Kunkun':
        vertices, faces = mesh.vertices.copy(), mesh.faces.copy()
        for source, target in [(5036, 4921), (3997, 3991)]:
            if np.linalg.norm(vertices[source]-vertices[target])>.002:
                raise ValueError('Kunkun source topology changed')
            faces[faces==source] = target
        mesh = trimesh.Trimesh(vertices, faces, process=False)
        mesh.update_faces(mesh.nondegenerate_faces() & mesh.unique_faces())
    components = sorted(mesh.split(only_watertight=False, repair=False), key=lambda m:len(m.vertices), reverse=True)
    body = components[0]
    trimesh.repair.fix_normals(body)
    if not body.is_volume:
        raise ValueError(f'{name} physics mesh has invalid winding or open edges: {stats(body)}')
    return body, components


def distances(mesh, points):
    values = [trimesh.proximity.closest_point(mesh, pts)[1] for pts in np.array_split(points, max(1,len(points)//256))]
    return np.quantile(np.concatenate(values), [.5,.95,.99]).tolist()


def overlay(path, name, points, color, mesh, hulls):
    image = Image.new('RGB',(860,460),'#15201e')
    draw = ImageDraw.Draw(image)
    draw.text((18,10),f'{name}  |  left: PLY centers and OBJ outline  |  right: convex pieces',fill='white')
    colors = list(map(tuple,np.clip((.5+.28209479*color)*255,0,255).astype(int)))
    inks = ['#c4ed94','#eeb87a','#86d7ff','#f7a4af','#cfadff','#88d9c6']
    for row,(horizontal,depth) in enumerate([(0,2),(2,0)]):
        lo,hi = mesh.bounds
        s = 190 / max(hi-lo)
        def pixel(p,column):
            center=(lo+hi)/2
            return (215+430*column+(p[horizontal]-center[horizontal])*s,
                    138+210*row-(p[1]-center[1])*s)
        view = 'front' if row==0 else 'side'
        draw.text((18,34+row*210),view,fill='white')
        for index in np.argsort(points[:,depth]):
            x,y=pixel(points[index],0)
            draw.ellipse((x-1,y-1,x+1,y+1),fill=colors[index])
        normals = mesh.face_normals[mesh.face_adjacency][:,:,depth]
        silhouette = mesh.face_adjacency_edges[normals[:,0]*normals[:,1]<0]
        for a,b in silhouette:
            draw.line([pixel(mesh.vertices[a],0),pixel(mesh.vertices[b],0)],fill='#82ada5')
        for i,(vertices,faces) in enumerate(hulls):
            for face in faces:
                polygon = [pixel(p,1) for p in vertices[face]]
                draw.line(polygon+polygon[:1],fill=inks[i%len(inks)])
    image.save(path)


def build(source, target, reports, names):
    target.mkdir(parents=True, exist_ok=True)
    reports.mkdir(parents=True, exist_ok=True)
    manifest_path = target/'catalog.json'
    items = {item['name']:item for item in json.loads(manifest_path.read_text())['items']} if manifest_path.exists() else {}
    audit_path = reports/'geometry.json'
    audit = json.loads(audit_path.read_text())['items'] if audit_path.exists() else {}
    coacd.set_log_level('warn')
    for name in names:
        display_size,up,front=PRESETS[name]
        original = source/name
        ply,obj = (original/f'{name}.{ext}' for ext in ('ply','obj'))
        points,colors=read_ply(ply)
        raw=trimesh.load_mesh(obj,process=False,maintain_order=True)
        mesh,components=repair(raw,name)
        up=unit(np.asarray(up,dtype=float))
        front=unit(front-np.dot(up,front)*up)
        axes=np.array([np.cross(up,front),up,front])
        pivot=mesh.center_mass
        if not mesh.contains([pivot])[0]:
            triangles=mesh.triangles
            candidates=triangles.mean(axis=1)-.001*mesh.face_normals
            for index in np.argsort(np.linalg.norm(candidates-mesh.center_mass,axis=1)):
                if mesh.contains([candidates[index]])[0]:
                    pivot=candidates[index]
                    break
            else:
                raise ValueError(f'{name} has no verified internal pivot')
        size=display_size/np.ptp(mesh.vertices@axes.T,axis=0).max()
        local=trimesh.Trimesh((mesh.vertices-pivot)@axes.T*size,mesh.faces,process=False)
        # CoACD measures concavity in normalized space. Keep digits/appendages in separate convex pieces.
        pieces=coacd.run_coacd(coacd.Mesh(local.vertices,local.faces),threshold=.045,
                              preprocess_mode='off',max_convex_hull=20,resolution=1400,
                              mcts_nodes=15,mcts_iterations=70,mcts_max_depth=3,
                              decimate=True,max_ch_vertex=48,seed=19)
        hulls=[np.asarray(vertices).round(7).reshape(-1).tolist() for vertices,faces in pieces if len(vertices)>=4 and len(faces)>=4]
        if not hulls:
            raise ValueError(f'Empty convex decomposition for {name}')
        # Uniform-density OBJ mass properties. Convex approximation overlaps do not add mass twice.
        mass=max(.025,float(local.volume*650))
        inertia,frame=np.linalg.eigh(local.moment_inertia*(mass/local.volume))
        if np.linalg.det(frame)<0:
            frame[:,0]*=-1
        destination=target/name.lower()
        destination.mkdir(exist_ok=True)
        (destination/'physics.obj').write_text(local.export(file_type='obj'),encoding='ascii')
        write_json(destination/'collider.json',dict(hulls=hulls,mass=mass,com=local.center_mass.tolist(),
                   inertia=inertia.tolist(),inertiaFrame=Rotation.from_matrix(frame).as_quat().tolist()))
        for file in (ply,obj):
            shutil.copyfile(file,destination/file.name)
        resources={key:dict(path=f'{destination.name}/{filename}',sha256=hashlib.sha256((destination/filename).read_bytes()).hexdigest())
                   for key,filename in [('ply',ply.name),('obj',obj.name),('physics','physics.obj'),('collider','collider.json')]}
        item=dict(id=name.lower(),name=name,size=display_size,scale=float(size),pivot=pivot.tolist(),
                  sourceRight=axes[0].tolist(),sourceUp=up.tolist(),sourceFront=front.tolist(),resources=resources)
        items[name]=item
        audit[name]=dict(gaussians=len(points),plyBounds=[points.min(axis=0).tolist(),points.max(axis=0).tolist()],
                         obj=stats(raw),physics=stats(mesh),sourceCenterOfMass=mesh.center_mass.tolist(),
                         components=[dict(vertices=len(part.vertices),center=part.centroid.tolist(),
                                          bounds=part.bounds.tolist(),
                                          nearestPlyCenter=float(trimesh.proximity.ProximityQuery(part).vertex(points)[0].min()),
                                          nearestMainSurface=float(trimesh.proximity.closest_point(mesh,part.vertices)[1].min()))
                                     for part in components[1:]],
                         componentCount=len(components),surfaceDistanceP50P95P99=distances(raw,points),
                         hulls=len(hulls),calibration=item)
        overlay(reports/f'{name}.png',name,(points-pivot)@axes.T*size,colors,local,pieces)
        write_json(manifest_path,dict(schemaVersion=1,items=[items[n] for n in PRESETS if n in items]))
        print(name,'components',len(components),'hulls',len(hulls),'pivot',pivot,'open edges',stats(mesh)['openEdges'],flush=True)
    write_json(audit_path,dict(items=audit,unpaired=sorted(p.name for p in source.glob('*.ply'))))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source',type=Path,default=ROOT/'dist/outputs')
    parser.add_argument('--target',type=Path,default=ROOT/'ar/content/objects')
    parser.add_argument('--reports',type=Path,default=ROOT/'test-results/mobile-3dgs')
    parser.add_argument('--only',choices=PRESETS)
    args=parser.parse_args()
    build(args.source,args.target,args.reports,[args.only] if args.only else PRESETS)
