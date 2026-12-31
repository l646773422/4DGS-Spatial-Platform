import {stageDetail} from './detail.js';

// Policy lives on StageDirector, which is owned by XRObjectScene. The renderer
// owns only the delayed GL timer. Neither clock time nor actor precision changes.
const WARMUP=2200,WINDOW=1200,HOLD=6000,RECOVERY=12000;
const quantile=(sorted,p)=>sorted[Math.ceil(sorted.length*p)-1]??null;
const cap=n=>Number.isInteger(n)?Math.min(4,Math.max(0,n)):4;

export class AdaptiveQuality{
 constructor(search=globalThis.location?.search??''){
  const params=new URLSearchParams(search);
  this.opticalOptions={};
  this.autoMirror=params.get('reflection')==='auto';
  for(const k of ['reflection','coreDepth','detailPbr','sunShadow','actorFusion']){
   if(params.has(k))this.opticalOptions[k]=['1','on'].includes(params.get(k));
  }
  this.opticsV2=Object.freeze({reflection:false,coreDepth:false,detailPbr:0,normalMaps:false,sunShadow:false,actorFusion:true});
  const mode=params.get('adaptive');
  this.override=mode==='on'?true:mode==='off'?false:null;
  this.maxLevel=cap(Number(params.get('adaptiveMax')||4));
  this.allowTimer=params.get('gpuTimer')!=='off';
  this.thermalSource='none';
  this.level=this.changes=this.holdMs=this.epoch=0;
  this.pressureMs=0;
  this.reason='initial';
  this.desktop=false;
  this.intervals=[];this.gpu=[];this.sorts=[];
  this.pause('loading');
 }

 updateOptics({desktop=this.desktop,accumulation='direct',enabled=false,gpuMs=0,actorPoints=0}={}){
  const level=this.level,pressure=Math.max(gpuMs,this.window?.gpuP95Ms??0)>10.5;
  const allow=enabled&&!this.thermalLock;
  const wants=k=>this.opticalOptions[k]??desktop;
  const coreDepth=allow&&wants('coreDepth')&&level<2&&!pressure&&(desktop||accumulation!=='direct');
  const spare=this.autoMirror&&!desktop&&this.window?.gpuSamples>=3&&this.window.gpuP95Ms<10.5&&
   this.window.meanHz>=70&&this.window.p95Ms<=13.89&&this.window.callbackHz<80;
  const reflection=allow&&level<2&&(spare||wants('reflection'))&&(desktop||!pressure);
  const detailPbr=allow&&this.opticalOptions.detailPbr!==false?stageDetail(level):0;
  // Procedural detail is full at L0. Porcelain normal maps remain opt-in on headsets.
  const normalMaps=detailPbr===1&&wants('detailPbr')&&(desktop||!pressure);
  const sunShadow=false;
  const actorFusion=this.opticalOptions.actorFusion!==undefined
   ?!!this.opticalOptions.actorFusion
   :(allow&&level<4);
  const old=this.opticsV2;
  if(old.coreDepth!==coreDepth||old.reflection!==reflection||old.detailPbr!==detailPbr||
     old.normalMaps!==normalMaps||old.sunShadow!==sunShadow||old.actorFusion!==actorFusion)
   this.opticsV2=Object.freeze({reflection,coreDepth,detailPbr,normalMaps,sunShadow,actorFusion});
  return this.opticsV2;
 }

 get enabled(){return this.override??!this.desktop;}
 get targetHz(){return this.desktop?60:72;}
 get thermalLock(){return this.thermalSource!=='none';}

 configure({enabled=this.enabled,maxLevel=this.maxLevel}={}){
  this.override=!!enabled;this.maxLevel=cap(maxLevel);
  this.level=this.enabled?Math.min(this.level,this.maxLevel):0;
  this.reason=this.enabled?'configured':'manual';
  this.holdMs=0;
  this.pause('configured');
 }

 lockThermal(source='host'){
  if(this.thermalSource!=='host')this.thermalSource=source;
  this.healthyMs=0;
 }

 changeActor(){
  if(this.thermalSource==='pressure')this.thermalSource='none';
  this.pause('actor');
 }

