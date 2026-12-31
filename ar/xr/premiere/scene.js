import {loadArtwork,releaseArtwork} from './artwork.js';
import {entranceConfig,sampleEntrance,entryLighting,arrivalOpacity} from './entrance.js';
import {PLAQUE_LOCAL} from '../objects/stage/intro-plaque.js';
import {mainTrack,usesTransition} from '../show-timing.js';
import {isOriginalShow} from '../show-library.js';
import {ritualStage} from '../objects/stage/opening-rituals.js';
import {LotusRelic} from './relic.js';
import {StageProps} from './props.js';
import {RealityConsole} from './reality-console.js';
import {STAGES,stageCover,validateShowBlueprint,compileCueSheet,evaluateBlueprintAtTime,classifyChange,changedTiers} from '../show-blueprint.js';
import {XRObjectScene} from '../objects/scene.js';
import {actorWorldTransform,localToWorld} from '../objects/stage/stage-root.js';
import {StageDirector} from '../objects/stage/director.js';
import {gust} from '../objects/stage/wind-field.js';
import {norm,sub,add,scale,unit} from '../../objects/hand-space.js';
import {updateTelekinesis,wrapAngle} from '../objects/telekinesis-gesture.js';
import {performanceTransform} from '../objects/performance.js';
import {lighting,scoreFor,directStage} from './score.js';
import {ShowTransport} from './transport.js';
import {StagePillV2,standbyControls} from './dock.js';
import {InputOwnershipStack} from './input.js';
import {GRAPHICS_DEFAULTS,GRAPHICS_PRESETS,normalizeGraphics} from './xr-graphics.js';
import {createSnapImpact,snapImpactState} from '../objects/snap-impact-effect.js';
import {viewingZone} from './viewing-zone.js';
import {arrivalPanel,standbyPanel} from './arrival.js';
import {premiereAccumulation} from './render-options.js';

const profile='premiere-v2';
const SWAP_HOLD_OUT_MS=280,SWAP_SCAN_OUT_MS=550,SWAP_SCAN_IN_MS=650,SWAP_HOLD_IN_MS=340;
const requested=new URLSearchParams(globalThis.location?.search);
const atView=(m,x,y,z)=>[0,1,2].map(i=>m[i+12]+m[i]*x+m[i+4]*y-m[i+8]*z);
const venues=Object.keys(STAGES);

class PremiereDirector extends StageDirector{
 constructor(audio,desktop){
  super(audio);
  this.audio=audio;
  this.clock.dispose();
  this.opening.clock=this.clock=new ShowTransport(audio);
  this.pill=new StagePillV2(()=>this.scene.standby||this.scene.showPerformanceDock);
  this.accumulation=premiereAccumulation(requested,desktop);
  this.desktop=desktop;
 }
 async mount(id,signal){
  signal.throwIfAborted();
  this.audio.releaseVenue();
  if(id==='cinema-lobby'){
   this.show=null;
   this.playing=false;
   this.reveal=this.target=1;
   this.scene.standby=false;
   const rows=this.scene.cinemaCatalog??this.scene.library?.items??[];
   const defId=this.scene.library?.defaultShowId;
   const cinemaShows=rows.map(row=>({
    id:row.id,
    title:row.title,
    subtitle:row.subtitle||STAGES[row.stageId]?.subtitle||'LUMINA',
    stageId:row.stageId,
    stageName:STAGES[row.stageId]?.name||row.stageId,
    cover:stageCover(row.stageId),
    isDefault:row.id===defId
   }));
   this.config={profile,id:'cinema-lobby',cinemaShows};
   return this.config;
  }
  globalThis.premiere?.trace?.step('score-load');
  this.show=await scoreFor(id,signal,this.audio,this.symphony,this.scene.blueprint,this.scene.compiled);
  signal.throwIfAborted();
  globalThis.premiere?.trace?.step('score-ready');
  this.clock.select(this.show.line,this.length??10);
  if(this.scene.wantsStandby()){
   this.scene.standby=true;this.scene.standbyClock=0;this.scene.plaqueIgnitedAt=null;
   this.playing=false;
  }else{
   this.scene.standby=false;
   this.playing=true;
  }
  const opening=await entranceConfig(this.scene.blueprint,this.show.line,signal,this.scene.artwork);
  signal.throwIfAborted();
  this.config={profile,id,programme:this.show.programme,opening};
  return this.config;
 }
 replay(){
  this.epoch=0;this.lastSnap=this.snapAt=-Infinity;
  this.playing=true;this.clock.replay();this.adaptive.pause('replay');
 }
 updateRoot(frame,scene){
  const id=scene.stageConfig.id;
  if(id==='cinema-lobby'){
   return this.root.update(frame,{layoutId:'cinema-lobby',
    stageCenter:scene.preview?[0,0,0]:undefined,floorY:0});
  }
  return this.root.update(frame,{layoutId:(scene.blueprint?.id??id)+':'+id,
   stageCenter:scene.preview?[0,0,0]:undefined,floorY:0});
 }
 tick(frame,scene){
  const playing=this.playing;
  if(scene.venueChange||scene.standby)this.playing=false;
  const state=super.tick(frame,scene);
  this.playing=playing;
  const {clock}=state;
  if(!this.show||!this.show.programme)return {...state,actorTime:clock.actorClipTime};
  const base=state.stageState;
  const opening=sampleEntrance(this.config?.opening,scene,clock,base.desktop?base.quality:'lite');
  const light=entryLighting(lighting(clock,this.show,scene),this.show.line,clock,opening,this.show.programme);
  const reveal=base.reveal*light.built;
  this.audio.setSpace(reveal,!!scene.palmAnchor,scene.intro.reducedMotion);
  if(this.config?.id==='steppe-horizon'){
   const track=scene.blueprint?.audio;
   const source=track&&mainTrack(track);
   const native=!track||source.kind==='stage'&&source.stageId===this.config.id;
   const level=native&&clock.playing&&clock.time>=this.show.line.introDuration?
    (.061+.337*gust(clock.scoreTimeMain-.23))*reveal*(track?.volume??1):0;
   this.audio.updateEnvironmentAmbience?.('mountain',level);
  }
  const stageState=Object.freeze({...base,...light,reveal,house:base.reveal,
   light:base.light*light.light,pulse:base.pulse});
  return {...state,stageState,opening,entryOpacity:arrivalOpacity(this.show.line,clock.time,opening),actorTime:clock.actorClipTime};
 }
 dispose(){super.dispose();this.audio.releaseVenue();}
}

