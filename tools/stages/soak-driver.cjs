'use strict';

// Installed only in the disposable, locally launched desktop and mock sessions.
// Never retain a GL object or confuse a JS wrapper awaiting GC with a live leak.
function monitorGL(){
 const states=new WeakMap(),proto=WebGL2RenderingContext.prototype;
 for(const kind of ['Texture','Buffer','VertexArray','Framebuffer','Renderbuffer','Program','Shader','Sampler','TransformFeedback','Query']){
  const create=proto['create'+kind],release=proto['delete'+kind];
  proto['create'+kind]=function(...args){
   const o=create.apply(this,args);
   if(o){
    if(!states.has(this))states.set(this,{});
    const s=states.get(this)[kind]??={created:0,deleted:0,ids:new WeakMap(),refs:new Set()};
    const ref=new WeakRef(o);
    if(kind==='Texture')ref.site=new Error().stack.split('\n').slice(2,5).join(' ');
    ++s.created;s.ids.set(o,ref);s.refs.add(ref);
   }
   return o;
  };
  proto['delete'+kind]=function(o){
   const result=release.call(this,o),s=states.get(this)?.[kind];
   if(s&&s.refs.delete(s.ids.get(o)))++s.deleted;
   return result;
  };
 }
 window.__captureContext=gl=>{
  window.__released=()=>{
   const result=window.__handles(gl);
   const bindings=['TEXTURE_BINDING_2D','TEXTURE_BINDING_CUBE_MAP','TEXTURE_BINDING_2D_ARRAY','TEXTURE_BINDING_3D'];
   const textures=[...states.get(gl).Texture.refs].map(ref=>({site:ref.site,
    unit0:bindings.find(name=>gl.getParameter(gl[name])===ref.deref())??null}));
   return {gl:result,glError:gl.getError(),textures};
  };
 };
 window.__handles=gl=>{
  const snapshot={};
  for(const [kind,s] of Object.entries(states.get(gl)??{})){
   for(const ref of s.refs)if(!ref.deref())s.refs.delete(ref);
   snapshot[kind]={created:s.created,deleted:s.deleted,reachable:s.refs.size};
  }
  return snapshot;
 };
}

