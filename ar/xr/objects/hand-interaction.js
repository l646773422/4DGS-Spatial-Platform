import {add,sub,scale,dot,norm,unit} from '../../objects/hand-space.js';

export const GRASP_CLOSED=.76,GRASP_OPEN=.87;
const FINGER_BASES=[5,9,13,17];
const SNAP_CLOSE_CONTACT=.30,SNAP_CONTACT=.42,SNAP_INDEX_MARGIN=.04,SNAP_PINCH_GAP=.024;
const SNAP_SEPARATION=.47,SNAP_MIN_SEPARATION_GAIN=.17,SNAP_MIN_CURL=.15,SNAP_MIN_SPEED=1.6;
const SNAP_TRACKING_GAP=120,SNAP_RELEASE_WINDOW=150,SNAP_LOCKOUT=150;
const CHARGE_FEEDBACK_DELAY=120,CHARGE_READY_DELAY=450,CHARGE_RELEASE_WINDOW=180,CHARGE_RELEASE_FLASH=180;
const CHARGE_HOLD_CONTACT=.46;
const CHARGE_SEPARATION_GAIN=.13,CHARGE_CURL=.085,CHARGE_SEPARATION_SPEED=1.15,CHARGE_CURL_SPEED=.85;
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

const validJoint=point=>point?.length===3&&point.every(Number.isFinite);

function closestOnSegment(point,start,end){
 const segment=sub(end,start),offset=sub(point,start);
 const lengthSquared=dot(segment,segment);
 if(!lengthSquared)return {point:start,distance:norm(offset)};
 const fraction=Math.max(0,Math.min(1,dot(offset,segment)/lengthSquared));
 const along=scale(segment,fraction);
 return {point:add(start,along),distance:norm(sub(offset,along))};
}

export function updateSnap(state,pose,mode='quick'){
 const {joints,gap,time}=pose,prior=state.last,dt=time-prior?.time;
 const wrist=joints?.[0],thumb=joints?.[4],middleBase=joints?.[9],middleTip=joints?.[12];
 if(!Number.isFinite(time)||!Number.isFinite(gap)||(prior&&!(Number.isFinite(dt)&&dt>0))||
  ![wrist,thumb,middleBase,middleTip].every(validJoint)){
  state.snap=null;return false;
 }

 const palmAxis=sub(middleBase,wrist),palmLength=norm(palmAxis);
 if(!Number.isFinite(palmLength)||palmLength<.025){state.snap=null;return false;}

 if(dt>SNAP_TRACKING_GAP)state.snap=null;
 const previous=state.snap;
 const lockout=mode==='charge'?CHARGE_RELEASE_FLASH:SNAP_LOCKOUT;
 if(previous?.phase==='released'&&time-previous.time<lockout)return false;

 const distal=joints[11],tipGap=norm(sub(middleTip,thumb))/palmLength;
 const closest=validJoint(distal)?closestOnSegment(thumb,distal,middleTip):null;
 const segmentGap=closest?closest.distance/palmLength:null;
 const thumbGap=segmentGap??tipGap,indexGap=gap/palmLength;
 const palmGap=norm(sub(middleTip,mid(wrist,middleBase)))/palmLength;
 const palmReach=dot(sub(middleTip,wrist),palmAxis)/(palmLength*palmLength);
 if(![tipGap,thumbGap,palmGap,palmReach].every(Number.isFinite)){state.snap=null;return false;}
 const sample={time,tipGap,segmentGap,palmGap,palmReach};
 if(mode==='charge'){
  sample.position=mid(thumb,closest?.point??middleTip);
  return updateSnapCharge(state,sample,thumbGap,indexGap,gap);
 }
 if(thumbGap<=SNAP_CONTACT&&thumbGap+SNAP_INDEX_MARGIN<=indexGap){
  const continued=previous&&previous.phase!=='released'&&previous.time===prior?.time;
  const phase=thumbGap<=SNAP_CLOSE_CONTACT||continued?'armed':'contact';
  state.snap={phase,...sample};
  return false;
 }

 if(previous?.phase!=='armed'||time-previous.time>SNAP_RELEASE_WINDOW||gap<SNAP_PINCH_GAP){
  state.snap=null;return false;
 }

 const {releaseGap,separation,curl}=snapRelease(previous,sample);
 const minTravel=(time-previous.time)*SNAP_MIN_SPEED/1000;
 const snapped=releaseGap>=SNAP_SEPARATION&&separation>=Math.max(SNAP_MIN_SEPARATION_GAIN,minTravel)&&
  curl>=Math.max(SNAP_MIN_CURL,minTravel);
 if(snapped)state.snap={phase:'released',time};
 return snapped;
}

