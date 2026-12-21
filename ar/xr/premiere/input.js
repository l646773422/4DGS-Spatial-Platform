import {add,sub,scale,unit,norm,dot,cross} from '../../objects/hand-space.js';
import {closestOnSegment} from '../objects/hand-interaction.js';
import {twoHandLensRing} from '../objects/xray-lens.js';
import {hitDock,standbyControls} from './dock.js';

const point=p=>p?.length===3&&p.every(Number.isFinite);
const mid=(a,b)=>scale(add(a,b),.5);
const gap=(a,b)=>point(a)&&point(b)?norm(sub(a,b)):Infinity;
const rayAt=(ray,d)=>add(ray.origin,scale(ray.direction,d));
const STALE_MS=500,SNAP_GRACE_MS=320,SNAP_MS=260,CHARGE_MS=950;
const HOLD_INDEX=.018;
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

function missContact(state,time,lost=true){
 if(!state.snap||time-state.snap.time>SNAP_GRACE_MS){state.snap=null;return false;}
 state.snap.interrupted=true;
 if(lost)state.snap.trackingLost=true;
 return true;
}

export class AmbidextrousInputRouter{
 constructor(){this.sources=new Map();}
 reset(){this.sources.clear();this.dominant=null;}
 samples({inputs,time,viewerMatrix}){
  const eye=Array.from(viewerMatrix.slice(12,15)),live=new Set(),result=[];
  for(const input of inputs){
   const {kind,joints:j,handedness:side}=input,hand=kind==='hand';
   if(!hand&&kind!=='controller')continue;
   const id=side+'-'+kind+'-'+input.id;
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
   let state=this.sources.get(id);
   if(!state||time-state.time>STALE_MS||time<state.time){
    state={neutral:false,down:false,waveAt:-Infinity,snapAt:-Infinity,time,origin};
    this.sources.set(id,state);
   }
   live.add(id);
   if(state.snap?.interrupted&&time-state.snap.time>SNAP_GRACE_MS)state.snap=null;
   const middle=hand&&point(j[11])&&point(j[12])?closestOnSegment(thumb,j[11],j[12]).distance:gap(thumb,j?.[12]);
   const contact=hand&&middleContact(middle,spread,state.snap);
   const down=hand?spread<.024&&!contact:!!(input.pressed||button?.pressed||button?.value>.65);
   const open=hand?spread>.038:!input.pressed&&!button?.pressed&&!(button?.value>.25);
   const velocity=state.neutral&&time-state.time>=5?scale(sub(origin,state.origin),1000/(time-state.time)):[0,0,0];
   const press=state.neutral&&down&&!state.down&&!state.snap;
   if(open&&middle>.031)state.neutral=true;
   if(press)this.dominant=id;
   state.down=down||state.down&&!open;state.time=time;state.origin=origin;
   result.push({id,state,side,kind,input,j,tip,ray,palm,velocity,press,down:state.down,open,middle,spread,contact});
  }
  for(const [id,state] of this.sources)if(!live.has(id)){
   if(missContact(state,time))state.neutral=false;
   else this.sources.delete(id);
  }
  return result;
 }
}