// This function is serialized by Playwright, so it must be self-contained.
async function install({mode,rounds,duration,stages,fixtureBytes}){
 const desktop=mode==='desktop',live=mode==='pico';
 const check=(ok,msg)=>{if(!ok)throw Error(msg);};
 check(!window.__stageSoak,'An existing soak is still attached');
 const host=desktop?window.studio.session:window.xrObjects.host;
 const scene=desktop?host.scene:window.xrObjects.scene;
 const r=host.renderer,gl=r.gl,d=scene.director,original=r.render;
 const xr=desktop?null:host.session;
 check(scene.preview===desktop&&gl instanceof WebGL2RenderingContext,'Unexpected application or renderer');
 if(!desktop){
  const stats=host.state.current;
  check(stats.sessionMode==='immersive-ar'&&stats.lastRenderedViews===2&&
   xr.environmentBlendMode==='alpha-blend'&&host.phase==='running','Start the immersive-ar stereo showcase first');
  check(typeof scene.changeVenue==='function'&&scene.showcaseEntry,'XR showcase venue switching not available');
  if(live)check(!window.fakeXR&&typeof XRSession!=='undefined'&&xr instanceof XRSession&&
   xr.renderState.baseLayer instanceof XRWebGLLayer&&/PICO/i.test(navigator.userAgent),'Native PICO WebXR session required');
  else check(window.fakeXR?.session===xr,'Mock mode requires mockXR');
 }
 check(scene.stageConfig.id===stages[0]&&!d.opening.active&&!d.viewerLens&&d.target===1&&
  scene.intro.preset==='wormhole-full'&&scene.intro.mode==='auto'&&!scene.intro.reducedMotion,'Start the indicated VR preview unmodified');
 const {inspectLocalPlySequence}=await import('/ar/ply-sequence-source.js');
 const response=await fetch('/actor.gsseq');
 check(response.ok,'Missing dist/I3DV_Anchor_690_v3.gsseq. Start tools/stages/serve-probe.py');
 const file=new File([await response.blob()],'actor.gsseq');
 check(file.size===fixtureBytes,'Fixture byte size mismatch');
 const localSequence=await inspectLocalPlySequence([file],{fps:25});
 check(localSequence.version===3&&localSequence.codec==='i3dv-anchor','Expected v3 Anchor');
 const entry={kind:'motion',type:'4dgs',id:'anchor-v3',name:'Anchor v3',localSequence};
 if(desktop)await studio.cast(entry);
 else await scene.previewPerformer(entry);
 const actor=r.motions.get(scene.motions[0].token),m=actor.metrics;
 check(m.ready&&m.frameCount===10&&r.motions.size===1&&scene.motions[0].entry===entry,'v3 10-frame fixture failed to load');
 const now=()=>performance.now(),pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const debug=gl.getExtension('WEBGL_debug_renderer_info');
 const info={
  mode,userAgent:navigator.userAgent,renderer:debug?gl.getParameter(debug.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER),
  version:gl.getParameter(gl.VERSION),context:gl.getContextAttributes(),hdr:host.target?.hdr??false,
  requestedQuality:d.quality,requestedPath:d.accumulation,sessionMode:host.state?.current?.sessionMode,
  blend:xr?.environmentBlendMode??r.blendMode,xrFrameRate:xr?.frameRate??null,
  fixture:{codec:localSequence.codec,version:localSequence.version,bytes:file.size,frames:m.frameCount,fps:25},
  rounds,duration,stages,preset:scene.intro.preset,modeOfIntro:scene.intro.mode
 };
 let start=null,batch=[],events=[],samples=[],lastFrame=now(),lastTime=null,seq=0,round=0,phase='setup',id=stages[0];
 let end=null,endedAt=null,failure=null,cancelled=false,lost=false,hidden=false,stereoError=false,retainedFB=false;
 let contact=now(),state=null,chapters=0,eyeSizes=null,prevFrame,initialSpace,missed=0;
 const onLoss=()=>{lost=true;};
 const onHide=()=>{if(document.hidden||xr&&xr.visibilityState!=='visible')hidden=true;};
 gl.canvas.addEventListener('webglcontextlost',onLoss);
 (xr||document).addEventListener('visibilitychange',onHide);
 const healthy=()=>{
  check(!cancelled,'Recording cancelled');
  check(now()-contact<35000,'Watchdog lost contact with test runner');
  check(!lost&&!gl.isContextLost(),'WebGL context lost');
  check(!hidden&&!document.hidden&&(!xr||xr.visibilityState==='visible'),'Session hidden or tracking interrupted');
  check(!r.disposed&&!scene.disposed&&r===host.renderer&&d===scene.director,'Renderer or scene changed');
  check(!stereoError,'Wrong eye count');
  check(!missed,'XR tracking lost or missed frame callback');
  check(!retainedFB,'Three.js retained the external framebuffer');
  check(!scene.stageError&&!r.stage?.error,scene.stageError||r.stage?.error);
  check(m.ready&&!m.error&&!m.recoveries&&!actor.disposed&&r.motions.size===1,m.error||'Actor interruption');
  if(xr)check(host.phase==='running'&&!host.state.current.errors.length,'XR session interrupted '+JSON.stringify(host.state.current.errors));
 };
 const wait=async(fn,timeout=15000)=>{
  const from=now();
  while(!fn()){
   healthy();
   check(now()-from<timeout,'Timeout at '+round+' '+phase+' '+id);
   await pause(45);
  }
  healthy();
 };
 const mark=(next,detail={})=>{
  phase=next;
  events.push({at:now()-start,frame:seq,round,id,phase,...detail});
 };
 const sample=reason=>{
  healthy();
  check(gl.getError()===gl.NO_ERROR,'WebGL error at '+phase);
  const {ledger,stage,motions,adaptive}=r.diagnosticsSnapshot();
  const {frameCount,points,anchors,drawnFrames,frame,float,accumAllocations}=motions[0];
  samples.push({at:now()-start,frameNumber:seq,reason,round,id,phase,ledger,stage,adaptive,
   actor:{frameCount,points,anchors,drawnFrames,frame,float,accumAllocations,mlpExpands:m.mlpExpands},
   detail:reason==='steady'?motions[0].ledger:undefined,quality:d.quality,
   heap:performance.memory?.usedJSHeapSize,gl:window.__handles?.(gl)});
 };
 const draw=function(frame,s,fb){
  const t=now();
  const result=original.call(this,frame,s,fb);
  if(start!==null){
   const cpu=now()-t;
   if(frame.views.length!==(desktop?1:2)||result!==frame.views.length||
     xr&&!(frame.views.some(v=>v.eye==='left')&&frame.views.some(v=>v.eye==='right')))stereoError=true;
   if(prevFrame!=null&&prevFrame+1!==frame.frameId)missed++;
   prevFrame=frame.frameId;
   initialSpace??=frame.spaceId;
   if(initialSpace!==frame.spaceId)hidden=true;
   if(r.stage?.renderer.getRenderTarget()!=null)retainedFB=true;
   if(!eyeSizes)eyeSizes=frame.views.map(v=>[v.viewport.width,v.viewport.height]);
   if(s.opening){
    const o=s.opening;
    chapters|=(o.tunnelAlpha>.5?1:0)|(o.bookAlpha>.5?2:0)|(o.card>.5?4:0)|(o.titleAlpha>.5?8:0)|(o.burst>.2?16:0);
   }
   // Include the gap across async loads, even when no rendering was submitted.
   const stamp=frame.time;
   if(lastTime!==null)batch.push([++seq,round,phase,+(stamp-lastTime).toFixed(4),+(t-lastFrame).toFixed(4),
    +cpu.toFixed(4),m.currentFrame,m.drawnFrames,m.mlpExpands,s.clock?.source??null,
    s.stageState?.adaptive?.level??null,r.qualityTimer?.sample?.ms??null]);
   lastFrame=t;lastTime=stamp;state=s;
  }
  return result;
 };
 const hold=async(ms,ready=()=>true)=>{
  const t=now(),n=seq;
  await wait(()=>now()-t>=ms&&seq>=n+3&&ready(),ms+15000);
 };
 const disposeCheck=old=>({id:old.id,disposed:old.disposed,warmups:old.warmups.size,
  geometries:old.renderer.info.memory.geometries,textures:old.renderer.info.memory.textures,
  target:!!old.renderer.getRenderTarget()});
 const run=async()=>{
  await wait(()=>m.drawnFrames>=10&&r.stage?.warmed&&m.mlpExpands>0,60000);
  start=now();info.startedAt=new Date().toISOString();
  for(round=1;round<=rounds;round++){
   id=stages[(round-1)%stages.length];
   if(round>1){
    mark('switch');
    const old=r.stage;
    if(desktop)await studio.select(id);
    else await scene.changeVenue(id);
    const released=disposeCheck(old);
    mark('warmup',{released});
    check(released.disposed&&!released.warmups&&!released.target&&r.stage!==old,'Old renderer still in use');
   }else mark('warmup');
   await hold(300,()=>r.stage?.id===id&&r.stage.warmed&&state?.stageState?.reveal===1);
   sample('mounted');
   mark('intro');
   chapters=0;
   const t=now();
   check(scene.startOpening(),'Intro failed to start');
   await wait(()=>!d.opening.active,55000);
   const elapsed=now()-t,completion=d.opening.events.at(-1);
   check(completion?.kind==='complete'&&d.opening.events.length===1&&chapters===31&&
    completion.time>=d.opening.line.duration&&elapsed>=1000*d.opening.line.duration-150,
    'Incomplete intro '+JSON.stringify({chapters,elapsed,completion}));
   mark('show',{elapsed,completion,chapters});
   await hold(700,()=>state?.clock?.timeScale===1);
   sample('revealed');
   mark('light');
   d.light=.65;
   await hold(540,()=>state.stageState?.light===.65);
   d.light=1.3;
   await hold(540,()=>state.stageState?.light===1.3);
   d.light=1;
   mark('lens');
   d.toggleLens(.04,-.09);
   await hold(950,()=>state.lens?.opacity===1&&!!r.stage.lens);
   d.toggleLens();
   await hold(240,()=>!state.lens&&!r.stage.lens);
   mark('slow');
   scene.setPerformance('slow');
   await hold(650,()=>state.clock?.timeScale===.35);
   mark('freeze');
   scene.setPerformance('freeze');
   await hold(220,()=>state.clock?.timeScale===0);
   const frozen=[state.clock.time,state.actorTime,actor.playbackPosition];
   await hold(680);
   check(frozen.every((v,i)=>Number.isFinite(v)&&v===[state.clock.time,state.actorTime,actor.playbackPosition][i]),'Bullet time drift');
   mark('resume',{frozen});
   scene.setPerformance('normal');
   await hold(480,()=>state.clock?.time>frozen[0]&&actor.playbackPosition>frozen[2]);
   mark('toMR');
   scene.toggleReality();
   await wait(()=>state.stageState?.reveal===0&&d.target===0);
   mark('MR');
   await hold(800);
   sample('mr');
   mark('toVR');
   scene.toggleReality();
   await wait(()=>state.stageState?.reveal===1&&d.target===1);
   const camera=desktop?Math.floor((round-1)/stages.length)%5:null;
   if(desktop)studio.rig.cut(camera);
   mark('steady',{camera});
   const steady=now(),drawn=m.drawnFrames,expanded=m.mlpExpands;
   const cutoff=Math.max(steady+1800,start+duration*round/rounds+(round===rounds?400:0));
   while(now()<cutoff){
    await hold(Math.min(5000,cutoff-now()));
    if(now()<cutoff)sample('periodic');
   }
   check(m.drawnFrames>drawn&&m.mlpExpands>expanded,'Actor stalled');
   if(desktop){studio.rig.cut(0);await hold(450);}
   sample('steady');
   mark('completed',{drawn:m.drawnFrames-drawn,expanded:m.mlpExpands-expanded});
  }
  end=now();
 };
 r.render=draw;
 const done=run().catch(e=>{failure=String(e.stack||e);end=now();}).finally(()=>{
  endedAt=new Date().toISOString();
  if(r.render===draw)delete r.render;
  gl.canvas.removeEventListener('webglcontextlost',onLoss);
  (xr||document).removeEventListener('visibilitychange',onHide);
 });
 window.__stageSoak={
  poll(){
   contact=now();
   const result={round:Math.min(rounds,round),phase,id,frames:seq,at:start===null?0:(end??now())-start,lastFrameAge:now()-lastFrame,
    failure,finished:end!==null,eyeSizes,batch,events,samples,startedAt:info.startedAt,endedAt};
   batch=[];events=[];samples=[];
   return result;
  },
  async detach(){
   cancelled=true;
   await done;
   const old=r.stage;
   if(desktop)studio.dispose();
   else if(!r.disposed&&!scene.disposed){
    if(d.viewerLens)d.toggleLens();
    scene.setPerformance('normal');d.light=1;
    if(d.target===0)scene.toggleReality();
   }
   delete window.__stageSoak;
   if(desktop)window.__captureContext(gl);
   return {stage:old&&disposeCheck(old),actorDisposed:actor.disposed,rendererDisposed:r.disposed,
    remainingActors:r.motions.size,glError:gl.getError()};
  }
 };
 return info;
}

module.exports={install,monitorGL};
