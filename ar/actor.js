import {ResidentSequence,inspectFtcSequence,finishFtcCalibration} from './generated/ftc-core.js';
import {ARGaussianRenderer} from './gaussian-renderer.js';
import {multiply} from './gl-renderer.js';
import {inverse4} from './ground.js';
import {createContentSource} from './content-source.js';
import {orientationMatrix} from './model-orientation.js';
import {surfaceMatrix} from './surfaces.js';
import {copyBufferRange} from './task-scheduler.js';
import {waitForRetry} from './load-retry.js';
import {PlySequenceController} from './ply-sequence-player.js';
import {AnchorSequenceController} from './anchor-sequence-player.js';
import {releaseAll} from './spatial/error-detail.js';

const sortRates = {low:20,medium:24,high:30};

export function actorTransform(config,anchor,height,yaw,surface=null,alignment='surface',orientation={}){
 const s=height/config.referenceHeight,basis=new Float32Array(16);
 for(let k=0;k<3;k++){basis[k*4]=config.sourceRight[k];basis[k*4+1]=config.sourceUp[k];basis[k*4+2]=config.sourceFront[k];}
 basis[15]=1;
 for(let r=0;r<3;r++)basis[12+r]=-config.pivot.reduce((sum,x,k)=>sum+basis[k*4+r]*x,0);
 return multiply(surfaceMatrix(anchor,s,yaw,surface,alignment),multiply(orientationMatrix(orientation),basis));
}
export function localCamera(model,view){
 const mv=multiply(view,model),inverse=inverse4(mv);
 const back=[mv[2],mv[6],mv[10]],n=Math.hypot(...back);
 return {back:back.map(x=>x/n),eye:[inverse[12],inverse[13],inverse[14]]};
}
function localPoint(inv,[x,y,z]){
 return [inv[0]*x+inv[4]*y+inv[8]*z+inv[12],inv[1]*x+inv[5]*y+inv[9]*z+inv[13],inv[2]*x+inv[6]*y+inv[10]*z+inv[14]];
}
// actorTransform is rigid with a positive uniform scale. transpose(basis) * dirWorld
// therefore gives the source-space direction after normalization. Never include
// the pivot translation or the view matrix, which would move the light per eye.
export function assetDirection(model,[x,y,z]){
 const dx=model[0]*x+model[1]*y+model[2]*z;
 const dy=model[4]*x+model[5]*y+model[6]*z;
 const dz=model[8]*x+model[9]*y+model[10]*z;
 const length=Math.hypot(dx,dy,dz)||1;
 return [dx/length,dy/length,dz/length];
}
// After a large scrub, stale lookahead frames can fill the entire decoder
// queue. The upload scheduler refuses to evict a nearer slot in their favour,
// so leave one place for the requested frame before its next prefetch pass.
function reserveRequestedFrame(stream,index){
 const {decodedQueue,inFlightDecodes,decodeWorkers,frameCount:n}=stream;
 if(decodedQueue.size+inFlightDecodes.size<decodeWorkers.length+stream.maxDecodedQueue||
    decodedQueue.has(index)||inFlightDecodes.has(index)||stream.uploadJob?.targetFrame===index||
    stream.findSlotForFrame(index))return;
 const direction=stream.actor.playbackRate<0?-1:1;
 let farthest=-1,distance=-1;
 for(const frame of decodedQueue.keys()){
  const ahead=((frame-index)*direction+n)%n;
  if(ahead>distance){farthest=frame;distance=ahead;}
 }
 if(farthest>=0)decodedQueue.delete(farthest);
}

