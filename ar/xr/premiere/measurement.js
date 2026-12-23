import {shortForm} from './cue-sheet.js';
import {stageExperiments} from '../objects/stage/experiments.js';

// 0.01 ms buckets. The long tail includes first-use shader builds and
// visibility gaps, which can dominate the short preparation segment.
const MAX_STALLS=4096;
class Intervals{
 constructor(){
  this.bins=new Uint32Array(25000);this.stalls=[];
  this.count=this.ms=this.max=this.late=this.late90=0;
 }
 reset(){
  this.bins.fill(0);this.stalls.length=0;
  this.count=this.ms=this.max=this.late=this.late90=0;
 }
 add(ms){
  const bin=Math.round(ms*100);
  if(bin<this.bins.length)this.bins[bin]++;
  else if(this.stalls.length<=MAX_STALLS)this.stalls.push(bin);
  this.count++;this.ms+=ms;this.max=Math.max(this.max,ms);
  if(ms>13.89)this.late++;
  if(bin>1111)this.late90++;
 }
 percentile(q){
  if(!this.count)return null;
  let left=Math.ceil(q*this.count);
  for(let i=0;i<this.bins.length;i++)if((left-=this.bins[i])<=0)return i/100;
  // Preserve the lower bound after an exceptionally long stalled session.
  if(this.stalls.length>MAX_STALLS)return '>=250';
  return this.stalls.sort((a,b)=>a-b)[left-1]/100;
 }
 report(){
  return {count:this.count,p95:this.percentile(.95),p99:this.percentile(.99),max:this.max,
   meanHz:this.ms?1000*this.count/this.ms:null,over13_89:this.late,over11_11:this.late90};
 }
}

export function measureSegment(clock,waiting){
 if(waiting||!clock)return 'prepare';
 if(!clock.playing)return null;
 if(clock.openingTime!=null)return 'intro';
 const t=clock.scoreTimeMain??clock.time;
 if(t<6)return 'opening';
 if(t<10.5)return 'awaken';
 if(t>=16&&t<19)return 'release';
 return t>=26.2?'finale':null;
}

class Segment{
 constructor(){
  this.interval=new Intervals();this.gpu=new Intervals();
  this.frames=this.stereo=this.actorDraws=this.errors=this.incompleteEyes=0;
 }
 report(){
  return {...this.interval.report(),frames:this.frames,stereo:this.stereo,actorDraws:this.actorDraws,
   incompleteEyes:this.incompleteEyes,errors:this.errors,gpu:{samples:this.gpu.count,
    p95Ms:this.gpu.percentile(.95),p99Ms:this.gpu.percentile(.99),maxMs:this.gpu.count?this.gpu.max:null}};
 }
}

const steadyStart=line=>Math.max(line.awakenAtSec??0,line.openingDuration??shortForm.openingDuration);
const continuousAt=(clock,line)=>!!(line?.continuous&&clock?.playing&&clock.openingTime==null&&clock.time>=steadyStart(line));
const LIMIT=512;
function retain(list,entry){
 if(list.length===LIMIT)list.shift();
 list.push(entry);
}

// Reuse two histograms throughout a show. Only summaries survive a window.
class PlaybackBucket{
 constructor(){
  this.samples=new Intervals();
  this.frames=new Set();this.history=[];
 }
 begin(id,t){
  this.id=id;this.start=this.end=t;
  this.held=this.unready=this.undrawn=0;
  this.frames.clear();this.samples.reset();
  this.active=true;this.last=null;
 }
 add(t,dt,actor){
  this.end=t;
  if(dt>0)this.samples.add(dt);
  if(!actor?.renderer?.lastDrawStats?.drawn){this.undrawn++;return;}
  const track=actor.plySequence;
  if(!track)return;
  const observed=actor.metrics.currentFrame,stats=track.lastPrepareStats;
  if(stats?.held)this.held++;
  else if(stats?.repeatedDueToUnready)this.unready++;
  if(!Number.isInteger(observed))return;
  this.frames.add(observed);
  const sample=this.last??={};
  sample.frame=observed;sample.target=stats?.targetFrame??null;
  sample.clipSeconds=track.sequence.fps>0?observed/track.sequence.fps:null;sample.slot=track.activeSlot?.slotId??null;
 }
 summary(){
  return {stage:this.id,from:this.start,to:this.end,...this.samples.report(),
   distinctFrames:this.frames.size,last:this.last&&{...this.last},held:this.held,unready:this.unready,undrawn:this.undrawn};
 }
 finish(){
  if(this.active)retain(this.history,this.summary());
  this.active=false;
 }
 report(){return this.active?[...this.history,this.summary()]:this.history.slice();}
}

