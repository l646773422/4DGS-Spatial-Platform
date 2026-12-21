import * as T from '../../../vendor/three/build/three.module.min.js';

// Radius and the two slopes of y-1.12 = sx*x + sz*z, identical to
// observatory_rings.py. The third component of motion is independent of
// the viewer and of the number of frames the device actually displayed.
export const ORBITS=Object.freeze([
 [6.9,.51,.448,.033],[8.6,-.496,-.441,-.024],[10.3,-.167,.472,.017]
].map(Object.freeze));

const center=new T.Matrix4().makeTranslation(0,1.12,0);

// Match both the calibrated index and the structural ring in stage space.
// If their GLB ancestors differ, conjugate the same world-space rotation by
// each parent transform. Never rotate around a Meshopt quantization origin.
function carrier(parent,back,name){
 const fromParent=new T.Matrix4();
 for(let node=parent;node!==back;node=node.parent){
  if(!node)throw Error('Meridian outside the observatory root');
  if(node.matrixAutoUpdate)node.updateMatrix();
  fromParent.premultiply(node.matrix);
 }
 const toParent=fromParent.clone().invert().multiply(center);
 const fromPivot=toParent.clone().invert();
 const pivot=new T.Group();
 pivot.name=name;pivot.matrixAutoUpdate=false;
 parent.add(pivot);
 return {pivot,apply(rotation){
  pivot.matrix.multiplyMatrices(toParent,rotation).multiply(fromPivot);
  pivot.matrixWorldNeedsUpdate=true;
 }};
}

function track(back,byName,names){
 const parents=new Map();
 for(const name of names){
  const mesh=byName.get(name);
  if(!mesh?.parent)throw Error('Missing observatory component '+name);
  const parent=mesh.parent;
  if(!parents.has(parent))parents.set(parent,carrier(parent,back,'Axis '+names[0]));
  parents.get(parent).pivot.add(mesh);
 }
 return [...parents.values()];
}

// A sliding bronze sight advances from one tooth to the next, with a
// short dwell and smooth mechanical acceleration at each end of the stroke.
function indexDrive(time,period,teeth){
 const phase=time/period,whole=Math.floor(phase);
 const step=T.MathUtils.smoothstep(phase-whole,.19,.87);
 return (whole+step)*(2*Math.PI/teeth);
}

export function createObservatoryRings(back,uniforms,meshes){
 const byName=new Map(meshes.map(mesh=>[mesh.name,mesh]));
 const rotation=new T.Matrix4(),plane=new T.Matrix4(),blendTo=new T.Quaternion();
 const target=new T.Vector3(0,1,.178).normalize();
 const axes=ORBITS.map(([,sx,sz,speed],i)=>{
  const suffix='ABC'[i];
  const normal=new T.Vector3(-sx,1,-sz).normalize();
  const body=track(back,byName,['Meridian'+suffix,'Dial'+suffix]);
  const sight=i===1?null:track(back,byName,['Carriage'+suffix]);
  const align=new T.Quaternion().setFromUnitVectors(normal,target);
  return (t,mix)=>{
   const turn=t*speed;
   // Rotate the entire calibrated plane, including the sight and its ticks.
   // In-plane spin alone cannot align rings with different inclinations.
   blendTo.identity().slerp(align,mix);
   plane.makeRotationFromQuaternion(blendTo);
   rotation.makeRotationAxis(normal,turn).premultiply(plane);
   for(const layer of body)layer.apply(rotation);
   if(sight){
    const tick=i===0?-indexDrive(t,2.6,38):indexDrive(t,3.3,48);
    rotation.makeRotationAxis(normal,turn+tick).premultiply(plane);
    for(const layer of sight)layer.apply(rotation);
   }
  };
 });
 let previous,previousMix;
 return {update(state,scene){
  const cue=scene.evaluated?.alignment;
  // In comfort mode the structures stay fixed. Only their light sights converge.
  const mix=scene.intro?.reducedMotion?0:cue?.mix??0;
  const lead=mix?0:uniforms.uRitual?.value.x??0;
  const t=scene.intro?.reducedMotion?0:uniforms.clock.value+lead;
  if(t===previous&&mix===previousMix)return;
  previous=t;previousMix=mix;
  const time=mix?cue.rotationTime:t;
  axes[0](time,mix);axes[1](time,mix);axes[2](t,0);
  // Windowed reconstruction still owns every object's visibility and shader.
 }};
}