export class ActorPlayer{
 constructor(gl,onProgress=()=>{},modelQuality='high',sampleGeometry=null,bench=null){
  this.bench=bench;
  this.gl=gl;this.renderer=null;this.onProgress=onProgress;
  this.sampleGeometry=sampleGeometry;
  this.modelQuality=Object.hasOwn(sortRates,modelQuality)?modelQuality:'high';
  this.sortHz=sortRates[this.modelQuality];
  this.metrics={ready:false,loading:true,time:0,duration:0,segment:-1,sortMs:0,roundTripMs:0,points:0,drawnFrames:0,error:null,segments:[],recoveries:0,modelQuality:this.modelQuality};
  this.camera={back:[0,1,0],eye:[0,3,.7]};this.playing=true;this.playbackRate=1;this.playbackPosition=0;this.time=0;this.last=null;this.disposed=false;
  this.externalClock=null;
  this.onTelemetry=null;
  this.controller=new AbortController();
 }
 async load(content,source=null,pendingError=null){
  this.loadError=null;this.failedSequence=null;
  this.content=content;this.metrics.contentId=content?.id;
  globalThis.__xrRecorder?.mark?.('actor-load-begin',{id:content?.id,codec:content?.localSequence?.codec||(content?.localFile?'local-ftc':'ftc'),quality:this.modelQuality},true);
  Object.assign(this.metrics,{loading:true,ready:false,error:null});this.last=null;
  while(!this.disposed)try{
   if(pendingError)throw pendingError;
   if(!this.renderer||this.renderer.controller.signal.aborted){
    this.failureStage='render';
    this.renderer=new ARGaussianRenderer(this.gl,this.sampleGeometry);this.renderer.sortHz=this.sortHz;
    if(this.bench){
     this.renderer.antialiasedOverride=this.bench.mip??null;
     this.renderer.floatAccum=this.bench.floatAccum!==false;
     this.renderer.shHalf=this.bench.shHalf!==false;
     this.renderer.nearClampRatio=this.bench.nearClamp===true?0.35:0;
    }
    this.sortedSlot=null;
    if(this.createOptics)this.renderer.optics=this.createOptics(this.renderer);
   }
   await this.prepare(content,source);return;
  }catch(error){
   if(this.disposed)return;
   const stage=error.stage||this.failureStage||'decode';
   if(error.sourceExhausted||!['decode','render'].includes(stage)||this.recoveryUsed||this.gl.isContextLost()){
    this.fail(error,stage);return;
   }
   this.recoveryUsed=true;this.metrics.recoveries++;this.cleanupAttempt();source?.abort();source=null;
   Object.assign(this.metrics,{ready:false,loading:true,segments:[]});
   this.report(stage,{retrying:true,retryAttempt:1,retryMax:1,reset:true,
    detail:`${stage==='decode'?'解码':'画面准备'}中断，1 秒后${content.localFile||content.localSequence?'重新读取':'重新下载'}并准备素材。`});
   try{await waitForRetry(1000,this.controller.signal);}catch{return;}
   if(this.disposed)return;
   pendingError=null;source=content.remoteSequence?null:createContentSource(content,{fresh:true});
  }
 }
 async prepare(content,source){
   if(content?.remoteSequence){
    this.attemptController=new AbortController();
    const index=await content.remoteSequence.open(this.attemptController.signal);
    this.attemptController.signal.throwIfAborted();
    this.plySequence=new AnchorSequenceController(this,index);
    await this.plySequence.load();
    return;
   }
   if(content?.localSequence){
    this.attemptController=new AbortController();
    const isAnchor=content.localSequence.codec==='i3dv-anchor';
    this.plySequence=isAnchor
     ?new AnchorSequenceController(this,content.localSequence)
     :new PlySequenceController(this,content.localSequence);
    await this.plySequence.load();
    return;
   }
   if(!content?.configUrl&&!content?.localFile)throw new Error('当前内容缺少素材来源。');
   this.attemptController=new AbortController();
   if(this.recoveryUsed)this.report('config',{reset:true,detail:'正在重新读取素材配置…'});
   this.source=source||createContentSource(content);
   this.unsubscribeSource=this.source.subscribe(progress=>{
    this.failureStage=progress.failedStage||progress.stage;
    if(progress.stage!=='error')this.report(progress.stage,progress);
   });
   const {config,buffer,file,sequence}=await this.source.promise;this.config=config;
   this.unsubscribeSource();this.unsubscribeSource=null;this.source=null;
   if(this.disposed)return;
   this.failureStage='decode';
   this.sequence=sequence||inspectFtcSequence(buffer);this.calibrationFrames=[];
   if(!this.sequence)throw new Error('模型素材缺少分段时间轴');
   this.report('decode',{completed:0,total:this.sequence.segments.length,detail:'正在检查分段时间轴…'});
   this.resident=new ResidentSequence(this.renderer,{generation:1,scale:[1,1,1],camera:()=>this.camera,
    onSorted:r=>{this.sortedSlot=r.resource;Object.assign(this.metrics,{sortMs:r.ms,roundTripMs:r.roundTripMs,points:r.resource.active,modelCount:r.count,shCoeffs:r.resource.shCoeffs});},
    onTelemetry:e=>this.onTelemetry?.(e),
    preparationTimeoutMs:30000,onError:error=>this.runtimeError(error),onProgress:(i,m)=>this.preparationProgress(i,m)});
   // Decode one clip at a time, releasing compressed copies after transfer.
   for(const s of this.sequence.segments){
    if(this.disposed)return;
    const clip=file?file.slice(s.byteStart,s.byteEnd):await copyBufferRange(buffer,s.byteStart,s.byteEnd,this.attemptController.signal);
    if(this.disposed)return;
    const options={modelQuality:this.modelQuality,calibrationBasis:file?config:undefined};
    if(this.bench&&(this.bench.radix===false||this.bench.visibility===false))
     options.referenceSort={radix:this.bench.radix===false,scan:this.bench.visibility===false};
    await this.resident.prepare(clip,s.duration,options);
   }
   if(this.disposed)return;
   if(file)Object.assign(this.config,finishFtcCalibration(this.calibrationFrames,this.config));
   Object.assign(this.metrics,{ready:true,loading:false,sha256:config.sha256,duration:this.sequence.duration,gpuTextureMiB:+(this.renderer.gpuBytes/1048576).toFixed(1)});
   this.time%=this.sequence.duration;this.playbackPosition=this.time;this.last=null;
   this.report('ready',{state:'done',detail:`${content.name}已就绪 · ${this.sequence.duration} 秒循环`});
 }
 report(stage,progress){
  if(this.disposed)return;
  this.metrics.loadingStage=stage;this.metrics.loadProgress={stage,...progress};
  const now=performance.now(),important=stage!==this.reportedStage||progress.state&&progress.state!=='active';
  clearTimeout(this.progressTimer);
  const emit=()=>{if(this.disposed)return;this.reportedAt=performance.now();this.reportedStage=stage;this.onProgress(this.metrics.loadProgress);};
  if(important||now-(this.reportedAt??-Infinity)>=80)emit();
  else this.progressTimer=setTimeout(emit,80-(now-this.reportedAt));
 }
 preparationProgress(index,message){
  if(message.type==='reading'){
   const previous=index?this.sequence.segments[index-1].byteEnd:0,total=this.content.localFile.size,completed=previous+message.completed;
   this.failureStage='decode';this.report('download',{completed,total,state:completed===total?'done':'active',detail:`读取本地文件 ${(completed/1048576).toFixed(1)} / ${(total/1048576).toFixed(1)} MiB`});return;
  }
  this.failureStage=message.type==='decompressing'||message.type==='decoded'?'decode':'render';
  const total=this.sequence.segments.length,part=`第 ${index+1}/${total} 段`;
  if(message.type==='decompressing'){
   const fields={means:'空间位置',scales:'形状',velocity_model:'运动',times:'时间',durations:'持续时间',opacities:'透明度',sh_0:'颜色',sh_n:'光照',quats:'朝向',marginal_gates:'动作范围',done:'生成渲染数据'};
   const phases={inflate:'解压',convert:'转换',serialize:'整理分段数据',pack:'构建渲染数据'};
   const phase=phases[message.phase]||'解码',bytes=message.phase==='inflate'&&message.size>0?` · ${(message.processed/1048576).toFixed(1)} / ${(message.size/1048576).toFixed(1)} MiB`:'';
   Object.assign(this.metrics,{decodeField:message.field,decodePhase:message.phase,decoder:message.codec||this.metrics.decoder});
   this.report('decode',{completed:index+message.completed/message.total,total,
    detail:`${part} · ${phase}${['serialize','pack'].includes(message.phase)?'':fields[message.field]||'数据'}${bytes}`});
  }else if(message.type==='decoded'){
   if(message.calibration)this.calibrationFrames.push(...message.calibration);
   this.metrics.segments[index]={...message.timings};
   this.report('decode',{state:index+1===total?'done':'active',completed:index+1,total,detail:`已解码 ${index+1}/${total} 段`});
  }else if(message.type==='preparing'){
   const fraction=message.total>0?message.completed/message.total:0;
   this.report('render',{completed:index,total,detail:`${part} · ${message.stage==='upload'?'上传画面数据':'准备首次排序'}${message.total>0?' '+Math.round(fraction*100)+'%':''}`});
  }else if(message.type==='prepared'){
   Object.assign(this.metrics.segments[index],message.timings);
   this.report('render',{state:index+1===total?'done':'active',completed:index+1,total,detail:`画面准备 ${index+1}/${total} 段`});
  }
 }
 cleanupAttempt(secondary){
  const {unsubscribeSource,source,plySequence,resident}=this;
  this.unsubscribeSource=this.source=this.plySequence=this.resident=null;
  releaseAll([
   ['actor-abort',()=>this.attemptController?.abort()],
   ['actor-unsubscribe',()=>unsubscribeSource?.()],
   ['actor-source',()=>source?.abort()],
   ['actor-sequence',()=>plySequence?.dispose()],
   ['actor-resident',()=>resident?.dispose()],
   ['actor-renderer',()=>this.renderer?.dispose()]
  ],secondary);
 }
 sequenceState(){
  const stream=this.plySequence;
  if(!stream)return this.failedSequence;
  return {queue:stream.workerSnapshot?.(),stats:stream.stats&&{...stream.stats},
   prepare:stream.lastPrepareStats&&{...stream.lastPrepareStats},clockTarget:this.metrics.clockTargetFrame,
   frame:this.metrics.currentFrame,slots:this.renderer?.sequenceAllocations?.(),lastAllocation:this.renderer?.lastAllocation};
 }
 runtimeError(error){
  if(this.disposed||this.metrics.error)return;
  if(!this.recoveryUsed||this.metrics.loading)globalThis.__xrRecorder?.recordError?.('actor-runtime',error,true);
  if(this.metrics.loading){this.attemptController?.abort(error);this.resident?.dispose();return;}
  this.load(this.content,null,error);
 }
 fail(error,stage=this.failureStage){
  if(this.disposed||this.metrics.error)return;
  this.loadError=error;
  const recorder=globalThis.__xrRecorder,loading=this.metrics.loading;
  const secondary=(step,e)=>recorder?.recordSecondary?.(step,e);
  const message=error?.message||String(error);
  Object.assign(this.metrics,{ready:false,loading:false,error:message});
  try{this.failedSequence=this.sequenceState();}catch(e){secondary('actor-snapshot',e);}
  if(recorder?.app!=='premiere'||loading)recorder?.recordError?.(`actor-fail:${stage}`,error,true);
  this.cleanupAttempt(secondary);
  this.report('error',{state:'error',failedStage:stage,detail:`内容未就绪：${message}`});
 }
 // Set once per show frame, before preparing either eye. Keep the unwrapped
 // time for rewind and the local loop cursor for the decoder. Passing null
 // releases the clock without replaying wall time spent under external control.
 setExternalClock(seconds){
  if(seconds==null){
   if(this.externalClock!==null){this.last=null;this.externalClock=null;}
   return;
  }
  if(!Number.isFinite(seconds))throw new TypeError('Invalid actor clock');
  this.externalClock=Math.max(0,seconds);
 }

