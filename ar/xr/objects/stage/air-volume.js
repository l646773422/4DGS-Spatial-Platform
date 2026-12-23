import * as T from '../../../vendor/three/build/three.module.min.js';

const sides=24;
const up=new T.Vector3(0,1,0);

// A convex cut needs one new outward-facing cap. Keep one intersection per
// crossing edge (the copy entering a face), then wind them about their mean.
function clipper(){
 const faces=Array.from({length:sides+5},()=>[]),cuts=[];
 const centre=new T.Vector3(),x=new T.Vector3(),y=new T.Vector3();
 const vertices=Array.from({length:2*(sides+5)},()=>new T.Vector3());
 const order=(a,b)=>a.angle-b.angle;
 const result=[];
 return (source,normal,d)=>{
  result.length=cuts.length=0;
  let next=0;
  for(const face of source){
   const out=faces[result.length];
   out.length=0;
   let a=face[face.length-1],da=normal.dot(a)+d;
   for(const b of face){
    const db=normal.dot(b)+d;
    if((da<0)!==(db<0)){
     const intersection=vertices[next++].lerpVectors(a,b,da/(da-db));
     out.push(intersection);
     if(da<0)cuts.push(intersection);
    }
    if(db>=0)out.push(b);
    a=b;da=db;
   }
   if(out.length>=3)result.push(out);
  }
  if(cuts.length>=3){
   centre.setScalar(0);
   for(const p of cuts)centre.add(p);
   centre.divideScalar(cuts.length);
   x.set(1,0,0);
   if(Math.abs(normal.x)>.9)x.copy(up);
   y.crossVectors(x,normal).normalize();
   x.crossVectors(normal,y);
   const cx=x.dot(centre),cy=y.dot(centre);
   for(const p of cuts)p.angle=Math.atan2(y.dot(p)-cy,x.dot(p)-cx);
   result.push(cuts.sort(order));
  }
  return result;
 };
}

function cylinder(start,end,axis,radius){
 const x=new T.Vector3(1,0,0);
 if(Math.abs(axis.y)<.99)x.copy(up);
 x.cross(axis).normalize();
 const y=new T.Vector3().crossVectors(axis,x);
 const ring=c=>Array.from({length:sides},(_,i)=>{
  const a=i*2*Math.PI/sides;
  return c.clone().addScaledVector(x,radius*Math.cos(a)).addScaledVector(y,radius*Math.sin(a));
 });
 const a=ring(start),b=ring(end);
 const faces=a.map((p,i)=>{
  const j=(i+1)%sides;
  return [p,a[j],b[j],b[i]];
 });
 faces.push(a.reverse(),b);
 const basis=new T.Matrix3().set(x.x,x.y,x.z,y.x,y.y,y.z,axis.x,axis.y,axis.z);
 return {solid:clipper()(faces,up,0),basis};
}

// Rasterise the actual entry surface. Clip to the shared dancer plane and
// close each eye's near plane too, so a viewer can walk inside the beam.
// All scratch storage, attribute arrays and GL buffers live with the set.
export function beamVolume(layers,start,end,axis,radius){
 const {solid,basis}=cylinder(start,end,axis,radius);
 // A moving cloud gap translates the shaft along X. Shift each shared
 // hull vertex once, before clipping either half to the dancer or eye.
 const vertices=[...new Set(solid.flat())];
 const offsets=vertices.map(p=>p.x-start.x);
 let origin=start.x;
 const halves=[-1,1].map(side=>{
  const geometry=new T.BufferGeometry(),clip=clipper(),nearClip=clipper();
  // With F supporting planes a convex polyhedron has at most 4F-12 triangles.
  const position=new T.BufferAttribute(new Float32Array(9*(4*(sides+5)-12)),3);
  geometry.setAttribute('position',position.setUsage(T.DynamicDrawUsage));
  geometry.setDrawRange(0,0);
  let part,clipped;
  const plane=new T.Vector4(NaN),normal=new T.Vector3();
  function prepare(split,forward,d,nearby,moved){
   if(moved||!plane.equals(split)){
    plane.copy(split);
    normal.set(split.x,split.y,split.z).multiplyScalar(side);
    part=clip(solid,normal,side*split.w);
   }else if(!clipped&&!nearby)return;
   clipped=nearby;
   const faces=nearby?nearClip(part,forward,d):part;
   let count=0;
   for(const face of faces){
    for(let i=2;i<face.length;i++){
     face[0].toArray(position.array,count++*3);
     face[i-1].toArray(position.array,count++*3);
     face[i].toArray(position.array,count++*3);
    }
   }
   geometry.setDrawRange(0,count);
   position.needsUpdate=true;
  }
  return {geometry,prepare};
 });
 const eye=new T.Vector3(),forward=new T.Vector3(),local=new T.Matrix4(),delta=new T.Vector3();
 layers.beamEye=view=>{
  const {airPlane,stageInverse}=layers.uniforms;
  const p=view.projection;
  local.fromArray(view.matrix).premultiply(stageInverse.value);
  eye.setFromMatrixPosition(local);
  forward.setFromMatrixColumn(local,2).negate();
  // The hardware can clip the hull unless the near rectangle actually
  // overlaps it. Bound the larger corner for asymmetric XR frusta.
  const near=p[14]/(p[10]-1)+.0001;
  const corner=near*Math.hypot(1,(1+Math.abs(p[8]))/p[0],(1+Math.abs(p[9]))/p[5]);
  delta.subVectors(eye,start);
  delta.addScaledVector(axis,-delta.dot(axis));
  const nearby=delta.lengthSq()<(radius+corner)**2;
  const d=-forward.dot(eye)-near;
  const moved=origin!==start.x;
  if(moved){
   origin=start.x;
   for(let i=0;i<vertices.length;i++)vertices[i].x=origin+offsets[i];
  }
  for(const half of halves)half.prepare(airPlane.value,forward,d,nearby,moved);
 };
 return {geometries:halves.map(h=>h.geometry),basis};
}
