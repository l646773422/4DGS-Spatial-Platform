import {SessionDiagnostics} from '/ar/spatial/diagnostics.js';
import {WebXRSessionHost} from '/ar/spatial/webxr-host.js';
import {XRObjectRenderer} from '/ar/xr/objects/renderer.js';
import {inspectLocalPlySequence} from '/ar/ply-sequence-source.js';

const params=new URLSearchParams(location.search);
const stage=params.get('stage')==='probe';
const mode=params.get('path')==='direct'?'direct':'float';
const status=document.querySelector('#status'),start=document.querySelector('#start');
const state=new SessionDiagnostics('stage-probe-2');
const stats={stage,mode,intervals:[],frames:[],errors:[],ready:false};
const fail=e=>{stats.errors.push(String(e.stack||e));status.textContent=stats.errors.at(-1);};
window.addEventListener('unhandledrejection',e=>fail(e.reason));
window.addEventListener('error',e=>fail(e.error||e.message));
const fixture={state:{presentation:true},display:{phase:'visible',progress:1},guides:[],hits:[],rays:[],
  motions:[],instances:[],tables:[],consoles:[],handInputs:[],playbackRate:1,environment:{id:'mr'}};
const controller=new AbortController();
let actor,content,host,previous,started,root,checks;
// All trace times are relative to this document. Keep the original 360
// intervals even on interruption. Never stitch together two visible windows.
const simulated=params.has('desktop');
const trace={version:1,warmupMs:2000,startedAt:null,rows:[],events:[],interruptions:[],longTasks:null};
const visibility=()=>simulated?document.visibilityState:state.current?.visibility;
const rounded=n=>Math.round(n*1000)/1000;
function interrupt(reason){
 if(started==null||stats.done)return;
 if(trace.interruptions.at(-1)?.reason!==reason||trace.interruptions.at(-1)?.index!==trace.rows.length)
  trace.interruptions.push({reason,index:trace.rows.length,at:performance.now()});
}
let lastVisibility;
function visibilityChanged(){
 const value=visibility();
 if(value===lastVisibility||stats.done)return;
 lastVisibility=value;
 trace.events.push({at:performance.now(),visibility:value,document:document.visibilityState});
 if(value!=='visible')interrupt('visibility');
}
if(simulated)document.addEventListener('visibilitychange',visibilityChanged);
if(globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')){
 trace.longTasks=[];
 const observer=new PerformanceObserver(list=>{
  for(const {startTime,duration} of list.getEntries()){
   if(started!=null&&startTime>=trace.startedAt&&(!trace.endedAt||startTime<trace.endedAt))
    trace.longTasks.push({at:startTime,ms:duration});
  }
 });
 observer.observe({type:'longtask'});
 controller.signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
}

function measureFrame(f){
 const at=performance.now(),wall=Date.now();
 if(started==null){
  started=f.time;
  trace.startedAt=at;
  trace.startedRaf=f.time;
 }
 if(previous){
  const dt=f.time-previous.time;
  // A page can stay visible while a sleeping device suspends rAF. The wall
  // clock check also covers platforms whose performance clock stops on sleep.
  if(dt>=1000||at-previous.at>=1000||wall-previous.wall>=1000)interrupt('gap');
  if(dt<=0||wall<previous.wall)interrupt('non-monotone');
  if(previous.time-started>=trace.warmupMs){
   previous.end=at;
   previous.wallMs=wall-previous.wall;
   delete previous.wall;
   stats.intervals.push(dt);
   stats.frames.push(previous.sourceFrame);
   trace.rows.push(previous);
   if(trace.rows.length>=360){
    trace.endedAt=at;
    trace.endedRaf=f.time;
    stats.done=true;
    return;
   }
  }
 }
 previous={time:f.time,at,wall,visibility:visibility(),mlpCount:actor.metrics.mlpExpands};
}

// Associate each interval [rAF n, rAF n+1) with the work submitted at n.
// MLP expand time is CPU submission, not a GPU timer or the last sort result.
function traceRenderer(renderer){
 const draw=renderer.render.bind(renderer);
 renderer.render=(f,scene,fb)=>{
  if(!previous||stats.done||previous.time!==f.time)return draw(f,scene,fb);
  const t=performance.now();
  const count=draw(f,scene,fb);
  previous.submitMs=rounded(performance.now()-t);
  const m=actor.metrics;
  previous.sourceFrame=m.currentFrame??m.segment;
  previous.mlp=m.mlpExpands-previous.mlpCount;
  previous.mlpSubmitMs=previous.mlp?m.mlpExpandMs:null;
  delete previous.mlpCount;
  return count;
 };
}

