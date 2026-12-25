import R from '../../vendor/objects/rapier.js';
import {loadCatalog,loadObject} from '../../objects/assets.js';
import {loadDisplayTable,TABLE_ENTRY} from '../objects/table.js';
import {loadContentCatalog} from '../../content.js';
import {AssetSource} from '../../asset-source.js';
import {beginImmersiveTasks} from '../../task-scheduler.js';
import {releaseAll} from '../../spatial/error-detail.js';
import {XRObjectRenderer} from '../objects/renderer.js';
import {PremiereScene} from './scene.js';
import {PremiereTarget} from './target.js';
import {fitDesktopSize} from '../objects/stage/desktop-target.js';
import * as optics from '../objects/stage/optics-v2.js';
import {pointerRelic} from './relic-pointer.js';
import {TheatreCamera} from './camera.js';
import {paintArrival} from './arrival.js';
export {PremiereFocus} from './arrival.js';

let ready,cast,objects;
export async function prepare(){
 return ready??=Promise.all([loadContentCatalog(),loadCatalog(),R.init()]).then(([catalog,props])=>{
  objects=props;
  cast=catalog.items.filter(a=>a.type==='4dgs').map(a=>({...a,kind:'motion'}));
 }).catch(error=>{ready=null;throw error;});
}
export function renderer(gl,target,picoExact=false){
 const r=new XRObjectRenderer(gl,target&&!picoExact?'high':'medium');
 r.picoPreview=picoExact;
 if(target){r.desktopTarget=target;r.desktopOptions={bloom:true};}
 else r.paintHud=paintArrival;
 r.enablePremiere(optics);
 return r;
}

export function mount(options){
 const {media,exit,audio,preview=false,virtual=false,spaceId,stage,reduced,error,notify}=options;
 let actor=options.checkedActor??cast.find(a=>a.id===(options.content||'id01'))??cast[0];
 const scene=new PremiereScene(R,cast,{media,exit,audio,preview,virtual,preferred:actor.id,intro:{reducedMotion:reduced},
  load:loadObject,loadTableAsset:loadDisplayTable,tableEntry:TABLE_ENTRY,objects,reduced,
  library:options.library,editor:!!options.editor,checkNextShow:options.checkNextShow,onShowChange:options.onShowChange,
  cinemaMode:!!options.cinemaMode,cinemaCatalog:options.cinemaCatalog,onCinemaLobby:options.onCinemaLobby,
  graphics:options.graphics,getGraphicsStatus:options.getGraphicsStatus,onGraphicsChange:options.onGraphicsChange});
 scene.picoPreview=preview&&!!options.picoExact;
 scene.blackStandby=!!options.blackStandby;
 scene.waitForCue=!!options.waitForCue;
 scene.autoStartOnce=!!options.autoStartOnce;
 scene.kioskLock=!!options.kioskLock;
 scene.reset(spaceId);
 scene.presentation=true;scene.onError=error;
 scene.onPlaybackAction=options.onPlaybackAction;
 if(!preview)scene.releaseTasks=beginImmersiveTasks();
 scene.boot=(async()=>{
  const controller=scene.castRequest=new AbortController();
  if(options.cinemaMode){
   options.trace?.step('select-stage');
   await scene.selectStage('cinema-lobby');
   if(scene.disposed)return;
   options.trace?.step('stage-ready');
   notify('');
   return;
  }
  if(!options.castId&&(options.blueprint||options.showId)){
   const show=options.blueprint??(await options.library.get(options.showId)).show;
   controller.signal.throwIfAborted();
   await scene.installBlueprint(show,controller.signal);
   if(!options.checkedActor&&!options.content&&!options.localActor)actor=await scene.actorFor(show,controller.signal);
  }
  if(options.checkedActor){
   scene.symphony=actor.symphony;
  }else if(options.localActor){
   if(options.localActor.localSequence){
    const {localSequence}=options.localActor;
    actor=(localSequence.codec==='sog-quantized'||localSequence.codec==='chunk-4dv')?
     {...options.localActor,localSequence:{...localSequence,fitSogFloor:true}}:options.localActor;
   }else if(options.localActor.kind==='local-media'){
    const {localEntry}=await import('./remote-sequence.js');
    actor=await localEntry(options.localActor.mediaId,controller.signal);
    if(actor.localSequence?.codec==='sog-quantized')actor.localSequence.filterIsolated=true;
   }else if(options.localActor.kind==='catalog'){
    actor=cast.find(a=>a.id===options.localActor.assetId)??actor;
   }
  }else if(options.castId){
   const {castEntry}=await import('./remote-sequence.js');
   if(scene.disposed)return;
   actor=await castEntry(options.castId,controller.signal);
   if(scene.disposed)return;
   scene.symphony=actor.symphony;
  }
  if(!preview&&actor.configUrl){
   // Overlap the network/cache read only. The stage and dancer still upload
   // into the shared context in order, with one owner for cancellation.
   media.prefetchMotion?.(actor,new AssetSource(actor));
  }
  options.trace?.step('select-stage');
  await scene.selectStage(scene.blueprint?.stage.id??stage);
  if(scene.disposed)return;
  options.trace?.step('stage-ready');
  if(scene.blueprint)await scene.stageProps.install(scene.blueprint,controller.signal);
  controller.signal.throwIfAborted();
  notify('舞者就位中…');
  await scene.previewPerformer(actor,progress=>{
   if(options.trace&&scene.loadProgress?.stage!==progress.stage)
    options.trace.step('performer',{task:progress.stage});
   scene.loadProgress=progress;
  });
  if(!scene.disposed&&options.editor){
   scene.director.playing=false;
   scene.director.seek(options.startAt??scene.director.clock.line.petalAtSec+1);
  }
  if(!scene.disposed)options.trace?.step('performer-ready');
  if(!scene.disposed)notify('');
 })().catch(e=>{if(!scene.disposed&&e.name!=='AbortError')error(e);});
 return scene;
}