 syncExternalClock(now){
  const position=this.externalClock;
  if(position===null)return;
  const stream=this.plySequence;
  const duration=stream?.duration??this.sequence.duration;
  const fps=stream?.fps||this.config.fps||30;
  const elapsed=this.last===null||!this.playing?0:Math.min(.1,Math.max(0,(now-this.last)/1000));
  const drift=position-(this.playbackPosition+elapsed*this.playbackRate);
  let local=position%duration;
  // Correct floating point boundary errors, e.g. 1.2 % 0.4 rounds toward 0.4.
  const epsilon=Math.max(1,position)*Number.EPSILON*4;
  if(duration-local<=epsilon)local=0;
  if(stream){
   const boundary=Math.round(local*fps);
   if(Math.floor(local*fps)<boundary&&boundary/fps-local<=epsilon)local+=epsilon;
   const index=Math.min(stream.frameCount-1,Math.floor(local*fps));
   reserveRequestedFrame(stream,index);
   this.metrics.clockTargetFrame=index;
  }
  if(position!==this.playbackPosition&&Math.abs(drift)>1/fps+epsilon){
   this.seek(local);
   this.metrics.clockSeeks=(this.metrics.clockSeeks??0)+1;
  }
  this.playbackPosition=position;
  this.time=local;
  this.last=null; // Suppress the controller's own delta for this update.
 }

