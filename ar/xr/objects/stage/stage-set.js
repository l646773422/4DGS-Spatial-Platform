import * as T from '../../../vendor/three/build/three.module.min.js';
import {pointCaps,punchPass} from './lens.js';
import {createPillRenderer} from './pill-renderer.js';
import {buildStudio} from './studio-set.js';
import {buildCinemaHall} from './cinema-hall.js';
import {stageDetail} from './detail.js';
import {stageExperiments} from './experiments.js';
import {writeRitual} from './opening-rituals.js';
import {createActorShadowUniforms} from './actor-shadow-glsl.js';

export const BUILDERS=Object.freeze({
 'prism-nova':async()=>(await import('./prism-nova.js')).buildNova,
 'celestial-pavilion':async()=>(await import('./celestial-pavilion.js')).buildPavilion,
 'abyssal-aurora':async()=>(await import('./abyssal-aurora.js')).buildAbyss,
 'cyber-observatory':async()=>(await import('./cyber-observatory.js')).buildObservatory,
 'neon-arena':async()=>(await import('./neon-arena.js')).buildArena,
 'snow-sunrise-16k':async()=>(await import('./snow-sunrise-16k.js')).buildSnowSunrise,
 'snowfield-sunrise':async()=>(await import('./snowfield-sunrise.js')).buildSnowfield,
 'steppe-horizon':async()=>(await import('./steppe-horizon.js')).buildSteppe,
 'dunhuang-grotto':async()=>(await import('./dunhuang-grotto.js')).buildDunhuang,
 'panorama-meadow':async()=>(await import('./panorama-meadow.js')).buildPanoramaMeadow,
 'basketball-arena':async()=>(await import('./basketball-arena.js')).buildBasketballArena,
 'cycles-alpine':async()=>(await import('./cycles-alpine.js')).buildCyclesAlpine,
 'splat-stage':async()=>(await import('./splat-stage.js')).buildSplatStage,
 'cinema-dome':async()=>(await import('./cinema-dome.js')).buildCinemaDome,
 'bistro-plaza':async()=>(await import('./bistro-plaza.js')).buildBistroPlaza,
 'royal-palace-3d':async()=>(await import('./depth-panorama-stage.js')).buildRoyalPalace3D,
 'mirrored-hall-3d':async()=>(await import('./depth-panorama-stage.js')).buildMirroredHall3D,
 'sponza-courtyard':async()=>(await import('./sponza-courtyard.js')).buildSponzaCourtyard,
 'xiata-valley':async()=>(await import('./xiata-valley.js')).buildXiataValley,
 'yangshuo-karst':async()=>(await import('./spatial-env-stage.js')).createSpatialEnvBuilder('yangshuo-karst'),
 'xiata-ancient-path':async()=>(await import('./spatial-env-stage.js')).createSpatialEnvBuilder('xiata-ancient-path'),
 'art-gallery':async()=>(await import('./spatial-env-stage.js')).createSpatialEnvBuilder('art-gallery'),
 'heidu-mountain':async()=>(await import('./spatial-env-stage.js')).createSpatialEnvBuilder('heidu-mountain'),
 'coastal-retreat':async()=>(await import('./spatial-env-stage.js')).createSpatialEnvBuilder('coastal-retreat'),
 'beachfront-cinema':async()=>(await import('./spatial-env-stage.js')).createSpatialEnvBuilder('beachfront-cinema'),
 'madagascar-island':async()=>(await import('./spatial-env-stage.js')).createSpatialEnvBuilder('madagascar-island'),
 'seychelles-beach':async()=>(await import('./spatial-env-stage.js')).createSpatialEnvBuilder('seychelles-beach'),
 'minimalist-black':async()=>(await import('./spatial-env-stage.js')).createSpatialEnvBuilder('minimalist-black')
});

