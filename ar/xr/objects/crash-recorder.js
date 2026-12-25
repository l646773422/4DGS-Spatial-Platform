import {errorDetail,timestamp} from '../../spatial/error-detail.js';
import {ReportStore,snapshotData} from './report-store.js';
import {offline} from '../offline/api.js';

const identifier=()=>globalThis.crypto?.randomUUID?.()??
 Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);

function readMemory() {
  const mem = globalThis.performance?.memory;
  if (!mem) return null;
  const mb = v => Math.round((v / 1048576) * 10) / 10;
  return {
    usedMB: mb(mem.usedJSHeapSize),
    totalMB: mb(mem.totalJSHeapSize),
    limitMB: mb(mem.jsHeapSizeLimit),
  };
}

function readGlCaps(gl) {
  if (!gl) return null;
  try {
    const lost = typeof gl.isContextLost === 'function' ? gl.isContextLost() : false;
    if (lost) return { contextLost: true };
    const dbg = gl.getExtension?.('WEBGL_debug_renderer_info');
    return {
      contextLost: false,
      version: gl.getParameter(gl.VERSION),
      renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      maxTex: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      maxCubeTex: gl.getParameter(gl.MAX_CUBE_MAP_TEXTURE_SIZE),
      maxDrawBuffers: gl.getParameter(gl.MAX_DRAW_BUFFERS),
      colorBufferFloat: !!gl.getExtension?.('EXT_color_buffer_float'),
      floatLinear: !!gl.getExtension?.('OES_texture_float_linear'),
      drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
    };
  } catch (e) {
    return { probeError: String(e?.message || e) };
  }
}

