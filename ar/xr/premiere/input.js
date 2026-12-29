import {add,sub,scale,unit,norm,dot,cross} from '../../objects/hand-space.js';
import {closestOnSegment} from '../objects/hand-interaction.js';
import {joinedPalms} from '../objects/performance.js';
import {twoHandLensRing} from '../objects/xray-lens.js';
import {hitDock,standbyControls} from './dock.js';
import {hitCinema} from '../objects/stage/cinema-hall.js';

const point=p=>p?.length===3&&p.every(Number.isFinite);
const mid=(a,b)=>scale(add(a,b),.5);
const gap=(a,b)=>point(a)&&point(b)?norm(sub(a,b)):Infinity;
const rayAt=(ray,d)=>add(ray.origin,scale(ray.direction,d));
const STALE_MS=500,SNAP_GRACE_MS=320,SNAP_MS=260,CHARGE_MS=950;
const MIN_SNAP_CONTACT_MS=40;
const HOLD_INDEX=.018;
const SLAP_COOLDOWN_MS=1400,SLAP_START_SPEED=.65,SLAP_PEAK_SPEED=1.35,SLAP_MIN_TRAVEL=.14,SLAP_MAX_MS=320,SLAP_GAP_MS=120;
export function palmAxes(joints,side){
 const wrist=joints[0],knuckle=joints[9],index=joints[5],pinky=joints[17];
 if(![wrist,knuckle,index,pinky].every(point))return null;
 const x=scale(unit(sub(index,pinky)),side==='left'?-1:1);
 const normal=unit(cross(x,sub(knuckle,wrist)));
 return norm(normal)>.5?{x,normal,y:cross(normal,x),center:mid(wrist,knuckle)}:null;
}
export function targetHit(sample,position,radius){
 if(!position)return null;
 if(gap(sample.tip,position)<radius)return {at:position,touch:true};
 if(!sample.ray)return null;
 const d=dot(sub(position,sample.ray.origin),sample.ray.direction);
 if(d>.01&&gap(position,rayAt(sample.ray,d))<radius)return {at:position};
 return null;
}

export function nearestProp(sample,props){
 let nearest=null,distance=Infinity;
 for(const {id,position,radius=.105} of props){
  const hit=targetHit(sample,position,radius);
  if(!hit)continue;
  const range=gap(hit.touch?sample.tip:sample.ray.origin,position);
  if(range<distance){nearest={...hit,propId:id};distance=range;}
 }
 return nearest;
}

function middleContact(middle,spread,holding){
 if(holding)return middle<=.030&&spread>=HOLD_INDEX&&spread>=middle+.002;
 return middle<=.024&&spread>=.020&&spread>=middle+.004;
}

function inSnapZone(j,eye,forward,standby){
 const wrist=j?.[0],knuckle=j?.[9];
 if(!point(wrist))return false;
 // Measure height in floor space. Looking down must not admit a resting hand.
 const delta=sub(wrist,eye),dist=norm(delta);
 if(delta[1]<(standby?-.52:-.38)||dist<.15||dist>.85)return false;
 // Require actual reach ahead as well as alignment with the pitched view.
 const ahead=delta[0]*forward[0]+delta[2]*forward[2];
 if(ahead<.12*Math.hypot(forward[0],forward[2])||ahead<=0)return false;
 if(!standby&&point(knuckle)&&unit(sub(knuckle,wrist))[1]<-.65)return false;
 return dot(delta,forward)>=dist*(standby?.25:.45);
}

function missContact(state,time,lost=true){
 if(!state.snap||time-state.snap.time>SNAP_GRACE_MS){state.snap=null;return false;}
 state.snap.interrupted=true;
 if(lost)state.snap.trackingLost=true;
 return true;
}

