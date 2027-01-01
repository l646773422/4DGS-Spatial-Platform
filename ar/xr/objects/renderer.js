import {SpatialOverlayRenderer} from '../../spatial/webgl-scene.js';
import {bindNative} from '../../spatial/gl-state.js';
import {ObjectRenderer} from '../../objects/renderer.js';
import {inverseRigid,multiply,translated,scaled} from '../../spatial/math.js';
import {inverse4} from '../../ground.js';
import {sampleAshGeometry,estimateAshOrigin} from './ash-origin.js';
import {effectFor,effectProgress} from './effects.js';
import {XRStageEffects} from './stage-effects.js';
import {XRStageLighting} from './stage-lighting.js';
import {XRSnapImpactEffect} from './snap-impact-effect.js';
import {XRSnapChargeEffect} from './snap-charge-effect.js';
import {XRPalmMenuButton} from './palm-menu-button.js';
import {XRTelekinesisEffect} from './telekinesis-effect.js';
import {XRPortalRenderer} from './portal-renderer.js';
import {XRLensOverlay} from './xray-lens.js';
import {XRConsoleRenderer} from './console-renderer.js';
import {XRRealityRipEffect} from './reality-rip-effect.js';
import {XRHandGuide} from './hand-guide.js';
import {XRVirtualHands} from './virtual-hand.js';
import {XRVREnvironmentRenderer} from './vr-environment-renderer.js';
import {animateDemonstration} from './snap-demonstration.js';
import {WIDTH,HEIGHT,paintHud} from './panel.js';
import {OPENING_SIZE,openingSize,paintOpening} from './curtain.js';
import {FX_MODE_GATHER,FX_MODE_ASCEND,FX_MODE_STATUE,FX_MODE_AWAKEN,FX_MODE_SPREAD} from '../../gaussian-effects.js';
import {portalRenderInstances} from './portals.js';
import {getStageFusionRig,buildStageSH9,STUDIO_BASE_SH9} from './stage/stage-fusion-rig.js';
import {ActorShadowEngine} from './stage/actor-shadow-engine.js';

const PALM_SCAN_MODE=effectFor('entrance','scan').mode;

// Choose once per stereo pair, with hysteresis as the viewer approaches.
// The XR grid (HUD, hands, sky) and the allocated float target stay fixed.
class ClassicActorBudget {
 distanceScale=1;
 late=0;
 start=0;
 limitUntil=0;
 update({viewerMatrix:m,time,visibility},scene){
  let distance=Infinity;
  for(const {transform:{anchor:a,height:h}} of scene.motions){
   const meters=Math.hypot(m[12]-a.x,m[13]-a.y-h*.5,m[14]-a.z);
   distance=Math.min(distance,meters*1.6/h);
  }
  const prev=this.distanceScale;
  if(distance<(prev===.64?1.05:.9))this.distanceScale=.64;
  else if(distance<(prev<1?1.85:1.6))this.distanceScale=.8;
  else this.distanceScale=1;
  // Four missed deadlines in half a second warrant a temporary step down.
  // Ignore initial uploads, OS focus changes and the entrance transition.
  const dt=time-this.last;
  const active=visibility==='visible'&&scene.display.phase==='visible'&&!scene.standby&&scene.motions.length;
  this.last=active?time:undefined;
  if(!(dt>0&&dt<150)||time-this.start>=500){this.start=time;this.late=0;}
  if(active&&dt>20&&dt<150&&++this.late>=4){
   this.limitUntil=time+5000;this.late=0;
  }
  const base=scene.stageState?Math.min(this.distanceScale,.8):this.distanceScale;
  const pressure=time<this.limitUntil||(scene.stageState?.adaptive?.level>=1);
  return pressure?Math.round(base*800)/1000:base;
 }
}

function sceneSpreadBounds(scene){
 let minX=Infinity,minY=Infinity,minZ=Infinity,maxX=-Infinity,maxY=-Infinity,maxZ=-Infinity;
 const include=(x,y,z,rx=0,ryBottom=0,ryTop=0)=>{
  minX=Math.min(minX,x-rx);maxX=Math.max(maxX,x+rx);
  minY=Math.min(minY,y-ryBottom);maxY=Math.max(maxY,y+ryTop);
  minZ=Math.min(minZ,z-rx);maxZ=Math.max(maxZ,z+rx);
 };
 for(const motion of scene.motions??[]){
  const {anchor,height}=motion.transform;
  include(anchor.x,anchor.y,anchor.z,.42*height,0,height);
 }
 for(const table of scene.tables??[]){
  if(table.reveal===false||!table.fixedPose)continue;
  const s=table.sizeScale??1;
  include(table.fixedPose[12],table.fixedPose[13],table.fixedPose[14],.85*s,0,.85*s);
 }
 for(const prop of scene.instances??[]){
  if(!prop.body)continue;
  const p=prop.body.translation(),s=prop.sizeScale??1;
  const r=Math.max(.25,(prop.asset?.size??.5)*.55)*s;
  include(p.x,p.y,p.z,r,r,r);
 }
 if(!Number.isFinite(minX))return {center:[0,.8,-1.5],radius:1};
 const center=[(minX+maxX)/2,(minY+maxY)/2,(minZ+maxZ)/2];
 const radius=Math.max(.45,Math.hypot((maxX-minX)/2,(maxZ-minZ)/2,(maxY-minY)/2*.65)*1.05);
 return {center,radius};
}

class EmptyStageStub{
 constructor(){
  this.id='empty';this.warmed=true;this.primed=true;this.active=false;
  this.production=true;this.hasOpaqueDepth=false;this.stageTarget=null;
  this.box={name:'空场景（纯高斯基线）',grounding:null,shadow:null,experiments:null};
 }
 update(){}
 draw(){}
 native(){}
 dispose(){}
 diagnostics(){
  return {id:'empty',ready:true,calls:0,triangles:0,geometries:0,textures:0,
   ledger:{geometryBytes:0,textureBytes:0,environmentBytes:0,ktx2Bytes:0,textureAllocations:0,
    decodedHdrBytes:0,uploadedHdrBytes:0,loadPeakBytes:0,peakPmremBytes:0,downloadBytes:0,
    environmentFallback:null,totalAllocatedBytes:0}};
 }
}