async function load(renderer){
  const token=await renderer.loadMotion(content,controller.signal,()=>{});
  controller.signal.throwIfAborted();
  actor=renderer.motions.get(token);
  actor.renderer.floatAccum=mode==='float';
  fixture.motions=[{token,transform:{anchor:{x:0,y:0,z:-2.4},height:1.65,yaw:.35}}];
  if(stage){
    const {install}=await import('./checks.js');
    checks=await install(renderer,fixture,controller.signal,params);
  }
  traceRenderer(renderer);
  stats.ready=true;
}

function frame(f){
  if(!stats.ready)return null;
  visibilityChanged();
  if(visibility()!=='visible'){
    return null;
  }
  if(!root||root.spaceId!==f.spaceId){
    const m=f.viewerMatrix,angle=Math.atan2(m[8],m[10]);
    const center=[m[12]-2.4*Math.sin(angle),m[13]-.82,m[14]-2.4*Math.cos(angle)];
    root={spaceId:f.spaceId,center,yaw:angle};
    const [x,y,z]=center;
    Object.assign(fixture.motions[0].transform,{anchor:{x,y,z},yaw:angle+.35});
  }
  fixture.stageRoot=root;
  if(checks&&!checks.prepare(f,stats))return fixture;
  if(actor.metrics.error)throw new Error(actor.metrics.error);
  if(actor.metrics.drawnFrames>2&&!stats.done)measureFrame(f);
  return fixture;
}

function report(detailed=true){
  const r=state.current,gl=actor?.renderer;
  const sorted=stats.intervals.slice().sort((a,b)=>a-b);
  const pct=q=>sorted.length?+sorted[Math.ceil(q*sorted.length)-1].toFixed(3):null;
  const {frames,intervals,...rest}=stats;
  const width=r?.framebuffer?.width,height=r?.framebuffer?.height;
  return {...rest,phase:host?.phase,visibility:visibility(),sessionErrors:r?.errors,sessionFrames:r?.frames,sessionAcquired:!!host?.session,sessionMode:r?.sessionMode,
    views:r?.views?.map(v=>[v.eye,v.viewport]),blend:r?.environmentBlendMode,framebuffer:r?.framebuffer,
    interruptions:trace.interruptions.length,...(detailed?{trace,intervals}:{}),
    samples:sorted.length,p50:pct(.5),p95:pct(.95),p99:pct(.99),max:pct(1),
    meanHz:sorted.length?+(1000*sorted.length/sorted.reduce((a,b)=>a+b)).toFixed(2):null,
    sourceFrames:[...new Set(frames)],drawn:gl?.drawnFrames,mlpExpands:actor?.metrics.mlpExpands,
    points:actor?.metrics.points,anchors:actor?.metrics.anchors,sortMs:actor?.metrics.sortMs,
    actualFloat:gl?.lastDrawStats.floatAccum,ledger:{...gl?.getMemoryLedger(),
      accumColorIncluded:gl?.accumW*gl?.accumH*8,accumDepthEstimate:gl?.depthStorageBytes??0,accumDepthIncluded:true,
      singleLayerEstimate:width*height*8},diagnostics:checks?.report()};
}
window.probe={stats,report,load,frame,fixture,state,stop:()=>host?.stop(),get actor(){return actor;},get host(){return host;}};
async function init(){
  const response=await fetch('/actor.gsseq');
  if(!response.ok)throw Error('Missing v3 fixture');
  const file=new File([await response.blob()],'actor.gsseq');
  const localSequence=await inspectLocalPlySequence([file],{fps:25});
  if(localSequence.version!==3||localSequence.codec!=='i3dv-anchor')throw Error('Expected Anchor v3');
  content={id:'probe-v3',name:file.name,localSequence};
  if(params.has('desktop')){
    const {desktop}=await import('./checks.js');
    await desktop(window.probe,params);
    return;
  }
  host=new WebXRSessionHost(document.querySelector('#xr'),state,{
    ready:()=>load(host.renderer).catch(fail),frame,hidden:()=>interrupt('tracking-or-visibility'),
    reset(){root=null;interrupt('space-reset');},end(){controller.abort();},
    change(){visibilityChanged();status.textContent=JSON.stringify(report(false),null,2);}
  },{rendererFactory:gl=>new XRObjectRenderer(gl,'high'),antialias:false,
    stencil:params.get('stencil')==='1',renderScale:Number(params.get('scale')||1)});
  start.onclick=()=>host.start(params.has('basic')?'basic':'hands',params.has('vr')?'immersive-vr':'immersive-ar');
  status.textContent='Anchor v3 · '+mode+(stage?' · 双目灰盒':' · 无舞台');
  start.disabled=false;
}
init().catch(fail);