function snapRelease(contact,sample){
 // Compare tip distances when the optional distal joint is missing in either sample.
 const useSegment=sample.segmentGap!==null&&contact.segmentGap!==null;
 const releaseGap=useSegment?sample.segmentGap:sample.tipGap;
 const separation=releaseGap-(useSegment?contact.segmentGap:contact.tipGap);
 const curl=Math.max(contact.palmGap-sample.palmGap,contact.palmReach-sample.palmReach);
 return {releaseGap,separation,curl};
}

function updateSnapCharge(state,sample,thumbGap,indexGap,gap){
 const {time}=sample;
 const previous=state.snap;
 const continuous=previous&&time>previous.time&&time-previous.time<=SNAP_TRACKING_GAP;
 const holding=continuous&&Number.isFinite(previous.contactSince);
 const contactLimit=holding?CHARGE_HOLD_CONTACT:SNAP_CONTACT;
 if(gap<SNAP_PINCH_GAP){state.snap=null;return false;}
 if(thumbGap<=contactLimit&&thumbGap+SNAP_INDEX_MARGIN<=indexGap){
  const contactSince=holding?previous.contactSince:time;
  const elapsed=time-contactSince;
  const phase=elapsed>=CHARGE_READY_DELAY?'ready':elapsed>=CHARGE_FEEDBACK_DELAY?'charging':'candidate';
  state.snap={phase,time,contactSince,sample};
  return false;
 }

 const contact=continuous&&(previous.phase==='ready'?previous.sample:previous.contact);
 if(!contact||time-contact.time>CHARGE_RELEASE_WINDOW){state.snap=null;return false;}

 const {releaseGap,separation,curl}=snapRelease(contact,sample);
 const elapsed=(time-contact.time)/1000;
 const snapped=releaseGap>=SNAP_SEPARATION&&separation>=Math.max(CHARGE_SEPARATION_GAIN,elapsed*CHARGE_SEPARATION_SPEED)&&
  curl>=Math.max(CHARGE_CURL,elapsed*CHARGE_CURL_SPEED);
 state.snap=snapped?{phase:'released',time,position:sample.position}:{phase:'releasing',time,contact};
 return snapped;
}

export function snapFeedback(state,time){
 const snap=state.snap;
 if(!snap||!Number.isFinite(time)||time<snap.time)return null;
 const elapsed=time-snap.time;
 if(snap.phase==='released'&&snap.position&&elapsed<CHARGE_RELEASE_FLASH){
  return {phase:'released',progress:elapsed/CHARGE_RELEASE_FLASH,position:snap.position};
 }
 if(elapsed>SNAP_TRACKING_GAP)return null;
 if(snap.phase==='charging'){
  const progress=(snap.time-snap.contactSince-CHARGE_FEEDBACK_DELAY)/(CHARGE_READY_DELAY-CHARGE_FEEDBACK_DELAY);
  return {phase:'charging',progress,position:snap.sample.position};
 }
 if(snap.phase==='ready')return {phase:'ready',progress:1,position:snap.sample.position};
 if(snap.phase==='releasing'&&time-snap.contact.time<=CHARGE_RELEASE_WINDOW){
  return {phase:'ready',progress:1,position:snap.contact.position};
 }
 return null;
}