export class XRObjectRenderer extends SpatialOverlayRenderer {
 constructor(gl,modelQuality,{accumulation,balanced=false,bench=null}={}){
  super(gl,{paintHud,panelWidth:WIDTH,panelHeight:HEIGHT,hudHeight:800,eyeMarkers:false});
  this.accumulation=accumulation;
  this.bench=bench;
  this.budget=balanced&&accumulation!=='direct'&&bench?.adaptive!==false?new ClassicActorBudget():null;
  this.actorScale=1;
  try{
   this.objects=new ObjectRenderer(gl,bench);
   this.snapImpact=new XRSnapImpactEffect(this);
   this.snapCharge=new XRSnapChargeEffect(this);
   this.palmMenuButton=new XRPalmMenuButton(this);
   this.telekinesis=new XRTelekinesisEffect(this);
   this.portals=new XRPortalRenderer(this);
   this.lensOverlay=new XRLensOverlay(this);
   this.consoles=new XRConsoleRenderer(this);
   this.realityRip=new XRRealityRipEffect(this);
   this.virtualHands=new XRVirtualHands(gl);
   this.vrEnvironment=new XRVREnvironmentRenderer(this);
  }catch(error){this.consoles?.dispose();this.vrEnvironment?.dispose();this.objects?.dispose();super.dispose();throw error;}
  this.motions=new Map();this.ashOrigins=new WeakMap();this.stageEffects=new XRStageEffects(this);this.stageLighting=new XRStageLighting(this);this.modelQuality=modelQuality;
  this.fusionMode=0;this.fusionSplitX=null;this._fusionModeOverride=null;this.activeFusionMode=0;this.activeFusionPacket=null;this._stageFinishedInBg=false;
  this.actorShadowEngine=null;this.actorShadowPayload=null;
  this.overlaysPrimed=false;this.primedOverlayCount=0;
  this.api={install:asset=>this.objects.add(asset),installAll:assets=>this.objects.addAll(assets),virtualHandStatus:()=>this.virtualHands.status,
   stageLoading:()=>this.stagePending||this.loadingMotions>0,
   stageGpu:()=>this.qualityTimer?.take(),stageHz:()=>this.readCallbackHz?.(),
   stageBloom:()=>!!this.desktopTarget?.hdr&&(this.desktopOptions?.bloom??this.desktopTarget.bloom),
   loadStage:(id,signal,config)=>this.loadStage(id,signal,config),unloadStage:()=>this.unloadStage(),stageWarmed:()=>!!this.stage?.warmed&&(!this.premiere||!!this.stage.primed),
   loadEnvironment:(env,signal)=>this.stage||this.stagePending?Promise.resolve(null):this.vrEnvironment.load(env,signal),
   environmentStatus:()=>({status:this.vrEnvironment.status,activeId:this.vrEnvironment.activeId,loadingId:this.vrEnvironment.loadingId,faceSize:this.vrEnvironment.loadedFaceSize??0,error:this.vrEnvironment.error,failedIds:[...this.vrEnvironment.failedIds]}),
   loadMotion:(content,signal,progress)=>this.loadMotion(content,signal,progress),
   releaseMotion:id=>this.releaseMotion(id),restartMotion:id=>this.motions.get(id)?.seek(0),
   readMotion:id=>this.motions.get(id)?.metrics,motionError:id=>this.motions.get(id)?.loadError};
 }

 // Profile selection happens once, before loading any actors or sets.
 enablePremiere(optics){
  if(this.motions.size||this.stage)throw Error('Select the Premiere profile before loading');
  this.premiere=optics;
  this.reflectionOptics=optics;
  if(!this.desktopTarget){
   this.snapCharge.ensureProgram();
   this.snapImpact.ensureTextures();
   this.realityRip.ensureProgram();
   this.portals.ensureProgram();
   this.palmMenuButton.ensureTextures();
   this.telekinesis.ensureTextures();
  }
  this.api.installShowAssets=assets=>this.installShowAssets(assets);
  this.api.objectMetrics=()=>({objectSplats:this.showSplats??0,overlayDrawCalls:this.overlayDrawCalls??0,
   objectSortMs:this.propLayer?.sortMs??0});
  this.api.prefetchMotion=(content,source)=>{
   this.prefetch?.source.abort();
   this.prefetch={content,source};
  };
  this.api.setSplatCutoff=value=>this.setSplatCutoff(value);
  this.fusionMode=2;
 }

 setFusionMode(mode){
  const m=typeof mode==='string'?({baseline:0,off:0,phase1:1,phase2:2,'phase1+2':2}[mode.toLowerCase()]??0):(Number(mode)|0);
  const next=Math.max(0,Math.min(2,m));
  if(next!==this.fusionMode){
   this.fusionMode=next;
   this.qualityTimer?.resetSamples?.();
  }
  return this.fusionMode;
 }

 setFusionSplit(x){
  if(x==null||x===false||x==='off'||x===''){
   this.fusionSplitX=null;
   return null;
  }
  const v=Number(x);
  if(!Number.isFinite(v))return this.fusionSplitX;
  this.fusionSplitX=Math.max(0.05,Math.min(0.95,v));
  return this.fusionSplitX;
 }

 getFusionState(){
  const names=['baseline','phase1','phase2'];
  const isXR=!this.desktopTarget;
  const hdr=!!this.desktopTarget?.hdr;
  const stageId=this.stage?.id??null;
  const stageWarmed=!!this.stage?.warmed;
  const splitSupported=Boolean(hdr&&stageWarmed&&stageId!=='empty'&&!isXR);
  const splitEnabled=Boolean(splitSupported&&this.fusionSplitX!=null&&this.fusionMode>=1);
  return {
   mode:names[this.fusionMode]??'baseline',
   modeIndex:this.fusionMode,
   splitEnabled,
   splitSupported,
   splitX:splitEnabled?this.fusionSplitX:null,
   stageId,
   hdr,
   isXR,
   active:this.fusionMode>0&&stageId!=='empty'
  };
 }

 getFusionMetrics(){
  const names=['baseline','phase1','phase2'];
  const primaryDevice=this.motionFrames?.[0]?.actor?.renderer?.device;
  const mrtBytes=primaryDevice?.accumNormalTex?(primaryDevice.textureBytes.get(primaryDevice.accumNormalTex)??0):0;
  const shadowBytes=this.fusionMode>=1?(this.actorShadowEngine?.vramBytes??0):0;
  const stageCalls=this.stage?.renderer?.info?.render?.calls??0;
  const shadowCalls=this.fusionMode>=1?(this.actorShadowEngine?.lastDrawCalls??0):0;
  return {
   mode:names[this.fusionMode]??'baseline',
   splitX:this.fusionSplitX,
   gpuFrameMs:this.qualityTimer?.medianMs?.()??this.qualityTimer?.lastMs??null,
   gpuSamples:this.qualityTimer?.recentMs?.length??0,
   shadowPassMs:this.fusionMode>=1?(this.actorShadowEngine?.lastCpuMs??0):0,
   compositeMs:primaryDevice?.lastCompositeMs??0,
   vramBytes:shadowBytes+mrtBytes,
   glError:this.gl?.getError?.()??0,
   drawCalls:stageCalls+shadowCalls+(this.motionFrames?.length??0)+(this.overlayDrawCalls??0)
  };
 }

 _resolveFusionMode(scene){
  if(this._fusionModeOverride!=null)return this._fusionModeOverride;
  if(!this.premiere||this.stage?.id==='empty')return 0;
  if(scene?.stageState?.opticsV2?.actorFusion===false)return 0;
  return this.fusionMode|0;
 }