export class PremiereScene extends XRObjectScene{
 constructor(R,items,options){
  super(R,items,{...options,handSkin:options.handSkin??requested.get('handSkin')??'ghost',environment:{id:'mr'},stageLight:true});
  this.profile=profile;
  if(!options.editor)this.realityConsole=new RealityConsole(this);
  this.input=new InputOwnershipStack(this.realityConsole);
  this.venues=venues;
  this.resources=options;
  this.library=options.library;
  this.artwork=new Map();
  this.editor=options.editor;
  this.editorPicking=!!this.editor;
  this.presentation=true;
  this.standby=false;
  this.standbyClock=0;
  this.plaqueIgnitedAt=null;
  this.nextSnapAt=-Infinity;
  this.lastFrameTime=0;
  this.cinemaMode=!!options.cinemaMode;
  this.inCinemaLobby=!!options.cinemaMode;
  this.cinemaCatalog=options.cinemaCatalog??null;
  this.cinemaFocus=null;
  this.cinemaHoverId=null;
  this.cinemaLoadingId=null;
  this.cinemaLoadingTitle='';
  this.cinemaSettingsOpen=false;
  this.cinemaGraphics=normalizeGraphics(options.graphics,GRAPHICS_DEFAULTS);
  this.cinemaGraphicsDeferred=false;
  if(this.director?.adaptive){
   const opt=this.director.adaptive.opticalOptions;
   if(opt.actorFusion===undefined)opt.actorFusion=!!this.cinemaGraphics.actorFusion;
   if(opt.reflection===undefined&&(!this.preview||this.cinemaGraphics.waterReflection)){
    opt.reflection=!!this.cinemaGraphics.waterReflection;
   }
  }
  this.cinemaState=null;
  this.snapSeq=0;
  this.lastSnapEvent=null;
  this.spectatorHands=null;
  this.spectatorRays=null;
  this.spectatorSnapFeedback=null;
  this.spectatorSnapImpact=null;
  this.spectatorTelekinesis=null;
  this.spectatorActorOffset=null;
  this.spectatorLens=null;
  this.spectatorCinema=null;
  this.swapCast=[];
  this.swapCastIndex=0;
  this.actorSwap=null;
  this.actorSwapScan=1;
  this.actorClipOffset=0;
  this.pendingClipAnchor=null;
 }
 get wantsVirtualHands(){
  if(this.preview&&this.spectatorHands?.length)return true;
  if(this.inCinemaLobby&&!this.preview)return true;
  return super.wantsVirtualHands;
 }
 recordSnapEvent(kind,origin){
  const root=this.snapshot?.stageRoot;
  const target=root?localToWorld(root,[0,.9,0]):[0,.9,0];
  const at=origin??(root?localToWorld(root,PLAQUE_LOCAL):[0,1.46,1.78]);
  this.lastSnapEvent={seq:++this.snapSeq,kind,origin:[...at],target:[...target],floorY:root?.center?.[1]??0,at:this.lastFrameTime};
 }
 triggerSpectatorSnapImpact(ev){
  if(!ev)return;
  this.spectatorSnapImpact=createSnapImpact({
   origin:ev.origin,target:ev.target,floorY:ev.floorY??0,kind:ev.kind==='exit'?'exit':'summon',
   time:this.lastFrameTime||performance.now()
  });
 }
 get canPerform(){
  if(this.inCinemaLobby||this.actorSwap)return this.stageStatus==='ready';
  return super.canPerform;
 }
 get revealable(){
  if(this.actorSwap)return true;
  return super.revealable;
 }
 activateCinemaItem(id,input=null){
  if(!this.inCinemaLobby||this.disposed||this.cinemaLoadingId)return false;
  if(id==='gfx:backdrop')return false;
  if(input)this.audio.pulse(input,.22,21);
  if(id==='mute'){
   this.audio.muted=!this.audio.muted;
   if(!this.audio.muted)this.audio.unlock();
   return true;
  }
  if(id==='graphics'){
   this.cinemaSettingsOpen=!this.cinemaSettingsOpen;
   return true;
  }
  if(id==='gfx:close'){
   this.cinemaSettingsOpen=false;
   return true;
  }
  if(typeof id==='string'&&id.startsWith('gfx:')){
   let patch=null;
   if(id.startsWith('gfx:preset:')){
    const preset=GRAPHICS_PRESETS.find(p=>p.id===id.slice(11));
    if(preset)patch={...preset.values};
   }else if(id.startsWith('gfx:renderScale:')){
    patch={renderScale:Number(id.slice(16))};
   }else if(id.startsWith('gfx:fixedFoveation:')){
    patch={fixedFoveation:Number(id.slice(19))};
   }else if(id.startsWith('gfx:splatCutoff:')){
    patch={splatCutoff:Number(id.slice(16))/255};
   }else if(id.startsWith('gfx:msaa:')){
    patch={msaa:id.slice(9)==='1'};
   }else if(id==='gfx:toggle:waterReflection'){
    patch={waterReflection:!this.cinemaGraphics.waterReflection};
   }else if(id==='gfx:toggle:actorFusion'){
    patch={actorFusion:!this.cinemaGraphics.actorFusion};
   }
   if(!patch)return false;
   const next=normalizeGraphics({...this.cinemaGraphics,...patch},this.cinemaGraphics);
   this.cinemaGraphics=next;
   if(this.director?.adaptive){
    this.director.adaptive.opticalOptions.reflection=!!next.waterReflection;
    this.director.adaptive.opticalOptions.actorFusion=!!next.actorFusion;
   }
   const res=this.resources.onGraphicsChange?.(next);
   if(res&&typeof res==='object')this.cinemaGraphicsDeferred=!!res.deferred;
   return true;
  }
  if(id==='comfort'){
   this.intro.reducedMotion=!this.intro.reducedMotion;
   return true;
  }
  if(id==='exit'){
   this.exit();
   return true;
  }
  if(typeof id==='string'&&id.startsWith('show:')){
   this.cinemaSettingsOpen=false;
   const showId=id.slice(5);
   this.audio.unlock?.();
   this.selectCinemaShow(showId,{autoStart:false}).catch(e=>{
    if(e?.name!=='AbortError')this.onError?.(e);
   });
   return true;
  }
  return false;
 }
 async enterCinemaLobby(){
  if(this.switching||this.applying||this.disposed)return false;
  this.switching=true;
  try{
   this.cancelActorSwap();
   this.performerLoad?.abort();this.performerLoad=null;
   this.editRequest?.abort();this.editRequest=null;
   this.dropHeld();this.input.reset();this.closeSandbox();this.resetPlacement();
   this.clearMotions();
   this.stageProps?.dispose();this.stageProps=null;
   this.audio.releaseVenue();
   this.blueprint=null;this.compiled=null;this.ritualStage=null;
   this.standby=false;this.waitForCue=false;this.blackStandby=false;this.autoStartOnce=false;
   this.inCinemaLobby=true;
   this.cinemaSettingsOpen=false;
   this.cinemaFocus=null;this.cinemaHoverId=null;
   this.cinemaLoadingId=null;this.cinemaLoadingTitle='';
   this.loadProgress=null;
   this.onPlaybackAction?.('cinema-lobby',0);
   await this.selectStage('cinema-lobby');
   if(!this.disposed)this.resources.onCinemaLobby?.();
   return !this.disposed;
  }finally{this.switching=false;}
 }
 async selectCinemaShow(showId,{autoStart=false}={}){
  if(this.switching||this.applying||this.disposed)return false;
  const rows=this.cinemaCatalog??this.library?.items??[];
  const row=rows.find(item=>item.id===showId);
  if(!row)return false;
  this.switching=true;
  this.cinemaLoadingId=row.id;
  this.cinemaLoadingTitle=row.title;
  this.loadProgress=null;
  const signal=this.castRequest?.signal??AbortSignal.timeout(60000);
  try{
   let next=null;
   if(this.resources.checkNextShow){
    next=await this.resources.checkNextShow(row,signal);
    if(!next||this.disposed)return false;
   }else{
    const {show}=await this.library.get(row.id);
    if(this.disposed)return false;
    const actor=await this.actorFor(show,signal);
    if(this.disposed)return false;
    next={blueprint:show,actor,showId:row.id,stageId:show.stage.id};
   }
   this.waitForCue=!autoStart;
   this.autoStartOnce=!!autoStart;
   this.blackStandby=false;
   this.inCinemaLobby=false;
   this.cinemaFocus=null;this.cinemaHoverId=null;
   await this.installBlueprint(next.blueprint,signal);
   signal.throwIfAborted();
   this.dropHeld();this.input.reset();this.closeSandbox();this.resetPlacement();
   await this.selectStage(next.blueprint.stage.id);
   signal.throwIfAborted();
   await this.stageProps.install(next.blueprint,signal);
   signal.throwIfAborted();
   await this.previewPerformer(next.actor,progress=>{this.loadProgress=progress;});
   signal.throwIfAborted();
   this.resources.onShowChange?.(next);
   if(autoStart)this.startFromPlaque();
   return !this.disposed;
  }catch(error){
   if(!this.disposed&&error?.name!=='AbortError'){
    // Stay in the cinema lobby if loading failed before stage handoff
    if(this.stageConfig.id==='cinema-lobby')this.inCinemaLobby=true;
    throw error;
   }
   return false;
  }finally{
   this.cinemaLoadingId=null;
   this.cinemaLoadingTitle='';
   this.switching=false;
  }
 }
 wantsStandby(show=this.blueprint){
  if(this.autoStartOnce)return false;
  if(this.blackStandby||this.waitForCue)return true;
  return !this.editor&&requested.get('autoplay')!=='1'&&show?.opening?.startMode==='interactive';
 }
 startFromPlaque(position){
  if(!this.standby)return false;
  this.blackStandby=false;
  this.waitForCue=false;
  this.autoStartOnce=false;
  this.onPlaybackAction?.('plaque-ignite',this.director?.clock.time);
  this.standby=false;
  this.plaqueIgnitedAt=this.lastFrameTime;
  this.nextSnapAt=this.lastFrameTime+1200;
  this.audio.unlock?.();
  const root=this.snapshot?.stageRoot;
  const at=position??(root?localToWorld(root,PLAQUE_LOCAL):[0,1.46,1.78]);
  this.audio.stinger(6,at,.28);
  this.recordSnapEvent('summon',at);
  if(this.director){this.director.playing=true;}
  return true;
 }
 returnToOpening(position){
  if(this.standby||!this.wantsStandby())return;
  const age=this.snapshot?.stageState?.solarAge;
  const root=this.snapshot?.stageRoot;
  const at=position??(root?localToWorld(root,PLAQUE_LOCAL):[0,1.46,1.78]);
  this.replay();
  if(age!=null&&!this.intro.reducedMotion)this.returnAge=Math.min(4,age);
  this.nextSnapAt=this.lastFrameTime+800;
  this.audio.stinger(1,root?.center??[0,1,0],.18);
  this.recordSnapEvent('exit',at);
 }
 reset(spaceId){
  this.stageProps?.dispose();this.stageProps=null;
  super.reset(spaceId);
  this.practice=[];
  this.resetPlacement();
 }
 async installBlueprint(show,signal){
  const previous=this.artwork;
  const next=await loadArtwork(show,previous,signal);
  try{
   signal.throwIfAborted();
   this.setBlueprint(show);
  }catch(error){
   releaseArtwork(next,previous);
   throw error;
  }
  if(next!==previous){
   this.artwork=next;
   if(this.director?.config?.opening)this.director.config.opening.artwork=next;
   releaseArtwork(previous,next);
  }
 }
 setBlueprint(show){
  const {errors,budget}=validateShowBlueprint(show,{objects:this.resources.objects});
  if(errors.length)throw Error(errors[0].pointer+' '+errors[0].message);
  if(!this.preview&&(budget.propSplats>60000||budget.maxSinglePropSplats>20000))
   throw Error('道具超过 PICO 预算，请在编排台中精简');
  this.compiled=compileCueSheet(show);
  this.blueprint=show;
  this.cancelActorSwap();
  const rawSwap=Array.isArray(show?.cast?.[0]?.['x-swap-cast'])?show.cast[0]['x-swap-cast']:[];
  const validSwap=rawSwap.filter(s=>s&&(s.kind==='local-media'&&s.mediaId||s.kind==='catalog'&&s.assetId));
  this.swapCast=validSwap.length>1?validSwap:[];
  const primarySrc=show?.cast?.[0]?.source;
  const matchIdx=this.swapCast.findIndex(s=>s.kind===primarySrc?.kind&&
   (s.kind==='local-media'?s.mediaId===primarySrc.mediaId:s.assetId===primarySrc.assetId));
  this.swapCastIndex=matchIdx>=0?matchIdx:0;
  this.actorClipOffset=0;
  this.pendingClipAnchor=null;
  this.ritualStage=!this.editor&&isOriginalShow(this.library,show)?ritualStage(show,this.compiled.line):null;
  this.stageConfig.transition=this.editor?'instant':show.stage.transition;
  this.intro.reducedMotion=show.stage.reducedMotion||!!this.resources.reduced;
  if(!this.compiled.interactions.allowPalmMode)this.palmMode=false;
  if(this.director&&!this.compiled.interactions.allowXrayLens)this.director.viewerLens=false;
  this.stageProps??=new StageProps(this.physics,this.audio,this.media,this.resources);
 }
 async resolveActorSource(source,signal,castSlot=null){
  if(source.kind==='local-media'){
   const {localEntry}=await import('./remote-sequence.js');
   const entry=await localEntry(source.mediaId,signal);
   if(entry.localSequence?.codec==='sog-quantized'&&castSlot?.['x-filter-isolated-splats']===true)
    entry.localSequence.filterIsolated=true;
   return entry;
  }
  const item=this.items.find(a=>a.id===source.assetId);
  if(!item)throw Error('没有找到主演员 '+source.assetId);
  return item;
 }
 async actorFor(show,signal){
  return this.resolveActorSource(show.cast[0].source,signal,show.cast[0]);
 }
 cancelActorSwap(){
  if(this.actorSwap){
   this.actorSwap.controller.abort();
   this.actorSwap=null;
  }
  this.actorSwapScan=1;
 }
 get canSwapActor(){
  return this.swapCast.length>1&&!this.inCinemaLobby&&!this.standby&&!this.switching&&!this.applying&&!this.venueChange;
 }
 get swapCastName(){
  const cur=this.swapCast[this.swapCastIndex];
  const id=cur?.mediaId??cur?.assetId??'';
  if(id.includes('blue'))return '蓝衣';
  if(id.includes('gold'))return '金衣';
  return id;
 }
 triggerActorSwap(position){
  if(!this.canSwapActor||this.actorSwap||!this.motions.length)return false;
  const nextIndex=(this.swapCastIndex+1)%this.swapCast.length;
  const nextSource=this.swapCast[nextIndex];
  const controller=new AbortController();
  const frozenTime=this.snapshot?.actorTime??this.director?.clock.actorClipTime??0;
  const swap={phase:'hold-out',timer:0,progress:1,frozenTime,frozenInTime:0,nextIndex,nextSource,loading:false,controller,
   entryPromise:this.resolveActorSource(nextSource,controller.signal,this.blueprint?.cast?.[0])};
  // Prevent unhandled rejection if aborted before commitActorSwap awaits entryPromise.
  swap.entryPromise.catch(()=>{});
  this.actorSwap=swap;
  this.actorSwapScan=1;
  const at=position??this.snapshot?.stageRoot?.center??[0,1,0];
  this.audio.stinger(4,at,.32);
  this.onPlaybackAction?.('swap-actor',this.director?.clock.time);
  return true;
 }
 async commitActorSwap(swap){
  const {signal}=swap.controller;
  try{
   const entry=await swap.entryPromise;
   if(signal.aborted||this.disposed||this.actorSwap!==swap)return;
   const prevTransform=this.motions[0]?.transform??null;
   this.performerLoad?.abort();
   this.performerLoad=swap.controller;
   this.clearMotions();
   const token=await this.media.loadMotion(entry,signal);
   if(signal.aborted||this.disposed||this.actorSwap!==swap){
    this.media.releaseMotion(token);
    return;
   }
   const center=this.preview?[0,0,0]:this.director?.root.pose?.center??[0,0,-4.2];
   const transform=prevTransform??{anchor:{x:center[0],y:center[1],z:center[2]},
    height:entry.defaultHeight??1.6,yaw:this.preview?0:this.director?.root.pose?.yaw??0};
   this.motions=[{kind:'motion',entry,id:++this.motionSerial,token,onFloor:true,transform}];
   this.display={phase:'visible',progress:1,transition:null};
   const newLen=this.media.readMotion(token)?.duration||this.director?.length||10;
   if(this.director){
    this.director.length=newLen;
   }
   swap.frozenInTime=0;
   this.swapCastIndex=swap.nextIndex;
   swap.phase='in';
   swap.progress=0;
   this.actorSwapScan=0;
   this.audio.stinger(6,this.snapshot?.stageRoot?.center??[0,1,0],.26);
  }catch(error){
   if(signal.aborted||error?.name==='AbortError'||this.disposed)return;
   if(this.actorSwap===swap){
    this.actorSwap=null;
    this.actorSwapScan=1;
   }
   this.onError?.(error,'actor-swap');
  }
 }
 updateActorSwap(elapsed){
  const swap=this.actorSwap;
  if(!swap){this.actorSwapScan=1;return;}
  if(swap.phase==='hold-out'){
   swap.timer+=elapsed;
   this.actorSwapScan=1;
   if(swap.timer>=SWAP_HOLD_OUT_MS){
    swap.phase='out';
    swap.progress=1;
   }
  }else if(swap.phase==='out'){
   swap.progress=Math.max(0,swap.progress-elapsed/SWAP_SCAN_OUT_MS);
   this.actorSwapScan=swap.progress;
   if(swap.progress===0&&!swap.loading){
    swap.loading=true;
    swap.phase='loading';
    this.commitActorSwap(swap);
   }
  }else if(swap.phase==='loading'){
   this.actorSwapScan=0;
  }else if(swap.phase==='in'){
   swap.progress=Math.min(1,swap.progress+elapsed/SWAP_SCAN_IN_MS);
   this.actorSwapScan=swap.progress;
   if(swap.progress>=1){
    swap.phase='hold-in';
    swap.timer=0;
    this.actorSwapScan=1;
   }
  }else if(swap.phase==='hold-in'){
   swap.timer+=elapsed;
   this.actorSwapScan=1;
   if(swap.timer>=SWAP_HOLD_IN_MS){
    this.pendingClipAnchor=swap.frozenInTime;
    this.actorSwap=null;
    this.actorSwapScan=1;
   }
  }
 }
 applyBlueprint(show,{restart=false,reloadActor=false,actor}={}){
  this.queued={show,restart,actor,reloadActor:reloadActor||!!this.queued?.reloadActor};
  if(!this.applying){
   const flush=async()=>{
    while(this.queued&&!this.disposed){
     const change=this.queued;this.queued=null;
     await this.applyChange(change);
    }
   };
   this.applying=flush().finally(()=>{this.applying=null;});
  }
  return this.applying;
 }
 async applyChange({show,restart,reloadActor,actor}){
  const prev=this.blueprint;
  const tier=classifyChange(prev,show),tiers=changedTiers(prev,show);
  if(reloadActor)tiers.add('actor');
  const d=this.director,clock=d.clock;
  const playing=d.playing,time=clock.time,preview=clock.previewSeekTime;
  const job=this.editRequest=new AbortController();
  const signal=job.signal;
  await this.installBlueprint(show,signal);
  signal.throwIfAborted();
  this.lastChange=tier;
  if(restart||tiers.has('props')||tier==='stage'){
   this.dropHeld();this.input.reset();this.closeSandbox();this.palmAnchor=null;
  }
  if(tier==='stage'){
   this.resetPlacement();
   await this.changeVenue(show.stage.id,{force:true});
   signal.throwIfAborted();
  }else{
   if(JSON.stringify(show.timeline)!==JSON.stringify(prev.timeline)||
      JSON.stringify(show.effects)!==JSON.stringify(prev.effects)){
    clock.retime(this.compiled.line);
    d.show.line=this.compiled.line;
   }
   const composed=usesTransition(this.compiled.line,show.audio);
   const remix=composed&&['duration','bpm','awakenAtSec'].some(k=>show.timeline[k]!==prev.timeline[k]);
   if(tiers.has('audio')||remix){
    await this.audio.loadMain(mainTrack(show.audio),signal,undefined,show.audio,this.compiled.line);
    signal.throwIfAborted();
   }
   if(tiers.has('audio')||remix||JSON.stringify(prev.audio)!==JSON.stringify(show.audio)||
      prev.timeline.duration!==show.timeline.duration||prev.timeline.bpm!==show.timeline.bpm)
    this.audio.setMix(show.audio,this.compiled.line);
  }
  if(tiers.has('props'))await this.stageProps.install(show,signal);
  signal.throwIfAborted();
  if(tiers.has('actor')){
   const entry=actor??await this.actorFor(show,signal);
   signal.throwIfAborted();
   await this.previewPerformer(entry);
   signal.throwIfAborted();
  }
  if(restart)this.replay();
  else if(tier==='stage'||tiers.has('actor')){
   clock.seek(time);
   if(preview!==null)clock.preview(preview);
   d.playing=playing;
  }
 }
 nextShow(){
  const rows=this.library.items;
  return this.changeShow(rows[(rows.findIndex(row=>row.id===this.blueprint.id)+1)%rows.length].id);
 }
 async changeShow(id,{restart=true}={}){
  if(this.switching||this.applying)return false;
  this.switching=true;
  try{
   const row=this.library.items.find(row=>row.id===id);
   if(!row)return false;
   if(this.resources.checkNextShow){
    const next=await this.resources.checkNextShow(row,this.castRequest.signal);
    if(!next||this.disposed)return;
    const old=this.motions[0]?.entry;
    const reloadActor=old?.id!==next.actor.id||old?.sha256!==next.actor.sha256||next.source==='file';
    await this.applyBlueprint(next.blueprint,{restart,reloadActor,actor:next.actor});
    if(!this.disposed)this.resources.onShowChange(next);
    return !this.disposed;
   }
   const {show}=await this.library.get(row.id);
   if(!this.disposed)await this.applyBlueprint(show,{restart});
   return !this.disposed;
  }finally{this.switching=false;}
 }
 get grabTargets(){
  if(this.compiled?.interactions.allowPropGrab===false)return [];
  const props=this.stageProps?.targets??[];
  return this.relic?.position?[...props,{id:'@relic',position:this.relic.position,radius:.11}]:props;
 }
 dropHeld(){
  this.heldBody?.command({action:'drop'});this.heldBody=null;
  if(this.input)this.input.held=this.input.heldProp=null;
 }
 createDirector(){
  const d=new PremiereDirector(this.audio,this.preview&&!this.picoPreview);
  d.symphony=this.symphony;d.scene=this;
  return d;
 }
 async previewPerformer(entry,progress){
  await super.previewPerformer(entry,progress);
  if(this.disposed||this.motions[0]?.entry!==entry)return;
  const d=this.director;
  const alreadyIgnited=!this.standby&&this.plaqueIgnitedAt!=null;
  const resumeAt=alreadyIgnited?d.clock.time:0;
  d.length=this.media.readMotion(this.motions[0].token)?.duration||10;
  d.clock.select(d.clock.line,d.length);
  if(alreadyIgnited){
   d.clock.seek(resumeAt);
   d.playing=true;
  }else this.replay();
 }
 suspend(){
  super.suspend();this.input?.reset();this.palmAnchor=this.placementGesture=null;
  this.palmScan=1;
  // When a system overlay owns the display the director is not ticked.
  // Stop reporting the last active frame as continuing playback.
  if(this.snapshot?.clock?.playing)
   this.snapshot={...this.snapshot,clock:{...this.snapshot.clock,playing:false},playbackRate:0};
  this.dropHeld();
 }
 turnCard(){
  const {clock}=this.director;
  if(!this.snapshot?.opening?.canTurn||clock.previewSeekTime!=null||this.turnAt===clock.time)return false;
  this.turnAt=this.director.clock.time;
  this.audio.stinger(1,this.snapshot.stageRoot?.center,.35);
  return true;
 }
 closeSandbox(){
  if(this.heldBody===this.relic)this.dropHeld();
  this.relic?.dispose();this.relic=null;this.sandbox=false;
 }
 dispose(){
  if(this.disposed)return;
  this.cancelActorSwap();
  this.realityConsole?.dispose();
  this.releaseTasks?.();
  this.castRequest?.abort();this.editRequest?.abort();this.dropHeld();
  this.closeSandbox();this.stageProps?.dispose();super.dispose();
  releaseArtwork(this.artwork);this.artwork.clear();
 }
 get hasPlacement(){
  const p=this.actorPlacementOffset;
  return !!(p.dx||p.dz||p.dyaw);
 }
 resetPlacement(){
  this.actorPlacementOffset={dx:0,dz:0,dyaw:0};
  this.placementGesture=this.palmAnchor=null;
  this.placementTarget={id:'performer'};
  this.palmMode=this.showPerformanceDock=false;
  this.palmScan=1;
 }
 updatePalmAnchor(target,elapsed){
  // Hide the source completely before changing scale or moving its feet.
  if(!!target!==!!this.palmAnchor){
   this.palmScan=Math.max(0,this.palmScan-elapsed/420);
   if(!this.palmScan)this.palmAnchor=target;
  }else{
   this.palmScan=Math.min(1,this.palmScan+elapsed/580);
   if(target)this.palmAnchor=add(this.palmAnchor,scale(sub(target,this.palmAnchor),1-Math.exp(-elapsed/45)));
  }
 }
 placeActor(state,actor,frame,elapsed,grant){
  const world=actorWorldTransform(state.stageRoot,this.blueprint?.cast[0],actor.entry);
  const {dx,dz,dyaw}=this.actorPlacementOffset,{x,y,z}=world.anchor;
  // Keep a stable target for lock and release. Never mutate the authored
  // motion, its floor surface, or the shared root used by the scenery.
  const target=this.placementTarget;
  target.transform={...world,anchor:{x:x+dx,y,z:z+dz},yaw:world.yaw+dyaw};
  state.telekinesis=null;
  if(grant&&!this.heldBody&&!state.lens?.mode&&!this.palmAnchor&&this.palmScan===1){
   const step=updateTelekinesis(this.placementGesture,{...grant,viewerMatrix:frame.viewerMatrix,
    motions:[target],stageBounds:{center:state.stageRoot.center,radius:3.8},time:frame.time,elapsed});
   this.placementGesture=step.state;
   if(step.locked){
    const {anchor,yaw}=target.transform;
    this.actorPlacementOffset={dx:anchor.x-x,dz:anchor.z-z,dyaw:wrapAngle(yaw-world.yaw)};
   }
   state.telekinesis=step.ui;
  }else this.placementGesture=null;
  return {...actor.transform,...target.transform};
 }
 replay(){
  this.cancelActorSwap();
  this.actorClipOffset=0;
  this.pendingClipAnchor=null;
  this.resetPlacement();
  this.onPlaybackAction?.('replay',this.director.clock.time);
  this.returnAge=null;
  this.ignitedAt=this.lastCue=this.cueAnchor=this.scrubbing=null;
  this.lastSnapTime=this.nextSnapAt=-Infinity;
  this.turnAt=-Infinity;this.cardHeld=false;
  this.plaqueIgnitedAt=null;
  this.dropHeld();this.stageProps?.replay();
  this.relic?.reset();
  this.director.replay();
  if(this.wantsStandby()){
   this.standby=true;
   this.standbyClock=0;
   this.director.playing=false;
   this.audio.pool?.cancel();
   this.input.reset();this.closeSandbox();
   this.palmMode=this.director.viewerLens=false;
   this.palmAnchor=this.core=null;
   this.director.pill.reset();
  }else{
   this.standby=false;
   if(this.autoStartOnce){
    this.autoStartOnce=false;
    this.plaqueIgnitedAt=this.lastFrameTime||performance.now();
   }
  }
 }
 async switchStage(id){
  if(!venues.includes(id)||this.disposed)return;
  this.cancelActorSwap();
  const d=this.director;
  if(d){d.playing=false;d.clock.suspend();}
  this.input.reset();this.resetPlacement();this.closeSandbox();
  this.ignitedAt=this.lastCue=this.cueAnchor=null;
  await this.changeVenue(id);
  if(!this.disposed&&this.director)this.replay();
 }
 command({action,input,position,...data}){
  if((this.kioskLock||this.blackStandby&&this.standby)&&data.source!=='director')return;
  if(action==='exit'){
   if(this.cinemaMode&&!this.inCinemaLobby&&!this.preview&&data.source!=='director'){
    this.enterCinemaLobby().catch(e=>{if(e?.name!=='AbortError')this.onError?.(e);});
    return;
   }
   this.exit();return;
  }
  const d=this.director;
  if(this.disposed||!d||this.venueChange)return;
  if(this.inCinemaLobby){
   if(action==='mute'||action==='comfort'||action==='graphics')this.activateCinemaItem(action,input);
   return;
  }
  const clock=d.clock;
  const flags=this.compiled?.interactions;
  const rule={ignite:'allowIgnite',wave:'allowWaveRipple',palm:'allowPalmMode',
   lens:'allowXrayLens',grab:'allowPropGrab'}[action];
  // Interaction flags govern the guest recognizers. Staff can still fire cues.
  if(flags?.[rule]===false&&data.source!=='director')return;
  if((action==='snap'||action==='charge')&&this.wantsStandby()){
   if(this.lastFrameTime<this.nextSnapAt)return;
   if(this.standby)this.startFromPlaque(position);
   else this.returnToOpening(position);
   return;
  }
  if(this.standby&&data.source!=='director'&&!standbyControls.has(action)&&!(this.preview&&['play','replay'].includes(action)))return;
  if(action==='play'){
   if(this.standby){this.startFromPlaque(position);return;}
   if(clock.ended)this.replay();
   else{
    d.playing=!d.playing;
    if(!d.playing)clock.suspend();else clock.resume();
    this.onPlaybackAction?.(d.playing?'resume':'pause',clock.time);
   }
  }else if(action==='skip'&&clock.time<clock.line.introDuration){
   this.onPlaybackAction?.('skip-intro',clock.time);
   this.standby=this.waitForCue=false;this.plaqueIgnitedAt=null;d.playing=true;
   d.seek(clock.line.awakenAtSec);
  }else if(action==='replay')this.replay();
  else if(action==='recenter')this.resetPlacement();
  else if(action==='reality'){
   const {source='pill',origin}=data;
   this.toggleReality({source,origin});
   if(source==='console')this.audio.playConsolePress?.(origin,this.isInVr);
  }else if(action==='more')d.pill.expanded=!d.pill.expanded;
  else if(action==='comfort')this.intro.reducedMotion=!this.intro.reducedMotion;
  else if(action==='mute'){
   this.audio.muted=!this.audio.muted;
   if(!this.audio.muted)this.audio.unlock();
  }else if(action==='palm')this.palmMode=!this.palmMode;
  else if(action==='swap-actor')this.triggerActorSwap(position);
  else if(action==='lens')d.toggleLens();
  else if(action==='sandbox'){
   if(this.sandbox)this.closeSandbox();else this.sandbox=true;
  }
  else if(action==='venue'){
   if(this.cinemaMode&&!this.inCinemaLobby){
    this.enterCinemaLobby().catch(e=>{if(e?.name!=='AbortError')this.onError?.(e);});
    return;
   }
   this.onPlaybackAction?.('venue',clock.time);
   if(this.library&&this.blueprint){
    this.nextShow().catch(e=>{if(e.name!=='AbortError')this.onError?.(e);});
    return;
   }
   const id=this.venues[(this.venues.indexOf(this.stageConfig.id)+1)%this.venues.length];
   this.switchStage(id).catch(e=>{if(e.name!=='AbortError')this.onError?.(e);});
  }else if(action==='ignite'){
   if(this.ignitedAt!=null||clock.time>=clock.line.coreUntilSec||
      clock.time<=(this.compiled?.effects['star-core']?.start??0))return;
   this.ignitedAt=clock.time;
   this.onPlaybackAction?.('core-ignite',clock.time);
   this.audio.stinger(0,position??this.core,.5);
  }else if(['wave','snap','charge'].includes(action)){
   const source=input?.joints?.[8]??input?.ray?.origin??position;
   if(action==='snap')this.recordSnapEvent('summon',source);
   const root=this.snapshot?.stageRoot;
   const x=root&&source?Math.cos(root.yaw)*(source[0]-root.center[0])-Math.sin(root.yaw)*(source[2]-root.center[2]):0;
   const side=input?.handedness==='left'||input?.handedness!=='right'&&x<0?'left':'right';
   const replyPosition=root?localToWorld(root,[side==='left'?-2.1:2.1,1.1,-2.65]):source;
   const event=clock.trigger({position:source,side,replyPosition,kind:action,input,
    note:action==='wave'?0:7,strength:action==='charge'?.44:.32});
   if(event)this.lastCue=event;
   return;
  }else{
   if(action==='grab'){
    if(this.heldBody)return;
    const target=data.propId&&data.propId!=='@relic'?this.stageProps?.bodies.get(data.propId):this.relic;
    if(!target||target.visible===false)return;
    this.heldBody=target;
   }
   this.heldBody?.command({action,input,position,...data});
   if(action==='throw'||action==='drop')this.heldBody=null;
   return;
  }
  this.audio.pulse(input,.22,21);
 }
 frame(frame){
  if(this.disposed)return null;
  if(this.kioskLock||this.blackStandby&&this.standby)frame={...frame,inputs:[]};
  const d=this.director,time=frame.time,m=frame.viewerMatrix;
  const prevTime=this.lastFrameTime;
  this.lastFrameTime=time;
  if(this.standby&&prevTime>0&&time>prevTime)this.standbyClock+=Math.min(.05,(time-prevTime)/1000);
  if(!d)return this.preview?null:arrivalPanel(this,frame,{});
  if(this.standby&&(d.clock.previewSeekTime!=null||d.clock.time>.01||d.playing)){
   this.standby=false;
  }
  if(this.spaceId!==frame.spaceId){
   // Reference-space reset invalidates the authored pose, not the decoded actor.
   this.resetPlacement();this.dropHeld();this.closeSandbox();this.spaceId=frame.spaceId;d.root.reset();this.input.reset();d.pill.reset();
  }
  this.stageOpaque=frame.environmentBlendMode==='opaque';
  if(this.inCinemaLobby){
   const root=d.updateRoot(frame,this);
   const arriving=!this.preview&&(this.stageStatus!=='ready'||this.media.stageWarmed?.()===false);
   const sc=this.preview?this.spectatorCinema:null;
   if(sc){
    this.cinemaFocus=sc.focus??null;
    this.cinemaSettingsOpen=!!sc.settingsOpen;
    if(sc.graphics)this.cinemaGraphics=normalizeGraphics(sc.graphics,this.cinemaGraphics);
    this.cinemaLoadingId=sc.loadingId??null;
    this.cinemaLoadingTitle=sc.loadingTitle??'';
   }
   if(this.cinemaLayout)this.cinemaLayout.settingsOpen=!!this.cinemaSettingsOpen&&!this.cinemaLoadingId;
   const cinemaInput=this.preview
    ?{focus:sc?(sc.focus??null):this.cinemaHoverId,rays:this.spectatorRays??[],owners:{},select:null,input:null}
    :this.input.updateCinema(frame,{root,layout:this.cinemaLayout,enabled:!arriving&&!this.cinemaLoadingId});
   this.cinemaFocus=cinemaInput.focus;
   if(cinemaInput.select){
    this.activateCinemaItem(cinemaInput.select,cinemaInput.input);
    if(this.disposed)return null;
   }
   this.cinemaState={
    focus:this.cinemaFocus,
    loadingId:this.cinemaLoadingId,
    loadingTitle:this.cinemaLoadingTitle,
    settingsOpen:!!this.cinemaSettingsOpen&&!this.cinemaLoadingId,
    graphics:this.cinemaGraphics,
    graphicsStatus:this.resources.getGraphicsStatus?.()??null,
    graphicsDeferred:this.cinemaGraphicsDeferred,
    muted:this.audio.muted,
    reduced:this.intro.reducedMotion,
    progress:this.loadProgress,
    time
   };
   const state=super.frame({...frame,inputs:[],planes:[]});
   if(!state.clock)return state;
   const handInputs=this.preview&&this.spectatorHands?.length?this.spectatorHands:frame.inputs;
   return this.snapshot={...state,line:null,profile,pill:null,zone:null,rays:cinemaInput.rays,
    handInputs,wantsVirtualHands:this.wantsVirtualHands,cinemaLobby:true,cinemaState:this.cinemaState,
    interaction:{viewer:m,owners:cinemaInput.owners},
    guides:[],...(arriving?arrivalPanel(this,frame,state.state):{panel:null}),playbackRate:0};
  }
  const t=d.clock.previewSeekTime??d.clock.time;
  const guided=(id,x,y,z)=>{
   if(this.preview)return atView(m,x,y,z);
   if(this.cueAnchor?.id!==id)this.cueAnchor={id,position:atView(m,x,y,z)};
   const eye=m.slice(12,15),v=sub(this.cueAnchor.position,eye),r=norm(v);
   if(r<.75||r>1.15)this.cueAnchor.position=r<.05?atView(m,x,y,z):add(eye,scale(unit(v),Math.min(1.15,Math.max(.75,r))));
   return this.cueAnchor.position;
  };
  const line=d.clock.line;
  const {blueprint,compiled}=this;
  const flags=compiled?.interactions;
  const pico=!this.preview||!!this.picoPreview;
  const motion=this.motions[0];
  const motionMetrics=motion&&this.media.readMotion(motion.token);
  if(motionMetrics?.error){
   if(this.reportedActorError!==motion.token){
    this.reportedActorError=motion.token;
    const error=this.media.motionError?.(motion.token)??motionMetrics.error;
    this.onError?.(typeof error==='string'?Error(error):error,'actor-midshow');
   }
   return null;
  }
  const sourceSha256=motion?.entry.sha256??motionMetrics?.sha256;
  const sample=(time,level)=>compiled?evaluateBlueprintAtTime(blueprint,compiled,time,
   {pico,level,ignitedAt:this.ignitedAt,clipLength:d.clock.clipLength,sourceSha256}):null;
  const initialLevel=d.adaptive.level,evaluation=sample(t,initialLevel);
  const visible=type=>evaluation?.effects[type]?.intensity>.001;
  const coreOrigin=()=>guided('core',0,.025,.91);
  let origin=(compiled?evaluation.flight:t<line.awakenAtSec)?coreOrigin():null;
  this.core=(compiled?evaluation.flight?.interactive:t<line.coreUntilSec&&(this.ignitedAt==null||t<this.ignitedAt))?origin:null;
  const onStage=t>=line.awakenAtSec&&(line.continuous||t<line.dissolveAtSec);
  const performing=d.clock.running&&onStage;
  const root=d.updateRoot(frame,this),lampFx=evaluation?.effects['lotus-relic'];
  const autoLamp=!this.standby&&visible('lotus-relic');
  if((this.sandbox||autoLamp)&&root){
   const lamp=this.relic??=new LotusRelic(this.physics,this.audio);
   lamp.prepare(frame,root,autoLamp?lampFx.position:null,this.intro.reducedMotion);
  }else if(this.relic)this.closeSandbox();
  const arriving=!this.preview&&!this.venueChange&&(!this.canPerform||this.media.stageWarmed?.()===false);
  const opening=this.snapshot?.opening;
  const cardState={active:!!opening?.canTurn,state:opening,held:this.cardHeld,options:{mode:'hybrid'},
   advance:()=>this.turnCard()};
  const cardOwner=opening?.canTurn?this.cardInput?.(cardState,frame,root):null;
  this.cardHeld=!!cardState.active&&cardState.held;
  const inputs=cardOwner==null?frame:{...frame,inputs:frame.inputs.filter(input=>input.id!==cardOwner)};
  const standby=this.standby;
  // Show the performance controls below the stage on a deliberate glance
  // down. Hysteresis keeps the dock stable while aiming at its second row.
  this.showPerformanceDock=!this.preview&&onStage&&!standby&&m[9]>(this.showPerformanceDock ? .14 : .32);
  const placement=!this.editor&&!this.preview&&cardOwner==null&&!this.cardHeld&&
   !this.heldBody&&!d.viewerLens&&!this.palmMode&&!this.palmAnchor&&!this.scrubbing&&!this.actorSwap;
  const manipulating=this.placementGesture?.phase==='locked'||this.placementGesture?.phase==='priming'||
   this.placementGesture?.strength>0;
  const user=this.input.update(inputs,{dock:d.pill,core:this.core,performing,standby,placement,manipulating,
   allowActorSwap:this.swapCast.length>1&&!this.actorSwap,
   enabled:!this.preview&&!arriving&&this.stageStatus==='ready'&&!this.venueChange,props:this.grabTargets,interactions:flags});
  if(user.scrub&&(!this.scrubbing||this.scrubbing===user.scrub.id)){
   this.scrubbing=user.scrub.id;
   if(user.scrub.fraction!=null)d.clock.preview(user.scrub.fraction*line.duration);
  }else if(this.scrubbing){
   d.clock.commitPreview(user.release==null?undefined:user.release*line.duration);
   this.scrubbing=null;
  }
  for(const command of user.commands){
   if(command.action==='replay'&&t<line.introDuration)command.action='skip';
   if(command.action!=='seek')this.command(command);
   if(this.disposed||command.action==='exit')return null;
   if(standby!==this.standby)break;
  }
  if(this.standby)user.palm=user.ring=null;
  if(standby!==this.standby)user.charge=null;
  if(!this.preview&&!this.input.held&&this.heldBody)this.dropHeld();
  const elapsed=Math.max(0,Math.min(100,time-prevTime));
  if(this.spectatorPalm){
   this.palmAnchor=this.spectatorPalm;this.palmScan=1;
  }else if(this.standby||t<line.awakenAtSec){
   if(this.palmAnchor||this.palmMode||this.placementGesture||this.palmScan<1||this.hasPlacement)this.resetPlacement();
   if(this.actorSwap)this.cancelActorSwap();
  }else{
   this.updatePalmAnchor(user.palm??(this.palmMode?atView(m,0,-.16,.82):null),elapsed);
   this.updateActorSwap(elapsed);
  }
  // The legacy gesture recognizers receive no sources. Their scene still owns
  // anchoring, room surfaces, asset lifetimes, physics and the sole director tick.
  const state=super.frame({...frame,inputs:[],planes:[]});
  if(!state.clock)return state;
  this.realityConsole?.update(frame,state);
  const timecode=state.clock,level=state.stageState.adaptive.level;
  const evaluated=timecode.time===t&&level===initialLevel&&!user.commands.length?evaluation:sample(timecode.time,level);
  if(evaluated){
   origin=evaluated.flight?(origin??coreOrigin()):null;
   this.core=evaluated.flight?.interactive?origin:null;
  }
  if(evaluated&&state.stageRoot){
   if(this.audio.chime&&timecode.playing&&Math.abs(timecode.time-line.transitionSec)<.1)
    this.audio.scoreVoice(timecode,line.transitionSec,localToWorld(state.stageRoot,[.74,2.2,.52]),this.audio.chime,.82);
   if(timecode.playing&&evaluated.alignment&&Math.abs(timecode.time-evaluated.alignment.at)<.1)
    this.audio.scoreVoice(timecode,evaluated.alignment.at,localToWorld(state.stageRoot,[0,2.46,-1]),this.audio.tones.bronze,1);
   if(timecode.playing&&evaluated.tide){
    const age=evaluated.tide.bubbleAge;
    if(Math.abs(age)<.1)this.audio.scoreVoice(timecode,line.releaseAtSec,localToWorld(state.stageRoot,[-.48,.46,1.62]),this.audio.tones.glass,.72);
    if(Math.abs(age-.42)<.1)this.audio.scoreVoice(timecode,line.releaseAtSec+.42,localToWorld(state.stageRoot,[1.57,2.32,-4.9]),this.audio.tones.echo,1);
   }
   state.stageState=directStage(state.stageState,evaluated,timecode,this.lastCue,this.intro.reducedMotion);
   Object.assign(state,this.stageProps.update(frame,state.stageRoot,evaluated,flags.allowPropGrab));
   if(this.heldBody&&this.heldBody.state!=='held')this.dropHeld();
   const dust=evaluated.effects['ambient-dust'];
   state.timedDecal=evaluated.effects['floor-sigil'];
   if(dust?.intensity)state.ambientDust={enabled:true,strength:dust.intensity,color:dust.color,pulse:timecode.pulse};
   state.blueprint=blueprint;state.artwork=this.artwork;state.evaluated=evaluated;state.picoPreview=!!this.picoPreview;
   state.ritualStage=this.standby||this.venueChange||this.intro.reducedMotion||!this.isInVr||
    this.symphony||line.long||line.introDuration?null:this.ritualStage;
  }
  let touch=null;
  if(this.preview&&this.spectatorActorOffset){
   this.actorPlacementOffset=this.spectatorActorOffset;
  }
  if(state.motions.length&&state.stageRoot){
   const [actor,...rest]=state.motions;
   const placed=this.placeActor(state,actor,frame,elapsed,user.telekinesis);
   const transform=performanceTransform(placed,'palm',this.palmAnchor,m.slice(12,15));
   state.motions=[{...actor,transform,scanProgress:Math.min(this.palmScan,this.actorSwapScan)},...rest];
  }else this.placementGesture=null;
  if(this.preview&&this.spectatorTelekinesis){
   state.telekinesis=this.spectatorTelekinesis;
  }
  if(this.palmAnchor&&state.motions.length){
   const {transform}=state.motions[0];
   for(const hand of frame.inputs){
    const tip=hand.joints?.[8];
    if(!tip||user.owners[hand.handedness+'-hand-'+hand.id]===1)continue;
    const [x,y,z]=scale(sub(tip,this.palmAnchor),1/.15);
    const c=Math.cos(transform.yaw),s=Math.sin(transform.yaw);
    if(y>.04&&y<.52&&Math.hypot(x,z)<.38)touch=[c*x-s*z,y,s*x+c*z,1];
   }
  }
  if(user.ring)state.lens={...user.ring,opacity:1,clock:timecode.time,mode:1,style:'core'};
  else if(this.preview&&this.spectatorLens)state.lens={...this.spectatorLens,opacity:1,clock:timecode.time,mode:1,style:'core'};
  if(this.spectatorSnapImpact&&!snapImpactState(this.spectatorSnapImpact,time)){
   this.spectatorSnapImpact=null;
  }
  const dockInteractions={
   snap:this.wantsStandby(),
   swap:this.swapCast.length>1,
   swapName:this.swapCastName||'',
   move:flags?.allowTelekinesis!==false,
   lens:flags?.allowXrayLens!==false,
   palm:flags?.allowPalmMode!==false,
   grab:flags?.allowPropGrab!==false&&(this.grabTargets?.length>0||!!this.relic),
   ignite:flags?.allowIgnite!==false&&!!blueprint?.effects?.some(e=>e.type==='star-core'&&e.enabled),
  };
  const pill=!this.kioskLock&&!this.preview&&!arriving&&d.pill.pose?d.pill.view(frame,{standby:this.standby,playing:d.playing&&!timecode.ended,ended:timecode.ended,
   skippable:timecode.time<line.introDuration,title:blueprint?.title??d.show?.programme?.title,time:timecode.time,duration:line.duration,continuous:!!line.continuous,
   inVR:this.isInVr,opaque:this.stageOpaque,muted:this.audio.muted,lens:d.viewerLens,
   palm:this.palmMode,reduced:this.intro.reducedMotion,sandbox:this.sandbox,cinemaMode:this.cinemaMode,interactions:dockInteractions}):null;
  const relic=this.relic?.observe();
  if(relic&&autoLamp){relic.intensity=lampFx.intensity;relic.color=lampFx.color;}
  const interaction={relic,touch,origin,viewer:m,core:this.core,ignitedAt:this.ignitedAt,
   lastCue:this.lastCue?.revision===timecode.revision?this.lastCue:null,palm:this.palmAnchor,owners:user.owners};
  const zone=!this.editor&&!arriving&&!this.standby&&timecode.time>=line.awakenAtSec?
   viewingZone(state.stageRoot,m,this.stageConfig?.id):null;
  const blackout=this.blackStandby&&this.standby&&!arriving;
  const handInputs=this.preview&&this.spectatorHands?.length?this.spectatorHands:frame.inputs;
  const rays=this.preview&&this.spectatorRays?.length?this.spectatorRays:user.rays;
  const snapFeedback=this.preview&&this.spectatorSnapFeedback?this.spectatorSnapFeedback:user.charge;
  const snapImpact=this.preview&&this.spectatorSnapImpact?this.spectatorSnapImpact:state.snapImpact;
  const swap=this.actorSwap;
  if(swap){
   state.actorTime=swap.phase==='in'||swap.phase==='hold-in'?swap.frozenInTime:swap.frozenTime;
  }else{
   if(this.pendingClipAnchor!=null&&state.actorTime!=null){
    this.actorClipOffset=this.pendingClipAnchor-state.actorTime;
    this.pendingClipAnchor=null;
   }
   if(this.actorClipOffset&&state.actorTime!=null){
    const len=this.director?.length||10;
    state.actorTime=len>0?((state.actorTime+this.actorClipOffset)%len+len)%len:Math.max(0,state.actorTime+this.actorClipOffset);
   }
  }
  return this.snapshot={...state,line,profile,pill,zone,rays,handInputs,wantsVirtualHands:this.wantsVirtualHands,
   interaction,blackout,standby:this.standby,swapCastName:this.swapCastName,
   guides:[],...(arriving?arrivalPanel(this,frame,state.state):blackout?standbyPanel(this,frame,state.state):{panel:null}),
   snapFeedback,snapImpact,playbackRate:!swap&&timecode.playing?this.playbackRate:0};
 }
}
