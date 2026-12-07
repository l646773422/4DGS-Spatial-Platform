import {point,translated,insidePolygon} from '../../spatial/math.js';

export const MAX_FLOOR_OFFSET_CM=20;
export const isTable=plane=>['table','desk','platform'].includes(plane.label?.toLowerCase());
const NON_FLOOR_LABELS=['table','desk','platform','ceiling','wall','seat','couch'];

export function isFloor(plane){
 if(plane.id==='reference-floor')return true;
 const label=plane.label?.toLowerCase();
 if(Math.abs(plane.matrix[5])<=.85)return false;
 if(label==='floor'||label==='ground')return true;
 return Math.abs(plane.matrix[13])<.18&&!NON_FLOOR_LABELS.includes(label);
}

function polygonArea(polygon){
 if(!Array.isArray(polygon)||polygon.length<3)return 0;
 let sum=0;
 for(let i=0;i<polygon.length;i++){
  const a=polygon[i],b=polygon[(i+1)%polygon.length];
  sum+=a[0]*b[2]-b[0]*a[2];
 }
 return Math.abs(sum)*.5;
}

export function findRoomFloor(planes){
 const tagged=planes.filter(isFloor);
 if(tagged.length){
  return tagged.sort((a,b)=>(polygonArea(b.polygon)-polygonArea(a.polygon))||(Math.abs(a.matrix[13])-Math.abs(b.matrix[13])))[0];
 }
 const candidates=planes.filter(p=>Math.abs(p.matrix[5])>.85&&
  !NON_FLOOR_LABELS.includes(p.label?.toLowerCase())&&
  Math.abs(p.matrix[13])<.65&&polygonArea(p.polygon)>=1.2);
 if(!candidates.length)return null;
 return candidates.sort((a,b)=>(a.matrix[13]-b.matrix[13])||(polygonArea(b.polygon)-polygonArea(a.polygon)))[0];
}

function raisedPlane(plane,meters){
 const matrix=plane.matrix.slice();matrix[13]+=meters;
 return {...plane,matrix};
}

export function entryFloorPose(viewer){
 const [x,,z]=viewer.slice(12,15),length=Math.hypot(viewer[8],viewer[10]);
 const [sin,cos]=length>.15?[viewer[8]/length,viewer[10]/length]:[0,1];
 const pose=translated(x,0,z);
 pose[0]=cos;pose[2]=-sin;pose[8]=sin;pose[10]=cos;
 return pose;
}

export function rectangularPlane(id,matrix,w,d,label){
 return {id,matrix,revision:0,label,orientation:'horizontal',polygon:[[-w,0,-d],[w,0,-d],[w,0,d],[-w,0,d]]};
}

export function practicePlanes(viewer,virtual){
 const [x,,z]=viewer.slice(12,15);
 const floor=rectangularPlane('reference-floor',translated(x,0,z),5,5,virtual?'练习地面':'参考地面');
 if(!virtual)return [floor];
 const table=entryFloorPose(viewer);
 table.set(point(table,[0,.75,-1.35]),12);
 return [floor,rectangularPlane('practice-table',table,.55,.36,'练习桌')];
}

const turn=(a,b,c)=>(b[0]-a[0])*(c[2]-a[2])-(b[2]-a[2])*(c[0]-a[0]);
function triangles(polygon){
 const order=polygon.map((_,i)=>i);
 const area=polygon.reduce((sum,a,i)=>{const b=polygon[(i+1)%polygon.length];return sum+a[0]*b[2]-b[0]*a[2];},0);
 if(Math.abs(area)<1e-8)return [];
 if(area>0)order.reverse();
 const faces=[];
 while(order.length>3){
  const ear=order.findIndex((b,i)=>{
   const a=order[(i+order.length-1)%order.length],c=order[(i+1)%order.length];
   return turn(polygon[a],polygon[b],polygon[c])< -1e-9&&
    !order.some(p=>p!==a&&p!==b&&p!==c&&insidePolygon(polygon[p],[polygon[a],polygon[b],polygon[c]]));
  });
  if(ear<0)return [];
  faces.push(order[(ear+order.length-1)%order.length],order[ear],order[(ear+1)%order.length]);order.splice(ear,1);
 }
 return faces.concat(order);
}

export class XRRoom {
 constructor(physics){this.physics=physics;this.surfaces=new Map();this.floorOffsetCm=0;}

 get floors(){return [...this.surfaces.values()].filter(entry=>entry.floor);}

 update(planes){
  const {R,world}=this.physics;
  for(const plane of planes){
   const prior=this.surfaces.get(plane.id);
   // Tracking can refine a plane's pose without changing its polygon revision.
   if(prior&&prior.source.revision===plane.revision&&
    plane.matrix.every((v,i)=>Math.abs(v-prior.source.matrix[i])<.001))continue;
   const polygon=plane.polygon.filter((p,i,list)=>{
    const q=list[(i+1)%list.length];return Math.hypot(p[0]-q[0],p[2]-q[2])>1e-6;
   });
   if(polygon.length<3)continue;
   const indices=triangles(polygon);if(!indices.length)continue;
   if(plane.matrix[5]<-.85)for(let i=0;i<indices.length;i+=3)[indices[i+1],indices[i+2]]=[indices[i+2],indices[i+1]];
   const vertices=new Float32Array(polygon.flatMap(p=>point(plane.matrix,p)));
   const floor=isFloor(plane),meters=floor?this.floorOffsetCm/100:0;
   const collider=world.createCollider(R.ColliderDesc.trimesh(vertices,new Uint32Array(indices))
    .setTranslation(0,meters,0).setFriction(.72).setRestitution(.12));
   if(prior)world.removeCollider(prior.collider,true);
   this.surfaces.set(plane.id,{source:plane,plane:meters?raisedPlane(plane,meters):plane,collider,floor});
  }
  return [...this.surfaces.values()].map(entry=>entry.plane);
 }

 setFloorOffset(cm){
  const value=Math.max(-MAX_FLOOR_OFFSET_CM,Math.min(MAX_FLOOR_OFFSET_CM,cm));
  const delta=(value-this.floorOffsetCm)/100;
  if(!delta)return 0;
  const {world,held}=this.physics,heldBody=held?.item.body.handle,resting=new Map(),floors=this.floors;
  for(const {collider} of floors)world.contactPairsWith(collider,other=>{
   const body=other.parent();
   if(!body?.isDynamic()||body.handle===heldBody||resting.has(body.handle))return;
   world.contactPair(collider,other,manifold=>{
    for(let i=0;i<manifold.numSolverContacts();i++)if(manifold.solverContactDist(i)<=.008){
     resting.set(body.handle,body);break;
    }
   });
  });
  this.floorOffsetCm=value;
  for(const floor of floors){
   floor.plane=raisedPlane(floor.source,value/100);
   floor.collider.setTranslation({x:0,y:value/100,z:0});
  }
  for(const body of resting.values()){
   const {x,y,z}=body.translation();body.setTranslation({x,y:y+delta,z},true);
  }
  world.propagateModifiedBodyPositionsToColliders();
  return delta;
 }

 remove(id){const entry=this.surfaces.get(id);if(entry){this.physics.world.removeCollider(entry.collider,true);this.surfaces.delete(id);}}
}