 _buildFusionPacket(view,scene,mode,linearOutput){
  if(mode<=0)return null;
  const stageId=this.stage?.id??scene?.stageState?.id;
  const mr=!this.stage||(scene?.isInVr===false&&!this.desktopTarget);
  const rig=getStageFusionRig(stageId,{mrPassthrough:mr});
  const m=view.matrix;
  const eyeWorld=new Float32Array([m[12],m[13],m[14]]);
  const root=scene?.stageRoot;
  const stageGroundY=root?.center?.[1]??0;
  const lift=rig.blackLevelLift??0;
  const primaryMotion=scene?.motions?.[0]?.transform;
  const actorH=primaryMotion?.height??1.65;
  const actorCenter=primaryMotion?.anchor?[primaryMotion.anchor.x,primaryMotion.anchor.y+actorH*0.5,primaryMotion.anchor.z]:[0,stageGroundY+actorH*0.5,0];
  const sunLocal=rig.sunDirRh??[0.3,0.85,0.4];
  const rm=root?.matrix;
  let sx=sunLocal[0],sy=sunLocal[1],sz=sunLocal[2];
  if(rm){
   sx=rm[0]*sunLocal[0]+rm[4]*sunLocal[1]+rm[8]*sunLocal[2];
   sy=rm[1]*sunLocal[0]+rm[5]*sunLocal[1]+rm[9]*sunLocal[2];
   sz=rm[2]*sunLocal[0]+rm[6]*sunLocal[1]+rm[10]*sunLocal[2];
  }
  const sLen=Math.hypot(sx,sy,sz)||1;
  const sunDirWS=new Float32Array([sx/sLen,sy/sLen,sz/sLen]);
  const proj=view.projection;
  const invProj=inverse4(proj)??new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
  const projDepthParams=new Float32Array([proj[10],proj[14],proj[0],proj[5]]);
  let stageShadowStrength=0,stageShadowOcclusion=1,flipbook=null;
  const src=this.stage?.box?.stageShadowSource;
  if(src){
   if(typeof src.getFlipbook==='function'){
    flipbook=src.getFlipbook(this.stage.renderer,scene?.clock?.time??0);
    if(flipbook)stageShadowStrength=0.85;
   }
   if(typeof src.getOcclusion==='function'){
    stageShadowOcclusion=src.getOcclusion();
    stageShadowStrength=Math.max(stageShadowStrength,0.75);
   }
  }
  const clampRange=rig.relightClamp??[0.35,2.2];
  return {
   mode,
   rig,
   outputSdr:!linearOutput,
   eyeWorld,
   stageGroundY,
   exposure:rig.actorExposure??1,
   whiteBalance:new Float32Array(rig.whiteBalance??[1,1,1]),
   blackLevelLift:new Float32Array([lift,lift,lift]),
   fogColor:new Float32Array(rig.fogColor??[0,0,0]),
   fogParams:new Float32Array(rig.fogParams??[0,0,0,0]),
   groundBounce:new Float32Array([...(rig.groundBounceColor??[0,0,0]),rig.groundBounceStrength??0]),
   stageShadowStrength,
   stageShadowOcclusion,
   flipbook,
   targetSH9:buildStageSH9(rig),
   studioBaseSH9:STUDIO_BASE_SH9,
   relightParams:new Float32Array([rig.relightStrength??0.65,clampRange[0],clampRange[1],rig.normalSmoothMix??0.25]),
   actorWorldBounds:new Float32Array([actorCenter[0],actorCenter[1],actorCenter[2],actorH]),
   invProjection:invProj,
   camWorld:m,
   sunDirWS,
   fresnelRimColor:new Float32Array(rig.fresnelRimColor??[0.9,0.94,1]),
   fresnelRimParams:new Float32Array([rig.fresnelRimPower??3.0,rig.fresnelRimStrength??0.25,stageGroundY,actorH]),
   projDepthParams
  };
 }

 _desktopFinishOptions(scene,scissor=null){
  const base=scene.stageState?.effects?.bloom===false?{...this.desktopOptions,bloom:false}:{...this.desktopOptions};
  if(scissor)base.scissor=scissor;
  return base;
 }

 enableReflection(optics){
  this.reflectionOptics=optics;
 }

 setSplatCutoff(value){
  const v=Number(value);
  this.splatCutoff=Number.isFinite(v)&&v>0?v:1/255;
  for(const actor of this.motions.values()){
   if(actor.renderer)actor.renderer.splatCutoff=this.splatCutoff;
  }
 }

 onLayerReconfigured(){
  this.overlaysPrimed=false;
  this.primedOverlayCount=0;
  if(this.stage){
   this.stage.pipelinePrimedKeys?.clear();
   this.stage.primedPipelineDraws=0;
   this.stage.primed=false;
  }
 }

 stageWantsReflection(stageId=this.stage?.id){
  const opt=this.reflectionOptics;
  return !!(opt&&stageId&&Number.isFinite(opt.mirrorHeights[stageId]));
 }

 async loadMotion(content,signal,progress){
  const {ActorPlayer}=await import('../../actor.js');
  signal.throwIfAborted();
  const id=Symbol(content.id),actor=new ActorPlayer(this.gl,progress,this.modelQuality,sampleAshGeometry,this.bench);
  if(this.reflectionOptics)actor.createOptics=r=>new this.reflectionOptics.ActorOptics(r,{
   desktop:!!this.desktopTarget&&!this.picoPreview,
   reflectionEnabled:this.stageWantsReflection()
  });
  this.motions.set(id,actor);
  this.loadingMotions=(this.loadingMotions??0)+1;
  const abort=()=>this.releaseMotion(id);
  signal.addEventListener('abort',abort,{once:true});
  try{
   const source=this.prefetch?.content===content?this.prefetch.source:null;
   if(source)this.prefetch=null;
   await actor.load(content,source);
   signal.throwIfAborted();
   if(actor.renderer&&this.splatCutoff>0)actor.renderer.splatCutoff=this.splatCutoff;
   if(!actor.metrics.ready)throw actor.loadError??new Error(actor.metrics.error||'动画加载未完成');
   this.resourceEvent?.('actor-upload',content.id);
   return id;
  }catch(error){abort();throw error;}
  finally{this.loadingMotions--;signal.removeEventListener('abort',abort);}
 }

 releaseMotion(id){
  const actor=this.motions.get(id);
  if(!actor)return;
  actor.dispose();this.motions.delete(id);
  this.resourceEvent?.('actor-release',actor.metrics?.contentId);
 }

 unloadStage(keepClock=false){
  const id=this.stage?.id;
  this.qualityTimer?.dispose();this.qualityTimer=null;
  this.stageSerial=(this.stageSerial??0)+1;
  this.stagePending=false;
  this.loadingStage?.dispose();this.loadingStage=null;
  this.stage?.dispose();this.stage=null;
  if(this.reflectionOptics)for(const actor of this.motions.values()){
   actor.renderer?.device?.releaseReflection();
   actor.renderer?.optics?.releaseShadow();
  }
  if(id)this.resourceEvent?.('stage-release',id);
  if(!keepClock)for(const actor of this.motions?.values()??[])actor.setExternalClock?.(null);
 }

 installShowAssets(assets){
  const unique=[...new Set(assets)];
  const count=items=>items.reduce((n,asset)=>n+asset.gaussians.count,0);
  const needed=count(unique),current=this.objects.getMemoryLedger().atlasPoints;
  const projected=current+count(unique.filter(a=>!this.objects.assets.has(a)));
  if(projected>needed*1.5){
   const next=new ObjectRenderer(this.gl);
   try{next.addAll(unique);}catch(error){next.dispose();throw error;}
   this.objects.dispose();this.objects=next;
  }else this.objects.addAll(unique);
  this.showSplats=count(assets);
 }