class ContinuousSteady{
 constructor(){
  this.intervals=new Intervals();this.gpu=new Intervals();
  this.window=new PlaybackBucket();this.turn=new PlaybackBucket();
  this.excludedFrames={focus:0,venue:0,incompleteEyes:0,paused:0,preparing:0};
  this.interruptions={...this.excludedFrames,seek:0};
  this.noTimer=0;
 }
 tick(time,id,clock,line,scene,renderer,focused,rendered,waiting){
  const at=clock?.time;
  let reason;
  if(!focused)reason='focus';
  else if(scene?.venueChange||this.window.active&&id!==this.window.id)reason='venue';
  else if(waiting)reason='preparing';
  else if(!clock?.playing)reason='paused';
  else if(rendered!==2)reason='incompleteEyes';
  else if(this.window.active&&(clock.revision!==this.revision||at<this.window.end))reason='seek';
  if(reason&&reason!==this.lastReason)this.interruptions[reason]++;
  this.lastReason=reason;
  if(reason||!continuousAt(clock,line)){
   if(reason&&reason!=='seek')this.excludedFrames[reason]++;
   this.window.finish();this.turn.finish();
   this.previous=this.yaw=null;
   if(reason!=='seek'||!continuousAt(clock,line))return;
  }
  const dt=this.previous==null?0:time-this.previous;
  if(dt>0)this.intervals.add(dt);
  if(!renderer.qualityTimer?.supported)this.noTimer++;
  const actor=renderer.motionFrames?.[0]?.actor;
  const key=Math.floor((at-steadyStart(line))/10);
  if(!this.window.active||key!==this.key){
   this.window.finish();this.window.begin(id,at);this.key=key;
  }
  this.window.add(at,dt,actor);
  const view=scene.snapshot.interaction?.viewer;
  const yaw=view?Math.atan2(view[8],view[10]):null;
  if(yaw!=null&&this.yaw!=null&&dt>0){
   const delta=yaw-this.yaw;
   const speed=Math.abs(Math.atan2(Math.sin(delta),Math.cos(delta)))*1000/dt;
   // 30 degrees/s to enter, 150 ms of stillness to end a head turn.
   if(speed>=Math.PI/6){
    if(!this.turn.active)this.turn.begin(id,at);
    this.lastTurn=time;
   }
   if(this.turn.active&&time-this.lastTurn>150)this.turn.finish();
   if(this.turn.active)this.turn.add(at,dt,actor);
  }
  this.yaw=yaw;this.previous=time;this.revision=clock.revision;
 }
 report(){
  return {...this.intervals.report(),windows:this.window.report(),turns:this.turn.report(),
   interruptions:{...this.interruptions},excludedFrames:{...this.excludedFrames},gpu:{samples:this.gpu.count,p95Ms:this.gpu.percentile(.95),
    p99Ms:this.gpu.percentile(.99),unsupportedFrames:this.noTimer}};
 }
}

