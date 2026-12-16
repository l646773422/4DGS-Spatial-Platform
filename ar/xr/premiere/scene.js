import {LotusRelic} from './relic.js';
import {XRObjectScene} from '../objects/scene.js';
import {actorWorldTransform} from '../objects/stage/stage-root.js';
import {StageDirector} from '../objects/stage/director.js';
import {norm,sub,add,scale,unit} from '../../objects/hand-space.js';
import {performanceTransform} from '../objects/performance.js';
import {lighting,scoreFor} from './score.js';
import {ShowTransport} from './transport.js';
import {StagePillV2} from './dock.js';
import {InputOwnershipStack} from './input.js';
import {arrivalPanel} from './arrival.js';

const profile='premiere-v2';
const requested=new URLSearchParams(globalThis.location?.search);
const atView=(m,x,y,z)=>[0,1,2].map(i=>m[i+12]+m[i]*x+m[i+4]*y-m[i+8]*z);
const venues=['celestial-pavilion','prism-nova','abyssal-aurora','cyber-observatory'];

class PremiereDirector extends StageDirector{
 constructor(audio,desktop){
  super(audio);
  this.audio=audio;
  this.clock.dispose();
  this.opening.clock=this.clock=new ShowTransport(audio);
  this.pill=new StagePillV2();
  this.accumulation=requested.get('path')??(desktop?'float':'direct');
  this.desktop=desktop;
 }
 async mount(id,signal){
  signal.throwIfAborted();
  this.audio.releaseVenue();
  globalThis.premiere?.trace?.step('score-load');
  this.show=await scoreFor(id,signal,this.audio,this.symphony);
  signal.throwIfAborted();
  globalThis.premiere?.trace?.step('score-ready');
  this.clock.select(this.show.line,this.length??10);
  this.playing=true;
  this.config={profile,id,programme:this.show.programme};
  return this.config;
 }
 replay(){
  this.epoch=0;this.lastSnap=this.snapAt=-Infinity;
  this.playing=true;this.clock.replay();this.adaptive.pause('replay');
 }
 updateRoot(frame,scene){
  const id=scene.stageConfig.id;
  return this.root.update(frame,{layoutId:(scene.blueprint?.id??id)+':'+id,
   stageCenter:scene.preview?[0,0,0]:undefined,floorY:0});
 }
 tick(frame,scene){
  const playing=this.playing;
  if(scene.venueChange)this.playing=false;
  const state=super.tick(frame,scene);
  this.playing=playing;
  const {clock}=state;
  if(!this.show||!this.show.programme)return {...state,actorTime:clock.actorClipTime};
  const light=lighting(clock,this.show,scene),base=state.stageState;
  const reveal=base.reveal*light.built;
  this.audio.setSpace(reveal,!!scene.palmAnchor,scene.intro.reducedMotion);
  const stageState=Object.freeze({...base,...light,reveal,house:base.reveal,
   light:base.light*light.light,pulse:Math.max(base.pulse,light.response)});
  return {...state,stageState,actorTime:clock.actorClipTime};
 }
 dispose(){super.dispose();this.audio.releaseVenue();}
}