 async loadStage(id,signal,config){
  signal.throwIfAborted();
  this.unloadStage(true);
  const serial=this.stageSerial;
  this.stagePending=true;
  this.vrEnvironment.releaseEnvironment();
  this.virtualHands.setEnvironment(null,null);
  if(new URLSearchParams(globalThis.location?.search).get('emptyStage')==='1'){
   const {FrameGpuMeter}=await import('./stage/quality.js');
   signal.throwIfAborted();
   if(this.disposed||serial!==this.stageSerial)throw new DOMException('Stale stage','AbortError');
   this.qualityTimer=new FrameGpuMeter(this.gl);
   this.stage=new EmptyStageStub();
   this.stagePending=false;
   this.resourceEvent?.('stage-prefilter','empty');
   return {name:this.stage.box.name,cardInput:null};
  }
  let host;
  try{
   const [{ThreeStageHost},{FrameGpuMeter}]=await Promise.all([
    import('./stage/three-stage-host.js'),import('./stage/quality.js')
   ]);
   signal.throwIfAborted();
   if(this.disposed||serial!==this.stageSerial)throw new DOMException('Stale stage','AbortError');
   host=new ThreeStageHost(this.gl,{production:true,desktop:!!this.desktopTarget&&!this.picoPreview});
   this.loadingStage=host;
   await host.load(id,signal,config);
   signal.throwIfAborted();
   if(this.disposed||serial!==this.stageSerial)throw new DOMException('Stale stage','AbortError');
   this.qualityTimer=new FrameGpuMeter(this.gl);
   this.stage=host;
   const wantsRefl=this.stageWantsReflection(id);
   for(const actor of this.motions.values()){
    if(actor.renderer?.optics)actor.renderer.optics.reflectionEnabled=wantsRefl;
   }
   this.resourceEvent?.('stage-prefilter',id);
   return {name:host.box.name,cardInput:host.box.cardInput,cinemaLayout:host.box.cinemaLayout??null};
  }catch(error){host?.dispose();throw error;}
  finally{
   if(this.loadingStage===host)this.loadingStage=null;
   if(serial===this.stageSerial)this.stagePending=false;
  }
 }

 async enableProbe(signal,options={}){
  signal.throwIfAborted();
  const {ThreeStageHost}=await import('./stage/three-stage-host.js');
  signal.throwIfAborted();
  if(this.disposed||this.stage)return;
  this.vrEnvironment.releaseEnvironment();
  this.virtualHands.setEnvironment(null,null);
  this.stage=new ThreeStageHost(this.gl,options);
 }

 afterPrepare(frame,fb){
  this.eyeReflections=null;
  this.actorShadowPayload=null;
  if(this.stage){
   const view=frame.views.find(v=>v.viewport);
   if(view)this.stage.native(0,fb,view,this.vao);
  }
  // Render both eyes' actor reflections and proxy-free 3DGS shadow map BEFORE
  // binding/clearing the XR swapchain framebuffer so tile GPUs never flush mid-pass.
  const scene=this.renderScene;
  const primary=this.motionFrames[0],optics=scene?.stageState?.opticsV2;
  const reflOpt=this.reflectionOptics;
  if(reflOpt&&primary?.primary&&this.stage?.active&&this.stage.warmed){
   const {actor,animation}=primary;
   actor.renderer.optics?.releaseShadow();
   const desiredFusion=this._resolveFusionMode(scene);
   if(desiredFusion>=1&&(scene.stageState?.reveal??1)>0&&(animation.opacity??1)>0.01){
    this.actorShadowEngine??=new ActorShadowEngine(this.gl,{desktop:!!this.desktopTarget&&!scene.picoPreview});
    const rig=getStageFusionRig(this.stage.id);
    const root=scene.stageRoot;
    const anchor=scene.motions?.[0]?.transform?.anchor;
    const actorHeight=scene.motions?.[0]?.transform?.height??1.65;
    let lx=0,ly=0,lz=0;
    if(anchor&&root){
     const dx=anchor.x-root.center[0],dz=anchor.z-root.center[2];
     const c=Math.cos(root.yaw),s=Math.sin(root.yaw);
     lx=dx*c-dz*s;ly=anchor.y-root.center[1];lz=dx*s+dz*c;
    }
    this.actorShadowPayload=this.actorShadowEngine.render({
     actor,animation,rootMatrix:root?.matrix,rig,actorLocalPos:[lx,ly,lz],actorHeight,fusionMode:desiredFusion
    });
   }
   const h=reflOpt.mirrorHeights[this.stage.id];
   if(optics?.reflection&&scene.stageState.reveal>0&&Number.isFinite(h)&&this.stage.box.setReflection){
    const size=this.desktopTarget&&!scene.picoPreview?512:192;
    const map=new Map();
    let eyeIndex=0;
    for(const view of frame.views){
     if(!view?.viewport||view.viewport.width<=0||view.viewport.height<=0)continue;
     const mirror=reflOpt.mirrorView(view.viewMatrix,scene.stageRoot.matrix,h);
     const result=actor.drawView(view.projection,mirror.view,animation,{pass:'reflection',size,mirror,eyeIndex});
     if(result?.texture)map.set(view,result.texture);
     eyeIndex++;
    }
    this.eyeReflections=map;
   }else actor.renderer.device.releaseReflection();
  }
 }

 render(frame,scene,framebuffer){
  if(scene.blackout&&!this.desktopTarget){
   if(scene.state?.arrival)return this.renderWaitingPanel(frame,scene,framebuffer);
   this.clear(framebuffer,true);
   for(const view of frame.views)frame.evidence?.eye(view.eye);
   return frame.views.length;
  }
  this.waitingForFocus=!!scene.focusPanel;
  this.blendMode=frame.environmentBlendMode??(scene.virtual?'opaque':'alpha-blend');
  this.propLayer=this.premiere?{viewer:inverseRigid(frame.viewerMatrix),grade:scene.stageState?.grade,sortMs:0,sorts:0}:null;
  // While the OS has focus, submit just one head-relative quad per eye.
  // During loading keep stage compilation and the first actor draw intact,
  // but don't render a warmed venue repeatedly behind the arrival panel.
  if(this.premiere&&!this.desktopTarget&&
   (scene.focusPanel||scene.state.arrival&&(!this.stage||this.stage.warmed&&!scene.motions?.length&&!scene.cinemaLobby)))
   return this.renderWaitingPanel(frame,scene,framebuffer);
  if(this.waitingPanel){this.lastHud=null;this.waitingPanel=null;}
  this.layerPixels=frame.framebufferWidth*frame.framebufferHeight;
  this.stage?.update(frame,scene,this.blendMode);
  if(this.stage)frame.evidence?.step('stage.update');
  const openingHud=scene.state.opening?(scene.state.roomWait?'room-wait':scene.state.menu):null;
  if(this.openingHud!==openingHud){this.openingHud=openingHud;this.lastHud=null;}
  // A negative epoch is diagnostic only. It can never feed a cold-start
  // timer result into AdaptiveQuality's steady-state policy.
  const epoch=scene.stageState?.adaptive?.sampleEpoch;
  const sampled=this.qualityTimer?.begin(epoch||(this.traceWarmGpu||this.desktopTarget?-1:0),scene.measureSegment);
  try{
   const splitActive=!!(this.desktopTarget?.hdr&&this.stage?.warmed&&this.stage?.id!=='empty'&&this.fusionSplitX!=null&&this.fusionMode>=1&&frame.views.length===1&&frame.views[0]?.viewport?.width>4);
   let eyes;
   if(splitActive){
    const view=frame.views[0],v=view.viewport;
    const splitPx=Math.max(1,Math.min(v.width-1,Math.round(v.width*this.fusionSplitX)));
    const leftRect={x:v.x,y:v.y,width:splitPx,height:v.height};
    const rightRect={x:v.x+splitPx,y:v.y,width:v.width-splitPx,height:v.height};
    const gl=this.gl;
    // Pass 1: Left half = Baseline (fusionMode = 0)
    this._fusionModeOverride=0;
    view._fusionScissor=leftRect;
    try{
     eyes=super.render({...frame,planes:scene.guides},scene,framebuffer);
     // Pass 2: Right half = Target Fusion Mode (Phase 1 or Phase 1+2)
     this._fusionModeOverride=this.fusionMode;
     view._fusionScissor=rightRect;
     gl.bindFramebuffer(gl.FRAMEBUFFER,this.desktopTarget.stageFramebuffer);
     gl.disable(gl.SCISSOR_TEST);
     gl.colorMask(true,true,true,true);gl.depthMask(true);
     gl.clearColor(0,0,0,0);
     gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
     gl.viewport(v.x,v.y,v.width,v.height);
     gl.enable(gl.SCISSOR_TEST);gl.scissor(rightRect.x,rightRect.y,rightRect.width,rightRect.height);
     this.renderBackground(view,frame,scene,framebuffer);
     gl.enable(gl.DEPTH_TEST);gl.depthMask(true);
     const depthTest=this.renderOpaque(view)===true;
     const maxEye={width:v.width,height:v.height};
     this.renderContent(view,frame,scene,{framebuffer,viewport:v,depthTest,maxEye});
     gl.depthMask(true);gl.disable(gl.SCISSOR_TEST);gl.disable(gl.BLEND);gl.bindVertexArray(null);
    }finally{
     delete view._fusionScissor;
     this._fusionModeOverride=null;
    }
   }else{
    eyes=super.render({...frame,planes:scene.guides},scene,framebuffer);
   }
   if(this.premiere&&this.stage?.warmed&&(this.motionFrames[0]?.actor.renderer.lastDrawStats.drawn||scene.cinemaLobby&&this.stage.pipelinePrimedKeys.size>0))
    this.stage.primed=true;
   return eyes;
  }
  finally{if(sampled)this.qualityTimer.end();}
 }