export class XRMeasurement{
 constructor(){
  this.stageExperiments=stageExperiments();
  this.stageTarget=null;
  this.full=new Intervals();this.steady=new Intervals();
  this.previous=null;this.wasSteady=false;
  this.frames=this.stereo=this.peakGpu=this.peakLoad=this.peakPcm=0;
  this.playback={firstMs:null,stereo:0,peakScoreSeconds:0,actorDraws:0,waitingForFocus:0};
  this.gpuTime={supported:false,samples:0,peakMs:null};
  this.gpuMs=new Intervals();this.propSortMs=new Intervals();
  this.picoBudget={maxObjectSplats:0,maxSortsPerFrame:0,maxOverlayDrawsPerEye:0,
   maxWidgetDrawsPerEye:0,maxWidgetTrianglesPerEye:0,peakStreamPcmBytes:0};
  this.venues=new Map();
  this.resources=[];this.continuous=null;
  this.segments=Object.fromEntries(['prepare','intro','opening','awaken','release','finale'].map(k=>[k,new Segment()]));
 }
 tag(clock,line,waiting){
  const segment=measureSegment(clock,waiting);
  if(waiting||!continuousAt(clock,line))return segment;
  if(this.steadyTag?.segment!==segment)this.steadyTag=Object.freeze({segment,continuous:true});
  return this.steadyTag;
 }
 resource(renderer,event,id){
  const {ledger,stage}=renderer.diagnosticsSnapshot();
  this.peakGpu=Math.max(this.peakGpu,ledger.trackedBytes);
  this.peakLoad=Math.max(this.peakLoad,ledger.loadPeakEstimate);
  retain(this.resources,{frame:this.frames,event,id,trackedBytes:ledger.trackedBytes,
   loadPeakEstimate:ledger.loadPeakEstimate,peakPmremBytes:stage?.ledger?.peakPmremBytes??0});
 }
 tick(time,rendered,scene,renderer,focused=true,session){
  const clock=scene?.snapshot?.clock,id=scene?.stageConfig?.id;
  if(renderer.stage?.stageTarget){
   this.stageTarget=renderer.stage.stageTarget;
   this.stageExperiments=renderer.stage.box?.experiments??this.stageExperiments;
  }
  this.firstFrame??=time;
  const playing=focused&&rendered===2&&!scene?.venueChange&&clock?.playing&&clock.time>0&&!scene.snapshot.state?.arrival;
  const draw=renderer.motionFrames?.[0]?.actor?.renderer?.lastDrawStats;
  if(rendered&&draw?.drawn)this.floatAccum=draw.floatAccum;
  if(!focused)this.playback.waitingForFocus++;
  if(playing){
   this.playback.firstMs??=Math.max(0,Math.round(time-this.firstFrame));
   this.playback.stereo++;
   this.playback.peakScoreSeconds=Math.max(this.playback.peakScoreSeconds,clock.time);
   if(draw?.drawn)this.playback.actorDraws++;
  }
  const waiting=!clock||!!scene.venueChange||scene.stageStatus!=='ready'||!!scene.snapshot.state?.arrival;
  const line=scene?.director?.clock?.line??shortForm;
  if(line.continuous)this.continuous??=new ContinuousSteady();
  if(line.continuous||this.continuous?.window.active)
   this.continuous.tick(time,id,clock,line,scene,renderer,focused,rendered,waiting);
  const segment=focused||waiting?measureSegment(clock,waiting):null;
  const part=this.segments[segment];
  if(part){
   part.frames++;
   if(rendered===2)part.stereo++;else part.incompleteEyes++;
   if(rendered&&draw?.drawn)part.actorDraws++;
   const errors=session?.errors??[];
   part.errors+=this.lastError?errors.length-1-errors.lastIndexOf(this.lastError):errors.length;
   if(this.previous!==null&&this.lastPart===part&&this.last===id&&time>this.previous)
    part.interval.add(time-this.previous);
  }
  this.lastPart=part;this.lastError=session?.errors?.at(-1);
  const timer=renderer.qualityTimer;
  if(timer?.supported)this.gpuTime.supported=true;
  if(timer?.sample&&timer.sample!==this.lastSample){
   this.lastSample=timer.sample;
   this.gpuTime.samples++;
   this.gpuMs.add(timer.sample.ms);
   const key=timer.sample.segment===undefined?segment:timer.sample.segment;
   this.segments[key?.continuous?key.segment:key]?.gpu.add(timer.sample.ms);
   if(key?.continuous)this.continuous?.gpu.add(timer.sample.ms);
   this.gpuTime.peakMs=Math.max(this.gpuTime.peakMs??0,timer.sample.ms);
  }
  if(focused&&rendered===2&&!scene?.venueChange&&scene?.stageStatus==='ready'){
   const budget=this.picoBudget,layer=renderer.propLayer;
   budget.maxObjectSplats=Math.max(budget.maxObjectSplats,renderer.showSplats??0);
   budget.maxSortsPerFrame=Math.max(budget.maxSortsPerFrame,layer?.sorts??0);
   budget.maxOverlayDrawsPerEye=Math.max(budget.maxOverlayDrawsPerEye,renderer.overlayDrawCalls??0);
   const widgets=renderer.stage?.box?.widgets?.stats;
   if(widgets){
    budget.maxWidgetDrawsPerEye=Math.max(budget.maxWidgetDrawsPerEye,widgets.draws);
    budget.maxWidgetTrianglesPerEye=Math.max(budget.maxWidgetTrianglesPerEye,widgets.triangles);
   }
   if(layer?.sorts)this.propSortMs.add(layer.sortMs);
   const stream=scene.audio?.track?.windows;
   if(stream)budget.peakStreamPcmBytes=Math.max(budget.peakStreamPcmBytes,stream.windowBytes??stream.bytes??0);
  }
  const stable=playing&&clock.time>(line.openingDuration??shortForm.openingDuration)&&clock.time<line.dissolveAtSec;
  if(this.previous!==null&&time>this.previous){
   this.full.add(time-this.previous);
   if(stable&&this.wasSteady&&this.last===id)this.steady.add(time-this.previous);
  }
  this.previous=time;this.wasSteady=stable;this.last=id;this.frames++;
  if(rendered===2)this.stereo++;
  if(!id||!rendered||scene.venueChange||(!stable&&scene.stageStatus!=='ready'))return;
  if(this.frames%36&&this.venues.has(id))return;
  const {ledger}=renderer.diagnosticsSnapshot(),pcm=scene.audio.ledger;
  this.actorScale=renderer.actorScale??1;
  this.peakGpu=Math.max(this.peakGpu,ledger.trackedBytes);
  this.peakLoad=Math.max(this.peakLoad,ledger.loadPeakEstimate);
  this.peakPcm=Math.max(this.peakPcm,pcm.peak);
  const quality=scene.director.adaptive;
  this.venues.set(id,{ledger,pcm,optics:quality.opticsV2,level:quality.level,stageTarget:renderer.stage?.stageTarget??null});
 }
 report(session){
  const segments=Object.fromEntries(Object.entries(this.segments).map(([key,part])=>[key,part.report()]));
  return {segments,runId:session.runId,stopReason:session.stopReason,mode:session.sessionMode??session.mode,refreshHz:session.refreshHz??null,actorScale:this.actorScale??null,blend:session.environmentBlendMode,framebuffer:session.framebuffer,
   startedAt:session.startedAt,eyes:session.eyes,invalidTimestamps:session.invalidTimestamps??0,
   errors:session.errors.map(({name,stage})=>({name,stage})),
   frames:this.frames,stereo:this.stereo,full:this.full.report(),steady:this.steady.report(),
   continuousSteady:this.continuous?.report()??{count:0,windows:[],turns:[]},resources:this.resources.slice(),
   playback:{...this.playback},gpuTime:{...this.gpuTime,p95Ms:this.gpuMs.percentile(.95)},
   picoBudget:{...this.picoBudget,sortSamples:this.propSortMs.count,sortP95Ms:this.propSortMs.percentile(.95)},
   layerScale:session.layerOptions?.renderScale,
   stageExperiments:this.stageExperiments,stageTarget:this.stageTarget,
   layerAntialias:session.layerOptions?.layerAntialias??null,fixedFoveation:session.layerOptions?.fixedFoveation??null,
   floatAccum:this.floatAccum??null,
   requestedViewportScale:session.requestedViewportScale??null,
   peakGpu:this.peakGpu,peakLoadEstimate:this.peakLoad,peakPcm:this.peakPcm,venues:Object.fromEntries(this.venues)};
 }
}
