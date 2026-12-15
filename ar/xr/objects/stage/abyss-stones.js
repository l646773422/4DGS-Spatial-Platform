import * as T from '../../../vendor/three/build/three.module.min.js';

// Insert a translation *above* each GLB node. In particular the Meshopt
// dequantization scale and origin are different for basalt and its fine
// inlays. Equal deltas in primitive space would pull the two apart.
function carrier(back,parent,slot){
 const ancestors=new T.Matrix4();
 for(let node=parent;node!==back;node=node.parent){
  if(!node)throw Error('Abyss monolith outside the stage root');
  if(node.matrixAutoUpdate)node.updateMatrix();
  ancestors.premultiply(node.matrix);
 }
 // Do not normalize this vector. One stage metre can span many parent units.
 const inverse=new T.Matrix3().setFromMatrix4(ancestors).invert();
 const up=new T.Vector3(0,1,0).applyMatrix3(inverse);
 const pivot=new T.Group();
 pivot.name='Suspension '+slot;
 parent.add(pivot);
 return {pivot,up};
}

export function createAbyssStones(back,uniforms,meshes){
 const byName=new Map(meshes.map(mesh=>[mesh.name,mesh]));
 const groups=Array.from('ABCD',slot=>{
  const tracks=new Map();
  for(const name of ['Monolith'+slot,'Rune'+slot]){
   const piece=byName.get(name);
   if(!piece?.parent)throw Error('Missing abyss monolith layer '+name);
   const parent=piece.parent;
   if(!tracks.has(parent))tracks.set(parent,carrier(back,parent,slot));
   tracks.get(parent).pivot.add(piece);
  }
  return [...tracks.values()];
 });
 let previous;
 return {
  update(state,scene,blend){
   const time=scene.intro?.reducedMotion?null:uniforms.clock.value;
   if(time===previous)return;
   previous=time;
   for(let i=0;i<groups.length;i++){
    const h=time===null?0:.193*Math.sin(time*(.344+.019*i)+1.567*i)
     +.046*Math.sin(time*.637+2.79*i);
    for(const track of groups[i])track.pivot.position.copy(track.up).multiplyScalar(h);
   }
   // The venue's zone reconstruction owns per-mesh visibility and materials.
  }
 };
}