 renderWaitingPanel(frame,scene,fb){
  this.motionFrames=[];
  this.layerPixels=frame.framebufferWidth*frame.framebufferHeight;
  const gl=this.gl,label=scene.state.arrival.label;
  const model=scaled(scene.panel,...scene.panelSize,1);
  const opaqueBlack=this.opaqueBackground(scene);
  let eyes=0;
  for(const view of frame.views){
   const v=view.viewport;
   if(!v||v.width<=0||v.height<=0)continue;
   // The native HUD uses texture unit 0 only. No Three state or XR target is retained.
   bindNative(gl,fb,v,this.vao);
   if(!eyes){
    if(this.waitingPanel!==label)this.lastHud=null;
    if(!scene.focusPanel||this.waitingPanel!==label)this.updateHud(scene.state);
    this.waitingPanel=label;
   }
   gl.clearColor(0,0,0,opaqueBlack?1:0);
   gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
   frame.evidence?.step('clear');
   gl.disable(gl.DEPTH_TEST);gl.depthMask(false);
   this.drawTexture(this.hudTexture,multiply(view.projection,view.viewMatrix),model);
   frame.evidence?.eye(view.eye);eyes++;
  }
  gl.depthMask(true);gl.disable(gl.SCISSOR_TEST);gl.disable(gl.BLEND);gl.bindVertexArray(null);
  return eyes;
 }

 opaqueBackground(scene){
  if(this.desktopTarget||this.blendMode==='additive'||scene.isInVr===false||scene.lens?.opacity>0)return false;
  if(scene.focusPanel)return this.blendMode==='opaque';
  if(this.premiere&&(scene.state.arrival||scene.blackout))return true;
  const {stageState,environment}=scene;
  if(this.stage){
   // The stage edge can be fully visible while the rest of the house is still fading in.
   return this.stage.warmed&&stageState?.target>=.999&&stageState.reveal>=.999&&(stageState.house??1)>=.999;
  }
  if(!environment||environment.id==='mr')return !!scene.virtual;
  return !this.stagePending&&environment.reveal>=.999;
 }

 clear(framebuffer,opaque){
  super.clear(this.stage&&this.desktopTarget?this.desktopTarget.stageFramebuffer:framebuffer,opaque);
 }