export class PremiereScene extends XRObjectScene{
 constructor(R,items,options){
  super(R,items,{...options,environment:{id:'mr'},stageLight:true});
  this.profile=profile;
  this.input=new InputOwnershipStack();
  this.venues=venues;
  this.presentation=true;
 }
 createDirector(){
  const d=new PremiereDirector(this.audio,this.preview);
  d.symphony=this.symphony;
  return d;
 }
 async previewPerformer(entry,progress){
  await super.previewPerformer(entry,progress);
  if(this.disposed||this.motions[0]?.entry!==entry)return;
  const d=this.director;
  d.length=this.media.readMotion(this.motions[0].token)?.duration||10;
  d.clock.select(d.clock.line,d.length);
  this.replay();
 }
 suspend(){
  super.suspend();this.input?.reset();this.palmAnchor=null;
  // When a system overlay owns the display the director is not ticked.
  // Stop reporting the last active frame as continuing playback.
  if(this.snapshot?.clock?.playing)
   this.snapshot={...this.snapshot,clock:{...this.snapshot.clock,playing:false},playbackRate:0};
  this.relic?.command({action:'drop'});
 }
 closeSandbox(){
  this.relic?.dispose();this.relic=null;this.sandbox=false;
  if(this.input)this.input.held=null;
 }
 dispose(){
  if(this.disposed)return;
  this.releaseTasks?.();
  this.castRequest?.abort();this.closeSandbox();super.dispose();
 }
 replay(){
  this.ignitedAt=this.pickedAt=this.lastCue=this.cueAnchor=null;
  this.director.replay();
 }
 async switchStage(id){
  if(!venues.includes(id)||this.disposed)return;
  const d=this.director;
  if(d){d.playing=false;d.clock.suspend();}
  this.input.reset();this.palmAnchor=null;this.closeSandbox();
  this.ignitedAt=this.pickedAt=this.lastCue=this.cueAnchor=null;
  await this.changeVenue(id);
  if(!this.disposed&&this.director)this.replay();
 }
 command({action,input,position,...data}){
  if(action==='exit'){this.exit();return;}
  const d=this.director;
  if(this.disposed||!d||this.venueChange)return;
  const clock=d.clock;
  if(action==='play'){
   if(clock.ended)this.replay();
   else{d.playing=!d.playing;if(!d.playing)clock.suspend();else clock.resume();}
  }else if(action==='replay')this.replay();
  else if(action==='reality')this.toggleReality({source:'pill'});
  else if(action==='more')d.pill.expanded=!d.pill.expanded;
  else if(action==='comfort')this.intro.reducedMotion=!this.intro.reducedMotion;
  else if(action==='mute'){
   this.audio.muted=!this.audio.muted;
   if(!this.audio.muted)this.audio.unlock();
  }else if(action==='palm')this.palmMode=!this.palmMode;
  else if(action==='lens')d.toggleLens();
  else if(action==='sandbox'){
   if(this.sandbox)this.closeSandbox();else this.sandbox=true;
  }
  else if(action==='venue'){
   const id=this.venues[(this.venues.indexOf(this.stageConfig.id)+1)%this.venues.length];
   this.switchStage(id).catch(e=>{if(e.name!=='AbortError')this.onError?.(e);});
  }else if(action==='ignite'){
   if(this.ignitedAt!=null||clock.time>=clock.line.awakenAtSec)return;
   this.ignitedAt=clock.time;
   this.audio.stinger(0,position??this.core,.5);
  }else if(['wave','petal','snap','charge'].includes(action)){
   const event=clock.trigger({position:position??this.petal,kind:action,input,
    note:{wave:4,petal:1,snap:2,charge:5}[action],strength:action==='charge'?.9:.62});
   if(event){
    if(action==='petal')this.pickedAt=clock.time;
    this.lastCue=event;
   }
   return;
  }else return this.relic?.command({action,input,position,...data});
  this.audio.pulse(input,.22,21);
 }
 frame(frame){
  const d=this.director,time=frame.time,m=frame.viewerMatrix;
  if(!d)return this.preview?null:arrivalPanel(this,frame,{});
  if(this.spaceId!==frame.spaceId){
   // Reference-space reset invalidates the authored pose, not the decoded actor.
   this.closeSandbox();this.spaceId=frame.spaceId;d.root.reset();this.input.reset();d.pill.reset();
  }
  this.stageOpaque=frame.environmentBlendMode==='opaque';
  const t=d.clock.previewSeekTime??d.clock.time;
  const guided=(id,x,y,z)=>{
   if(this.preview)return atView(m,x,y,z);
   if(this.cueAnchor?.id!==id)this.cueAnchor={id,position:atView(m,x,y,z)};
   const eye=m.slice(12,15),v=sub(this.cueAnchor.position,eye),r=norm(v);
   if(r<.75||r>1.15)this.cueAnchor.position=r<.05?atView(m,x,y,z):add(eye,scale(unit(v),Math.min(1.15,Math.max(.75,r))));
   return this.cueAnchor.position;
  };
  const line=d.clock.line;
  const origin=t<line.awakenAtSec?guided('core',0,.025,.91):null;
  this.core=t<line.coreUntilSec&&(this.ignitedAt==null||t<this.ignitedAt)?origin:null;
  this.petal=t>=line.petalAtSec&&t<line.petalUntilSec&&(this.pickedAt==null||t<this.pickedAt)?guided('petal',.24,.035+.03*Math.sin(t*2),.86):null;
  const performing=d.clock.running&&t>=d.clock.line.awakenAtSec&&t<d.clock.line.dissolveAtSec;
  if(this.sandbox&&this.snapshot?.stageRoot){
   const lamp=this.relic??=new LotusRelic(this.physics,this.audio);
   lamp.prepare(frame,atView(m,.22,-.112,.94),this.snapshot.stageRoot.center,this.intro.reducedMotion);
  }
  const arriving=!this.preview&&!this.venueChange&&(!this.canPerform||this.media.stageWarmed?.()===false);
  const user=this.input.update(frame,{dock:d.pill,core:this.core,petal:this.petal,performing,
   enabled:!this.preview&&!arriving&&this.stageStatus==='ready'&&!this.venueChange,prop:this.relic?.position});
  for(const command of user.commands)this.command(command);
  if(!this.preview&&!this.input.held&&this.relic?.state==='held')this.relic.command({action:'drop'});
  this.palmAnchor=user.palm??(this.palmMode?atView(m,0,-.16,.82):null);
  // The legacy gesture recognizers receive no sources. Their scene still owns
  // anchoring, room surfaces, asset lifetimes, physics and the sole director tick.
  const state=super.frame({...frame,inputs:[]});
  if(!state.clock)return state;
  const timecode=state.clock;
  if(timecode.events.length)this.lastSnapTime=time;
  let touch=null;
  if(this.palmAnchor&&state.motions.length){
   const [actor,...rest]=state.motions;
   const transform=performanceTransform(actor.transform,'palm',this.palmAnchor,m.slice(12,15));
   state.motions=[{...actor,transform},...rest];
   for(const hand of frame.inputs){
    const tip=hand.joints?.[8];
    if(!tip||user.owners[hand.handedness+'-hand-'+hand.id]===1)continue;
    const [x,y,z]=scale(sub(tip,this.palmAnchor),1/.15);
    const c=Math.cos(transform.yaw),s=Math.sin(transform.yaw);
    if(y>.04&&y<.52&&Math.hypot(x,z)<.38)touch=[c*x-s*z,y,s*x+c*z,1];
   }
  }else if(state.motions.length&&state.stageRoot){
   const [actor,...rest]=state.motions;
   const world=actorWorldTransform(state.stageRoot,this.blueprint?.cast[0],actor.entry);
   state.motions=[{...actor,transform:{...actor.transform,...world}},...rest];
  }
  if(user.ring)state.lens={...user.ring,opacity:1,clock:timecode.time,mode:1,style:'core'};
  const pill=!this.preview&&!arriving&&d.pill.pose?d.pill.view(frame,{playing:d.playing&&!timecode.ended,ended:timecode.ended,
   inVR:this.isInVr,opaque:this.stageOpaque,muted:this.audio.muted,lens:d.viewerLens,
   palm:this.palmMode,reduced:this.intro.reducedMotion,sandbox:this.sandbox}):null;
  const interaction={relic:this.relic?.observe(),touch,origin,viewer:m,core:this.core,petal:this.petal,ignitedAt:this.ignitedAt,pickedAt:this.pickedAt,
   lastCue:this.lastCue,palm:this.palmAnchor,owners:user.owners};
  return this.snapshot={...state,line,profile,pill,rays:user.rays,handInputs:frame.inputs,interaction,
   guides:[],...(arriving?arrivalPanel(this,frame,state.state):{panel:null}),
   snapFeedback:user.charge,playbackRate:timecode.playing?this.playbackRate:0};
 }
}