export async function desktop(canvas,options){
 await prepare();
 const gl=canvas.getContext('webgl2',{alpha:true,antialias:false,depth:true,preserveDrawingBuffer:true,powerPreference:'high-performance'});
 if(!gl||gl.isContextLost())throw Error('请启用浏览器硬件加速和 WebGL 2');
 const picoExact=!!options.picoExact;
 const target=new PremiereTarget(gl),r=renderer(gl,target,picoExact);
 const rig=new TheatreCamera(canvas,()=>{},!!options.editor,picoExact);
 const scene=mount({...options,preview:true,media:r.api,spaceId:'desktop'});
 scene.realityConsole?.attach(canvas,rig);
 const removePointer=pointerRelic(canvas,rig,scene);
 const session={renderer:r,scene,target,rig,gl,frameId:0,intervals:[],dispose};
 let raf,previous;
 const evidence=options.evidence;
 const lost=e=>{
  e.preventDefault();
  const error=Error('图形上下文丢失，请重新进入剧场');
  error.context={statusMessage:e.statusMessage||'',phase:'desktop',lastCompletedStep:evidence?.lastCompletedStep,
   lastAllocation:globalThis.__xrRecorder?.lastAllocation};
  options.error(error,'contextlost');
 };
 function dispose(secondary){
  if(session.done)return;
  session.done=true;
  releaseAll([
   ['desktop-rAF',()=>cancelAnimationFrame(raf)],
   ['desktop-context',()=>canvas.removeEventListener('webglcontextlost',lost)],
   ['desktop-pointer',removePointer],
   ['desktop-camera',()=>rig.dispose()],
   ['desktop-scene',()=>scene.dispose()],
   ['desktop-renderer',()=>r.dispose()],
   ['desktop-target',()=>target.dispose()]
  ],secondary);
 }
 canvas.addEventListener('webglcontextlost',lost);
 function draw(time){
  if(session.done)return;
  if(scene.stageStatus==='ready'&&!document.hidden){
   const lite=!!scene.picoPreview;
   // The editor also previews the 0.85 XR layer scale. Premiere inspects native pixels.
   const scale=options.editor&&lite?.85:1;
   const {width,height}=fitDesktopSize(canvas.clientWidth,canvas.clientHeight,devicePixelRatio*scale);
   if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
   const post=scene.blueprint?.atmosphere.desktopOnly;
   r.desktopOptions.bloom=!lite&&(post?.bloom??true);
   r.desktopOptions.exposure=lite?1:2**(post?.exposureBias??0);
   target.resize(width,height,{hdr:!lite,samples:lite?4:0});
   const d=scene.director;
   rig.reduced=scene.intro.reducedMotion;
   const apron=scene.relic||scene.sandbox?1:0;
   rig.apron+=(apron-rig.apron)*(rig.reduced||!previous?1:1-Math.exp((previous-time)/140));
   if(rig.stage!==scene.stageConfig.id)rig.setStage(scene.stageConfig.id);
   const view=options.spectatorView?.(rig,scene,width,height,time)??
    rig.view(width,height,d.clock.previewSeekTime??d.clock.time,d.clock.line);
   const frame={time,evidence,spaceId:'desktop',frameId:++session.frameId,displayTimeSeconds:time/1000,
    environmentBlendMode:'alpha-blend',framebufferWidth:width,framebufferHeight:height,
    viewerMatrix:view.matrix,views:[view],inputs:[],planes:[]};
   evidence?.begin(frame.frameId,time,'visible');
   evidence?.pose(true);evidence?.step('input');
   const state=scene.frame(frame);
   if(session.done||scene.disposed||!state)return;
   evidence?.scene(state);
   r.render(frame,state,target.framebuffer);
   if(session.done||scene.disposed)return;
   const room=(state.stageState.house??state.stageState.reveal)<1||state.lens?
    {matrix:view.matrix,inverseProjection:rig.camera.projectionMatrixInverse.elements}:null;
   target.resolve({fxaa:!lite,room});
   if(previous&&time>previous){
    session.intervals.push(time-previous);
    if(session.intervals.length>720)session.intervals.shift();
   }
   previous=time;
   options.update(state);
   evidence?.step('measure');
  }else previous=null;
  if(session.done)return;
  raf=requestAnimationFrame(t=>{try{draw(t);}catch(e){evidence?.failure(1);options.error(e,'frame-errors');}});
  evidence?.step('rAF');evidence?.end();
 }
 draw(performance.now());
 return session;
}
