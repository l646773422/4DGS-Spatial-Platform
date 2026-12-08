import {inverseRigid,multiply,point,scaled,translated} from '../../spatial/math.js';
import {add,sub,scale,unit} from '../../objects/hand-space.js';

const curl=[0,0,1];
// Joint angles in degrees for the bundled left-hand mesh. The thumb opposes
// the middle finger while the other fingers stay curled through the snap.
const fingers=[
 {first:1,axis:unit([-.1,-1,-.1]),open:[10,4,4],contact:[55,5,14],release:[26,4,2]},
 {first:6,axis:curl,open:[12,22,12]},
 {first:11,axis:unit([.16,0,1]),open:[12,16,10],contact:[40,45,30],release:[62,70,44]},
 {first:16,axis:curl,open:[44,49,29]},
 {first:21,axis:curl,open:[49,50,32]}
];
const palmBasis=new Float32Array([0,0,1,0,0,-1,0,0,1,0,0,0,0,0,0,1]);
const mount=translated(0,-.225,-1.03);
mount[0]=mount[10]=Math.cos(.54);mount[8]=-Math.sin(.54);mount[2]=-mount[8];
const palm=scaled(multiply(mount,palmBasis),1.24);
const ease=t=>t*t*(3-2*t);

function hinge(pivot,[x,y,z],degrees){
 const radians=degrees*Math.PI/180,c=Math.cos(radians),s=Math.sin(radians),k=1-c;
 const m=new Float32Array([c+x*x*k,y*x*k+z*s,z*x*k-y*s,0,x*y*k-z*s,c+y*y*k,z*y*k+x*s,0,
  x*z*k+y*s,y*z*k-x*s,c+z*z*k,0,0,0,0,1]);
 m.set(sub(pivot,point(m,pivot)),12);
 return m;
}

function restPositions(mesh){
 const rest=[];
 mesh.jointOrder.forEach((joint,i)=>{rest[joint]=inverseRigid(mesh.inverseBindings[i]).slice(12,15);});
 return rest;
}

export function animateDemonstration(mesh,viewer,guide){
 const rest=mesh.demoRest??=restPositions(mesh);
 const world=multiply(viewer,palm),skin=Array(rest.length).fill(world);
 const progress=ease(guide.relax||guide.release||guide.closing);
 for(const {first,axis,open,contact=open,release=open} of fingers){
  const from=guide.relax>0?release:guide.release>0?contact:open;
  const to=guide.relax>0?open:guide.release>0?release:contact;
  let parent=world;
  for(let step=0;step<open.length;step++){
   const joint=first+step,angle=from[step]+(to[step]-from[step])*progress;
   // Bend at the bind-pose pivot in the parent's moving frame. The tip
   // inherits the distal joint's transform, so every segment keeps its length.
   parent=multiply(parent,hinge(rest[joint],axis,angle));
   skin[joint]=parent;
  }
  skin[first+open.length]=parent;
 }
 mesh.jointOrder.forEach((joint,i)=>mesh.palette.set(skin[joint],16*i));
 const position=scale(add(point(skin[4],rest[4]),point(skin[14],rest[14])),.5);
 if(guide.phase==='charge')return {phase:'charging',progress:guide.charge,position};
 if(guide.phase==='gold')return {phase:'ready',progress:1,readyFor:guide.goldTime,position};
 if(guide.phase==='release'&&guide.flash<1)return {phase:'released',progress:guide.flash,position};
 return null;
}
