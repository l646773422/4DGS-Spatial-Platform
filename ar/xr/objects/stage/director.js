import {AdaptiveQuality} from './quality.js';
import {Opening,loadIntro,validateIntro} from './opening.js';
import {ShowClock} from './show-clock.js';
import {StagePill} from './pill.js';
import {StageRoot} from './stage-root.js';

const clamp=v=>Math.max(0,Math.min(1,v));

// Owned by XRObjectScene. Time never advances during loading, tracking loss or
// a page interruption. Input and ruler seeks are resolved before each snapshot.
export class StageDirector{
 constructor(audio){
  this.adaptive=new AdaptiveQuality();
  this.clock=new ShowClock({audio});
  this.opening=new Opening(this.clock);
  this.root=new StageRoot();
  this.pill=new StagePill();
  this.playing=true;
  this.quality='high';
  this.accumulation='float';
  this.light=1;
  this.reset();
 }

 reset(){
  this.adaptive.pause('reset');
  this.root.reset();this.pill.reset();this.opening.reset();
  this.snapAt=this.lastSnap=-Infinity;
  this.samples=0;this.windowSeconds=0;this.fps=0;
  this.clock.seek(0);
  this.reveal=this.target=1;
  this.viewerLens=false;
  this.visibleLast=false;
  this.epoch=0;
  this.lastFrame=null;
 }

 async mount(id,signal){
  const config=id==='studio'?null:await loadIntro(signal);
  signal.throwIfAborted();
  this.opening.finish('change');
  this.opening.dispose();
  this.config=config;
  return config;
 }

 start(options,config=this.config){
  if(!config)return false;
  this.config=validateIntro(config);
  this.opening.start(config,options);
  this.playing=true;this.epoch=0;this.snapAt=-Infinity;
  return true;
 }

 seek(seconds){
  this.adaptive.pause('seek');
  if(this.opening.active){this.opening.seek(seconds);return;}
  this.epoch=0;this.snapAt=-Infinity;
  this.clock.seek(seconds);
 }

 suspend(){
  this.adaptive.pause('suspended');
  this.pill.reset();
  this.lastFrame=null;
  this.clock.suspend();
 }

 updateRoot(frame,scene){
  const base=scene.motions[0]?.transform,anchor=base?.anchor;
  return this.root.update(frame,{
   stageCenter:anchor?[anchor.x,anchor.y,anchor.z]:undefined,
   floorY:anchor?.y??scene.room.floors[0]?.plane.matrix[13]??0,
   yaw:base?.yaw,layoutId:base??null
  });
 }

 tick(frame,scene){
  const stageRoot=this.updateRoot(frame,scene);
  const visible=scene.canPerform;
  const active=frame.visibility!=='visible-blurred'&&this.playing&&scene.stageStatus==='ready'&&scene.media?.stageWarmed?.()!==false&&visible;
  const dt=this.lastFrame===null?0:clamp((frame.time-this.lastFrame)/1000);
  this.lastFrame=frame.time;
  if(dt>0&&dt<.5){
   this.samples++;this.windowSeconds+=dt;
   if(this.windowSeconds>.55){this.fps=this.samples/this.windowSeconds;this.windowSeconds=0;this.samples=0;}
  }
  const op=this.opening;
  const actor=scene.motions[0];
  const entry=actor?.entry;
  const key=entry?.sha256??entry?.localSequence?.frames?.[0]?.file??entry?.id;
  if(key!=null&&key!==this.actorKey){
   if(this.actorKey!=null)this.adaptive.changeActor();
   this.actorKey=key;
  }
  const actorPoints=actor&&(op.active||scene.profile==='premiere-v2')?scene.media?.readMotion?.(actor.token)?.points??0:0;
  const clock=op.active?op.tick(frame,active&&frame.visibility!=='hidden',scene.playbackRate,dt,{
   stage:scene.stageName??scene.stageConfig.id,actor:actor?.entry?.name??actor?.entry?.id??'',
   count:actorPoints,fps:this.fps
  },this.quality==='lite'||this.adaptive.level>=3?'lite':'high'):this.clock.tick(frame,{timeScale:scene.playbackRate,playing:active,bpm:120});
  if(scene.lastSnapTime!==this.lastSnap){
   this.lastSnap=scene.lastSnapTime;this.snapAt=Number.isFinite(this.lastSnap)?clock.time:-Infinity;
  }
  if(op.finished){this.epoch=0;this.snapAt=-Infinity;op.finished=false;}
  if(visible&&!this.visibleLast)this.epoch=clock.time;
  this.visibleLast=visible;
  const actorTime=op.active?0:Math.max(0,clock.time-this.epoch);
  // A manual mode switch must finish even when the score is paused.
  const step=scene.stageConfig.transition==='instant'||scene.intro.reducedMotion?1:Math.min(.1,dt)/1.45;
  this.reveal=clamp(this.reveal+Math.sign(this.target-this.reveal)*Math.min(step,Math.abs(this.target-this.reveal)));
  if(this.viewerLens){
   const m=frame.viewerMatrix;
   const center=[0,1,2].map(i=>m[12+i]-m[8+i]*1.15+m[i]*this.lensX+m[i+4]*this.lensY);
   scene.activeLens={mode:1,style:'core',clock:clock.time,radius:.17,center,opacity:1,
    normal:Array.from(m.slice(8,11)),right:Array.from(m.slice(0,3)),up:Array.from(m.slice(4,7))};
  }
  const desktop=!!scene.preview&&!scene.picoPreview;
  const excluded=frame.visibility==='hidden'||frame.visibility==='visible-blurred'||frame.roomWait?'hidden':
   scene.stageStatus!=='ready'||scene.media?.stageWarmed?.()===false||scene.media?.stageLoading?.()?'loading':
   op.active||op.state?'opening':this.reveal!==this.target?'transition':
   !this.target?'mr':!active||scene.playbackRate===0?'paused':
   scene.display?.phase&&scene.display.phase!=='visible'?'transition':null;
  const gpu=scene.media?.stageGpu?.();
  const adaptive=this.adaptive.tick({time:frame.time,desktop,tier:this.quality,excluded,...scene.media?.objectMetrics?.(),
   bloom:desktop&&(scene.media?.stageBloom?.()??true),gpu,
   hz:frame.callbackHz??scene.media?.stageHz?.(),thermal:frame.thermalThrottled});
  const opticsV2=(scene.profile==='premiere-v2'||scene.enableOptics)?this.adaptive.updateOptics({
   desktop,accumulation:this.accumulation,enabled:true,gpuMs:gpu?.ms??0,
   actorPoints:Math.max(actorPoints,entry?.localSequence?.layout?.peakPoints??0)
  }):null;
  return Object.freeze({stageRoot,clock,actorTime,opening:op.state,stageState:Object.freeze({
   ...(opticsV2?{opticsV2}:{}),
   id:scene.stageConfig.id,reveal:this.reveal*(op.state?.stage??1),target:this.target,light:this.light,
   quality:adaptive.effects.particles?'high':'lite',accumulation:this.accumulation,desktop,
   adaptive,effects:adaptive.effects,
   pulse:clock.time<this.snapAt?0:Math.exp(-Math.max(0,clock.time-this.snapAt)/.3)
  })});
 }

 toggleLens(x=0,y=0){
  this.lensX=x;this.lensY=y;this.viewerLens=!this.viewerLens;
 }

 dispose(){this.opening.dispose();this.clock.dispose();}
}