export class AmbidextrousInputRouter{
 constructor(){this.sources=new Map();}
 reset(){this.sources.clear();this.dominant=null;}
 samples({inputs,time,viewerMatrix},standby=false){
  const eye=Array.from(viewerMatrix.slice(12,15)),live=new Set(),result=[];
  const forward=unit([-viewerMatrix[8],-viewerMatrix[9],-viewerMatrix[10]]);
  for(const input of inputs){
   const {kind,joints:j,handedness:side}=input,hand=kind==='hand';
   if(!hand&&kind!=='controller')continue;
   const id=side+'-'+kind+'-'+input.id;
   let state=this.sources.get(id);
   const snapZone=hand&&inSnapZone(j,eye,forward,standby);
   // Cancel even if the fingertips or ray disappear on the frame the wrist drops.
   const cancelled=state?.snap&&(!snapZone||state.snap.standby!==standby);
   if(cancelled)state.snap=null;
   const tip=j?.[8],thumb=j?.[4],spread=gap(tip,thumb),button=input.buttons?.[0]??input.gamepad?.buttons?.[0];
   if(hand&&!Number.isFinite(spread))continue;
   const palm=hand?palmAxes(j,side):null;
   let ray=input.ray;
   if(!ray&&hand&&gap(tip,eye)>.15){
    const direction=unit(sub(mid(thumb,tip),eye));
    ray={origin:add(eye,scale(direction,.12)),direction};
   }
   if(!point(ray?.origin)||!point(ray?.direction)||norm(ray.direction)<.5)continue;
   ray={origin:ray.origin,direction:unit(ray.direction)};
   const origin=palm?.center??(hand?tip:ray.origin);
   if(!state||time-state.time>STALE_MS||time<state.time){
    state={neutral:false,down:false,waveAt:-Infinity,snapAt:-Infinity,slapAt:-Infinity,slap:null,time,origin};
    this.sources.set(id,state);
   }
   live.add(id);
   if(state.snap?.interrupted&&time-state.snap.time>SNAP_GRACE_MS)state.snap=null;
   const middle=hand&&point(j[11])&&point(j[12])?closestOnSegment(thumb,j[11],j[12]).distance:gap(thumb,j?.[12]);
   const contact=hand&&middleContact(middle,spread,state.snap);
   const down=hand?spread<.024&&!contact:!!(input.pressed||button?.pressed||button?.value>.65);
   const open=hand?spread>.038:!input.pressed&&!button?.pressed&&!(button?.value>.25);
   const velocity=state.neutral&&time-state.time>=5?scale(sub(origin,state.origin),1000/(time-state.time)):[0,0,0];
   const press=state.neutral&&down&&!state.down&&!state.snap&&!cancelled;
   if(open&&middle>.031)state.neutral=true;
   if(press)this.dominant=id;
   state.down=down||state.down&&!open;state.time=time;state.origin=origin;
   result.push({id,state,side,kind,input,j,tip,ray,palm,velocity,press,down:state.down,open,middle,spread,contact,snapZone});
  }
  for(const [id,state] of this.sources)if(!live.has(id)){
   if(missContact(state,time))state.neutral=false;
   else this.sources.delete(id);
  }
  return result;
 }
}