 beforeRender(frame,scene){
  this.motionFrames=[];
  if(this.budget)this.actorScale=this.budget.update(frame,scene);
  this.renderScene=scene;
  this.renderTime=frame.time;
  if(!this.stage&&!this.stagePending)this.vrEnvironment.sync(scene.environment);
  this.virtualHands.setSkin(scene.handSkin);
  const envCube=this.vrEnvironment.status==='ready'&&this.vrEnvironment.activeId===scene.environment?.id?this.vrEnvironment.activeTexture:null;
  this.virtualHands.setEnvironment(scene.environment,envCube);
  if(scene.openingPreview&&!this.previewTexture){
   const canvas=document.createElement('canvas');canvas.width=1024;canvas.height=800;
   paintOpening(canvas.getContext('2d'),{opening:true,presentation:true});
   this.previewTexture=this.texture(canvas);
  }
  const waiting=scene.state.opening&&scene.state.menu==='show'&&!scene.state.roomWait&&scene.state.showAssetsReady!==false&&(scene.display.phase==='hidden'||scene.display.phase==='statue');
  const showHands=scene.virtualHand||scene.wantsVirtualHands;
  this.virtualHands.prepare(showHands||waiting,showHands&&!waiting?scene.handInputs:[]);
  this.demoFeedback=null;
  const hand=this.virtualHands.meshes.get('left');
  if(waiting&&scene.state.guide&&hand){
   const scale=scene.panelSize[0]/OPENING_SIZE[0];
   const guideOrigin=multiply(scene.panel,translated(0,.225-.505*scale,1.24));
   this.demoFeedback=animateDemonstration(hand,guideOrigin,scene.state.guide);
   this.virtualHands.active.push(hand);
  }
  const {phase,progress,transition}=scene.display;
  const spreadTransition=transition?.id==='spread'&&phase!=='statue'&&phase!=='awakening';
  this.spreadEffect=spreadTransition?{...sceneSpreadBounds(scene),progress:effectProgress(scene.display)}:null;
  if(!scene.motions.length)return;
  const view=inverseRigid(frame.viewerMatrix);
  const playing=(phase==='visible'||phase==='awakening')&&scene.playbackRate!==0;
  const clock=scene.clock?.time??(frame.time??0)/1000;
  const chargePull=scene.snapFeedback?.phase==='charging'?scene.snapFeedback.progress:scene.snapFeedback?.phase==='ready'?1:0;
  for(const motion of scene.motions){
   const actor=this.motions.get(motion.token);
   if(!actor)continue;
   actor.playbackRate=scene.playbackRate??1;
   if(motion===scene.motions[0])frame.evidence?.target(actor.metrics);
   // During a cold swap, the director still owns the paused time while
   // the outgoing GL host has already been released.
   if(scene.stageState||this.stage?.production)actor.setExternalClock(scene.actorTime??null);
   if(transition?.id!=='ash')this.ashOrigins.delete(actor);
   if(actor.playing!==playing){actor.playing=playing;actor.suspend();}
   const {anchor,height,yaw,surface}=motion.transform;
   if(progress===0&&phase!=='statue'&&phase!=='awakening'&&!(this.premiere&&!this.stage?.primed)){
    actor.prewarmFrame?.(view,anchor,height,yaw,frame.time,surface,'upright');
    continue;
   }
   // After the one-frame pipeline prime, skip drawing an invisible actor across
   // standby and the prologue; prewarm keeps frame 0 sorted without GPU overdraw.
   if(this.premiere&&this.stage?.primed&&scene.stageState?.grade&&(scene.entryOpacity??1)<=.0005){
    actor.prewarmFrame?.(view,anchor,height,yaw,frame.time,surface,'upright');
    continue;
   }
   const scan=motion.scanProgress??1;
   const animation=actor.prepareFrame(view,anchor,height,yaw,frame.time,surface,'upright',transition?scan:1);
   if(animation){
    if(phase==='statue'){
     animation.fx={mode:FX_MODE_STATUE,progress:1,clock,pull:chargePull,worldOrigin:scene.snapFeedback?.position??[anchor.x,anchor.y+height*.6,anchor.z]};
    }else if(phase==='awakening'){
     animation.fx={mode:FX_MODE_AWAKEN,progress,clock,worldOrigin:scene.awakenOrigin??[anchor.x,anchor.y+height*.55,anchor.z]};
    }else if(transition?.id==='ash'){
     const {model,local,sampledGeometry}=animation,{sourceUp,referenceHeight}=actor.config;
     let cached=this.ashOrigins.get(actor);
     if(cached?.transition!==transition){
      cached={transition,origin:estimateAshOrigin(sampledGeometry,local,actor.config)};
      this.ashOrigins.set(actor,cached);
     }
     const scale=Math.hypot(model[0],model[1],model[2]);
     const wind=[0,4,8].map(i=>(model[i]*.866-model[i+2]*.5)/scale);
     animation.ash={progress:effectProgress(scene.display),origin:cached.origin,wind,up:sourceUp,height:referenceHeight};
    }else if(transition?.mode===FX_MODE_SPREAD)animation.fx={mode:FX_MODE_SPREAD,progress:effectProgress(scene.display),clock,spread:this.spreadEffect};
    else if(transition?.mode)animation.fx={mode:transition.mode,progress:effectProgress(scene.display),clock};
    else if(!transition&&scan<1)animation.fx={mode:PALM_SCAN_MODE,progress:scan,clock};
    // Keep the entire silhouette during show openings. The original eight
    // asset effects retain their own reveal and scan behaviour.
    else if(scene.opening)animation.opacity*=progress*progress;
    else animation.revealProgress=progress;
    if(scene.lens?.mode>0)animation.lens=scene.lens;
    if(scene.stageLight?.enabled)animation.stageLight=scene.stageLight;
    this.stage?.box?.grounding?.apply(scene,actor,animation,motion,motion===scene.motions[0]);
    if(this.premiere&&scene.stageState?.grade){
     animation.opacity*=scene.entryOpacity??1;
     const {actorFx,fxProgress}=scene.clock;
     if(scene.stageState.theatreCues){
      animation.fx=null;
      animation.revealProgress=1;
     }
     if(actorFx){
      const mode={gather:FX_MODE_GATHER,statue:FX_MODE_STATUE,awaken:FX_MODE_AWAKEN,dissolve:FX_MODE_ASCEND}[actorFx];
      const phase=actorFx==='statue'?(scene.evaluated?.statueSweep??fxProgress):fxProgress;
      animation.fx={mode,progress:phase,clock,worldOrigin:[anchor.x,anchor.y+height*.18,anchor.z]};
     }
     if(!actorFx&&scan<1)animation.fx={mode:PALM_SCAN_MODE,progress:scan,clock};
     animation.stageLight=this.stage?.id==='empty'?{strength:0}:
      {...(animation.stageLight??{strength:.1}),...scene.stageState.grade,
       premiere:scene.intro.reducedMotion?2:1,touch:scene.interaction.touch};
    }
    // Prime the actual actor variant, including Float resolve and stamp, at
    // zero opacity before exposing the first audio clock sample.
    if(this.premiere&&this.stage&&!this.stage.primed){animation.opacity=0;animation.fx=null;}
    this.motionFrames.push({primary:motion===scene.motions[0],actor,animation,position:[anchor.x,anchor.y+height*.5,anchor.z]});
   }
  }
 }

 renderBackground(view,frame,scene,fb){
  if(!this.overlaysPrimed&&view?.viewport?.width>0&&view?.viewport?.height>0){
   this.prewarmOverlays(fb,view);
  }
  this.activeFusionMode=this._resolveFusionMode(scene);
  this._stageFinishedInBg=false;
  if(!this.stage){
   if(!this.stagePending)this.vrEnvironment.draw(view,scene.environment,frame.time,this.blendMode==='alpha-blend'?scene.lens:null);
   return;
  }
  const target=this.desktopTarget;
  const unifiedHdr=!!(target?.hdr&&this.activeFusionMode>=1);
  if(this.reflectionOptics&&this.stage.active&&this.stage.warmed&&this.stage.box.setReflection){
   const tex=this.eyeReflections?.get(view);
   this.stage.box.setReflection(tex?this.stage.borrowReflection(tex):null);
  }
  if(this.stage.active&&this.stage.warmed&&this.stage.borrowActorShadow){
   this.stage.borrowActorShadow(this.activeFusionMode>=1?this.actorShadowPayload:null);
  }
  const stageFb=target?.stageFramebuffer??fb;
  this.stage.draw('A',view,stageFb,!!target?.hdr);
  frame.evidence?.step('A');
  if(!unifiedHdr){
   target?.finishStage(this._desktopFinishOptions(scene,view._fusionScissor));
   this._stageFinishedInBg=true;
  }
  const activeFb=unifiedHdr?stageFb:fb;
  this.stage.native(1,activeFb,view,this.vao);
  if(this.stage.active&&this.stage.warmed&&this.stage.box?.drawNativeBackground){
   this.stage.box.drawNativeBackground(this.gl,view,activeFb);
   this.stage.native(1,activeFb,view,this.vao);
  }
 }

 renderOpaque(view){
  const consoles=this.consoles.drawOpaque(view,this.renderScene,this.renderTime);
  const hands=!this.virtualHands.transparent&&this.virtualHands.draw(view);
  const hasOpaqueDepth=!!(this.stage?.hasOpaqueDepth||consoles||hands);
  return hasOpaqueDepth;
 }