 prewarmFrame(view,anchor,height,yaw,now,surface=null,alignment='surface',orientation={}){
  if(!this.metrics.ready||this.disposed)return;
  this.syncExternalClock(now);
  if(this.plySequence){this.plySequence.prewarmFrame(view,anchor,height,yaw,now,surface,alignment,orientation);return;}
  if(!this.sequence?.segments?.length||!this.resident)return;
  const model=actorTransform(this.config,anchor,height,yaw,surface,alignment,orientation);
  this.camera=localCamera(model,view);
  const index=Math.max(0,this.sequence.segments.findIndex(s=>this.time<s.start+s.duration));
  const segment=this.sequence.segments[index],local=this.time-segment.start;
  if(index!==this.resident.active)this.resident.activate(index,local);
  this.resident.request(local,this.camera,now);
 }
 prepareFrame(view,anchor,height,yaw,now,surface=null,alignment='surface',opacity=1,orientation={}){
  if(!this.metrics.ready||this.disposed)return;
  this.syncExternalClock(now);
  if(this.plySequence)return this.plySequence.prepareFrame(view,anchor,height,yaw,now,surface,alignment,opacity,orientation);
  if(this.last!==null&&this.playing){
   const elapsed=Math.min(.1,Math.max(0,(now-this.last)/1000));
   this.playbackPosition=Math.max(0,this.playbackPosition+elapsed*this.playbackRate);
   this.time=this.playbackPosition%this.sequence.duration;
  }
  this.last=now;
  const model=actorTransform(this.config,anchor,height,yaw,surface,alignment,orientation);this.camera=localCamera(model,view);
  if(!Number.isFinite(this.time)||this.time<0)this.time=0;
  const rawIndex=this.sequence.segments.findIndex(s=>this.time<s.start+s.duration);
  const index=rawIndex>=0?rawIndex:this.sequence.segments.length-1,segment=this.sequence.segments[index],local=Math.max(0,this.time-segment.start);
  if(index!==this.resident.active)this.resident.activate(index,local);
  this.resident.request(local,this.camera,now);
  Object.assign(this.metrics,{time:+this.time.toFixed(3),playbackPosition:this.playbackPosition,segment:index,drawnFrames:this.renderer.drawnFrames,
   playing:this.playing,sortHz:this.renderer.sortHz});
  return{slot:this.sortedSlot,model,local,time:this.time,opacity,sampledGeometry:this.resident.entries[index].live.sampledGeometry??this.config.sampledGeometry};
 }
 drawView(projection,view,frame,target=null,slot=frame?.slot){
  if(!frame||!this.metrics.ready||this.disposed)return;
  const eye=localCamera(frame.model,view).eye;
  const reveal=frame.revealProgress<1?{progress:frame.revealProgress,up:this.config.sourceUp,
   pivot:this.config.pivot,height:this.config.referenceHeight}:null;
  let invModel=null;
  const inv=()=>invModel??(invModel=inverse4(frame.model));
  const fx=frame.fx?{...frame.fx,pivot:this.config.pivot,up:this.config.sourceUp,right:this.config.sourceRight,
   front:this.config.sourceFront,height:this.config.referenceHeight,
   origin:frame.fx.worldOrigin?localPoint(inv(),frame.fx.worldOrigin):frame.fx.origin}:null;
  const stage=frame.stageLight?.strength>0?{...frame.stageLight,pivot:this.config.pivot,up:this.config.sourceUp,
   right:this.config.sourceRight,front:this.config.sourceFront,height:this.config.referenceHeight}:null;
  if(stage?.directionWorld)stage.direction=assetDirection(frame.model,stage.directionWorld);
  const result=this.renderer.draw(projection,view,frame.model,eye,frame.local,frame.opacity,target,reveal,frame.ash,fx,target?.pass==='reflection'||target?.pass==='shadow'?null:frame.lens??null,stage,slot??null);
  this.metrics.drawnFrames=this.renderer.drawnFrames;
  return result;
 }
 draw(projection,view,anchor,height,yaw,now,surface=null,alignment='surface',opacity=1,orientation={}){
  this.drawView(projection,view,this.prepareFrame(view,anchor,height,yaw,now,surface,alignment,opacity,orientation));
 }
 suspend(){this.last=null;}
 seek(time){
  if(!this.metrics.ready||!Number.isFinite(time))return;
  if(this.plySequence){this.plySequence.seek(time);return;}
  this.time=Math.max(0,Math.min(this.sequence.duration-.0001,time));this.playbackPosition=this.time;this.last=null;
  const rawIndex=this.sequence.segments.findIndex(s=>this.time<s.start+s.duration);
  const index=rawIndex>=0?rawIndex:this.sequence.segments.length-1,local=Math.max(0,this.time-this.sequence.segments[index].start);
  Object.assign(this.metrics,{time:+this.time.toFixed(3),playbackPosition:this.playbackPosition,segment:index});
  // Calibration can jump within the same clip. Use its complete prewarmed
  // order immediately so old temporal visibility cannot punch holes in it.
  this.resident.activate(index,local);this.resident.request(local,this.camera,performance.now(),true);
 }
 dispose(){
  this.disposed=true;clearTimeout(this.progressTimer);this.controller.abort();this.cleanupAttempt();
 }
}