function inventory(scenes,assets,spectacle,generated){
 const owned=o=>assets?.owns(o);
 const geometry=new Set(),arrays=new Set(),materials=new Set(),images=new Set();
 for(const resource of generated)images.add(resource.isWebGLRenderTarget?resource.texture:resource);
 function visit(o){
  if(spectacle?.owns(o))return;
  if(o.geometry)geometry.add(o.geometry);
  if(o.instanceMatrix)arrays.add(o.instanceMatrix.array);
  if(o.instanceColor)arrays.add(o.instanceColor.array);
  for(const m of Array.isArray(o.material)?o.material:[o.material]){
   if(!m||materials.has(m))continue;
   materials.add(m);
   for(const t of Object.values(m))if(t?.isTexture&&!t.isRenderTargetTexture)images.add(t);
   for(const u of Object.values(m.uniforms||{}))if(u?.value?.isTexture&&!u.value.isRenderTargetTexture)images.add(u.value);
  }
 }
 for(const scene of scenes)scene.traverse(visit);
 for(const g of geometry){
  for(const a of [...Object.values(g.attributes),g.index])if(a?.array)arrays.add(a.array);
 }
 const geometryBytes=Array.from(arrays).reduce((n,a)=>n+a.byteLength,0);
 // glTF can produce several sampler wrappers for the same KTX source.
 // r170 allocates one GL texture for identical source and sampler state.
 const storage=new Map();
 let textureBytes=0,ktx2Bytes=0;
 for(const t of images){
  const signature=[t.wrapS,t.wrapT,t.wrapR,t.magFilter,t.minFilter,t.anisotropy,t.internalFormat,t.format,
   t.type,t.generateMipmaps,t.premultiplyAlpha,t.flipY,t.unpackAlignment,t.colorSpace].join(',');
  if(!storage.has(t.source))storage.set(t.source,new Set());
  const variants=storage.get(t.source);
  if(variants.has(signature))continue;
  variants.add(signature);
  if(t.mipmaps?.length){
   const bytes=t.mipmaps.reduce((s,m)=>s+(m.data?.byteLength??0),0);
   textureBytes+=bytes;
   if(t.isCompressedTexture)ktx2Bytes+=bytes;
  }else if(t.isCubeTexture){
   textureBytes+=Math.ceil((t.userData.faceSize??t.image[0].width)**2*6*4*(t.generateMipmaps?4/3:1));
  }else if(t.image){
   const channels=t.isRenderTargetTexture&&t.format===T.RGFormat?2:4;
   const scalar=t.isRenderTargetTexture&&t.type===T.HalfFloatType?2:1;
   const bytes=t.image.data?.byteLength??t.image.width*t.image.height*channels*scalar;
   textureBytes+=Math.ceil(bytes*(t.generateMipmaps?4/3:1));
  }
 }
 return {geometryBytes,textureBytes,ktx2Bytes,textureAllocations:[...storage.values()].reduce((n,v)=>n+v.size,0),dispose(){
  for(const s of scenes)s.traverse(o=>{if(o.isInstancedMesh&&!owned(o))o.dispose();});
  for(const m of materials)if(!owned(m))m.dispose();
  for(const g of geometry)if(!owned(g))g.dispose();
  for(const t of images)if(!owned(t)&&!t.isRenderTargetTexture){t.dispose();t.image?.close?.();}
  for(const resource of generated)if(resource.isWebGLRenderTarget)resource.dispose();
 }};
}