export class XRCrashRecorder{
 constructor({app='objects',build,reportUrl,faultUrl,getSnapshot}={}){
  this.app=app;
  this.build=build||'unknown';
  this.reportUrl=offline?null:(reportUrl??null);
  this.faultUrl=offline?null:(faultUrl??null);
  this.getSnapshot=getSnapshot??(()=>({}));
  this.sessionId=identifier();
  this.store=new ReportStore(app);
  this.store.onChange=id=>this.onDelivery?.(id);
  this.finished=true;
  this.deferredFlushTimer=null;
  this.deferredFlushIdle=null;
  this.deferredFlushTrigger=null;
 }
 install(){
  if(this.installed)return;
  this.installed=true;
  globalThis.__xrRecorder=this;
  globalThis.addEventListener?.('error',event=>this.recordError('window-error',event.error??event.message));
  globalThis.addEventListener?.('unhandledrejection',event=>this.recordError('unhandledrejection',event.reason));
  globalThis.document?.addEventListener('visibilitychange',()=>{
   const visibility=document.visibilityState;
   this.mark('doc-visibility',{visibility},visibility==='hidden');
  });
  this.retryPending();
 }
 recoverPreviousCrash(){return this.store.previous();}
 dismissFault(runId){this.store.dismiss(runId);}
 reportFor(runId){return this.store.entries.get(runId)?.report??null;}
 deliveryFor(runId){
  const entry=this.store.entries.get(runId);
  if(!entry)return null;
  if(entry.pending)return 'pending';
  if(entry.attempts)return 'delivered';
  return entry.persisted?'local':'memory';
 }
 retryPending(){return offline?Promise.resolve():this.store.retry(this.reportUrl??this.faultUrl);}
 destination(report){return offline?null:(this.reportUrl??(report.firstFatal?this.faultUrl:null));}
 startRun(context,frames){
  this.stopHeartbeat();
  this.runId=identifier();
  this.frames=frames;
  this.seq=0;
  this.finished=false;
  this.breadcrumbs=[];
  this.errors=[];
  this.secondary=[];
  this.checkpoints=[];
  this.stop=null;
  this.glCaps=null;
  this.lastAllocation=null;
  this.firstGrowth=false;
  this.context={...context,path:offline?undefined:globalThis.location?.pathname,started:timestamp(),
   deviceMemory:globalThis.navigator?.deviceMemory,hardwareConcurrency:globalThis.navigator?.hardwareConcurrency,
   userAgent:globalThis.navigator?.userAgent};
  this.flush('run-start');
  return this.runId;
 }
 captureGl(gl){
  this.glCaps=readGlCaps(gl);
  this.mark('gl-ready',this.glCaps);
 }
 captureViews(frame){
  if(this.finished)return;
  const {framebufferWidth:width,framebufferHeight:height,views}=frame;
  const prior=this.context.viewports;
  if(this.context.framebuffer?.width===width&&this.context.framebuffer.height===height&&prior?.length===views.length&&
   views.every(({viewport:v,eye},i)=>v?.width===prior[i].width&&v?.height===prior[i].height&&v?.x===prior[i].x&&
    v?.y===prior[i].y&&eye===prior[i].eye))return;
  this.context.framebuffer={width,height};
  this.context.viewports=views.map(({eye,viewport})=>({eye,...viewport}));
  this.mark('viewports',{width,height,views:this.context.viewports},!prior);
 }
 allocation(entry){
  if(this.finished)return;
  this.lastAllocation=entry;
  if(entry.reallocation&&!this.firstGrowth){
   this.firstGrowth=true;
   this.checkpoint('first-growth',entry);
  }else if(entry.error)this.checkpoint('allocation-error',entry);
 }
 mark(tag,data=null,flushNow=false){
  if(this.finished)return;
  this.breadcrumbs.push({tag,...timestamp(),data:snapshotData(data,800)});
  if(this.breadcrumbs.length>32)this.breadcrumbs.shift();
  if(flushNow&&!this.stop)this.flush(tag);
 }
 checkpoint(tag,data){
  if(this.finished||this.stop)return;
  const point={tag,...timestamp(),...snapshotData(data,800)};
  if(this.checkpoints.length>=24)this.checkpoints.splice(12,1);
  this.checkpoints.push(point);
  // Never synchronously JSON.stringify + localStorage.setItem inside an active XR rAF
  // callback (measured up to 22 ms on PICO). Coalesce non-fatal checkpoints off-frame;
  // fatal errors and stopIntent still flush synchronously.
  if(this.context?.mode?.startsWith('immersive-'))this.scheduleFlush(tag,650);
  else this.flush(tag);
 }
 cancelDeferredFlush(){
  if(this.deferredFlushTimer!=null){clearTimeout(this.deferredFlushTimer);this.deferredFlushTimer=null;}
  if(this.deferredFlushIdle!=null){globalThis.cancelIdleCallback?.(this.deferredFlushIdle);this.deferredFlushIdle=null;}
  this.deferredFlushTrigger=null;
 }
 scheduleFlush(trigger,delayMs=650){
  if(this.finished||this.stop)return;
  this.deferredFlushTrigger=trigger;
  if(this.deferredFlushTimer!=null||this.deferredFlushIdle!=null)return;
  const run=()=>{
   this.deferredFlushTimer=null;this.deferredFlushIdle=null;
   const next=this.deferredFlushTrigger??trigger;
   this.deferredFlushTrigger=null;
   if(!this.finished&&!this.stop&&!this.store.entries.get(this.runId)?.sending)this.flush(next);
  };
  this.deferredFlushTimer=setTimeout(()=>{
   this.deferredFlushTimer=null;
   if(typeof globalThis.requestIdleCallback==='function'){
    this.deferredFlushIdle=globalThis.requestIdleCallback(run,{timeout:1000});
   }else run();
  },delayMs);
  this.deferredFlushTimer.unref?.();
 }
 recordError(stage,error,flushNow=true){
  if(this.finished)return;
  this.errors.push({...timestamp(),...errorDetail(stage,error)});
  if(this.errors.length>12)this.errors.shift();
  if(flushNow&&!this.stop)this.flush('error:'+stage);
 }
 recordSecondary(stage,error){
  if(!this.finished&&this.secondary.length<12)this.secondary.push(errorDetail(stage,error));
 }
 startHeartbeat(){
  this.stopHeartbeat();
  const immersive=!!this.context?.mode?.startsWith('immersive-');
  const intervalMs=immersive?15000:3000;
  this.heartbeatTimer=setInterval(()=>{
   if(this.stop||this.store.entries.get(this.runId)?.sending)return;
   if(immersive)this.scheduleFlush('heartbeat',0);
   else this.flush('heartbeat');
  },intervalMs);
 }
 stopHeartbeat(){
  clearInterval(this.heartbeatTimer);
  this.heartbeatTimer=null;
  this.cancelDeferredFlush();
 }
 snapshot(){
  try{return this.getSnapshot()??{};}
  catch(error){return {snapshotError:error.message};}
 }
 stopIntent(record){
  if(this.finished||this.stop)return;
  this.stopHeartbeat();
  this.frames?.freeze();
  this.stop={stopReason:record.stopReason,stopIntent:record.stopIntent??null,
   firstFatal:snapshotData(record.firstFatal??null),snapshot:snapshotData(this.snapshot()),
   secondary:this.secondary,nativeEnd:record.nativeEnd??null};
  this.flush('stop-intent',true);
 }
 finish(record){
  if(this.finished)return;
  this.stopIntent(record);
  this.stop.secondary=this.secondary.concat(record.secondary??[]);
  this.stop.nativeEnd=record.nativeEnd??null;
  this.stop.released=timestamp();
  const report=this.flush('released',true);
  this.finished=true;
  this.frames=null;
  if(this.context.mode?.startsWith('immersive-')&&this.stop.stopReason!=='pagehide'){
   for(const delaySec of [1,5,10,15]){
    const id=this.runId;
    const timer=setTimeout(()=>this.survived(id,delaySec),delaySec*1000);
    timer.unref?.();
   }
  }
  return report;
 }
 survived(id,delaySec){
  const report=this.reportFor(id);
  if(!report?.released)return;
  const at=timestamp(),seq=report.seq+1;
  const point={delaySec,...at,elapsedMs:Math.round(at.nowMs-report.released.nowMs)};
  const {app,build,sessionId,runId,kind,schemaVersion}=report;
  const marker={app,build,sessionId,runId,kind,schemaVersion,seq,...at,trigger:'survival',point};
  this.store.put({...report,...at,seq,survival:[...report.survival,point]},this.destination(report),false,marker);
 }
 flush(trigger,keepalive=false){
  if(this.finished)return;
  this.cancelDeferredFlush();
  const report={kind:'xr-crash-log',schemaVersion:2,app:this.app,build:this.build,sessionId:this.sessionId,
   runId:this.runId,seq:++this.seq,trigger,...timestamp(),context:this.context,
   memory:readMemory(),glCaps:this.glCaps,lastAllocation:this.lastAllocation,
   breadcrumbs:this.breadcrumbs,errors:this.errors,checkpoints:this.checkpoints,
   frameRing:this.frames?.pack(),
   survival:[],firstFatal:null,stopReason:null,stopIntent:null,secondary:this.secondary,
   snapshot:this.stop?.snapshot??this.snapshot(),...this.stop};
  return this.store.put(report,this.destination(report),keepalive);
 }
}
