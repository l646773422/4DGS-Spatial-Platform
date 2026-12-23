import * as T from '../../../vendor/three/build/three.module.min.js';
import {lampVertex} from './grotto-light.js';
import {paintedSilk} from './painted-silk.js';

const smooth=T.MathUtils.smoothstep;
const range=Math.sqrt(10.32)+.001; // account for float transforms at the boundary

export function smokeAt(p,lamps){
 let smoke=0;
 for(const [x,y,z] of lamps){
  const dy=p.y-y,h=Math.max(.23,dy);
  if(h>2.64||dy<-.22)continue;
  const side=Math.hypot(p.x-x,p.z-z)/(.36+h*.387);
  smoke+=2**(-side*side)*smooth(dy,-.22,.46)*(1-smooth(h,1.16,2.64));
 }
 return smoke;
}

// The complete GLB transform includes the dequantisation and the Bearing
// translation under ShowSpindle. Its published track rotates about stage Y.
export function lampCandidates(mesh,inverseRoot,lamps){
 const local=inverseRoot.clone().multiply(mesh.matrixWorld);
 let parent=mesh.parent;
 while(parent&&parent.name!=='ShowSpindle')parent=parent.parent;
 const axis=parent&&new T.Vector3().setFromMatrixPosition(parent.matrixWorld).applyMatrix4(inverseRoot);
 const box=new T.Box3(),point=new T.Vector3();
 const {position}=mesh.geometry.attributes;
 const smoke=mesh.userData.finish==='Fresco'?new Float32Array(position.count):null;
 let radius=0;
 for(let i=0;i<position.count;i++){
  point.fromBufferAttribute(position,i).applyMatrix4(local);
  box.expandByPoint(point);
  if(axis)radius=Math.max(radius,Math.hypot(point.x-axis.x,point.z-axis.z));
  if(smoke)smoke[i]=smokeAt(point,lamps);
 }
 if(axis){
  box.min.x=axis.x-radius;box.max.x=axis.x+radius;
  box.min.z=axis.z-radius;box.max.z=axis.z+radius;
 }
 // |wave|, |turn|, |answer| and the edge envelope are all <= 1.
 if(mesh.userData.finish==='Silk')box.expandByVector(new T.Vector3(.117+.42,.063+.187,.084));
 const indices=[];
 for(let i=0;i<lamps.length;i++)if(box.distanceToPoint(point.fromArray(lamps[i]))<=range)indices.push(i);
 return {indices,smoke,box};
}

// Two half-planes × eight Z slabs. The end slabs are unbounded. A sphere
// crossing the centre is tested on *both* sides, in the original wick order.
// Twelve entries per zone (three ivec4s), with -1 only in unused slots.
export function frescoZones(lamps,indices){
 const table=new Int32Array(16*12).fill(-1);
 for(let slab=0;slab<8;slab++)for(let side=0;side<2;side++){
  const near=slab?(slab-4)*1.5:-Infinity;
  const far=slab===7?Infinity:(slab-3)*1.5;
  let k=(slab*2+side)*12;
  for(const i of indices){
   const [x,,z]=lamps[i];
   if(Math.hypot(Math.max(0,side?-x:x),Math.max(near-z,0,z-far))<=range)table[k++]=i;
  }
 }
 return table;
}

export async function prepareGrotto(layers,lamps,signal){
 const silkMap=layers.ownTexture(await paintedSilk(signal));
 signal.throwIfAborted();
 layers.back.updateWorldMatrix(true,true);
 const inverseRoot=layers.back.matrixWorld.clone().invert();
 return (mesh,material)=>{
  const {defines,uniforms}=material;
  defines.GROTTO_OPT=1;
  const {finish}=mesh.userData;
  // Submit the raised deck before the two-triangle pavement beneath it.
  if(finish==='Deck'||finish==='Pavement'){
   if(finish==='Pavement')mesh.renderOrder=1;
   return;
  }
  defines.GROTTO_VERTEX=1;
  material.vertexShader=lampVertex+material.vertexShader;
  const {indices,smoke}=lampCandidates(mesh,inverseRoot,lamps);
  if(finish==='Roof'){
   uniforms.silkMap={value:silkMap};
   defines.GROTTO_EMPTY=1;
   return;
  }
  if(smoke){
   mesh.geometry.setAttribute('lampBlack',new T.BufferAttribute(smoke,1));
   defines.GROTTO_FRESCO=1;
   uniforms.lampZones={value:frescoZones(lamps,indices)};
  }else if(!indices.length)defines.GROTTO_EMPTY=1;
  else if(indices.length<lamps.length){
   defines.GROTTO_SUBSET=1;
   uniforms.lampIndices={value:Int32Array.from(indices)};
   uniforms.lampCount={value:indices.length};
  }
 };
}