function snap(s,time){
 const st=s.state,previous=st.snap;
 if(time-st.snapAt<450)return;
 if(s.contact){
  st.snap={since:previous?.since??time,time,position:s.j[4]};
  return 'holding';
 }
 if(!previous)return;
 const lost=!Number.isFinite(s.middle)||s.spread<HOLD_INDEX;
 if(lost||s.middle<.041)return missContact(st,time,lost)&&'holding';
 const quick=time-previous.since<SNAP_MS&&!previous.trackingLost;
 const ready=(previous.interrupted?previous.time:time)-previous.since>=CHARGE_MS;
 // A single early separation can be a bad fingertip sample. Confirm cancellation on the next frame.
 if(!quick&&!ready&&!previous.interrupted)return missContact(st,time)&&'holding';
 st.snap=null;
 if(quick||ready){
  st.snapAt=time;
  return quick?'snap':'charge';
 }
}
export class InputOwnershipStack{
 constructor(realityConsole){this.realityConsole=realityConsole;this.router=new AmbidextrousInputRouter();this.reset();}
 reset(){
  this.router.reset();this.palmSince=null;this.ringUntil=-Infinity;this.ring=null;
  this.palm=null;this.held=null;this.heldProp=null;this.space=null;this.last=null;
 }
 update(frame,{dock,core,performing,standby=false,prop,props,interactions={},enabled=true}){
  const {time,viewerMatrix}=frame;
  const targets=interactions.allowPropGrab===false?[]:props??(prop?[{id:'relic',position:prop}]:[]);
  const commands=[],owners={};
  const view={commands,owners,rays:[],palm:null,ring:null};
  if(frame.spaceId!==this.space||time<this.last||this.last!=null&&time-this.last>STALE_MS)this.reset();
  this.space=frame.spaceId;this.last=time;
  dock.focus=null;
  if(!enabled||frame.roomWait||frame.visibility&&frame.visibility!=='visible'){this.reset();return view;}
  dock.place(frame);
  const samples=this.router.samples(frame),available=[];
  const own=(s,priority,hit)=>{
   owners[s.id]=priority;s.hit=hit;
   if(priority!==5)s.state.snap=null;
  };
  const emit=(s,action,position)=>commands.push({action,input:s.input,position,ray:s.ray,id:s.id,propId:this.heldProp});
  if(this.held&&(!samples.some(s=>s.id===this.held)||props&&!targets.some(p=>p.id===this.heldProp))){
   commands.push({action:'drop',propId:this.heldProp});this.held=this.heldProp=null;
  }
  let focused;
  for(const s of samples){
   const st=s.state;
   const cap=st.neutral&&this.realityConsole?.capture(s);
   if(cap){own(s,1,cap);continue;}
   if(st.latch){
    if(!dock.pose){st.latch=false;continue;}
    const hit=hitDock(dock.pose,dock.expanded,s.ray);
    own(s,1,hit);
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
   const gesture=s.kind==='hand'&&snap(s,time);
   if(gesture){
    own(s,5);
    if(gesture==='snap'||gesture==='charge')emit(s,gesture,s.j[4]);
    continue;
   }
   if(!st.neutral){own(s,0);continue;}
   const ui=hitDock(dock.pose,dock.expanded,s.ray);
   if(ui&&(!standby||standbyControls.has(ui.id))){
    own(s,1,ui);dock.touched=time;
    if(!focused||s.press||s.id===this.router.dominant)focused=s;
    if(s.press&&ui.id!=='title'){
     st.latch=ui.id;
     if(ui.id==='seek')view.scrub={id:s.id,fraction:ui.fraction};
     emit(s,ui.id,ui.at);
    }
    continue;
   }
   if(standby)continue;
   const star=interactions.allowIgnite!==false&&targetHit(s,core,.22);
   if(star){
    own(s,3,star);
    if(s.press||star.touch)emit(s,'ignite',star.at);
    continue;
   }
   available.push(s);
  }
  const left=available.find(s=>s.kind==='hand'&&s.side==='left');
  const right=available.find(s=>s.kind==='hand'&&s.side==='right');
  const lens=interactions.allowXrayLens!==false&&left&&right&&twoHandLensRing(left.j,right.j,viewerMatrix.slice(12,15));
  if(lens){
   view.ring=lens;this.ringUntil=time+650;
   own(left,4);own(right,4);
  }
  const cupped=interactions.allowPalmMode!==false&&!lens&&left?.palm?.normal[1]>=.48&&right?.palm?.normal[1]>=.48&&
   gap(left.j[17],right.j[17])<=.045;
  if(cupped){
   this.palmSince??=time;
   if(time-this.palmSince>=280){
    this.palm=add(mid(left.palm.center,right.palm.center),[0,.016,0]);this.palmAt=time;
   }
   own(left,4);own(right,4);
  }else this.palmSince=null;
  if(interactions.allowPalmMode===false||lens||time-this.palmAt>370||!samples.length)this.palm=null;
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
   if(!performing)continue;
   if(interactions.allowWaveRipple!==false&&Math.hypot(s.velocity[0],Math.max(0,s.velocity[1]),s.velocity[2])>2&&
             norm(s.velocity)<9&&time-st.waveAt>=450){
    own(s,5);st.waveAt=time;emit(s,'wave',s.tip??s.ray.origin);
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
  dock.focus=focused?.hit.id??null;
  return view;
 }
}