 renderContent(view,frame,scene,target){
  const unifiedHdr=!!(this.stage&&this.desktopTarget?.hdr&&this.activeFusionMode>=1&&!this._stageFinishedInBg);
  const contentTarget=unifiedHdr?{...target,framebuffer:this.desktopTarget.stageFramebuffer,linearOutput:true,
   sceneDepthTexture:this.desktopTarget.depthTexture,scissor:view._fusionScissor??target.viewport}:
   {...target,sceneDepthTexture:this.desktopTarget?.depthTexture??null,...(view._fusionScissor?{scissor:view._fusionScissor}:{})};
  this.activeFusionPacket=this._buildFusionPacket(view,scene,this.activeFusionMode,unifiedHdr);
  if(this.activeFusionPacket)contentTarget.fusion=this.activeFusionPacket;
  const vp=multiply(view.projection,view.viewMatrix);
  if(!this.stage)this.stageLighting.drawFloor(vp,scene.motions,scene.stageLight);
  this.overlayDrawCalls=this.stageEffects.timedDecal(vp,scene.motions[0]?.transform,scene.timedDecal);
  this.stageEffects.draw(view,scene.motions,scene.display.transition,effectProgress(scene.display));
  this.telekinesis.drawFloor(vp,scene.telekinesis,frame.time,false);
  this.portals.draw(vp,frame.viewerMatrix,scene.portals,scene.portalPreview,frame.time,scene.portalHighlight,scene.exitingPortals,scene.portalGlobalReveal??1);
  const hand=scene.joints?{joints:scene.joints,color:scene.handActive?[.76,.95,.38]:[.35,.87,.93]}:null;
  const progress=scene.display.phase==='statue'||scene.display.phase==='awakening'?1:scene.display.progress;
  const visibleProps=progress>0?portalRenderInstances(scene.instances,scene.portals):[];
  const instances=[...scene.tables,...visibleProps];
  if(scene.tablePreview)instances.push(scene.tablePreview);
  contentTarget.accumulation=scene.stageState?.accumulation??this.accumulation;
  if(this.desktopTarget?.msaaFb&&contentTarget.accumulation==='float')contentTarget.resolveDepth=true;
  if(this.budget&&contentTarget.accumulation!=='direct')contentTarget.actorScale=this.actorScale;
  const layer=this.propLayer;
  const drawProps=(items,joints)=>this.objects.draw(view.projection,view.viewMatrix,items,joints,contentTarget,progress,scene.lens,this.spreadEffect,layer);
  if(!this.motionFrames.length)drawProps(instances,hand);
  else if(layer&&this.motionFrames.length===1&&instances.length){
   const {position:[x,y,z]}=this.motionFrames[0],m=layer.viewer;
   layer.depth=m[2]*x+m[6]*y+m[10]*z+m[14];
   layer.behind=true;drawProps(instances,hand);
   this.drawActor(view,this.motionFrames[0],contentTarget,frame.evidence);
   layer.behind=false;drawProps(instances,hand);
  }else this.drawLayers(view,instances,hand,contentTarget,drawProps,frame.evidence);
  if(this.stage){
   const primary=this.motionFrames[0],state=scene.stageState;
   if(this.premiere&&primary?.primary&&state?.opticsV2?.coreDepth&&(this.stage.box?.wrapParticles||!this.stage.primed)&&
      ((this.desktopTarget&&!this.picoPreview)||primary.actor.renderer.lastDrawStats.floatAccum)){
    primary.actor.drawView(view.projection,view.viewMatrix,primary.animation,{...contentTarget,pass:'depth'});
   }
   this.stage.draw('C',view,contentTarget.framebuffer,unifiedHdr);
   frame.evidence?.step('C');
   this.stage.native(3,contentTarget.framebuffer,view,this.vao);
  }
  const dust=this.stage?scene.ambientDust:scene.stageLight;
  const drawDust=dust?.enabled&&scene.motions.length>0&&!(scene.stageState?.adaptive?.level>=2);
  const drawConsoles=scene.consoles?.length>0||!!scene.consolePreview;
  if(drawDust||scene.lens?.mode>0||drawConsoles){
   const gl=this.gl,v=view.viewport;
   gl.bindFramebuffer(gl.FRAMEBUFFER,contentTarget?.framebuffer??null);
   gl.viewport(v.x,v.y,v.width,v.height);
   if(contentTarget.scissor){gl.enable(gl.SCISSOR_TEST);gl.scissor(contentTarget.scissor.x,contentTarget.scissor.y,contentTarget.scissor.width,contentTarget.scissor.height);}
   gl.bindVertexArray(this.vao);gl.depthMask(false);gl.enable(gl.BLEND);
   gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
   if(contentTarget?.depthTest)gl.enable(gl.DEPTH_TEST);else gl.disable(gl.DEPTH_TEST);
   if(drawConsoles)this.consoles.drawOverlay(vp,frame.viewerMatrix,scene,frame.time);
   if(drawDust){
    const playing=(scene.display.phase==='visible'||scene.display.phase==='awakening')&&scene.playbackRate!==0;
    const light=this.stage?{...dust,clock:scene.evaluated?.tide?.flowTime??scene.clock.time}:dust;
    this.overlayDrawCalls+=this.stageLighting.drawDust(vp,frame.viewerMatrix,scene.motions,light,!!this.stage||playing);
   }
   if(scene.lens?.mode>0)this.lensOverlay.draw(vp,scene.lens);
  }
  if(this.virtualHands.transparent)this.virtualHands.draw(view,true);
  if(unifiedHdr){
   this.desktopTarget.finishStage(this._desktopFinishOptions(scene,view._fusionScissor));
  }
 }

 drawActor(view,layer,target,evidence){
  const {actor,animation,primary}=layer;
  const wrap=primary&&this.desktopTarget?.lightWrap;
  const before=actor.metrics?.drawnFrames;
  actor.drawView(view.projection,view.viewMatrix,animation,wrap?{...target,wrap}:target);
  if(evidence&&primary&&actor.metrics.drawnFrames>before){
   const stats=actor.renderer.lastDrawStats;
   const index=stats.programKind==='anchor'?actor.renderer.anchorEngine?.expandedFrameIndex:stats.orderMeta?.frameIndex;
   evidence.draw(view.eye,index>=0?index:null);
  }
 }

 drawLayers(view,instances,hand,target,drawProps,evidence){
  const m=view.viewMatrix,depth=([x,y,z])=>m[2]*x+m[6]*y+m[10]*z+m[14];
  const layers=[...this.motionFrames,...instances.map(instance=>{
   if(instance.fixedPose)return {instance,position:instance.fixedPose.slice(12,15)};
   const {x,y,z}=instance.body.translation();return {instance,position:[x,y,z]};
  })];
  if(hand)layers.push({hand,position:hand.joints[0]??hand.joints.find(Boolean)});
  layers.sort((a,b)=>depth(a.position)-depth(b.position));
  let props=[],activeHand=null;
  for(const layer of layers){
   if(layer.instance)props.push(layer.instance);
   else if(layer.hand)activeHand=layer.hand;
   else{
    drawProps(props,activeHand);props=[];activeHand=null;
    this.drawActor(view,layer,target,evidence);
   }
  }
  drawProps(props,activeHand);
 }

 suspend(){this.qualityTimer?.clear();for(const actor of this.motions.values())actor.suspend();}

