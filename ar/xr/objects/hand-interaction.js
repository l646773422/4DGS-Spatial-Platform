import {add,sub,scale,norm,unit} from '../../objects/hand-space.js';

export const GRASP_CLOSED=.76,GRASP_OPEN=.87;
const FINGER_BASES=[5,9,13,17];
const SNAP_CONTACT=.38,SNAP_SEPARATION=.50,SNAP_MIN_SEPARATION_GAIN=.18,SNAP_MIN_CURL=.20;
const SNAP_MIN_INDEX_GAP=.028,SNAP_TRACKING_GAP=100,SNAP_RELEASE_WINDOW=120;
const mid=(a,b)=>scale(add(a,b),.5);
const vec=([x,y,z])=>({x,y,z});
const xyz=({x,y,z})=>[x,y,z];

export function measureFingers(joints){
 return FINGER_BASES.map(base=>{
  const points=joints.slice(base,base+4);
  if(!points.every(Boolean))return null;
  const [root,first,second,tip]=points;
  const length=norm(sub(first,root))+norm(sub(second,first))+norm(sub(tip,second));
  if(length<.025)return null;
  const reach=norm(sub(tip,root));
  return {points,reach,extension:reach/length};
 });
}

export function graspExtension(fingers){
 const values=fingers.filter(Boolean).map(finger=>finger.extension).sort((a,b)=>a-b);
 return values.length>=3?values[1]:null;
}

function capsule(R,a,b,radius){
 const delta=sub(b,a),length=norm(delta),[x,y,z]=unit(delta);
 const [qx,qy,qz,w]=y<-.9999?[1,0,0,0]:unit([z,0,-x,1+y]);
 return [vec(mid(a,b)),{x:qx,y:qy,z:qz,w},new R.Capsule(length/2,radius)];
}

export function graspContact(physics,pose){
 const {R,world}=physics,{joints,fingers,motionPoint}=pose;
 const width=norm(sub(joints[5],joints[17]));
 const radius=Math.min(.012,Math.max(.007,width*.15));
 const contacts=new Map();
 const probe=(region,a,b,size)=>{
  const [p,q,shape]=capsule(R,a,b,size);
  world.intersectionsWithShape(p,q,shape,collider=>{
   const body=collider.parent(),contact=collider.contactShape(shape,p,q,0);
   if(!body||!contact)return true;
   const hit=xyz(contact.point1),distance=norm(sub(hit,motionPoint));
   if(!contacts.has(body.handle))contacts.set(body.handle,new Map());
   const regions=contacts.get(body.handle),previous=regions.get(region);
   if(!previous||distance<previous.distance)regions.set(region,{hit,distance});
   return true;
  },R.QueryFilterFlags.ONLY_DYNAMIC);
 };
 probe('palm',mid(joints[0],joints[5]),mid(joints[0],joints[17]),radius*2);
 if(joints[3]&&joints[4])probe('thumb',joints[3],joints[4],radius);
 for(const [i,finger] of fingers.entries()){
  if(!finger||finger.extension>GRASP_OPEN)continue;
  const p=finger.points;
  for(let j=1;j<p.length;j++)probe(i,p[j-1],p[j],radius);
 }

 let best=null;
 for(const item of physics.instances){
  const found=contacts.get(item.body.handle);
  if(!found||found.size<2||![...found.keys()].some(Number.isInteger))continue;
  const regions=[...found.values()];
  for(const [i,a] of regions.entries())for(const b of regions.slice(i+1)){
   if(norm(sub(a.hit,b.hit))<.012)continue;
   const distance=(a.distance+b.distance)/2;
   if(!best||distance<best.distance)best={item,hit:mid(a.hit,b.hit),distance};
  }
 }
 return best;
}

export function updateFlick(physics,state,pose){
 const prior=state.last,index=pose.fingers[0],previous=prior?.fingers[0];
 const dt=(pose.time-prior?.time)/1000;
 if(!index||!previous||!(dt>0&&dt<=.10)){state.flick='waiting';return false;}
 if(state.flick==='waiting'&&index.extension<=.84)state.flick='armed';
 if(state.flick==='armed'){
  const speed=(index.reach-previous.reach)/dt;
  const othersOpening=pose.fingers.slice(1).filter((finger,i)=>{
   const before=prior.fingers[i+1];return finger&&before&&(finger.reach-before.reach)/dt>.32;
  }).length;
  const worldSpeed=norm(sub(pose.tip,prior.tip))/dt;
  if(index.extension-previous.extension>.025&&speed>.30&&speed<4&&worldSpeed>.30&&worldSpeed<5&&othersOpening<2&&physics.flick(prior.tip,pose.tip,speed)){
   state.flick='spent';return true;
  }
 }
 if(index.extension>=GRASP_OPEN)state.flick='waiting';
 return false;
}

export function updateSnap(state,pose){
 const {joints,gap,time}=pose;
 const prior=state.last;
 const dt=time-prior?.time;
 const wrist=joints?.[0],thumb=joints?.[4],middleBase=joints?.[9],middleTip=joints?.[12];
 if(!Number.isFinite(time)||!Number.isFinite(gap)||gap<SNAP_MIN_INDEX_GAP||
  (prior&&!(dt>0&&dt<=SNAP_TRACKING_GAP))||
  ![wrist,thumb,middleBase,middleTip].every(point=>point?.length===3&&point.every(Number.isFinite))){
  state.snap=null;return false;
 }

 const palmLength=norm(sub(middleBase,wrist));
 const thumbDistance=norm(sub(middleTip,thumb));
 const thumbGap=thumbDistance/palmLength;
 const palmGap=norm(sub(middleTip,mid(wrist,middleBase)))/palmLength;
 if(palmLength<.025||![palmLength,thumbGap,palmGap].every(Number.isFinite)){
  state.snap=null;return false;
 }

 const previous=state.snap;
 if(thumbGap<=SNAP_CONTACT&&thumbDistance<gap){
  const phase=previous&&previous.time===prior?.time?'armed':'contact';
  state.snap={phase,time,thumbGap,palmGap};
  return false;
 }

 if(previous?.phase!=='armed'||time-previous.time>SNAP_RELEASE_WINDOW){
  state.snap=null;return false;
 }

 const snapped=thumbGap>=SNAP_SEPARATION&&thumbGap-previous.thumbGap>=SNAP_MIN_SEPARATION_GAIN&&
  previous.palmGap-palmGap>=SNAP_MIN_CURL;
 if(snapped)state.snap=null;
 return snapped;
}