export async function buildSet(id,renderer,signal,{desktop=false,config}={}){
 const A=new T.Scene(),C=new T.Scene();
 const back=new T.Group(),front=new T.Group();
 A.add(back);C.add(front);
 const uniforms={
  viewport:{value:new T.Vector4()},inverseProjection:{value:new T.Matrix4()},
  radius:{value:0},center:{value:new T.Vector3()},axis:{value:new T.Vector3()},
  theatreCues:{value:new T.Vector4(1,1,1,1)},stageDetail:{value:1},
  clock:{value:0},beat:{value:0},gain:{value:1},base:{value:new T.Vector2()},
  uRitual:{value:new T.Vector4(0,0,0,0)},
  dancerMap:{value:null},dancerGain:{value:0},
  ...createActorShadowUniforms(T)
 };
 if(id==='prism-nova'||id==='cyber-observatory')uniforms.pointCaps=pointCaps(desktop?null:renderer.getContext());
 const punch=punchPass(uniforms);
 let pill,guide;
 let set,assets,opening,spectacle,mixer,relic,widgets;
 const premiere=config?.profile==='premiere-v2';
 if(premiere)Object.assign(uniforms,{
  floorLight:{value:0},replySide:{value:0},waterArc:{value:new T.Vector3()},downbeat:{value:6},
  stageNormals:{value:false},responseAge:{value:-1},shortForm:{value:new T.Vector4()}
 });
 const experiments=stageExperiments(undefined,id);
 // A load may be cancelled before generated maps reach a material. Register
 // them immediately and deduplicate with the normal inventory on both exits.
 const generated=new Set();
 const own=resource=>{generated.add(resource);return resource;};
 const layers={A,C,back,front,uniforms,premiere,experiments,renderer,ownTexture:own,ownTarget:own};
 const scenes=[A,C,punch];
 try{
  if(id==='studio')set=buildStudio(layers);
  else if(id==='cinema-lobby')set=buildCinemaHall(layers,config);
  else{
   if(!Object.prototype.hasOwnProperty.call(BUILDERS,id))throw Error('Unknown stage '+id);
   const {loadSetAssets}=await import('./assets.js');
   signal.throwIfAborted();
   assets=await loadSetAssets(id,renderer,signal,premiere,{desktop,pmremWidth:config?.pmremWidth});
   signal.throwIfAborted();
   A.environment=assets.environment??null;
   if(!A.environment)back.add(new T.HemisphereLight(0xd2e1ff,0x47394c,1.2));
   back.add(assets.scene);
   const build=await BUILDERS[id]();
   signal.throwIfAborted();
   set=await build(layers,assets,signal);
   if((premiere||set.animationTime)&&assets.animations?.length){
    mixer=new T.AnimationMixer(assets.scene);
    for(const clip of assets.animations)mixer.clipAction(clip).play();
   }
   if(premiere){
    const {lotusLamp}=await import('../../premiere/lotus.js');
    relic=lotusLamp(A,C);
   }
   if(premiere&&config.programme){
    const {createSpectacle}=await import('../../premiere/spectacle.js');
    signal.throwIfAborted();
    // A plaque-only opening has no star flight. Changing entry mode reloads the set.
    spectacle=createSpectacle(layers,config.programme,{starSign:!config.opening?.plaqueOnly});
    const {createWidgets}=await import('./widgets.js');
    signal.throwIfAborted();
    widgets=createWidgets(back);
   }
   if(!premiere||config.opening){
    const {createOpening}=await import('./intro-set.js');
    signal.throwIfAborted();
    opening=await createOpening(layers,signal,premiere?config.opening:config);
   }
  }
  signal.throwIfAborted();
  if(!desktop&&premiere)guide=(await import('../../premiere/viewing-guide.js')).createViewingGuide(front);
  if(!desktop)pill=premiere?(await import('../../premiere/dock-renderer.js')).createDock(C):createPillRenderer(C);
 }catch(error){
  mixer?.stopAllAction();
  mixer?.uncacheRoot(assets.scene);
  assets?.dispose();
  inventory(scenes,assets,null,generated).dispose();
  throw error;
 }
 const resources=inventory(scenes,assets,spectacle,generated);
 const {geometryBytes,textureBytes}=resources;
 const environmentBytes=assets?.ledger?.pmremBytes??0;
 return {
  experiments,
  setReflection(map){
   uniforms.dancerMap.value=map;uniforms.dancerGain.value=map?1:0;
  },
  setActorShadow(payload){
   if(!payload){
    uniforms.uActorShadowEnabled.value=0;
    uniforms.uActorShadowSunTex.value=null;
    uniforms.uActorShadowBlur1.value=null;
    uniforms.uActorShadowBlur2.value=null;
    uniforms.uActorAoTex.value=null;
    set.onActorShadowActive?.(false);
    return;
   }
   uniforms.uActorShadowEnabled.value=payload.enabled||0;
   uniforms.uActorShadowSunTex.value=payload.sunMap;
   uniforms.uActorShadowBlur1.value=payload.blur1Map;
   uniforms.uActorShadowBlur2.value=payload.blur2Map;
   uniforms.uActorAoTex.value=payload.aoMap;
   uniforms.uActorShadowVP.value.fromArray(payload.sunVpLocal);
   uniforms.uActorShadowNadirBounds.value.fromArray(payload.nadirBounds);
   uniforms.uActorShadowFadeParams.value.fromArray(payload.fadeParams);
   uniforms.uActorShadowTint.value.fromArray(payload.tint);
   uniforms.uActorShadowParams.value.fromArray(payload.params);
   uniforms.uActorShadowGroundY.value=payload.groundY??0;
   set.onActorShadowActive?.((payload.enabled||0)>0.5);
  },
  stageShadowSource:set.stageShadowSource??null,
  ...(premiere?{mixer,spectacle,widgets}:{}),
  compileRoot:premiere?back:null,A,C,punch,name:assets?.entry?.name??(id==='cinema-lobby'?'星穹影院':id),cardInput:opening?.cardInput,cinemaLayout:set.cinemaLayout??null,grounding:set.grounding,shadow:set.shadow,drawNativeBackground:set.drawNativeBackground??null,hasOpaqueDepth:true,
  ledger:{get geometryBytes(){return geometryBytes+(spectacle?.bytes??0)+(widgets?.bytes??0);},textureBytes,environmentBytes,ktx2Bytes:resources.ktx2Bytes,textureAllocations:resources.textureAllocations,
   ...(premiere?{pmremWidth:assets?.ledger?.pmremWidth??0,decodedHdrBytes:assets?.ledger?.decodedHdrBytes??0,uploadedHdrBytes:assets?.ledger?.uploadedHdrBytes??0,
    loadPeakBytes:geometryBytes+textureBytes+(assets?.ledger?.peakPmremBytes??0)}:{}),
   peakPmremBytes:assets?.ledger?.peakPmremBytes??0,downloadBytes:assets?.ledger?.downloadBytes??0,
   environmentFallback:assets?.ledger?.environmentFallback??null,get totalAllocatedBytes(){return this.geometryBytes+textureBytes+environmentBytes;}},
  update(root,blend,options,time,scene){
   const {clock,stageState:state}=scene;
   // Shared by steady / reconstruction materials, sky, actors and air.
   // All variants compile in the host's normal cold passes, even at t=0.
   writeRitual(uniforms.uRitual.value,premiere&&experiments.ritual&&scene.ritualStage===id?id:null,clock.time,state);
   for(const group of [back,front]){
    group.position.fromArray(root.center);
    group.rotation.y=root.yaw;
   }
   const anchor=scene.motions[0]?.transform.anchor;
   if(anchor){
    const x=anchor.x-root.center[0],z=anchor.z-root.center[2];
    const c=Math.cos(root.yaw),s=Math.sin(root.yaw);
    uniforms.base.value.set(x*c-z*s,x*s+z*c);
   }else uniforms.base.value.set(0,0);
   uniforms.stageDetail.value=state.opticsV2?.detailPbr??stageDetail(state.adaptive?.level??0);
   if(premiere){
    uniforms.responseAge.value=state.age??-1;
    uniforms.downbeat.value=scene.line?.awakenAtSec??6;
    uniforms.floorLight.value=state.floorLight??0;
    uniforms.replySide.value=state.replySide==='left'?-1:state.replySide==='right'?1:0;
    if(state.waterArc)uniforms.waterArc.value.fromArray(state.waterArc);
    else uniforms.waterArc.value.set(0,0,0);
    uniforms.stageNormals.value=!!state.opticsV2?.normalMaps;
    uniforms.shortForm.value.set(state.opening??0,state.hold??0,state.climax??0,scene.intro.reducedMotion?.22:1);
   }
   mixer?.setTime(scene.intro?.reducedMotion?0:(set.animationTime?.(clock,state)??clock.stageTime));
   if(state.theatreCues)uniforms.theatreCues.value.fromArray(state.theatreCues);
   else uniforms.theatreCues.value.set(1,1,1,1);
   guide?.(scene.zone,time);
   uniforms.gain.value=state.light*(blend==='additive'?.12:1);
   uniforms.beat.value=clock.pulse;
   uniforms.clock.value=clock.time;
   pill?.update(scene.pill,blend,scene.opening);
   widgets?.update(scene);
   if(spectacle)this.wrapParticles=spectacle.update(scene,blend);
   opening?.update(root,scene,blend,premiere?(blend==='additive'?.42:1):uniforms.gain.value);
   // Fade the assembled set for instant, run the per-zone blueprint for
   // the other presets. Phase the house lights continuously through time 0.
   if(scene.opening&&!premiere){
    const opening=scene.opening;
    const performance={...scene,clock:{...clock,time:opening.time-opening.duration}};
    const build=opening.preset==='instant'?{...state,reveal:state.target}:state;
    set.update(build,performance,blend);
   }else set.update(state,scene,blend);
   const lampVisible=relic?.(scene.interaction,scene.intro?.reducedMotion);
   this.hasOpaqueDepth=!!lampVisible||back.visible||(scene.opening?.bookAlpha??0)>0;
  },
  eye(view,lens,inv){
   set.eye?.(view);
   const v=view.viewport;
   uniforms.viewport.value.set(v.x,v.y,v.width,v.height);
   uniforms.inverseProjection.value.copy(inv);
   uniforms.radius.value=lens?.radius??0;
   if(lens){
    uniforms.center.value.fromArray(lens.center);
    uniforms.axis.value.fromArray(lens.normal);
   }
  },
  dispose(){
   opening?.dispose?.();widgets?.dispose();spectacle?.dispose();set.dispose?.();
   mixer?.stopAllAction();
   mixer?.uncacheRoot(assets.scene);
   assets?.dispose();
   resources.dispose();
   for(const s of scenes)s.clear();
  }
 };
}