function snap(s,time,standby){
 const st=s.state,previous=st.snap;
 if(time-st.snapAt<450)return;
 const wrist=s.j[0],thumb=s.j[4],middleTip=s.j[12];
 if(previous){
  // Allow more travel for the flick than the wrist. Cap the allowance after tracking gaps.
  const seconds=Math.min(40,time-previous.time)/1000;
  if(gap(wrist,previous.wrist)>.02+2.5*seconds||gap(thumb,previous.position)>.04+3*seconds||
     point(middleTip)&&gap(middleTip,previous.middleTip)>.10+2*seconds){
   st.snap=null;
   return;
  }
 }
 if(s.contact){
  // Only an established charge can bridge a brief occlusion.
  const resume=previous&&(!previous.interrupted||previous.time-previous.since>=SNAP_MS);
  st.snap={since:resume?previous.since:time,time,position:thumb,wrist,middleTip,standby};
  return 'holding';
 }
 if(!previous)return;
 const lost=!Number.isFinite(s.middle)||s.spread<HOLD_INDEX;
 if(lost||s.middle<.044)return missContact(st,time,lost)&&'holding';
 // Count confirmed contact only. A delayed release after one sample is still noise.
 const quick=previous.time-previous.since>=MIN_SNAP_CONTACT_MS&&time-previous.since<SNAP_MS&&!previous.trackingLost;
 const ready=!previous.trackingLost&&(previous.interrupted?previous.time:time)-previous.since>=CHARGE_MS;
 // A single early separation can be a bad fingertip sample. Confirm cancellation on the next frame.
 if(!ready&&previous.time-previous.since>=SNAP_MS&&!previous.interrupted)return missContact(st,time)&&'holding';
 st.snap=null;
 if(quick||ready){
  st.snapAt=time;
  return quick?'snap':'charge';
 }
}
export function detectSlapSwipe(s,time,viewerMatrix){
 const st=s.state;
 if(!st||!s.open||time-(st.slapAt??-Infinity)<SLAP_COOLDOWN_MS){
  if(st)st.slap=null;
  return false;
 }
 if(s.kind==='hand'&&!s.palm){st.slap=null;return false;}
 const p=s.palm?.center??s.tip??s.ray?.origin;
 if(!point(p)||p[1]<=viewerMatrix[13]-.55){st.slap=null;return false;}
 const speed=norm(s.velocity);
 if(!(speed<10)){st.slap=null;return false;}
 const rx=viewerMatrix[0],rz=viewerMatrix[2],rLen=Math.hypot(rx,rz);
 const right=rLen>1e-5?[rx/rLen,0,rz/rLen]:[1,0,0];
 const vLat=s.velocity[0]*right[0]+s.velocity[2]*right[2];
 const absLat=Math.abs(vLat),absVert=Math.abs(s.velocity[1]);
 if(absLat>=SLAP_START_SPEED&&absLat>absVert*1.2){
  const dir=vLat>0?1:-1;
  if(!st.slap||st.slap.dir!==dir||time-st.slap.lastTime>SLAP_GAP_MS){
   st.slap={dir,start:p,startTime:time,lastTime:time,peakLat:absLat};
   return false;
  }
  st.slap.lastTime=time;
  if(absLat>st.slap.peakLat)st.slap.peakLat=absLat;
  const travel=((p[0]-st.slap.start[0])*right[0]+(p[2]-st.slap.start[2])*right[2])*dir;
  const dur=time-st.slap.startTime;
  if(travel>=SLAP_MIN_TRAVEL&&st.slap.peakLat>=SLAP_PEAK_SPEED&&absLat>absVert*1.35&&dur<=SLAP_MAX_MS){
   st.slap=null;
   st.slapAt=time;
   st.waveAt=time+500;
   return true;
  }
  return false;
 }
 if(st.slap&&time-st.slap.lastTime>90)st.slap=null;
 return false;
}
export class InputOwnershipStack{
 constructor(realityConsole){this.realityConsole=realityConsole;this.router=new AmbidextrousInputRouter();this.reset();}
 reset(){
  this.router.reset();this.palmSince=null;this.ringUntil=-Infinity;this.ring=null;
  this.palm=null;this.held=null;this.heldProp=null;this.space=null;this.last=null;
 }
 update(frame,{dock,core,performing,standby=false,prop,props,interactions={},enabled=true,placement=false,manipulating=false,allowActorSwap=false}){
  const {time,viewerMatrix}=frame;
  const targets=interactions.allowPropGrab===false?[]:props??(prop?[{id:'relic',position:prop}]:[]);
  const commands=[],owners={};
  const view={commands,owners,rays:[],palm:null,ring:null};
  if(frame.spaceId!==this.space||time<this.last||this.last!=null&&time-this.last>STALE_MS)this.reset();
  this.space=frame.spaceId;this.last=time;
  dock.focus=null;
  if(!enabled||frame.roomWait||frame.visibility&&frame.visibility!=='visible'){this.reset();return view;}
  dock.place(frame);
  const samples=this.router.samples(frame,standby),available=[];
  const own=(s,priority,hit)=>{
   owners[s.id]=priority;s.hit=hit;
   if(priority!==5)s.state.snap=null;
  };
  const emit=(s,action,position)=>commands.push({action,input:s.input,position,ray:s.ray,id:s.id,propId:this.heldProp});
  if(this.held&&(!samples.some(s=>s.id===this.held)||props&&!targets.some(p=>p.id===this.heldProp))){
   commands.push({action:'drop',propId:this.heldProp});this.held=this.heldProp=null;
  }
  let focused;
  const showUiRay=!!dock.pose;
  const pushRay=(s,hit)=>{
   if(!showUiRay||!s.ray)return;
   view.rays.push({origin:s.ray.origin,direction:s.ray.direction,end:hit?.at,kind:s.kind,hit:!!hit,panelHit:!!hit});
  };
  for(const s of samples){
   const st=s.state;
   const cap=st.neutral&&this.realityConsole?.capture(s);
   if(cap){own(s,1,cap);pushRay(s,cap);continue;}
   if(st.latch){
    if(!dock.pose){st.latch=false;continue;}
    const hit=hitDock(dock.pose,dock.expanded,s.ray);
    own(s,1,hit);pushRay(s,hit);
    if(st.latch==='seek'&&hit?.id==='seek'){
     focused=s;dock.touched=time;
     if(s.down)view.scrub={id:s.id,fraction:hit.fraction};
     else view.release=hit.fraction;
    }else if(st.latch==='seek'&&s.down)view.scrub={id:s.id};
    if(s.open)st.latch=false;
    continue;
   }
   if(this.held===s.id){
    own(s,2);
    emit(s,s.open?'throw':'hold',s.tip??rayAt(s.ray,st.range));
    if(s.open)this.held=this.heldProp=null;
    continue;
   }
   const gesture=s.snapZone&&snap(s,time,standby);
   if(gesture){
    own(s,5);
    if(gesture==='snap'||gesture==='charge')emit(s,gesture,s.j[4]);
    continue;
   }
   if(!st.neutral){
    const ui=hitDock(dock.pose,dock.expanded,s.ray);
    own(s,0);
    pushRay(s,ui&&(!standby||standbyControls.has(ui.id))?ui:null);
    continue;
   }
   const ui=hitDock(dock.pose,dock.expanded,s.ray);
   if(ui&&(!standby||standbyControls.has(ui.id))){
    own(s,1,ui);dock.touched=time;pushRay(s,ui);
    if(!focused||s.press||s.id===this.router.dominant)focused=s;
    if(s.press&&ui.id!=='title'){
     st.latch=ui.id;
     if(ui.id==='seek')view.scrub={id:s.id,fraction:ui.fraction};
     emit(s,ui.id,ui.at);
    }
    continue;
   }
   if(standby){pushRay(s,null);continue;}
   const star=interactions.allowIgnite!==false&&targetHit(s,core,.22);
   if(star){
    own(s,3,star);pushRay(s,star);
    if(s.press||star.touch)emit(s,'ignite',star.at);
    continue;
   }
   if(showUiRay)pushRay(s,null);
   available.push(s);
  }
  const left=available.find(s=>s.kind==='hand'&&s.side==='left');
  const right=available.find(s=>s.kind==='hand'&&s.side==='right');
  const lens=interactions.allowXrayLens!==false&&left&&right&&twoHandLensRing(left.j,right.j,viewerMatrix.slice(12,15));
  if(lens){
   view.ring=lens;this.ringUntil=time+650;
   own(left,4);own(right,4);
  }
  const palms=performing&&!standby&&!this.held&&!lens&&interactions.allowPalmMode!==false&&left?.palm&&right?.palm;
  const joined=palms&&joinedPalms(left.j,right.j);
  // Also accept slightly curled fingertips. The classic open-hand detector
  // requires full extension, which is fragile with overlapping fingers.
  const cupped=palms&&(joined||left.palm?.normal[1]>=.48&&right.palm?.normal[1]>=.48&&
   gap(left.j[17],right.j[17])<=.045&&gap(left.palm.center,right.palm.center)<.2)&&
   Math.min(left.palm.center[1],right.palm.center[1])>viewerMatrix[13]-.55;
  if(cupped){
   this.palmSince??=time;
   if(time-this.palmSince>=280){
    this.palm=joined||add(mid(left.palm.center,right.palm.center),[0,.016,0]);this.palmAt=time;
   }
   own(left,4);own(right,4);
  }else this.palmSince=null;
  if(interactions.allowPalmMode===false||lens||this.held||standby||time-this.palmAt>220)this.palm=null;
  view.palm=this.palm;
  for(const s of available){
   if(owners[s.id])continue;
   const st=s.state;
   if(time<this.ringUntil&&s.kind==='hand'){own(s,4);continue;}
   const object=nearestProp(s,targets);
   if(object&&!this.held){
    own(s,2,object);
    if(s.press){
     this.held=s.id;this.heldProp=object.propId;st.range=gap(s.ray.origin,object.at);
     emit(s,'grab',object.at);
    }
    continue;
   }
   if(!performing||s===right&&manipulating)continue;
   if(allowActorSwap&&detectSlapSwipe(s,time,viewerMatrix)){
    own(s,5);emit(s,'swap-actor',s.palm?.center??s.tip??s.ray.origin);continue;
   }
  }
  // Keep the last tracked feedback visible during a brief occlusion, even without a hand sample.
  for(const {snap} of this.router.sources.values()){
   if(!snap)continue;
   const dt=snap.time-snap.since;
   if(dt<SNAP_MS)continue;
   const progress=Math.min(1,(dt-SNAP_MS)/(CHARGE_MS-SNAP_MS));
   if(!view.charge||progress>view.charge.progress)
    view.charge={position:snap.position,phase:dt>=CHARGE_MS?'ready':'charging',progress};
  }
  // An empty sample permits the recognizer's short tracking grace. An
  // absent grant cancels it immediately when a competing gesture wins.
  if(placement&&performing&&!standby&&interactions.allowTelekinesis!==false&&
     !this.held&&!view.palm&&!view.charge&&!commands.length&&time>=this.ringUntil&&
     (right||manipulating)&&!Object.values(owners).some(priority=>priority>0)&&
     !samples.some(s=>s.side==='right'&&owners[s.id]===0)){
   view.telekinesis={joints:right?.j??null};
   if(right&&manipulating)own(right,6);
  }
  dock.focus=focused?.hit.id??null;
  return view;
 }
 updateCinema(frame,{root,layout,enabled=true}){
  const {time}=frame;
  const view={focus:null,rays:[],owners:{},select:null,input:null};
  if(frame.spaceId!==this.space||time<this.last||this.last!=null&&time-this.last>STALE_MS)this.reset();
  this.space=frame.spaceId;this.last=time;
  if(!enabled||!root||!layout||frame.roomWait||frame.visibility&&frame.visibility!=='visible'){this.reset();return view;}
  const samples=this.router.samples(frame,false);
  let focused=null;
  for(const s of samples){
   const st=s.state;
   if(st.latch){
    const hit=hitCinema(s.ray,root,layout);
    view.owners[s.id]=1;
    view.rays.push({origin:s.ray.origin,direction:s.ray.direction,end:hit?.at,kind:s.kind,hit:!!hit,panelHit:!!hit});
    if(hit)focused=hit;
    if(s.open)st.latch=false;
    continue;
   }
   const hit=hitCinema(s.ray,root,layout);
   view.rays.push({origin:s.ray.origin,direction:s.ray.direction,end:hit?.at,kind:s.kind,hit:!!hit,panelHit:!!hit});
   if(hit&&(!focused||s.press||s.id===this.router.dominant))focused=hit;
   if(!st.neutral){view.owners[s.id]=0;continue;}
   if(hit){
    view.owners[s.id]=1;
    if(s.press&&!view.select){
     st.latch=hit.id;
     view.select=hit.id;
     view.input=s.input;
    }
   }
  }
  view.focus=focused?.id??null;
  return view;
 }
}