 diagnosticsSnapshot(){
  const motions=[],devices=new Set();
  for(const actor of this.motions.values()){
   const m=actor.metrics||{},sequence=actor.sequenceState?.();
   const device=actor.renderer?.device;
   const includeShared=!this.premiere&&!devices.has(device);
   if(device&&!actor.renderer.disposed)devices.add(device);
   motions.push({
    contentId:m.contentId,ready:m.ready,loading:m.loading,stage:m.loadingStage,
    frame:m.currentFrame,frameCount:m.frameCount,points:m.points,anchors:m.anchors,
    ledger:actor.renderer?.getMemoryLedger?.(includeShared),mlpExpandMs:m.mlpExpandMs,mlpAppearanceMs:m.mlpAppearanceMs,
    pool:m.poolTopology,slots:sequence?.slots,lastAllocation:sequence?.lastAllocation,
    queue:sequence?.queue,prepare:sequence?.prepare,stats:sequence?.stats,clockTarget:sequence?.clockTarget,
    float:actor.renderer?.lastDrawStats?.floatAccum,depthProbe:actor.renderer?.depthProbe,
    accumAllocations:actor.renderer?.accumAllocations,gpuMiB:m.gpuTextureMiB,sortMs:m.sortMs,drawnFrames:m.drawnFrames,
    error:m.error,recoveries:m.recoveries,
   });
  }
  const stage=this.stage?.diagnostics();
  const actorBytes=motions.reduce((n,m)=>n+(m.ledger?.totalAllocatedBytes??0),0);
  const propBytes=this.objects?.getMemoryLedger?.().totalAllocatedBytes??0;
  const stageBytes=stage?.ledger?.totalAllocatedBytes??0;
  const desktopBytes=this.desktopTarget?.ledger?.totalAllocatedBytes??0;
  const layerPixels=this.desktopTarget?0:this.layerPixels||0;
  const probe=motions.find(m=>m.depthProbe)?.depthProbe;
  // Estimate a single external color + depth surface. Swap-chain length,
  // compositor, UI textures and private driver allocations are unknown.
  const layerDepth=probe?.depth===16?2:probe?.depth===32&&probe.stencil?8:4;
  const externalLayerEstimate=layerPixels*(4+layerDepth);
  const sharedDeviceBytes=this.premiere?[...devices].reduce((sum,d)=>sum+d.sharedDeviceBytes,0):0;
  const trackedBytes=actorBytes+propBytes+stageBytes+desktopBytes+sharedDeviceBytes;
  return {
   ledger:{actorBytes,propBytes,stageBytes,desktopBytes,trackedBytes,externalLayerEstimate,
    ...(this.premiere?{sharedDeviceBytes,
      loadPeakEstimate:trackedBytes+Math.max(0,(stage?.ledger?.loadPeakBytes??0)-stageBytes)}:{})},
   stage,stagePending:!!this.stagePending,
   adaptive:this.qualityTimer&&this.renderScene?.stageState?.adaptive?
    {...this.renderScene.stageState.adaptive,timer:this.qualityTimer.snapshot()}:null,
   glLost:!!this.gl?.isContextLost?.(),
   modelQuality:this.modelQuality,actorScale:this.actorScale,
   floatAccum:this.motionFrames?.[0]?.actor.renderer?.lastDrawStats?.floatAccum??motions[0]?.float??null,
   overlayDrawCalls:this.overlayDrawCalls??0,
   objectSplats:this.showSplats??this.objects?.getMemoryLedger().atlasPoints??0,
   objectSorts:this.propLayer?.sorts??0,objectSortMs:this.propLayer?.sortMs??0,
   objectAtlasSplats:this.objects?.getMemoryLedger().atlasPoints??0,
   objectAssets:this.objects?.assets?.size??0,
   vrEnv:{
    status:this.vrEnvironment?.status,activeId:this.vrEnvironment?.activeId,
    loadingId:this.vrEnvironment?.loadingId,faceSize:this.vrEnvironment?.loadedFaceSize??0,
    error:this.vrEnvironment?.error,
   },
   virtualHands:this.virtualHands?.status,
   overlaysPrimed:this.overlaysPrimed,primedOverlayCount:this.primedOverlayCount,
   motions,
  };
 }

 // Compile real Vulkan/Adreno VkPipelines for every native overlay effect once
 // on the first real XR framebuffer using a 1x1 scissor + real RGBA colorMask,
 // then clear that 1x1 corner pixel. Link-only ensureProgram() is NOT enough on
 // Adreno ANGLE/Vulkan because vkCreateGraphicsPipelines runs on first gl.draw*.
 prewarmOverlays(fb,view){
  const gl=this.gl,v=view.viewport;
  const vp=multiply(view.projection,view.viewMatrix);
  const viewer=view.matrix;
  const eye=[viewer[12],viewer[13],viewer[14]];
  const fwd=[-viewer[8],-viewer[9],-viewer[10]];
  const at=[eye[0]+fwd[0]*1.2,eye[1]+fwd[1]*1.2,eye[2]+fwd[2]*1.2];
  const left=[at[0]-.15,at[1],at[2]],right=[at[0]+.15,at[1],at[2]];
  gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
  gl.viewport(v.x,v.y,1,1);
  gl.enable(gl.SCISSOR_TEST);
  gl.scissor(v.x,v.y,1,1);
  gl.bindVertexArray(this.vao);
  gl.colorMask(true,true,true,true);
  gl.disable(gl.CULL_FACE);
  gl.enable(gl.BLEND);
  gl.depthMask(false);
  let primed=0;
  try{
   // 1. Depth-tested overlays (portals & telekinesis floor ring).
   gl.enable(gl.DEPTH_TEST);
   gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
   const dummyPortal={center:at,normal:[-fwd[0],-fwd[1],-fwd[2]],right:[viewer[0],viewer[1],viewer[2]],up:[viewer[4],viewer[5],viewer[6]],radius:.4,reveal:1,id:'a'};
   this.portals.draw(vp,viewer,{a:dummyPortal,b:null},null,0,null,[],1);
   primed++;
   this.telekinesis.drawFloor(vp,{anchor:{x:at[0],y:at[1]-.5,z:at[2]},phase:'active',strength:.5,height:1.6,yaw:0},0,false);
   primed++;
   // 2. Non-depth-tested overlays (snapCharge, snapImpact additive, realityRip additive, palmMenu, telekinesis palm).
   gl.disable(gl.DEPTH_TEST);
   gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
   this.snapCharge.draw(vp,viewer,{phase:'charging',progress:.5,position:at},0);
   primed++;
   this.snapImpact.draw(vp,viewer,{origin:at,target:at,floorY:0,kind:'summon',startTime:0},80);
   primed++;
   this.realityRip.draw(vp,viewer,{left,right,center:at,progress:.5,burst:.2,primeRatio:1},true,0);
   primed++;
   this.palmMenuButton.draw(vp,viewer,{position:at,radius:.05,open:1,proximity:0,pulse:.5},true);
   primed++;
   this.telekinesis.drawPalm(vp,viewer,{palm:at,phase:'active',strength:.5},0);
   primed++;
   if(this.premiere){
    super.drawRay(vp,{viewerMatrix:viewer},{origin:eye,direction:fwd,end:at,hit:true,kind:'controller'});
    primed++;
   }
  }finally{
   gl.colorMask(true,true,true,true);
   gl.depthMask(true);
   gl.clearColor(0,0,0,0);
   gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
   gl.viewport(v.x,v.y,v.width,v.height);
   gl.scissor(v.x,v.y,v.width,v.height);
   gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
   gl.depthMask(false);
   this.overlaysPrimed=true;
   this.primedOverlayCount=primed;
  }
 }

 renderOverlay(vp,frame,scene){
  if(scene.openingPreview){
   const {pose,scale}=scene.openingPreview,[width,height]=openingSize(scale);
   this.drawTexture(this.previewTexture,vp,scaled(pose,width,height,1),.85);
  }
  this.snapImpact.draw(vp,frame.viewerMatrix,scene.snapImpact,frame.time);
  this.snapCharge.draw(vp,frame.viewerMatrix,scene.snapFeedback??this.demoFeedback,frame.time);
  this.realityRip.draw(vp,frame.viewerMatrix,scene.realityRip,scene.isInVr,frame.time);
  this.palmMenuButton.draw(vp,frame.viewerMatrix,scene.palmMenu,scene.state.presentation);
  this.telekinesis.drawPalm(vp,frame.viewerMatrix,scene.telekinesis,frame.time);
 }

 drawRay(vp,frame,ray){
  if(this.premiere){super.drawRay(vp,frame,ray);return;}
  this.handGuide??=new XRHandGuide(this);
  this.handGuide.draw(vp,frame.viewerMatrix,ray);
 }

 dispose(){
  this.disposed=true;
  this.prefetch?.source.abort();this.prefetch=null;
  this.actorShadowEngine?.dispose();this.actorShadowEngine=null;this.actorShadowPayload=null;
  this.unloadStage();
  for(const id of this.motions?.keys()??[])this.releaseMotion(id);
  this.consoles?.dispose();this.vrEnvironment?.dispose();this.virtualHands?.dispose();this.objects?.dispose();
  super.dispose();
 }
}