 pause(status='paused'){
  if(this.lastTime!=null||this.status!==status)this.epoch++;
  this.lastTime=null;
  this.status=status;
  this.elapsed=this.warmup=this.healthyMs=this.badWindows=this.pressureMs=0;
  this.intervals.length=this.gpu.length=this.sorts.length=0;this.sortP95Ms=null;
  this.window=null;
 }

 next(level,step){
  const tiers=[0];
  if(this.bloom||!this.desktop&&!this.lite)tiers.push(1);
  if(!this.lite)tiers.push(2,3);
  tiers.push(4);
  if(step>0)return tiers.find(n=>n>level&&n<=this.maxLevel)??level;
  return tiers.reverse().find(n=>n<level)??0;
 }

 adjust(level,why){
  if(level===this.level)return;
  this.level=level;
  this.reason=why;
  this.changes++;this.epoch++;
  this.badWindows=this.healthyMs=0;
  this.holdMs=HOLD;
  this.status='settling';
 }

 evaluate(hz){
  const intervals=this.intervals.sort((a,b)=>a-b),gpu=this.gpu.sort((a,b)=>a-b);
  const budget=1000/this.targetHz;
  const callbackHz=hz>0?hz:1000/quantile(intervals,.5);
  const meanHz=1000*intervals.length/this.elapsed;
  const p95Ms=quantile(intervals,.95),p99Ms=quantile(intervals,.99);
  const gpuP95Ms=quantile(gpu,.95),gpuMs=quantile(gpu,.5);
  this.window=Object.freeze({callbackHz,meanHz,p95Ms,p99Ms,gpuMs,gpuP95Ms,
   frames:intervals.length,gpuSamples:gpu.length,windowMs:this.elapsed});
  const slow=callbackHz<this.targetHz*.93&&meanHz<this.targetHz*.95;
  const tails=p95Ms>budget*1.26||(p99Ms>budget*1.85&&meanHz<this.targetHz*.94);
  const busy=gpu.length>=3&&gpuP95Ms>budget*.96&&gpuMs>budget*.8;
  const healthy=callbackHz>=this.targetHz*.98&&meanHz>this.targetHz*.973&&
   p95Ms<budget*1.1&&p99Ms<budget*1.25&&(!gpu.length||gpuP95Ms<budget*.74);
  this.sortP95Ms=quantile(this.sorts.sort((a,b)=>a-b),.95);
  this.sorts.length=0;
  const pressure=this.objectSplats>60000||this.overlayDrawCalls>2||this.sortP95Ms>1.5;
  const sustained=slow||tails||busy;
  const over=sustained||pressure;
  if(this.enabled){
   this.pressureMs=sustained?this.pressureMs+this.elapsed:0;
   if(this.pressureMs>=18000)this.lockThermal('pressure');
   if(!this.holdMs){
    this.badWindows=over?this.badWindows+1:0;
    this.healthyMs=healthy&&!over&&!this.thermalLock?this.healthyMs+this.elapsed:0;
    if(this.badWindows>=2)this.adjust(this.next(this.level,1),pressure?'objects':busy?'gpu':slow?'callback':'tail');
    else if(this.level&&this.healthyMs>=RECOVERY)this.adjust(this.next(this.level,-1),'recovered');
   }
  }
  intervals.length=gpu.length=0;this.elapsed=0;
 }

 tick({time,desktop=false,tier='high',bloom=desktop,excluded=null,hz=null,gpu=null,thermal=false,
  objectSplats=0,overlayDrawCalls=0,objectSortMs=0}){
  this.objectSplats=objectSplats;this.overlayDrawCalls=overlayDrawCalls;
  if(thermal)this.lockThermal();
  const lite=tier==='lite';
  bloom=!!bloom&&!lite;
  if(desktop!==this.desktop||lite!==this.lite||bloom!==this.bloom){
   this.desktop=desktop;this.lite=lite;this.bloom=bloom&&!lite;
   if(!this.enabled)this.level=0;
   this.pause('profile');
  }
  const dt=this.lastTime==null?0:time-this.lastTime;
  if(excluded||!Number.isFinite(time)||dt<0||dt>500){
   this.pause(excluded||'interrupted');
  }else{
   this.lastTime=time;
   if(this.warmup<WARMUP){
    this.status='warmup';this.warmup+=dt;
   }else if(dt>0){
    this.holdMs=Math.max(0,this.holdMs-dt);
    this.status=!this.enabled?'manual':this.holdMs?'settling':this.thermalLock?'locked':'monitoring';
    this.sorts.push(objectSortMs);
    this.intervals.push(dt);this.elapsed+=dt;
    if(gpu?.epoch===this.epoch&&Number.isFinite(gpu.ms)&&gpu.ms>0)this.gpu.push(gpu.ms);
    if(this.elapsed>=WINDOW)this.evaluate(hz);
   }
  }
  const {level}=this;
  if(!this.effects||this.effectsLevel!==level||this.effectsLite!==lite||this.effectsBloom!==this.bloom){
   this.effectsLevel=level;this.effectsLite=lite;this.effectsBloom=this.bloom;
   this.effects=Object.freeze({bloom:this.bloom&&level<1,beams:!lite&&level<2,
    particles:!lite&&level<3,pool:level<4});
  }
  const sampleEpoch=this.allowTimer&&this.override!==false&&this.lastTime!=null&&this.warmup>=WARMUP?this.epoch:0;
  return Object.freeze({objectSplats,overlayDrawCalls,objectSortP95Ms:this.sortP95Ms,enabled:this.enabled,targetHz:this.targetHz,level,maxLevel:this.maxLevel,
   status:this.status,reason:this.reason,thermalLock:this.thermalLock,thermalSource:this.thermalSource,holdMs:this.holdMs,
   changes:this.changes,healthyMs:this.healthyMs,effects:this.effects,sampleEpoch,
   callbackHz:null,p95Ms:null,p99Ms:null,gpuMs:null,gpuP95Ms:null,...this.window});
 }
}

// One timer for the entire renderer (all views, native and Three draws).
// Sample every eighth frame, poll at most one prior result on a later sample.
// No waits, no reads of unavailable results, no references to the XR layer.
export class FrameGpuMeter{
 constructor(gl){
  this.gl=gl;
  this.ext=gl.getExtension('EXT_disjoint_timer_query_webgl2');
  this.supported=!!this.ext;
  this.pending=[];this.free=[];this.recentMs=[];this.lastMs=null;
  this.frame=this.completed=this.disjoint=this.dropped=0;
 }

 begin(epoch,segment){
  const {gl,ext}=this;
  if(!this.supported||!epoch||++this.frame%4!==0)return false;
  if(gl.getParameter(ext.GPU_DISJOINT_EXT)){
   this.disjoint++;
   this.clear();
   return false;
  }
  const old=this.pending[0];
  if(old&&gl.getQueryParameter(old.query,gl.QUERY_RESULT_AVAILABLE)){
   this.pending.shift();
   const ms=gl.getQueryParameter(old.query,gl.QUERY_RESULT)/1e6;
   this.free.push(old.query);
   if(Number.isFinite(ms)&&ms>0){
    this.lastMs=ms;
    this.recentMs.push(ms);
    if(this.recentMs.length>24)this.recentMs.shift();
   }
   if(old.epoch===epoch&&Number.isFinite(ms)&&ms>0){
    this.sample=old.segment===undefined?{epoch,ms}:{epoch,ms,segment:old.segment};this.completed++;
   }else this.dropped++;
  }
  if(this.pending.length>=4){this.dropped++;return false;}
  const query=this.free.pop()??gl.createQuery();
  if(!query){this.dropped++;return false;}
  this.active={epoch,query,segment};
  gl.beginQuery(ext.TIME_ELAPSED_EXT,query);
  return true;
 }

 end(){
  if(!this.active)return;
  this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
  this.pending.push(this.active);this.active=null;
 }

 take(){const sample=this.sample;this.sample=null;return sample;}

 clear(){
  this.end();this.sample=null;
  this.dropped+=this.pending.length;
  for(const entry of this.pending)this.gl.deleteQuery(entry.query);
  this.pending.length=0;
 }
 resetSamples(){this.recentMs.length=0;this.lastMs=null;}
 medianMs(){
  if(!this.recentMs.length)return this.lastMs;
  const sorted=[...this.recentMs].sort((a,b)=>a-b);
  return sorted[Math.floor(sorted.length/2)];
 }

 dispose(){
  this.clear();
  for(const query of this.free)this.gl.deleteQuery(query);
  this.free.length=0;
  this.supported=false;
 }

 snapshot(){
  return {supported:this.supported,pending:this.pending.length,disjoint:this.disjoint,
   completed:this.completed,dropped:this.dropped};
 }
}

