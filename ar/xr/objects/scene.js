import {ObjectPhysics,poseMatrix} from '../../objects/physics.js';
import {add,sub,scale,norm,cross,unit} from '../../objects/hand-space.js';
import {hitPanel,pickPlane,multiply,point,translated,identity} from '../../spatial/math.js';
import {surfaceFromPlane} from '../../spatial/placement.js';
import {XRRoom,entryFloorPose,isTable,practicePlanes} from './room.js';
import {buttons,panelCovers,WIDTH,HEIGHT,PAGE_SIZE} from './panel.js';
import {measureFingers,graspExtension,graspContact,updateFlick,updateSnap,snapFeedback,GRASP_CLOSED,GRASP_OPEN} from './hand-interaction.js';
import {EFFECTS,effectFor} from './effects.js';
import {updatePalmMenu} from './menu-gesture.js';
import {updateTelekinesis} from './telekinesis-gesture.js';
import {TABLE_ID,TABLE_SLOTS,displayTablePose,tabletop,adjustTable} from './table.js';
import {CONSOLE_HEIGHT,consolePose,createConsole,adjustConsole,aimConsoleButton,updateConsoles} from './console.js';
import {RIP_POST_LENS_COOLDOWN_MS,updateRealityRip} from './reality-gesture.js';
import {STAGE_IDS,MAX_PROPS,capturePreset,presetOpeningPose,restorePreset} from './scene-preset.js';
import {OPENING_SCALE,openingPose,openingSize,plaquePose,snapDemonstration} from './curtain.js';
import {aimSceneAsset} from './asset-target.js';
import {PLAY_SPEED,DANCER_SIZE,REWIND_MS,joinedPalms,performanceTransform} from './performance.js';
import {SNAP_VACUUM_MS,createSnapImpact,snapImpactState,applySnapShockwave} from './snap-impact-effect.js';
import {portalFromSurface,portalFloating,quickDemoPortals,stepPortals,clearPortalSensors,nearPortal,aimPortal,startPortalGrab,followPortalGrab,advancePortalTransitions} from './portals.js';
import {LENS_SOURCES,computeLensPose} from './xray-lens.js';
import {LENS_MODES} from '../../gaussian-effects.js';
import {stageLightState} from './stage-lighting.js';
import {HAND_SKINS,handSkinFor} from './virtual-hand.js';
import {
 BUILTIN_ENVIRONMENTS,VR_ASSET_LEAD_MS,VR_EXIT_RETREAT_AT,
 environmentFor,normalizeEnvironmentConfig,createEnvironmentState,
 triggerEnvironmentOpen,triggerEnvironmentClose,advanceEnvironmentState,
} from './vr-environment.js';

const AXES=[[1,0,0],[0,1,0],[0,0,1]],SIZES=[.5,1,1.5,2,3,5,10,15],CONTACT=.018,HAND_PADDING=.02;
const DISPLAY_HINTS={hidden:'场景已隐藏',revealing:'场景正在显现',statue:'雕像待机中 · 打一次响指直接苏醒',awakening:'色彩冲击波正在唤醒舞者',hiding:'场景正在退场'};
const SNAP_HINTS={charging:'保持指腹贴合，等雾丝聚拢',ready:'金光已凝聚，松开拇指和中指',released:'响指已触发'};
const xyz=([x,y,z])=>({x,y,z});
const center=(a,b)=>scale(add(a,b),.5);
const at=(ray,distance)=>add(ray.origin,scale(ray.direction,distance));
const surfaceName=(plane,floor)=>plane.id==='reference-floor'?plane.label:plane.id==='practice-table'?'练习桌':
 plane.id.startsWith(`${TABLE_ID}-`)?'展示桌':floor?'地面':isTable(plane)?'桌面':plane.orientation==='vertical'?'墙面':'水平面';
const key=(kind,id)=>`${kind}:${id}`;
const kindOf=item=>item?.kind??'object';
const nameOf=item=>item?.entry?.name??item?.asset.name;
const kindLabels={motion:'动画',object:'物品',table:'成套',console:'控制台'};
const legacyMotionPhase=phase=>phase==='visible'||phase==='awakening'?'playing':phase;
const PALM_SCAN_OUT_MS=420,PALM_SCAN_IN_MS=580,AWAKEN_DURATION_MS=1050;
const initialPerformance=show=>({time:'normal',size:show?'palm':'stage',rewind:0,motion:null,palm:null,scanProgress:1});
const initialLens=(source='hand',style='core')=>({source:Object.hasOwn(LENS_SOURCES,source)?source:'hand',style:Object.hasOwn(LENS_MODES,style)?style:'core'});

function handPose(input,time,viewer){
 const joints=input.joints;
 if(input.kind!=='hand'||input.handedness!=='right'||!joints?.some(Boolean))return null;
 const wrist=joints[0],tip=joints[8],pinch=joints[4]&&tip?center(joints[4],tip):null;
 const motionPoint=wrist&&joints[9]?center(wrist,joints[9]):null;
 let palmAxes=null;
 if(motionPoint&&joints[5]&&joints[17]){
  const x=unit(sub(joints[5],joints[17])),z=unit(cross(x,sub(joints[9],wrist)));
  if(norm(z)>.5)palmAxes=[x,cross(z,x),z];
 }
 const proximal=joints[6]??joints[5],finger=tip&&proximal?unit(sub(tip,proximal)):null;
 const fingers=measureFingers(joints);
 return {joints,time,tip,pinch,motionPoint,axes:palmAxes??AXES,palmAxes,fingers,grasp:palmAxes?graspExtension(fingers):null,
  viewDirection:pinch?unit(sub(pinch,viewer)):null,gap:pinch?norm(sub(joints[4],tip)):null,
  ray:input.ray??(finger&&norm(finger)>.5?{origin:tip,direction:finger}:null)};
}

function resetGrasp(state){state.graspArmed=false;state.graspUntil=0;}

export class XRObjectScene {
 constructor(R,items,{load,loadTable,loadTableAsset,media,preferred,exit,virtual,anchored=false,effects={},onEffectChange=()=>{},snapMode='charge',preset=null,stageConfig=null,intro=null,preview=false,show=false,savePreset,audio=null,statueHold=false,onStatueChange=()=>{},stageLight=false,onStageLightChange=()=>{},lensSource='hand',lensStyle='core',environments=BUILTIN_ENVIRONMENTS,environment=null,onEnvironmentChange=()=>{},handSkin=null,onHandSkinChange=()=>{}}){
  Object.assign(this,{R,items,load,loadTable,loadTableAsset,media,preferred,exit,virtual,anchored,onEffectChange,snapMode,preset,show,savePreset,audio,statueHold:!!statueHold,onStatueChange,stageLight:!!stageLight,onStageLightChange,onEnvironmentChange,onHandSkinChange});
  this.stageConfig={id:'off',transition:'blueprint',...(stageConfig??preset?.stageConfig)};
  this.intro={preset:'wormhole-full',mode:'hybrid',reducedMotion:false,...(intro??preset?.intro)};
  this.preview=preview;
  this.stageStatus='off';
  this.environments=Array.isArray(environments)&&environments.length?environments:[...BUILTIN_ENVIRONMENTS];
  this.defaultEnvironment=normalizeEnvironmentConfig(environment,this.environments);
  this.lastVrEnvId=this.defaultEnvironment.id!=='mr'?this.defaultEnvironment.id:(this.environments.find(e=>e.id!=='mr')?.id??'astral-void');
  this.handSkin=handSkinFor(handSkin).id;
  this.effects={entrance:effectFor('entrance',effects.entrance).id,exit:effectFor('exit',effects.exit).id};
  this.defaultLens=initialLens(lensSource,lensStyle);
  this.mode='touch';this.bones=false;this.virtualHand=false;this.collapsed=false;this.tab=items.some(item=>item.kind==='motion'&&item.id===preferred)?'motion':'object';
  this.motions=[];this.tables=[];this.consoles=[];this.motionSerial=0;this.tableSerial=0;this.consoleSerial=0;this.reset(null);
 }

 reset(spaceId){
  this.cancelVenue();
  this.director?.reset();
  this.performerLoad?.abort();this.performerLoad=null;
  this.showcase=this.showcaseEntry??null;
  const hadAssets=this.motions.length||this.tables.length||this.consoles?.length||this.physics?.instances.length;
  this.restoreController?.abort();this.restoreController=null;this.entryPose=null;
  this.audio?.stopAmbience?.(true);
  this.cancelPlacement();this.clearMotions();
  this.physics?.dispose();this.physics=new ObjectPhysics(this.R,{handPadding:HAND_PADDING});this.room=new XRRoom(this.physics);
  this.spaceId=spaceId;this.practice=null;this.tables=[];this.consoles=[];this.hands=new Map();this.held=null;this.selected=null;this.handCount=0;
  this.menu=this.preset?'preset-load':'home';this.page=0;this.effectTab='entrance';this.failed=null;this.eligiblePlanes=0;this.collapsed=false;this.removal=null;
  this.nativePlanes=0;this.nativeRaised=0;
  this.presentation=!!this.preview;this.menuPinch=null;this.palmMenu=null;this.snapHand=null;this.telekinesis=null;this.ripState=null;this.lensEndedAt=-Infinity;this.statusUntil=0;
  this.performance=initialPerformance(this.show);this.aimedAsset=null;
  this.lens={...this.defaultLens};this.lensState={ring:null,open:0,lastPose:null};this.activeLens=null;
  this.portals={a:null,b:null};this.exitingPortals=[];this.pendingPortal=null;this.heldPortal=null;this.portalPrevious=new WeakMap();this.lastWarp=null;
  this.snapImpact=null;this.awakenOrigin=null;this.lastSnapTime=-Infinity;this.lastViewerMatrix=identity();
  this.vrEnv=createEnvironmentState({...this.defaultEnvironment,preview:this.virtual||(!this.show&&this.defaultEnvironment.id!=='mr')});
  if(this.virtual&&this.vrEnv.id!=='mr'){this.vrEnv.reveal=1;this.vrEnv.target=1;this.vrEnv.mode='steady';}
  this.displayDelay=0;
  this.showWarmupSince=null;this.lastFrameTime=null;
  this.fine=true;this.waitSince=null;this.guide=null;this.opening=null;this.showEnding=false;this.showProps=[];this.showMotions=[];
  this.openingLayout=null;this.placingOpening=false;
  this.flickHitUntil=0;this.snapFeedback=null;this.resetDisplay();
  this.status=hadAssets?'空间已重新定位，请重新放置资产':'';
 }

 // The same owner accepts desktop and spatial director commands. Neither a
 // desktop rAF nor a Three scene can progress a second animation timeline.
 get stageEnabled(){return this.stageConfig.id!=='off';}

 // The scene drives the closing and opening wave from its normal frames.
 // The renderer drops the old host before unpacking the next GLB. Superseding
 // a request cancels both the waiting frame and the in-flight asset load.
 cancelVenue(){
  const change=this.venueChange;
  if(!change)return;
  this.venueChange=null;
  change.controller.abort();
  change.wake?.();
 }

 async changeVenue(id,{force=false}={}){
  if(id!=='cinema-lobby'&&!STAGE_IDS.includes(id))throw Error('未知舞台 '+id);
  if(this.disposed)throw new DOMException('Scene closed','AbortError');
  const d=this.director,prior=this.venueChange;
  if(!force&&!prior&&this.stageStatus==='ready'&&this.stageConfig.id===id)return;
  const target=prior?.target??d?.target??1;
  this.cancelVenue();
  if(!d||id==='off'||!this.motions.length){
   return this.selectStage(id);
  }
  const change=this.venueChange={id,target,controller:new AbortController()};
  const {signal}=change.controller;
  const wait=async phase=>{
   change.phase=phase;
   await new Promise(resolve=>{change.wake=resolve;});
   signal.throwIfAborted();
  };
  try{
   d.opening.finish('change');
   d.target=0;
   if(d.reveal>0&&this.stageStatus==='ready')await wait('closing');
   signal.throwIfAborted();
   change.phase='loading';
   await this.selectStage(id,change);
   signal.throwIfAborted();
   if(this.media.stageWarmed?.()===false)await wait('warming');
   d.target=target;
   if(d.reveal!==target)await wait('opening');
  }finally{
   if(this.venueChange===change)this.venueChange=null;
  }
 }

 advanceVenue(){
  const change=this.venueChange;
  if(!change?.wake)return;
  const state=change.phase,d=this.director;
  if(state==='closing'&&d.reveal===0||state==='warming'&&this.media.stageWarmed?.()!==false||
     state==='opening'&&d.reveal===d.target){
   change.wake();change.wake=null;
  }
 }

 async selectStage(id,change=null){
  if(this.venueChange&&this.venueChange!==change)this.cancelVenue();
  if(id!=='cinema-lobby'&&!STAGE_IDS.includes(id))throw Error('未知舞台 '+id);
  this.stageLoad?.abort();
  const request=this.stageLoad=new AbortController();
  const {signal}=request;
  this.stageConfig={...this.stageConfig,id};
  this.stageError=null;
  this.director?.suspend();
  if(id==='off'){
   this.director?.dispose();this.director=null;
   this.media.unloadStage?.();this.stageStatus='off';
   return;
  }
  this.stageStatus='loading';
  try{
   const {StageDirector}=await import('./stage/director.js');
   signal.throwIfAborted();
   this.director??=this.createDirector?.()??new StageDirector(this.audio);
   const config=await this.director.mount(id,signal);
   signal.throwIfAborted();
   if(config&&this.introConfig)this.director.config=this.introConfig;
   const stage=await this.media.loadStage(id,signal,this.director.config);
   signal.throwIfAborted();
   this.stageName=stage?.name??id;
   this.cardInput=stage?.cardInput;
   this.cinemaLayout=stage?.cinemaLayout??null;
   signal.throwIfAborted();
   this.stageStatus='ready';
  }catch(error){
   if(signal.aborted)throw error;
   this.media.unloadStage?.();
   this.director?.dispose();this.director=null;
   this.stageConfig={...this.stageConfig,id:'off'};
   this.stageStatus='error';this.stageError=error.message;
   this.status='舞台加载失败 · '+error.message;
   throw error;
  }
 }

 // Dedicated preview placement. Shared with the opt-in, hands-free XR showcase.
 async previewPerformer(entry,progress=()=>{}){
  this.performerLoad?.abort();
  const {signal}=this.performerLoad=new AbortController();
  const token=await this.media.loadMotion(entry,signal,progress);
  if(signal.aborted||this.disposed){this.media.releaseMotion(token);return;}
  this.clearMotions();
  const center=this.preview?[0,0,0]:this.director?.root.pose?.center;
  const [x,y,z]=center??[0,0,-4.2];
  const surface=surfaceFromPlane({id:'stage-floor',spaceId:this.spaceId,matrix:translated(x,y,z)},[x,y+1.6,z]);
  this.motions=[{kind:'motion',entry,id:++this.motionSerial,token,onFloor:true,
   transform:{anchor:{x,y,z},surface,height:entry.defaultHeight??1.6,yaw:this.preview?0:this.director?.root.pose?.yaw??0}}];
  this.presentation=true;
  this.display={phase:'visible',progress:1,transition:null};
  this.director?.opening.finish('actor');
  this.director?.seek(0);
  if(this.autoIntro)this.startOpening();
 }

 startOpening(){
  const d=this.director;
  if(!this.motions.length||!d?.start(this.intro))return false;
  this.setPerformance('normal');
  this.display={phase:'visible',progress:1,transition:null};
  this.snapImpact=null;this.lastSnapTime=-Infinity;
  return true;
 }

 async loadPreset(){
  const controller=new AbortController();
  this.restoreController=controller;this.menu='preset-load';this.showWarmupSince=null;
  globalThis.__xrRecorder?.mark?.('preset-load-begin',{show:this.show,anchored:this.anchored,env:this.preset?.environment?.id,motions:this.preset?.motions?.length??0,objects:this.preset?.objects?.length??0,tables:this.preset?.tables?.length??0},true);
  try{
   const restored=await restorePreset(this,this.preset,controller.signal);
   controller.signal.throwIfAborted();
   this.hands.clear();this.snapHand=null;this.snapFeedback=null;
   if(this.show){
    this.showProps=this.physics.instances.map(item=>({item,body:item.body,position:item.body.translation(),rotation:item.body.rotation()}));
    this.showMotions=this.motions.map(motion=>({
     motion,
     anchor:{...motion.transform.anchor},
     yaw:motion.transform.yaw,
     surfaceOrigin:motion.transform.surface?.origin?{...motion.transform.surface.origin}:null,
    }));
    this.menu='show';this.resetDisplay();
   }else{
    this.menu='home';this.display={phase:'visible',progress:1,transition:null};
   }
   const skipped=restored?.skippedLocalMotions??[];
   if(skipped.length>0){
    const label=skipped[0];
    this.status=this.show
     ?`已跳过缺失的本地序列「${label}」，其余资产已就绪`
     :`已跳过缺失的本地序列「${label}」，其余布局已恢复，可重新摆放或保存覆盖`;
   }else{
    this.status='已加载保存的场景';
   }
   globalThis.__xrRecorder?.mark?.('preset-load-done',{menu:this.menu,motions:this.motions.length,objects:this.physics.instances.length,tables:this.tables.length,skippedLocalMotions:skipped.length},true);
  }catch(error){
   if(!controller.signal.aborted){this.menu='preset-error';this.status=error.message;globalThis.__xrRecorder?.recordError?.('preset-load',error,true);}
  }finally{if(this.restoreController===controller)this.restoreController=null;}
 }

 placeTable(pending,position,viewer){
  if(this.physics.instances.length+this.tables.length+pending.props.length+1>MAX_PROPS){
   this.status='物品已满，请先移除几件';return false;
  }
  const hadDisplay=this.revealable;
  const id=++this.tableSerial,fixedPose=displayTablePose(position,viewer);
  const plane=tabletop(id,fixedPose),surface=surfaceFromPlane(plane,viewer),props=[];
  try{
   this.room.update([plane]);
   for(const asset of pending.props){
    const prop=this.physics.place(asset,xyz(point(fixedPose,TABLE_SLOTS[asset.id])),surface);
    props.push(prop);
    prop.body.sleep();
   }
  }catch{
   for(const prop of props)this.physics.remove(prop);
   this.room.remove(plane.id);this.status='展示桌摆放失败，请换个位置重试';return false;
  }
  const table={id,kind:'table',entry:pending.entry,asset:pending.asset,fixedPose,reveal:false,planeId:plane.id,props};
  this.tables.push(table);this.selected=table;
  if(!hadDisplay)this.display={phase:'visible',progress:1,transition:null};
  return true;
 }

 removeTable(table){
  for(const prop of table.props)this.physics.remove(prop);
  this.room.remove(table.planeId);this.tables=this.tables.filter(item=>item!==table);
 }

 async stage(item){
  this.cancelPlacement();this.drop(false);this.status='';this.failed=null;
  globalThis.__xrRecorder?.mark?.('stage-begin',{id:item?.id,kind:item?.kind,name:item?.name},true);
  if(item.kind==='console'){this.pending={entry:item,size:1};return;}
  const controller=new AbortController();this.loading=controller;this.loadingItem=item;
  try{
   if(item.kind==='motion'){
    const token=await this.media.loadMotion(item,controller.signal,p=>{if(this.loading===controller)this.loadStage=p.stage;});
    if(controller.signal.aborted){this.media.releaseMotion(token);return;}
    this.pending={entry:item,token,height:item.defaultHeight};
   }else if(item.kind==='table'){
    const layout=await this.loadTable(controller.signal);
    controller.signal.throwIfAborted();this.pending={entry:item,...layout};
   }else{
    const asset=await this.load(item,controller.signal);
    controller.signal.throwIfAborted();this.pending={entry:item,asset,size:1};
   }
  }catch(error){if(!controller.signal.aborted){controller.abort();this.status=`${item.name} 加载失败`;this.failed=item;}}
  finally{if(this.loading===controller){this.loading=null;this.loadingItem=null;this.loadStage=null;}}
 }

 cancelPlacement(){
  this.loading?.abort();this.loading=null;this.loadingItem=null;this.loadStage=null;
  if(this.pending?.token&&!this.pending.moving)this.media.releaseMotion(this.pending.token);
  this.pending=null;this.aimedSurface=null;this.confirmation=null;this.failed=null;
 }

 clearMotions(){for(const item of this.motions)this.media.releaseMotion(item.token);this.motions=[];}

 get count(){return this.motions.length+this.physics.instances.length+this.tables.length+this.consoles.length;}
 get revealable(){return this.motions.length+this.physics.instances.length>0||this.show&&this.tables.length>0;}
 get placed(){return [...this.motions,...this.tables,...this.consoles,...this.physics.instances];}

 get item(){const placed=this.placed;return placed.includes(this.selected)?this.selected:placed.at(-1);}

 get canEditOpening(){return !this.show&&(this.anchored||this.virtual);}

 openingAnchor(viewerMatrix){
  return this.openingLayout?.pose??(this.opening??=this.show&&this.preset&&this.entryPose?
   presetOpeningPose(this.preset,this.entryPose,viewerMatrix):openingPose(this.motions[0]?.transform,this.tables[0]?.fixedPose,
    this.physics.instances[0]?.body.translation(),viewerMatrix));
 }

 get showOpeningScale(){return this.openingLayout?.scale??this.preset?.opening?.scale??1;}

 moveOpening(hit,viewer){
  const [x,floor,z]=hit.position;
  const y=Math.max(floor+.5,(this.openingLayout?.pose??this.opening)[13]);
  return {pose:plaquePose(x,y,z,Math.atan2(viewer[0]-x,viewer[2]-z)),scale:this.openingLayout?.scale??1};
 }

 adjustOpening(id){
  if(id==='opening:place'){this.placingOpening=!this.placingOpening;return;}
  if(id==='opening:auto'){this.openingLayout=null;this.opening=null;this.placingOpening=false;return;}
  const matrix=this.openingLayout?.pose??this.opening;
  if(!matrix)return;
  const [x,y,z]=matrix.slice(12,15),yaw=Math.atan2(matrix[8],matrix[10]);
  const height=id==='opening:up' ? .1 : id==='opening:down' ? -.1 : 0;
  const turn=(id==='opening:left'?-15:id==='opening:right'?15:0)*Math.PI/180;
  const zoom=id==='opening:bigger' ? .1 : id==='opening:smaller' ? -.1 : 0;
  const scale=Math.max(OPENING_SCALE[0],Math.min(OPENING_SCALE[1],Math.round(((this.openingLayout?.scale??1)+zoom)*10)/10));
  this.openingLayout={pose:plaquePose(x,y+height,z,yaw+turn),scale};
 }

 get canPerform(){return (this.display.phase==='visible'||this.display.phase==='awakening')&&this.motions.length>0;}
 get hasVrPassthroughBackdrop(){if(this.stageEnabled)return !this.virtual&&this.director?.reveal>.01;return !this.virtual&&this.vrEnv?.id!=='mr'&&(this.vrEnv?.reveal??0)>.01;}
 get canUseLens(){return (this.display.phase!=='hidden'&&(this.motions.length>0||this.physics.instances.length>0||this.tables.length>0))||this.hasVrPassthroughBackdrop;}
 get activeEnvironment(){return environmentFor(this.environments,this.vrEnv?.id);}
 get requiredEnvironmentEntry(){
  if(this.stageEnabled)return null;
  if(this.vrEnv?.id&&this.vrEnv.id!=='mr')return this.activeEnvironment;
  if(this.consoles?.length>0&&this.lastVrEnvId&&this.lastVrEnvId!=='mr'){
   return environmentFor(this.environments,this.lastVrEnvId);
  }
  return null;
 }
 isEnvironmentEntryReady(env){
  if(typeof this.media?.environmentStatus!=='function')return true;
  if(!env||(env.kind!=='cubemap'&&env.kind!=='panorama'))return true;
  const st=this.media.environmentStatus();
  if(!st)return true;
  if(Array.isArray(st.failedIds)&&st.failedIds.includes(env.id))return true;
  return (st.status==='ready'&&st.activeId===env.id)||st.status==='error';
 }
 get activeEnvironmentReady(){
  if(this.stageEnabled)return this.stageStatus==='ready';
  return this.vrEnv?.id==='mr'?true:this.isEnvironmentEntryReady(this.activeEnvironment);
 }
 get environmentReady(){
  if(this.stageEnabled)return this.stageStatus==='ready';
  return this.isEnvironmentEntryReady(this.requiredEnvironmentEntry);
 }
 get rawMotionsViewReady(){
  return !this.motions.length||this.motions.every(m=>this.media?.readMotion?.(m.token)?.viewReady!==false);
 }
 get motionsViewReady(){
  if(this.rawMotionsViewReady)return true;
  return this.showWarmupSince!==null&&(this.lastFrameTime??0)-this.showWarmupSince>=5000;
 }
 get showAssetsReady(){
  return this.environmentReady&&this.motionsViewReady;
 }
 get wantsVirtualHands(){if(this.stageEnabled)return !this.preview&&!this.bones&&this.director?.reveal>.15;return !this.bones&&this.vrEnv?.id!=='mr'&&(this.vrEnv?.reveal??0)>.15;}

 stageCenterAndFloor(viewer){
  const floorY=this.room.floors[0]?.plane.matrix[13]??0;
  const motion=this.motions[0];
  if(motion){
   const {anchor}=this.performancePose(motion,viewer);
   return {stageCenter:[anchor.x,anchor.y,anchor.z],floorY:anchor.y};
  }
  const table=this.tables[0];
  if(table)return {stageCenter:[table.fixedPose[12],floorY,table.fixedPose[14]],floorY};
  const prop=this.physics.instances[0];
  if(prop){
   const p=prop.body.translation();
   return {stageCenter:[p.x,floorY,p.z],floorY};
  }
  const c=this.consoles[0];
  if(c)return {stageCenter:[c.fixedPose[12],floorY,c.fixedPose[14]],floorY};
  const v=viewer??this.lastViewerMatrix.slice(12,15);
  const fx=-this.lastViewerMatrix[8],fz=-this.lastViewerMatrix[10];
  const len=Math.hypot(fx,fz)||1;
  return {stageCenter:[v[0]+fx/len*1.6,floorY,v[2]+fz/len*1.6],floorY};
 }

 applyEnvironmentConfig(config){
  const next=normalizeEnvironmentConfig(config??this.defaultEnvironment,this.environments);
  if(next.id!=='mr')this.lastVrEnvId=next.id;
  const preview=this.virtual||(!this.show&&next.id!=='mr');
  const prevReveal=this.vrEnv?.reveal??0;
  this.vrEnv=createEnvironmentState({...next,preview});
  this.vrEnv.manualOverride=null;
  if(this.virtual&&next.id!=='mr'){
   this.vrEnv.reveal=1;this.vrEnv.target=1;this.vrEnv.mode='steady';
  }else if(preview&&prevReveal>0){
   this.vrEnv.reveal=prevReveal;this.vrEnv.mode='opening';
  }
  return this.vrEnv;
 }

 setEnvironment(patch,{preview}={}){
  const next=normalizeEnvironmentConfig({...this.vrEnv,...patch},this.environments);
  if(next.id!=='mr')this.lastVrEnvId=next.id;
  const envChanged=next.id!==this.vrEnv.id;
  const viewer=this.lastViewerMatrix.slice(12,15);
  const anchor=this.stageCenterAndFloor(viewer);
  this.vrEnv.id=next.id;this.vrEnv.transition=next.transition;this.vrEnv.yaw=next.yaw;this.vrEnv.grounded=next.grounded;
  this.vrEnv.manualOverride=null;
  if(next.id==='mr'){
   this.vrEnv.preview=false;this.vrEnv.reveal=0;this.vrEnv.target=0;this.vrEnv.mode='idle';this.displayDelay=0;
  }else if(this.virtual){
   this.vrEnv.preview=true;this.vrEnv.reveal=1;this.vrEnv.target=1;this.vrEnv.mode='steady';
  }else{
   if(preview!==undefined)this.vrEnv.preview=!!preview;
   else if(!this.show&&(envChanged||(patch?.id&&patch.id!=='mr'&&!this.vrEnv.preview)))this.vrEnv.preview=true;
   if(this.vrEnv.preview||(this.show&&this.display.phase!=='hidden')){
    if(envChanged&&!this.show&&this.vrEnv.reveal<=.001)this.vrEnv.reveal=0;
    triggerEnvironmentOpen(this.vrEnv,{...anchor,viewerMatrix:this.lastViewerMatrix});
    if(envChanged)this.audio?.playDimensionRift?.({origin:this.vrEnv.origin,entering:true});
   }else if(this.vrEnv.reveal>0){
    triggerEnvironmentClose(this.vrEnv,{...anchor,viewerMatrix:this.lastViewerMatrix});
    this.audio?.playDimensionRift?.({origin:this.vrEnv.origin,entering:false});
   }
  }
  this.onEnvironmentChange?.({id:this.vrEnv.id,transition:this.vrEnv.transition,yaw:this.vrEnv.yaw,grounded:this.vrEnv.grounded});
 }

 get isInVr(){if(this.stageEnabled)return this.virtual||this.director?.target===1;return this.virtual||(this.vrEnv?.id!=='mr'&&(this.vrEnv?.target>.5||(this.vrEnv?.mode==='steady'&&(this.vrEnv?.reveal??0)>.5)));}

 toggleReality({origin=null,source='console'}={}){
  if(this.stageEnabled&&this.director){
   if(this.venueChange)return {enteringVr:!!this.venueChange.target,envId:this.stageConfig.id};
   // An opaque immersive-vr compositor cannot expose the physical room.
   if(this.virtual&&!this.preview||this.stageOpaque&&!this.preview){
    this.status='请在透视会话中切换 VR 与 MR';
    return {enteringVr:true,envId:this.stageConfig.id};
   }
   const enteringVr=!this.isInVr;
   this.director.target=enteringVr?1:0;
   this.audio?.playDimensionRift?.({origin:origin??this.director.root.pose?.center,entering:enteringVr});
   this.status=enteringVr?'正在构筑舞台':'正在返回现实空间';
   return {enteringVr,envId:enteringVr?this.stageConfig.id:'mr'};
  }
  globalThis.__xrRecorder?.mark?.('toggle-reality',{source,isInVr:this.isInVr,envId:this.vrEnv?.id,lastVrEnvId:this.lastVrEnvId},true);
  if(this.virtual){
   const vrList=this.environments.filter(e=>e.id!=='mr');
   if(vrList.length){
    const idx=vrList.findIndex(e=>e.id===this.vrEnv.id);
    const next=vrList[(idx+1)%vrList.length];
    this.setEnvironment({id:next.id});
    if(source==='rip')this.audio?.playRealityRip?.(origin,true);
    else this.audio?.playConsolePress?.(origin,true);
    this.status=`已切换 VR 场景 · ${next.short}`;
   }
   return {enteringVr:true,envId:this.vrEnv.id};
  }
  const wantVr=!this.isInVr;
  const viewer=this.lastViewerMatrix.slice(12,15);
  const anchor=this.stageCenterAndFloor(viewer);
  if(wantVr){
   if(this.vrEnv.id==='mr'){
    const targetId=this.environments.some(e=>e.id===this.lastVrEnvId&&e.id!=='mr')
     ?this.lastVrEnvId:(this.environments.find(e=>e.id!=='mr')?.id??'astral-void');
    this.vrEnv.id=targetId;
    this.onEnvironmentChange?.({id:this.vrEnv.id,transition:this.vrEnv.transition,yaw:this.vrEnv.yaw,grounded:this.vrEnv.grounded});
   }
   this.vrEnv.preview=true;
   if(this.show)this.vrEnv.manualOverride='vr';
   triggerEnvironmentOpen(this.vrEnv,{origin,...anchor,viewerMatrix:this.lastViewerMatrix});
   this.audio?.playDimensionRift?.({origin:this.vrEnv.origin,entering:true});
   this.status=`已切入 ${this.activeEnvironment.short}`;
  }else{
   this.lastVrEnvId=this.vrEnv.id;
   this.vrEnv.preview=false;
   if(this.show)this.vrEnv.manualOverride='mr';
   triggerEnvironmentClose(this.vrEnv,{origin,...anchor,viewerMatrix:this.lastViewerMatrix});
   this.audio?.playDimensionRift?.({origin:this.vrEnv.origin,entering:false});
   this.status='已返回现实场景';
  }
  this.statusUntil=(this.revealTime??0)+1800;
  const soundPos=origin??this.vrEnv.origin;
  if(source==='rip')this.audio?.playRealityRip?.(soundPos,wantVr);
  else this.audio?.playConsolePress?.(soundPos,wantVr);
  return {enteringVr:wantVr,envId:this.vrEnv.id};
 }

 setHandSkin(id){
  const next=handSkinFor(id).id;
  if(next===this.handSkin)return;
  this.handSkin=next;
  this.onHandSkinChange?.(next);
 }

 get playedTime(){return Math.max(0,...this.motions.map(motion=>this.media.readMotion(motion.token)?.playbackPosition??0));}

 get playbackRate(){return this.performance.rewind>0?-1:PLAY_SPEED[this.performance.time].rate;}

 setPerformance(id){
  if(!this.canPerform)return;
  const effect=this.performance;
  if(id==='rewind'){if(!effect.rewind)effect.rewind=Math.min(REWIND_MS,this.playedTime*1000);return;}
  if(Object.hasOwn(PLAY_SPEED,id)){effect.time=id;effect.rewind=0;return;}
  if(!Object.hasOwn(DANCER_SIZE,id))return;
  effect.size=id;effect.motion=(this.item?.kind==='motion'?this.item:this.motions[0]);effect.palm=null;effect.scanProgress=1;
 }

 updatePalm(left,right,elapsed){
  const effect=this.performance;
  if(this.display.phase==='hidden'){effect.palm=null;effect.scanProgress=1;}
  if(effect.size!=='palm'||!this.canPerform)return;
  const palm=!this.snapFeedback&&!this.menuPinch?.start?joinedPalms(left?.joints,right?.joints):null;
  if(!!palm!==!!effect.palm){
   // Keep the source anchored until the reverse scan has fully hidden it.
   effect.scanProgress=Math.max(0,effect.scanProgress-elapsed/PALM_SCAN_OUT_MS);
   if(effect.scanProgress===0)effect.palm=palm;
  }else{
   effect.scanProgress=Math.min(1,effect.scanProgress+elapsed/PALM_SCAN_IN_MS);
   if(palm)effect.palm=add(effect.palm,scale(sub(palm,effect.palm),.38));
  }
 }

 get performanceMotion(){
  return this.motions.includes(this.performance.motion)?this.performance.motion:this.motions[0];
 }

 performancePose(motion,viewer){
  const {size,palm}=this.performance;
  return motion===this.performanceMotion?performanceTransform(motion.transform,size,palm,viewer):motion.transform;
 }

 tuning(item){
  const motion=item.kind==='motion',table=item.kind==='table',consoleItem=item.kind==='console';
  const base=motion?item.entry.defaultHeight:(table?0.75:consoleItem?CONSOLE_HEIGHT:item.asset.size);
  const scale=motion?item.transform.height/base:item.sizeScale??1;
  const pose=motion?null:(table||consoleItem)?item.fixedPose:poseMatrix(item.body);
  const yaw=motion?item.transform.yaw:Math.atan2(pose[8],pose[10]);
  return {scale,cm:Math.round(base*scale*1000)/10,degrees:(Math.round(yaw*180/Math.PI)%360+360)%360,fine:this.fine};
 }

 tune(item,id){
  const {scale}=this.tuning(item),step=this.fine?0.01:0.1;
  const direction=id==='turn-left'||id==='size-down'?-1:1;
  const turning=id==='turn-left'||id==='turn-right';
  const turn=turning?direction*(this.fine?1:15)*Math.PI/180:0;
  const size=turning?scale:Math.max(.1,Math.min(15,Math.round((scale+direction*step)*1000)/1000));
  this.drop(false);
  if(item.kind==='table')adjustTable(this,item,size,turn);
  else if(item.kind==='console')adjustConsole(item,size,turn);
  else if(item.kind==='motion'){
   if(turning){item.transform.yaw+=turn;this.director?.root.reset();}
   else item.transform.height=item.entry.defaultHeight*size;
  }else if(turning)this.physics.turn(item,turn);
  else this.physics.resize(item,size);
 }

 get options(){
  if(this.menu==='library'){
   const items=this.items.filter(item=>item.kind===this.tab||this.tab==='object'&&(item.kind==='table'||item.kind==='console'));
   if(this.tab==='motion'&&this.preferred){const i=items.findIndex(item=>item.id===this.preferred);if(i>0)items.unshift(...items.splice(i,1));}
   return items.map(item=>({id:key(item.kind,item.id),name:item.name}));
  }
  if(this.menu==='scene'){
   const items=this.placed,names=items.map(nameOf);
   return items.map((item,i)=>({id:key(kindOf(item),item.id),name:`${names[i]} · ${kindLabels[kindOf(item)]}${names.indexOf(names[i])!==names.lastIndexOf(names[i])?` ${item.id}`:''}`}));
  }
  return [];
 }

 get ui(){
  const item=this.item,kind=item&&kindOf(item),pending=this.pending;
  const asset=(pending?pending.entry.kind:kind)==='object'?(pending?.asset??item.asset):null;
  const size=asset?`${Math.round(asset.size*(pending?.size??item?.sizeScale??1)*100)} cm`:'';
  const displayPhase=this.display.phase;
  const snapPhase=this.snapFeedback?.phase??null;
  const motionPhase=kind==='motion'?legacyMotionPhase(displayPhase):null;
  const motionError=kind==='motion'&&this.media.readMotion(item.token)?.error;
  const hint=SNAP_HINTS[snapPhase]||(!this.handCount?'举起右手，等待手部追踪':
   this.telekinesis?.phase==='locked'?'已隔空锁定人物 · 平移或旋转右手操控，张手松开':
   this.status||(this.loading?`正在准备 ${this.loadingItem.name}`:
   this.heldPortal?'已抓住传送门 · 移动和转动手腕调整倾角，松开固定':
   this.held?(this.held.mode==='grasp'?'已握住 · 张开手放下或投掷':'松开捏合，放下或投掷'):
   pending?(this.aimedSurface?'瞄准圆环，捏一下放置':pending.entry.kind==='table'?'指向地面预览展示桌':this.eligiblePlanes?'指向地面或桌面，直到出现圆环':'尚未找到平面，慢慢看向地面'):
   this.flickHitUntil?'弹击命中':
   this.confirmation?`已放置 ${this.confirmation.name}`:this.aimedAsset?`捏合选中 ${this.aimedAsset}`:!item?'指向「放置数字资产」，捏一下':
   motionError?'动画加载中断':DISPLAY_HINTS[displayPhase]??(kind==='motion'?'动画正在播放':
   this.mode==='touch'?'伸手够到后握住，也可以用食指弹':this.mode==='ray'?'近处握住，远处指向后捏合':'在空中捏合，吸起选中的物品')));
  const detail=this.loading?({download:'正在下载素材',config:'正在读取素材',decode:'正在解码动画',render:'正在准备画面'}[this.loadStage]||'完成后会显示放置提示'):
   pending?`待放 ${pending.entry.name}${this.aimedSurface?` · ${this.aimedSurface}`:size?` · ${size}`:''}`:
   this.failed?'可以重试，也可以选择其他资产':
   this.confirmation&&kind==='object'&&displayPhase==='visible'&&this.mode==='touch'?'右手握住，或用食指弹击':
   this.count?`${size?`${size} · `:''}左手打响指，或用入场、退场按钮`:'用右手拇指和食指捏合';
  const options=this.options;
  return {menu:this.menu,tab:this.tab,page:this.page,options:options.slice(this.page*PAGE_SIZE,(this.page+1)*PAGE_SIZE),pages:Math.ceil(options.length/PAGE_SIZE),
   count:this.count,revealable:this.revealable,displayPhase,opening:this.openingOpacity>0,snapMode:this.snapMode,snapPhase,snapProgress:this.snapFeedback?.progress??0,effectTab:this.effectTab,effects:{...this.effects},
   objectCount:this.physics.instances.length,selected:nameOf(item),selectedId:item?key(kind,item.id):null,kind,playing:motionPhase==='playing'&&this.playbackRate!==0,motionPhase,
   removeName:this.placed.includes(this.removal)?nameOf(this.removal):null,
   mode:this.mode,bones:this.bones,virtualHand:this.virtualHand,handSkin:this.handSkin,virtualHandStatus:this.media.virtualHandStatus?.(),virtual:this.virtual,floorOffsetCm:this.room.floorOffsetCm,
   anchored:this.anchored,roomWait:this.roomWait,saving:this.saving,collapsed:this.collapsed,presentation:this.presentation,show:this.show,presetStatus:this.status,pending:!!pending,loading:!!this.loading,
   environmentReady:this.environmentReady,motionsViewReady:this.motionsViewReady,showAssetsReady:this.showAssetsReady,
   nativePlanes:this.nativePlanes,nativeRaised:this.nativeRaised,
   tuning:this.menu==='tune'&&item?this.tuning(item):null,guide:this.guide,hasMotion:this.motions.length>0,canPerform:this.canPerform,
   canRewind:this.canPerform&&this.playedTime>0,
   statueHold:this.statueHold,
   stageLight:this.stageLight,
   environments:this.environments.map(({id,name,short,kind})=>({id,name,short,kind})),
   environment:{
    id:this.vrEnv.id,name:this.activeEnvironment.name,short:this.activeEnvironment.short,kind:this.activeEnvironment.kind,
    transition:this.vrEnv.transition,preview:this.vrEnv.preview,reveal:this.vrEnv.reveal,grounded:this.vrEnv.grounded!==false,
    yawDeg:Math.round(((this.vrEnv.yaw*180/Math.PI)%360+360)%360),
    status:this.media.environmentStatus?.()??null,
   },
   lens:{source:this.lens.source,style:this.lens.style,active:!!this.activeLens},
   portals:{a:!!this.portals.a,b:!!this.portals.b,linked:!!(this.portals.a&&this.portals.b),placing:this.pendingPortal},
   performance:{time:this.performance.time,size:this.performance.size,rewinding:this.performance.rewind>0,palm:!!this.performance.palm},
   telekinesis:this.telekinesis?.phase??'idle',
   canEditOpening:this.canEditOpening,openingConfig:{custom:!!this.openingLayout,placing:this.placingOpening,scale:this.openingLayout?.scale??1},
   scalable:!!asset&&!this.loading,failed:!!this.failed,hint,detail};
 }

 async saveLayout(enterShow=false){
  if(this.saving)return;
  const physics=this.physics;
  this.heldPortal=null;this.pendingPortal=null;
  this.saving=true;this.status='正在保存场景';
  try{
   const preset=capturePreset(this);
   this.preset=(await this.savePreset(preset))??preset;
   this.status='场景已保存';
   if(enterShow&&!this.disposed&&this.physics===physics){
    this.show=true;this.reset(this.spaceId);
   }
  }catch(error){this.status=`保存失败 · ${error.message}`;}
  finally{this.saving=false;}
 }

 action(button){
  const {id}=button;if(!button.enabled)return;
  globalThis.__xrRecorder?.mark?.('ui-action',{id,menu:this.menu,show:this.show,phase:this.display?.phase});
  this.status='';const item=this.item;
  if(id==='retry-preset'&&this.menu==='preset-error')this.loadPreset();
  if(id==='new-scene'&&!this.show&&this.menu==='preset-error'){this.preset=null;this.menu='home';}
  const savingRoom=id==='save-show'&&this.anchored;
  const savingLayout=id==='save-preset'&&(this.anchored||this.virtual);
  if((savingRoom||savingLayout)&&!this.show&&this.count&&!this.pending&&!this.loading)this.saveLayout(savingRoom);
  if(['touch','ray','attach'].includes(id)){this.drop(false);this.mode=id;}
  if(id==='menu')this.collapsed=!this.collapsed;
  if(id==='presentation'){this.presentation=true;this.menuPinch=null;this.heldPortal=null;this.pendingPortal=null;}
  if(id==='exit')this.exit();
  if(id==='bones'){this.bones=!this.bones;if(this.bones)this.virtualHand=false;}
  if(id==='virtual-hand'){this.virtualHand=!this.virtualHand;if(this.virtualHand)this.bones=false;}
  if(id==='hand-skin:cycle'){
   const idx=HAND_SKINS.findIndex(skin=>skin.id===this.handSkin);
   this.setHandSkin(HAND_SKINS[(idx+1)%HAND_SKINS.length].id);
  }else if(id.startsWith('hand-skin:')){
   this.setHandSkin(id.slice(10));
  }
  if(id==='cancel')this.cancelPlacement();
  if(id==='retry'&&this.failed)this.stage(this.failed);
  if(id==='add'){this.menu='library';this.page=0;}
  if(id==='scene'){this.menu='scene';this.page=0;}
  if(id==='opening'&&this.canEditOpening){this.menu='opening';this.opening=null;this.placingOpening=false;}
  if(id.startsWith('opening:')&&this.menu==='opening')this.adjustOpening(id);
  if(id==='tune'&&item&&!this.show){this.menu='tune';this.selected=item;}
  if(this.menu==='tune'&&this.placed.includes(this.selected)&&!this.show){
   if(id==='fine'||id==='coarse')this.fine=id==='fine';
   if(['turn-left','turn-right','size-up','size-down'].includes(id))this.tune(this.selected,id);
  }
  if(id==='effects')this.menu='effects';
  if(['effects:entrance','effects:exit','effects:performance','effects:lens'].includes(id))this.effectTab=id.slice(8);
  if(id==='performance:stage-light'){
   this.stageLight=!this.stageLight;this.onStageLightChange(this.stageLight);
  }else if(id==='performance:statue'){
   this.statueHold=!this.statueHold;this.onStatueChange(this.statueHold);
   if(this.statueHold&&this.motions.length>0&&(this.display.phase==='hidden'||this.display.phase==='visible')){
    this.display={phase:'statue',progress:1,transition:null};
   }else if(!this.statueHold&&this.display.phase==='statue'){
    this.display={phase:this.show?'hidden':'visible',progress:this.show?0:1,transition:null};
   }
  }
  else if(id.startsWith('performance:'))this.setPerformance(id.slice(12));
  if(id==='awaken'&&this.display.phase==='statue')this.awakenStatue(null,this.revealTime??0);
  if(id==='lens:cycle'){
   const order=['off','hand','sweep'];
   this.lens.source=order[(order.indexOf(this.lens.source)+1)%order.length];
   this.audio?.playLensToggle(this.lens.source!=='off');
  }else if(id.startsWith('lens:style:')){
   const style=id.slice(11);
   if(Object.hasOwn(LENS_MODES,style))this.lens.style=style;
  }else if(id.startsWith('lens:')){
   const source=id.slice(5);
   if(Object.hasOwn(LENS_SOURCES,source)){this.lens.source=source;this.audio?.playLensToggle(source!=='off');}
  }
  if(id==='portals'){this.pendingPortal=null;this.menu='portals';}
  if(id==='env'){this.pendingPortal=null;this.menu='environment';}
  if(id.startsWith('env:select:'))this.setEnvironment({id:id.slice(11)});
  if(id.startsWith('env:transition:'))this.setEnvironment({transition:id.slice(15)});
  if(id==='env:preview'&&this.vrEnv.id!=='mr'&&!this.virtual&&!this.show)this.setEnvironment({},{preview:!this.vrEnv.preview});
  if(id==='env:grounded'&&this.vrEnv.id!=='mr')this.setEnvironment({grounded:this.vrEnv.grounded===false});
  if(id==='env:yaw-left'&&this.vrEnv.id!=='mr')this.setEnvironment({yaw:this.vrEnv.yaw-Math.PI/6});
  if(id==='env:yaw-right'&&this.vrEnv.id!=='mr')this.setEnvironment({yaw:this.vrEnv.yaw+Math.PI/6});
  if(id==='env:yaw-reset'&&this.vrEnv.id!=='mr')this.setEnvironment({yaw:0});
  if(id==='env:replay'&&this.vrEnv.id!=='mr'&&!this.virtual&&!this.show){
   this.vrEnv.reveal=0;this.vrEnv.preview=false;this.vrEnv.mode='idle';
   const viewer=this.lastViewerMatrix.slice(12,15),anchor=this.stageCenterAndFloor(viewer);
   if(this.revealable)this.startDisplay('entrance',0,{viewer});
   else{
    triggerEnvironmentOpen(this.vrEnv,{...anchor,viewerMatrix:this.lastViewerMatrix});
    this.audio?.playDimensionRift?.({origin:this.vrEnv.origin,entering:true});
   }
  }
  if(id==='portal:place-a'){this.cancelPlacement();this.pendingPortal=this.pendingPortal==='a'?null:'a';}
  if(id==='portal:place-b'){this.cancelPlacement();this.pendingPortal=this.pendingPortal==='b'?null:'b';}
  if(id==='portal:demo'){
   const floorY=this.room.floors[0]?.plane.matrix[13]??0;
   for(const pid of ['a','b'])if(this.portals[pid])this.exitingPortals.push({...this.portals[pid],reveal:this.portals[pid].reveal??1});
   this.portals=quickDemoPortals(this.lastViewerMatrix,floorY,this.tables[0]??null);
   this.pendingPortal=null;this.heldPortal=null;this.status='蓝橙双传送门已就绪，丢个物品试试';
  }
  if(id==='portal:clear'){
   for(const pid of ['a','b'])if(this.portals[pid])this.exitingPortals.push({...this.portals[pid],reveal:this.portals[pid].reveal??1});
   this.portals={a:null,b:null};this.pendingPortal=null;this.heldPortal=null;clearPortalSensors(this.physics);this.status='已清除传送门';
  }
  if(id.startsWith('effect:')){
   const chosen=EFFECTS[this.effectTab].find(effect=>effect.id===id.slice(7));
   if(chosen){this.effects[this.effectTab]=chosen.id;this.onEffectChange(this.effectTab,chosen.id);}
  }
  if(id==='gestures')this.menu='gestures';
  if(id==='floor'&&!this.virtual){this.confirmation=null;this.menu='floor';}
  if(id==='room'&&!this.virtual){this.confirmation=null;this.menu='room';}
  if(id==='raise-floor')this.adjustFloor(this.room.floorOffsetCm+1);
  if(id==='lower-floor')this.adjustFloor(this.room.floorOffsetCm-1);
  if(id==='reset-floor')this.adjustFloor(0);
  if(id==='back'){this.menu=this.show?'show':'home';this.removal=null;this.placingOpening=false;this.pendingPortal=null;}
  if(id==='animations'||id==='objects'){this.tab=id==='animations'?'motion':'object';this.page=0;}
  if(id==='next-page')this.page++;
  if(id==='prev-page')this.page--;
  if(id.startsWith('asset:')){
   const entry=this.items.find(entry=>key(entry.kind,entry.id)===id.slice(6));
   if(entry){this.menu='home';this.stage(entry);}
  }
  if(id.startsWith('focus:')){
   this.selected=this.placed.find(item=>key(kindOf(item),item.id)===id.slice(6))??null;
   this.menu='home';
  }
  if(id==='preview-entrance')this.startDisplay('entrance');
  if(id==='preview-exit')this.startDisplay('exit');
  if(id==='move'&&item?.kind==='motion'){
   this.cancelPlacement();this.pending={entry:item.entry,token:item.token,height:item.transform.height,moving:item};
  }else if(id==='move'&&item?.kind==='console'){
   this.cancelPlacement();this.pending={entry:item.entry,size:item.sizeScale??1,moving:item};
  }
  if(id==='remove'&&item){this.menu='remove';this.removal=item;}
  if(id==='confirm-remove'&&this.placed.includes(this.removal)){
   this.drop(false);
   const removal=this.removal;
   if(removal.kind==='motion'){this.media.releaseMotion(removal.token);this.motions=this.motions.filter(motion=>motion!==removal);}
   else if(removal.kind==='table')this.removeTable(removal);
   else if(removal.kind==='console')this.consoles=this.consoles.filter(c=>c!==removal);
   else this.physics.remove(removal);
   if(!this.revealable)this.resetDisplay();
   this.selected=null;this.removal=null;this.menu='home';
  }
  if((id==='smaller'||id==='bigger')&&(this.pending?.entry.kind??kindOf(item))==='object'){
   const old=this.pending?.size??item?.sizeScale,step=id==='bigger'?1:-1;
   const size=step>0?(SIZES.find(value=>value>old)??old):([...SIZES].reverse().find(value=>value<old)??old);
   if(this.pending)this.pending.size=size;
   else if(item?.asset){this.drop(false);this.physics.resize(item,size);}
  }
 }

 drop(throwObject){this.physics.release(throwObject);this.held=null;}

 suspend(){
  this.director?.suspend();
  this.drop(false);this.heldPortal=null;this.telekinesis=null;this.hands.clear();this.handCount=0;this.menuPinch=null;this.palmMenu=null;this.snapHand=null;this.snapFeedback=null;
  this.ripState=null;this.lensEndedAt=-Infinity;for(const c of this.consoles){c.press=0;c.hover=0;c.latched=false;}
  this.revealTime=null;this.waitSince=null;this.guide=null;this.performance.palm=null;this.physics.pause();
  this.performance.scanProgress=1;this.snapImpact=null;this.activeLens=null;this.lensState={ring:null,open:0,lastPose:null};this.audio?.stopCharge(true);this.audio?.stopAmbience?.(true);
 }

 resetDisplay(){
  this.revealTime=null;this.awakenOrigin=null;this.displayDelay=0;
  if(this.statueHold&&this.motions.length>0){
   this.display={phase:'statue',progress:1,transition:null};
  }else{
   this.display={phase:'hidden',progress:0,transition:null};
  }
 }

 impactTarget(viewer){
  const motion=this.motions[0];
  if(motion){
   const {anchor,height}=this.performancePose(motion,viewer);
   return {target:[anchor.x,anchor.y+height*.54,anchor.z],floorY:anchor.y};
  }
  const prop=this.physics.instances[0];
  if(prop){
   const p=prop.body.translation();
   return {target:[p.x,p.y,p.z],floorY:this.room.floors[0]?.plane.matrix[13]??Math.max(0,p.y-.5)};
  }
  const v=viewer??this.lastViewerMatrix.slice(12,15);
  return {target:[v[0],v[1]-.1,v[2]-1.4],floorY:this.room.floors[0]?.plane.matrix[13]??0};
 }

 triggerSnapImpact(kind,origin,time,viewer){
  const {target,floorY}=this.impactTarget(viewer);
  const from=origin??this.snapFeedback?.position??this.snapHand?.snap?.position??null;
  this.snapImpact=createSnapImpact({origin:from,target,floorY,kind,time:time??this.revealTime??0});
  this.audio?.playSnapImpact({origin:this.snapImpact.origin,target,kind});
  return this.snapImpact;
 }

 awakenStatue(origin,time,viewer){
  if(this.display.phase!=='statue')return;
  const impact=this.triggerSnapImpact('awaken',origin,time,viewer);
  this.awakenOrigin=impact.origin;
  this.display={phase:'awakening',progress:0,transition:{direction:'awaken',id:'colorwave',label:'色彩冲击波',mode:10,duration:AWAKEN_DURATION_MS}};
  this.status='';
 }

 resetShow(){
  globalThis.__xrRecorder?.mark?.('reset-show',{props:this.showProps?.length??0,liveProps:this.physics?.instances?.length??0,motions:this.motions?.length??0},true);
  this.showEnding=false;this.presentation=false;this.menuPinch=null;this.palmMenu=null;this.selected=null;
  if(this.show)this.menu='show';
  this.heldPortal=null;this.pendingPortal=null;this.telekinesis=null;
  this.waitSince=null;this.guide=null;this.performance=initialPerformance(this.show);this.physics.pause();
  this.snapImpact=null;this.awakenOrigin=null;
  clearPortalSensors(this.physics);
  const rest={x:0,y:0,z:0};
  const liveBodies=new Set(this.physics.instances.map(item=>item.body));
  for(const entry of this.showProps){
   const {position,rotation}=entry;
   if(liveBodies.has(entry.body)){
    entry.body.setTranslation(position,false);entry.body.setRotation(rotation,false);
    entry.body.setLinvel(rest,false);entry.body.setAngvel(rest,false);entry.body.sleep();
   }else if(entry.item?.asset){
    const respawned=this.physics.spawn(entry.item.asset,[position.x,position.y,position.z],[rotation.x,rotation.y,rotation.z,rotation.w],entry.item.sizeScale??1);
    respawned.body.sleep();
    entry.item=respawned;entry.body=respawned.body;
   }
  }
  this.physics.world.propagateModifiedBodyPositionsToColliders();
  for(const {motion,anchor,yaw,surfaceOrigin} of this.showMotions){
   motion.transform.anchor={...anchor};motion.transform.yaw=yaw;
   if(surfaceOrigin&&motion.transform.surface)motion.transform.surface.origin={...surfaceOrigin};
  }
  this.director?.seek(0);
  for(const {token} of this.motions)this.media.restartMotion?.(token);
  if(!this.virtual){this.vrEnv.reveal=0;this.vrEnv.target=0;this.vrEnv.mode='idle';this.vrEnv.manualOverride=null;}
  this.resetDisplay();
 }

 startDisplay(direction,progress=direction==='entrance'?0:1,{origin=null,viewer=null}={}){
  if(!this.revealable)return;
  const entering=direction==='entrance';
  this.display={phase:entering?'revealing':'hiding',progress,transition:{...effectFor(direction,this.effects[direction])}};
  this.status='';this.drop(false);this.heldPortal=null;this.telekinesis=null;this.flickHitUntil=0;
  if(!this.virtual&&this.vrEnv.id!=='mr'){
   this.vrEnv.manualOverride=null;
   const viewerPos=viewer??this.lastViewerMatrix.slice(12,15);
   const anchor=this.stageCenterAndFloor(viewerPos);
   if(entering){
    if(this.vrEnv.reveal<.85){
     this.displayDelay=VR_ASSET_LEAD_MS;
     triggerEnvironmentOpen(this.vrEnv,{origin,...anchor,viewerMatrix:this.lastViewerMatrix});
     this.audio?.playDimensionRift?.({origin:this.vrEnv.origin,entering:true});
    }else this.displayDelay=0;
   }else{
    this.displayDelay=0;
    if(progress<=VR_EXIT_RETREAT_AT){
     triggerEnvironmentClose(this.vrEnv,{origin,...anchor,viewerMatrix:this.lastViewerMatrix});
     this.audio?.playDimensionRift?.({origin:this.vrEnv.origin,entering:false});
    }
   }
  }else{
   this.displayDelay=0;
  }
 }

 toggleDisplay(origin=null,time=null,viewer=null){
  if(!this.revealable)return;
  if(this.display.phase==='statue'){this.awakenStatue(origin,time,viewer);return;}
  if(!this.display.transition){
   const direction=this.display.phase==='visible'?'exit':'entrance';
   this.startDisplay(direction,direction==='entrance'?0:1,{origin,viewer});
   this.triggerSnapImpact(direction==='entrance'?'summon':'exit',origin,time,viewer);
   return;
  }
  this.status='';
  const hiding=this.display.phase==='revealing'||this.display.phase==='awakening';
  if(this.display.phase==='awakening'){this.startDisplay('exit',1,{origin,viewer});this.triggerSnapImpact('exit',origin,time,viewer);return;}
  this.display.phase=hiding?'hiding':'revealing';
  if(hiding){this.drop(false);this.flickHitUntil=0;this.displayDelay=0;}
  else if(!this.virtual&&this.vrEnv.id!=='mr'&&this.vrEnv.reveal<.85){
   const anchor=this.stageCenterAndFloor(viewer??this.lastViewerMatrix.slice(12,15));
   triggerEnvironmentOpen(this.vrEnv,{origin,...anchor,viewerMatrix:this.lastViewerMatrix});
  }
 }

 advanceDisplay(time){
  this.lastFrameTime=time;
  const elapsed=Math.min(100,Math.max(0,time-(this.revealTime??time)));
  this.revealTime=time;
  if(this.display.phase==='visible'||this.display.phase==='awakening')this.performance.rewind=Math.max(0,this.performance.rewind-elapsed);
  if(this.snapImpact){
   const state=snapImpactState(this.snapImpact,time);
   if(!state)this.snapImpact=null;
   else if(!this.snapImpact.impulseApplied&&state.elapsed>=SNAP_VACUUM_MS){
    this.snapImpact.impulseApplied=true;
    if(this.display.phase!=='hidden'&&this.display.phase!=='hiding'){
     applySnapShockwave(this.physics,this.snapImpact.target);
    }
   }
  }
  const prevTarget=this.vrEnv.target;
  if(this.showEnding)this.vrEnv.manualOverride=null;
  const blockVrReveal=!this.virtual&&this.vrEnv.id!=='mr'&&(this.menu==='preset-load'||(!this.activeEnvironmentReady&&this.vrEnv.reveal<=.001&&(this.vrEnv.target>.5||this.vrEnv.preview||this.vrEnv.mode==='opening')));
  if(blockVrReveal){
   this.vrEnv.reveal=0;
   if(!this.show&&this.menu!=='preset-load'){
    this.status=`正在加载高画质场景 · ${this.activeEnvironment.short}`;
    this.statusUntil=time+400;
   }
  }else{
   advanceEnvironmentState(this.vrEnv,{virtual:this.virtual,show:this.show,display:this.display,elapsed});
  }
  if(!this.virtual&&this.show&&this.vrEnv.id!=='mr'&&prevTarget>0&&this.vrEnv.target===0){
   const anchor=this.stageCenterAndFloor(this.lastViewerMatrix.slice(12,15));
   triggerEnvironmentClose(this.vrEnv,{...anchor,viewerMatrix:this.lastViewerMatrix});
   this.audio?.playDimensionRift?.({origin:this.vrEnv.origin,entering:false});
  }
  const display=this.display;
  if(!display.transition){
   if(this.showEnding&&display.phase==='hidden'&&(this.virtual||this.vrEnv.id==='mr'||this.vrEnv.reveal<=.001))this.resetShow();
   return elapsed;
  }
  if(display.phase==='awakening'){
   const step=elapsed/display.transition.duration;
   if(display.progress+step>=1-1e-9){
    display.progress=1;display.phase='visible';display.transition=null;
   }else display.progress+=step;
   return elapsed;
  }
  const revealing=display.phase==='revealing';
  let assetElapsed=elapsed;
  if(revealing&&this.displayDelay>0){
   const consumed=Math.min(this.displayDelay,assetElapsed);
   this.displayDelay-=consumed;
   assetElapsed-=consumed;
  }
  if(assetElapsed<=0)return elapsed;
  const step=assetElapsed/display.transition.duration;
  const end=revealing?1:0;
  if(Math.abs(end-display.progress)<=step+1e-9){
   display.progress=end;
   display.phase=revealing?'visible':'hidden';display.transition=null;
   if(!revealing&&this.showEnding&&(this.virtual||this.vrEnv.id==='mr'||this.vrEnv.reveal<=.001))this.resetShow();
  }else display.progress+=revealing?step:-step;
  return elapsed;
 }

 get openingOpacity(){
  if(!this.show)return 0;
  if(this.roomWait||this.menu==='preset-load'||this.menu==='preset-error')return 1;
  if(this.menu!=='show'||this.showEnding)return 0;
  if(this.display.phase==='hidden'||this.display.phase==='statue')return 1;
  if(this.display.phase==='awakening')return Math.max(0,1-this.display.progress/.22);
  const envFade=!this.virtual&&this.vrEnv?.id!=='mr'?(this.vrEnv.reveal??0)/.35:0;
  return this.display.phase==='revealing'?Math.max(0,1-Math.max(this.display.progress/.18,envFade)):0;
 }

 adjustFloor(cm){
  this.director?.root.reset();
  const delta=this.room.setFloorOffset(cm);
  for(const motion of this.motions)if(motion.onFloor){
   motion.transform.anchor.y+=delta;
   if(motion.transform.surface?.origin)motion.transform.surface.origin.y+=delta;
  }
  for(const c of this.consoles)if(c.onFloor)c.fixedPose[13]+=delta;
 }

 pinch(id,pose,target,planes,viewer){
  if(target.button){this.action(target.button);return;}
  if(target.overPanel||this.loading||this.held||this.heldPortal)return;
  if(target.consoleButton){
   const {consoleItem,buttonCenter}=target.consoleButton;
   if(pose.time>=(consoleItem.cooldownUntil??-Infinity)){
    consoleItem.cooldownUntil=pose.time+900;
    consoleItem.pulseAt=pose.time;
    this.toggleReality({origin:buttonCenter,source:'console'});
   }
   return;
  }
  if(target.opening){this.openingLayout=target.opening;this.placingOpening=false;this.status='已摆放开场牌';return;}
  if(target.portal){
   const previous=this.portals[target.portal.id];
   if(previous)this.exitingPortals.push({...previous,reveal:previous.reveal??1});
   this.portals[target.portal.id]={...target.portal,reveal:0};
   this.status=`已放置${target.portal.id==='a'?'蓝色传送门 A':'橙色传送门 B'} · 可随时捏住拖动与旋转`;
   this.pendingPortal=target.portal.id==='a'&&!this.portals.b?'b':null;
   return;
  }
  if(target.portalGrab){
   const {portal,mode,distance}=target.portalGrab;
   this.heldPortal={id,...startPortalGrab(portal,pose,mode,distance)};
   this.status='';
   return;
  }
  if(this.show){
   if(target.contact)this.hold(id,target.grabMode,pose,target.contact);
   return;
  }
  if(target.asset&&!target.contact){this.selected=target.asset.item;this.status='';return;}
  if(!this.presentation&&this.menu!=='home')return;
  if(this.pending){
   if(!target.hit)return;
   const {planeId,position}=target.hit,plane=planes.find(p=>p.id===planeId);
   if(!plane)return;
   const pending=this.pending,surface=surfaceFromPlane(plane,viewer);
   if(pending.entry.kind==='motion'){
    const transform={anchor:xyz(position),height:pending.height,yaw:pending.moving?.transform.yaw??Math.atan2(viewer[0]-position[0],viewer[2]-position[2]),surface};
    const motion=pending.moving??{id:++this.motionSerial,kind:'motion',entry:pending.entry,token:pending.token};
    motion.transform=transform;motion.onFloor=this.room.surfaces.get(planeId)?.floor===true;
    if(!pending.moving)this.motions.push(motion);
    this.selected=motion;
   }else if(pending.entry.kind==='table'){
    if(!this.placeTable(pending,position,viewer))return;
   }else if(pending.entry.kind==='console'){
    if(!pending.moving&&this.physics.instances.length+this.tables.length+this.consoles.length>=MAX_PROPS){this.status='物品已满，请先移除一件';return;}
    const nextPose=consolePose(position,viewer),onFloor=this.room.surfaces.get(planeId)?.floor===true;
    if(pending.moving){
     pending.moving.fixedPose=nextPose;pending.moving.sizeScale=pending.size??1;pending.moving.onFloor=onFloor;
     this.selected=pending.moving;
    }else{
     const placed=createConsole(++this.consoleSerial,nextPose,{sizeScale:pending.size??1,onFloor});
     this.consoles.push(placed);this.selected=placed;
    }
   }else{
    if(this.physics.instances.length+this.tables.length>=MAX_PROPS){this.status='物品已满，请先移除一件';return;}
    const placed=this.physics.place(pending.asset,xyz(position),surface,pending.size);
    if(pending.asset.size>=.8&&Math.abs(surface.normal[1])>.85){
     const pose=poseMatrix(placed.body),currentYaw=Math.atan2(pose[8],pose[10]);
     const targetYaw=Math.atan2(viewer[0]-position[0],viewer[2]-position[2]);
     this.physics.turn(placed,targetYaw-currentYaw);
    }
    this.selected=placed;
   }
   if(this.virtual||this.anchored){
    this.display=pending.entry.kind==='motion'&&this.statueHold?{phase:'statue',progress:1,transition:null}:{phase:'visible',progress:1,transition:null};
   }
   this.confirmation={hit:target.hit,name:pending.entry.name,until:pose.time+1400};
   this.pending=null;this.status='';return;
  }
  if(this.display.phase!=='visible')return;
  if(this.mode==='attach'){
   const item=this.item;
   if(kindOf(item)==='object'&&item?.asset&&pose.motionPoint){
    this.selected=this.physics.attach(pose,item,item.asset,item.sizeScale);
    this.held={id,mode:'attach'};this.status='';
   }
   return;
  }
  if(target.contact)this.hold(id,target.grabMode,pose,target.contact);
 }

 hold(id,mode,pose,contact){
  this.selected=contact.item;this.status='';
  const distance=mode==='ray'?norm(sub(contact.hit,pose.ray.origin)):null;
  this.held={id,mode,distance};
  if(mode==='grasp')this.held.trackedFingers=pose.fingers.map(Boolean);
  this.physics.grip(this.gripPose(pose),contact);
 }

 natural(id,state,pose){
  const extension=pose.grasp;
  if(extension===null){state.graspArmed=false;state.graspUntil=0;}
  else if(extension>=GRASP_OPEN){state.graspArmed=true;state.graspUntil=0;}
  else if(state.graspArmed&&extension<=GRASP_CLOSED){
   state.graspArmed=false;state.graspUntil=pose.time+110;
  }
  if(extension!==null&&pose.time<state.graspUntil){
   const contact=graspContact(this.physics,pose);
   if(contact){this.hold(id,'grasp',pose,contact);resetGrasp(state);}
  }
 }

 gripPose(pose){
  if(this.held?.mode==='grasp')return pose.grasp===null?null:{...pose,pinch:pose.motionPoint};
  if(this.held?.mode!=='ray')return pose.motionPoint?pose:null;
  return pose.ray?{...pose,pinch:at(pose.ray,this.held.distance),motionPoint:null,axes:AXES}:null;
 }

 followHeld(pose){
  const grasp=this.held.mode==='grasp';
  // Check release BEFORE pushing the opening/decelerated frame into physics samples.
  if(grasp&&pose.grasp!==null&&pose.grasp>=GRASP_OPEN){this.drop(true);return;}
  if(!grasp&&pose.gap!==null&&pose.gap>.038){this.drop(true);return;}
  const grip=this.gripPose(pose);
  const lostFingers=grasp&&this.held.trackedFingers.some((tracked,i)=>tracked&&!pose.fingers[i]);
  if(!grip||lostFingers||(!grasp&&pose.gap===null)){
   const swing=this.physics.held?norm(this.physics.releaseVelocity().v):0;
   this.drop(swing>=.32);
   return;
  }
  this.physics.follow(grip);
 }

 updateLeftHand(input,time,canSnap){
  const joints=input?.joints,thumb=joints?.[4],index=joints?.[8];
  if(!input&&this.snapMode!=='charge')this.snapHand=null;
  if(input&&(!this.snapHand||(this.snapMode!=='charge'&&this.snapHand.id!==input.id)))this.snapHand={id:input.id,snap:null,last:null};
  const state=this.snapHand;
  let detected=false;
  if(state){
   if(input)state.id=input.id;
   const pose={joints,time,gap:thumb&&index?norm(sub(thumb,index)):null};
   if(canSnap)detected=updateSnap(state,pose,this.snapMode);
   else if(state.snap?.phase!=='released')state.snap=null;
   state.last=pose;
  }
  this.snapFeedback=state?snapFeedback(state,time):null;
  this.menuPinch=null;
  return detected;
 }

 stageCommand(action,viewer,time){
  const d=this.director;
  if(!d||!action||this.venueChange)return;
  if(action==='venue'){
   const ids=STAGE_IDS.filter(id=>id!=='off'&&id!=='studio');
   const next=ids[(ids.indexOf(this.stageConfig.id)+1)%ids.length];
   this.changeVenue(next).catch(async error=>{
    if(this.disposed||error.name==='AbortError')return;
    this.status='换台失败 · '+error.message;
    try{await this.selectStage('studio');}
    catch(fallback){if(!this.disposed&&fallback.name!=='AbortError')this.status=fallback.message;}
   });
   return;
  }
  if(action==='palm'){
   this.setPerformance(this.performance.size==='palm'?'stage':'palm');
   return;
  }
  if(d.opening.active){
   if(action==='replay'||action==='skip'){d.opening.advance('skip');return;}
   if(action==='snap'||action==='next'){d.opening.advance(action);return;}
   if(action==='menu')d.opening.finish('menu');
  }
  if(action==='reality')this.toggleReality({source:'pill'});
  if(action==='play')d.playing=!d.playing;
  if(action==='bullet')this.setPerformance(this.playbackRate===0?'normal':'freeze');
  if(action==='menu'){this.presentation=false;this.menu='home';}
  if(action==='snap'&&this.canPerform){
   const m=this.lastViewerMatrix;
   const source=[0,1,2].map(i=>m[12+i]-m[8+i]*.72+m[i]*.23-m[i+4]*.21);
   this.lastSnapTime=time;
   this.triggerSnapImpact('summon',source,time,viewer);
  }
  if(action==='replay'&&this.revealable){
   if(this.startOpening())return;
   this.setPerformance('normal');d.playing=true;d.seek(0);
   this.startDisplay('entrance',0,{viewer});
  }
 }

 frame(frame){
  if(frame.spaceId!==this.spaceId)this.reset(frame.spaceId);
  this.stageOpaque=frame.environmentBlendMode==='opaque';
  this.roomWait=frame.roomWait;
  this.lastFrameTime=frame.time;
  if(this.roomWait){
   this.suspend();
   const distance=this.show?2.35*this.showOpeningScale:1.22;
   const preloadEntry=this.requiredEnvironmentEntry;
   return {state:this.ui,panel:multiply(frame.viewerMatrix,translated(0,0,-distance)),panelSize:this.show?openingSize(this.showOpeningScale):null,
    guides:[],hits:[],rays:[],motions:[],instances:[],tables:[],handInputs:[],
    environment:!this.stageEnabled&&preloadEntry?{id:preloadEntry.id,entry:preloadEntry,kind:preloadEntry.kind,reveal:0}:null,
    display:{phase:'hidden',progress:0,transition:null}};
  }
  if((this.anchored||this.virtual||this.preset)&&!this.entryPose){
   // The host already supplies room-mode views, planes and hands in anchor coordinates.
   this.entryPose=this.anchored?identity():entryFloorPose(frame.viewerMatrix);
   if(this.preset)this.loadPreset();
  }
  const elapsed=this.advanceDisplay(frame.time);
  this.practice??=this.anchored?[]:practicePlanes(frame.viewerMatrix,this.virtual);
  this.room.update(frame.planes);
  const roomHasFloor=this.room.floors.some(({source})=>source.id!=='reference-floor');
  if(roomHasFloor)this.room.remove('reference-floor');
  const roomPlanes=this.room.update(this.practice.filter(p=>p.id!=='reference-floor'||!roomHasFloor));
  const viewer=frame.viewerMatrix.slice(12,15);
  this.lastViewerMatrix=frame.viewerMatrix;
  const presetBusy=this.menu==='preset-load'||this.menu==='preset-error';
  if(!this.virtual&&!this.show&&this.vrEnv.id!=='mr'&&this.vrEnv.preview&&this.vrEnv.mode==='idle'&&!presetBusy&&this.activeEnvironmentReady){
   triggerEnvironmentOpen(this.vrEnv,{...this.stageCenterAndFloor(viewer),viewerMatrix:frame.viewerMatrix});
  }
  this.audio?.updateListener(frame.viewerMatrix);
  if(!this.stageEnabled)this.audio?.updateEnvironmentAmbience?.(this.activeEnvironment.audio,this.vrEnv.reveal);
  const horizontal=roomPlanes.filter(p=>Math.abs(p.matrix[5])>.85&&p.label?.toLowerCase()!=='ceiling'&&
   (isTable(p)||p.matrix[13]<=Math.max(1.15,viewer[1]-.05)));
  const nativeIds=new Set(frame.planes.map(p=>p.id));
  this.nativePlanes=frame.planes.length;
  this.nativeRaised=horizontal.filter(p=>nativeIds.has(p.id)&&!this.room.surfaces.get(p.id)?.floor).length;
  const pendingKind=this.pending?.entry.kind;
  const validPlanes=pendingKind==='table'?horizontal.filter(p=>this.room.surfaces.get(p.id)?.floor):
   pendingKind==='motion'&&!this.virtual?horizontal.filter(p=>p.id!=='reference-floor'):horizontal;
  const portalPlanes=this.pendingPortal?roomPlanes.filter(p=>p.label?.toLowerCase()!=='ceiling'):[];
  this.eligiblePlanes=validPlanes.length;
  const pill=this.director?.pill.update?.(frame,{
   enabled:!this.preview&&!this.venueChange&&this.presentation&&this.stageStatus==='ready'&&this.canPerform,
   blocked:!!(presetBusy||this.showEnding||this.held||this.heldPortal||this.pending||this.pendingPortal||
    this.snapFeedback||this.lensState.ring||this.performance.palm||this.telekinesis?.phase==='locked'||frame.visibility==='visible-blurred'),
   inVR:this.isInVr,opaque:this.virtual||this.stageOpaque,playing:this.director.playing,
   bullet:this.playbackRate===0,palmMode:this.performance.size==='palm',waiting:this.director.opening.waiting,reducedMotion:this.intro.reducedMotion
  });
  if(pill?.action)this.stageCommand(pill.action,viewer,frame.time);
  if(pill?.consumed!=null)frame={...frame,inputs:frame.inputs.filter(input=>input.id!==pill.consumed)};
  const consumed=this.cardInput?.(this.director?.opening,frame,this.director?.root.pose);
  if(consumed!=null)frame={...frame,inputs:frame.inputs.filter(input=>input.id!==consumed)};
  const left=frame.inputs.find(input=>input.kind==='hand'&&input.handedness==='left');
  const inShowFlow=this.show&&!presetBusy;
  const showWaiting=inShowFlow&&this.menu==='show'&&!this.showEnding&&(this.display.phase==='hidden'||this.display.phase==='statue');
  if(showWaiting&&!this.rawMotionsViewReady)this.showWarmupSince??=frame.time;
  else if(!showWaiting||this.rawMotionsViewReady)this.showWarmupSince=null;
  const showWarming=showWaiting&&!this.showAssetsReady;
  const showReady=inShowFlow&&!this.showEnding&&!showWarming;
  const waitingForCue=showReady&&(this.display.phase==='hidden'||this.display.phase==='statue');
  // A snap that hides the scene drops held props before applying any throw velocity.
  const snapDetected=this.updateLeftHand(left,frame.time,!presetBusy&&!showWarming&&(!this.show||showReady));
  this.audio?.updateSnapCharge(this.snapFeedback);
  if(snapDetected){
   this.lastSnapTime=frame.time;
   globalThis.__xrRecorder?.mark?.('snap-detected',{show:this.show,menu:this.menu,phase:this.display?.phase,waitingForCue,showReady,env:this.vrEnv?.id},true);
   const snapOrigin=this.snapFeedback?.position??this.snapHand?.snap?.position??left?.joints?.[4]??null;
   if(this.director?.opening.active){
    this.director.opening.advance('snap');
   }else if(this.display.phase==='statue'){
    this.awakenStatue(snapOrigin,frame.time,viewer);
   }else if(waitingForCue&&this.startOpening()){
    this.status='正在开场';
   }else if(waitingForCue){
    this.startDisplay('entrance',0,{origin:snapOrigin,viewer});
    this.triggerSnapImpact('summon',snapOrigin,frame.time,viewer);
   }else if(showReady){
    this.showEnding=true;
    this.startDisplay('exit',this.display.progress,{origin:snapOrigin,viewer});
    this.triggerSnapImpact('exit',snapOrigin,frame.time,viewer);
   }else if(!this.show){
    this.toggleDisplay(snapOrigin,frame.time,viewer);
   }
   if(this.show){this.presentation=true;this.menu='show';}
  }
  const performing=showReady&&(this.display.phase==='visible'||this.display.phase==='awakening'||this.display.phase==='statue');
  const right=frame.inputs.find(input=>input.kind==='hand'&&input.handedness==='right');
  this.updatePalm(left,right,elapsed);
  const tkBusy=this.telekinesis?.phase==='locked'||this.telekinesis?.phase==='priming';
  const consoleStep=updateConsoles(this.consoles,{leftHand:left,rightHand:right,time:frame.time,elapsed,allowed:!presetBusy&&!showWarming&&!this.showEnding&&!this.pending&&!this.held&&!this.heldPortal&&!tkBusy});
  if(consoleStep.triggered)this.toggleReality({origin:consoleStep.triggered.origin,source:'console'});
  const ripAllowed=!presetBusy&&!waitingForCue&&!this.showEnding&&!this.snapFeedback&&!this.lensState.ring&&!this.performance.palm&&!this.held&&!this.heldPortal&&!this.pending&&!this.pendingPortal&&!consoleStep.active&&!tkBusy&&frame.time>=this.lensEndedAt+RIP_POST_LENS_COOLDOWN_MS;
  const ripStep=updateRealityRip(this.ripState,{leftJoints:left?.joints,rightJoints:right?.joints,viewerMatrix:frame.viewerMatrix,time:frame.time,elapsed,allowed:ripAllowed});
  this.ripState=ripStep.state;
  if(ripStep.triggered)this.toggleReality({origin:ripStep.origin,source:'rip'});
  const canToggleMenu=!presetBusy&&!waitingForCue&&!this.showEnding&&!this.snapFeedback&&!this.lensState.ring&&!this.performance.palm&&!this.held&&!this.heldPortal&&!consoleStep.active&&!ripStep.active&&!tkBusy;
  const palmMenuStep=updatePalmMenu(this.palmMenu,{leftJoints:left?.joints,rightJoints:right?.joints,viewerMatrix:frame.viewerMatrix,time:frame.time,elapsed,allowed:canToggleMenu});
  this.palmMenu=palmMenuStep.state;
  if(palmMenuStep.toggled){
   this.presentation=!this.presentation;
   if(this.presentation){this.heldPortal=null;this.pendingPortal=null;if(inShowFlow)this.menu='show';}
   this.audio?.playLensToggle(!this.presentation);
  }
  const palmMenuUi=palmMenuStep.ui;
  const opacity=this.openingOpacity;
  const panelSize=opacity?openingSize(this.showOpeningScale):null;
  const [panelWidth,panelHeight]=panelSize??[WIDTH,HEIGHT];
  const panel=opacity?multiply(this.openingAnchor(frame.viewerMatrix),translated(0,.025*Math.sin(frame.time/850)+.12*(1-opacity),0)):
   multiply(frame.viewerMatrix,translated(.43,.06,-1.22));
  const tracked=frame.inputs.flatMap(input=>{const pose=handPose(input,frame.time,viewer);return pose?[{id:input.id,pose}]:[];});
  this.handCount=tracked.length;
  if(this.confirmation&&frame.time>this.confirmation.until)this.confirmation=null;
  if(this.statusUntil&&frame.time>this.statusUntil){this.status='';this.statusUntil=0;}
  if(frame.time>=this.flickHitUntil)this.flickHitUntil=0;
  const active=new Set(tracked.map(input=>input.id));
  for(const [id,state] of this.hands)if(!active.has(id)||frame.time-(state.last?.time??frame.time)>175){
   if(this.held?.id===id){
    const swing=this.physics.held?norm(this.physics.releaseVelocity().v):0;
    this.drop(swing>=.32);
   }
   if(this.heldPortal?.id===id)this.heldPortal=null;
   this.hands.delete(id);
  }
  if(waitingForCue&&(this.display.phase==='hidden'||this.display.phase==='statue')&&!this.snapFeedback){
   this.waitSince??=frame.time;
   this.guide=snapDemonstration(frame.time-this.waitSince,this.snapMode==='quick');
  }else{this.waitSince=null;this.guide=null;}
  const editingOpening=!this.presentation&&this.menu==='opening';
  const floors=editingOpening&&this.placingOpening?this.room.floors.map(({plane})=>plane):[];
  let openingPreview=editingOpening?{pose:this.openingAnchor(frame.viewerMatrix),scale:this.openingLayout?.scale??1}:null;
  let portalPreview=null,aimedPortalId=null,telekinesisStep=null;
  const canManipulateBase=performing||(!this.show&&(this.display.phase==='visible'||this.display.phase==='awakening'||this.display.phase==='statue')&&!this.pending&&!this.pendingPortal&&(this.presentation||this.menu==='home')&&!this.loading);
  const canTelekinesisBase=performing||(!this.show&&(this.display.phase==='visible'||this.display.phase==='awakening'||this.display.phase==='statue')&&!this.pending&&!this.pendingPortal&&(this.presentation||this.collapsed||['home','scene','tune'].includes(this.menu))&&!this.loading);
  const tkStageBounds=this.show&&this.vrEnv?.id!=='mr'&&this.vrEnv?.stageCenter?{center:this.vrEnv.stageCenter,radius:3.0}:null;
  const rays=[],targets=[];let hover=null;this.aimedAsset=null;
  for(const {id,pose} of tracked){
   if(!this.hands.has(id))this.hands.set(id,{pinch:'waiting',pinchPulseAt:-Infinity,graspArmed:false,graspUntil:0,flick:'waiting',last:null});
   const state=this.hands.get(id),ray=pose.ray;
   const pinched=state.pinch==='ready'&&pose.gap!==null&&pose.gap<.024;
   if(pose.gap===null)state.pinch='waiting';
   else if(pose.gap>.038)state.pinch='ready';
   else if(pinched){state.pinch='closed';state.pinchPulseAt=frame.time;}
   const pinchClose=pose.gap===null?0:Math.max(0,Math.min(1,(.058-pose.gap)/(.058-.024)));
   const pinchPulse=Math.max(0,Math.min(1,1-(frame.time-(state.pinchPulseAt??-Infinity))/280));
   const view=this.ui,ui=this.presentation?null:hitPanel(ray,panel,panelWidth,panelHeight);
   const button=ui&&buttons(view).find(b=>ui.u>=b.x&&ui.u<=b.x+b.w&&ui.v>=b.y&&ui.v<=b.y+b.h);
   const overPanel=!!(ui&&(button||panelCovers(view,ui.v)));
   const placing=!this.presentation&&this.pending&&this.menu==='home';
   const placingPortal=!this.presentation&&!!this.pendingPortal&&this.menu==='portals';
   const hit=overPanel?null:placing?pickPlane(ray,validPlanes):placingPortal?pickPlane(ray,portalPlanes):floors.length?pickPlane(ray,floors):null;
   const opening=hit&&editingOpening?this.moveOpening(hit,viewer):null;
   if(opening)openingPreview=opening;
   let portal=null;
   if(placingPortal&&!overPanel&&ray){
    if(hit){
     const hitPlane=portalPlanes.find(p=>p.id===hit.planeId);
     if(hitPlane){
      const surface=surfaceFromPlane(hitPlane,viewer);
      portal=portalFromSurface(this.pendingPortal,hit.position,surface,viewer);
      portalPreview=portal;
     }
    }else{
     // Allow placing a portal freely at any oblique 3D angle in mid-air!
     portal=portalFloating(this.pendingPortal,ray,pose.palmAxes,viewer);
     portalPreview=portal;
    }
   }
   const canManipulate=canManipulateBase;
   let tkLocked=false,tkActive=false;
   if(!telekinesisStep){
    const tkLockedBefore=this.telekinesis?.phase==='locked';
    // Cupped palm-up/toward-user posture is never used to click a vertical HUD panel button,
    // so do not let the right-side panel behind the hand block telekinesis lock-in.
    const palmUpClaw=pose.palmAxes?pose.palmAxes[2][1]>=.18:false;
    const panelBlocksTk=overPanel&&!palmUpClaw;
    const tkAllowed=canTelekinesisBase&&(tkLockedBefore||!panelBlocksTk)&&!showWarming&&!this.held&&!this.heldPortal&&!this.placingOpening&&!this.snapFeedback&&!this.lensState.ring&&!this.performance.palm&&!palmMenuUi&&!consoleStep.active&&!ripStep.active&&this.motions.length>0;
    telekinesisStep=updateTelekinesis(this.telekinesis,{joints:pose.joints,viewerMatrix:frame.viewerMatrix,motions:this.motions,selected:this.selected,stageBounds:tkStageBounds,time:frame.time,elapsed,allowed:tkAllowed});
    this.telekinesis=telekinesisStep.state;
    if(telekinesisStep.justLocked)this.audio?.playLensToggle?.(true);
    else if(telekinesisStep.justReleased)this.audio?.playLensToggle?.(false);
    tkLocked=telekinesisStep.locked;
    tkActive=telekinesisStep.active;
   }
   const canGrab=canManipulate&&!overPanel&&!tkLocked;
   const canGrabPortal=!this.show&&!this.presentation&&!overPanel&&!this.pending&&!this.pendingPortal&&!this.loading&&!this.held&&!tkLocked&&
    (this.portals.a||this.portals.b)&&(this.menu==='portals'||(this.menu==='home'&&canManipulate));
   const touch=performing||this.mode==='touch';
   const canEditItem=!this.show&&!this.presentation&&!this.pending&&!this.pendingPortal&&!this.loading&&!tkLocked&&
    (this.menu==='home'?this.mode!=='attach':['scene','tune'].includes(this.menu));
   const canSelect=canEditItem&&(this.display.phase==='visible'||this.display.phase==='statue');
   const canSelectConsole=canEditItem&&this.consoles.length>0;
   const canPressConsole=!overPanel&&!presetBusy&&!showWarming&&!this.showEnding&&!this.pending&&!this.pendingPortal&&!this.held&&!this.heldPortal&&!tkLocked;
   const consoleButtonHit=canPressConsole&&ray?aimConsoleButton(ray,this.consoles):null;
   const prop=ray&&!overPanel&&(canSelect||canGrab&&(performing||this.mode==='ray'))?this.physics.aim(ray.origin,ray.direction,performing):null;
   const asset=ray&&!overPanel&&(canSelect||canSelectConsole)?((canSelect&&this.mode==='ray'&&prop)||
    aimSceneAsset(ray,canSelect?prop:null,canSelect?this.motions:[],canSelect?this.tables:[],motion=>this.performancePose(motion,viewer),canSelectConsole?this.consoles:[])):null;
   const rayContact=canGrab&&(performing||this.mode==='ray')?prop:null;
   const nearPortalHit=canGrabPortal&&pose.pinch?nearPortal(pose.pinch,this.portals):null;
   const canRayPortal=canGrabPortal&&(this.menu==='portals'||this.mode==='ray');
   const rayPortalHit=canRayPortal&&ray?aimPortal(ray,this.portals):null;
   if(rayPortalHit&&!this.heldPortal&&!tkLocked)aimedPortalId??=rayPortalHit.portal.id;
   if(asset&&!this.held&&!this.heldPortal&&!tkLocked)this.aimedAsset=nameOf(asset.item);
   if(button&&this.held?.id!==id&&this.heldPortal?.id!==id&&!tkLocked)hover??=button.id;
   if(hit)targets.push(hit);
   if(!this.presentation&&!tkLocked&&ray&&(!waitingForCue||overPanel)){
    const panelHit=overPanel&&this.held?.id!==id&&this.heldPortal?.id!==id?(button?.enabled?'button':'surface'):null;
    const assetHit=!panelHit&&!this.held&&!this.heldPortal&&(consoleButtonHit||asset||rayContact);
    const portalHit=!panelHit&&!assetHit&&(this.heldPortal?.id===id?{hit:this.portals[this.heldPortal.portalId]?.center}:rayPortalHit);
    rays.push({...ray,kind:'hand',panelHit,assetHit:!!assetHit,portalHit:!!portalHit,editing:!this.show,
     pinched:state.pinch==='closed',pinchClose,pinchPulse,
     end:panelHit?ui.position:consoleButtonHit?.hit??portalHit?.hit??assetHit?.hit??hit?.position??(portal?portal.center:at(ray,this.held?.distance??this.heldPortal?.distance??2))});
   }
   if(this.heldPortal?.id===id){
    const activePortal=this.portals[this.heldPortal.portalId];
    if(!activePortal||this.show||this.presentation||pose.gap===null||pose.gap>.038)this.heldPortal=null;
    else followPortalGrab(this.heldPortal,activePortal,pose);
    resetGrasp(state);state.flick='waiting';
   }else if(this.held?.id===id){this.followHeld(pose);resetGrasp(state);state.flick='waiting';}
   else if(tkLocked){resetGrasp(state);state.flick='waiting';}
   else{
    const panelPinch=pinched&&overPanel;
    if(canManipulate&&(performing||this.mode!=='attach')&&!panelPinch&&!this.held&&!this.heldPortal&&!tkActive)this.natural(id,state,pose);
    else resetGrasp(state);
    if(pinched&&!this.held&&!this.heldPortal){
     const near=canGrab&&touch&&pose.motionPoint?this.physics.contact(pose.pinch,CONTACT):null;
     const contact=near??rayContact;
     // Prefer grabbing a nearby 3DGS prop over a portal; otherwise allow near-touch or ray grabbing a portal!
     const portalGrab=!contact&&canGrabPortal?(nearPortalHit?{portal:nearPortalHit.portal,mode:'touch',distance:nearPortalHit.distance}:
      rayPortalHit?{portal:rayPortalHit.portal,mode:'ray',distance:rayPortalHit.distance}:null):null;
     this.pinch(id,pose,{button,consoleButton:consoleButtonHit,overPanel,hit,opening,portal,portalGrab,asset,contact,grabMode:near?'touch':'ray'},validPlanes,viewer);
    }
    if(canManipulate&&!this.held&&!this.heldPortal&&!panelPinch&&!tkActive){
     if(updateFlick(this.physics,state,pose)){state.flickUntil=pose.time+210;this.flickHitUntil=pose.time+850;}
    }else state.flick='waiting';
   }
   state.last=pose;
  }
  if(!telekinesisStep&&this.telekinesis){
   const tkAllowed=canTelekinesisBase&&!showWarming&&!this.held&&!this.heldPortal&&!this.placingOpening&&!this.snapFeedback&&!this.lensState.ring&&!this.performance.palm&&!palmMenuUi&&!consoleStep.active&&!ripStep.active&&this.motions.length>0;
   telekinesisStep=updateTelekinesis(this.telekinesis,{joints:null,viewerMatrix:frame.viewerMatrix,motions:this.motions,selected:this.selected,stageBounds:tkStageBounds,time:frame.time,elapsed,allowed:tkAllowed});
   this.telekinesis=telekinesisStep.state;
   if(telekinesisStep.justReleased)this.audio?.playLensToggle?.(false);
  }
  if(!this.show||performing){
   this.physics.advance(frame.time);
   const warps=stepPortals(this.physics,this.portals,frame.time,this.portalPrevious);
   if(warps.length){
    const last=warps.at(-1);
    this.lastWarp={asset:last.item.asset.name,from:last.from,to:last.to,time:last.time};
    this.audio?.playPortalWarp(last.exitPos,last.to);
   }
  }
  if(this.menu==='tune'&&!this.placed.includes(this.selected)){this.selected=null;this.menu='home';}
  if(this.held&&!this.physics.held)this.held=null;
  if(!this.revealable&&this.display.phase!=='hidden')this.resetDisplay();
  if(this.menu==='scene')this.page=Math.min(this.page,Math.max(0,Math.ceil(this.count/PAGE_SIZE)-1));
  const aiming=!this.presentation&&this.pending&&this.menu==='home';
  const aimed=aiming&&validPlanes.find(p=>p.id===targets[0]?.planeId);
  this.aimedSurface=aimed?surfaceName(aimed,this.room.surfaces.get(aimed.id)?.floor):null;
  const plane=aimed||(aiming&&validPlanes.find(p=>p.id!=='reference-floor'));
  const hits=aiming||editingOpening?targets:this.confirmation&&this.menu==='home'?[this.confirmation.hit]:[];
  const practiceTable=this.virtual&&horizontal.find(p=>p.id==='practice-table');
  const guides=this.anchored?roomPlanes.filter(p=>this.room.surfaces.get(p.id)?.floor||p.orientation==='vertical'):
   this.menu==='room'?frame.planes:
   this.menu==='floor'?this.room.floors.map(({plane})=>plane):[...new Set([practiceTable,plane].filter(Boolean))];
  const hand=tracked.find(p=>p.id===this.held?.id)||tracked.find(p=>(this.hands.get(p.id)?.flickUntil??0)>frame.time)||tracked[0];
  const joints=this.bones?hand?.pose.joints:null;
  const handActive=!!hand&&(this.held?.id===hand.id||this.telekinesis?.phase==='locked'||(this.hands.get(hand.id)?.flickUntil??0)>frame.time);
  const showAnimationPreview=aimed&&this.pending.entry.kind==='motion';
  const tablePreview=aimed&&this.pending.entry.kind==='table'?
   {asset:this.pending.asset,fixedPose:displayTablePose(targets[0].position,viewer),reveal:false}:null;
  const consolePreview=aimed&&this.pending.entry.kind==='console'?
   {fixedPose:consolePose(targets[0].position,viewer),sizeScale:this.pending.size??1,press:0,hover:.6,pulseAt:-Infinity}:null;
  const overlays=this.presentation?
   {panel:opacity?panel:null,hover:null,rays:[],hits:[],joints:null,guides:[],preview:null,height:0}:
   {panel,hover,rays,hits,joints,guides:this.show||presetBusy?[]:guides,
    preview:showAnimationPreview?translated(...targets[0].position):null,height:showAnimationPreview?this.pending.height:0};
  advancePortalTransitions(this.portals,this.exitingPortals,elapsed);
  const {size,palm,scanProgress}=this.performance,performer=this.performanceMotion;
  const motions=size==='giant'||palm||scanProgress<1?this.motions.map(motion=>motion===performer?
   {...motion,transform:this.performancePose(motion,viewer),scanProgress}:motion):this.motions;
  const tkUiBase=telekinesisStep?.ui??null;
  const tkEffective=tkUiBase?.targetId!=null?motions.find(m=>m.id===tkUiBase.targetId):null;
  const telekinesisUi=tkUiBase?(tkEffective?{...tkUiBase,anchor:{...tkEffective.transform.anchor},yaw:tkEffective.transform.yaw,height:tkEffective.transform.height}:tkUiBase):null;
  const hadLensRing=!!this.lensState.ring;
  this.activeLens=computeLensPose({source:this.lens.source,style:this.lens.style,leftHand:left,rightHand:right,viewerMatrix:frame.viewerMatrix,motions,instances:this.physics.instances,tables:this.tables,time:frame.time,elapsed,held:this.held||(this.telekinesis?.phase==='locked'?{mode:'telekinesis'}:null),snapActive:!!this.snapFeedback,state:this.lensState,enabled:this.canUseLens,allowEmpty:this.hasVrPassthroughBackdrop});
  if(hadLensRing&&!this.lensState.ring)this.lensEndedAt=frame.time;
  let portalGlobalReveal=this.display.phase==='statue'||this.display.phase==='awakening'?1:this.display.progress;
  if(!this.virtual&&this.vrEnv.id!=='mr'&&this.display.phase==='revealing'){
   portalGlobalReveal=Math.max(portalGlobalReveal,Math.max(0,Math.min(1,(this.vrEnv.reveal-.32)/.55)));
  }
  const visiblePortals=this.show&&!(portalGlobalReveal>0)?{a:null,b:null}:this.portals;
  const stageLight=stageLightState(this.stageLight,frame.time,this.lastSnapTime,this.display.progress);
  const portalHighlight={held:this.heldPortal?.portalId??null,aimed:aimedPortalId};
  const envEntry=this.activeEnvironment;
  const preloadEntry=this.vrEnv.id==='mr'&&this.consoles.length>0&&this.lastVrEnvId&&this.lastVrEnvId!=='mr'
   ?environmentFor(this.environments,this.lastVrEnvId):null;
  const environment={
   id:this.vrEnv.id,entry:envEntry,preloadEntry,kind:envEntry.kind,ground:envEntry.ground,
   reveal:this.vrEnv.reveal,transition:this.vrEnv.transition,yaw:this.vrEnv.yaw,grounded:this.vrEnv.grounded!==false,
   yawOffset:envEntry.yawOffset??0,tripodHeight:envEntry.tripodHeight??1.55,exposure:envEntry.exposure??1,
   riftColors:envEntry.riftColors,groundTint:envEntry.groundTint,groundReflectivity:envEntry.groundReflectivity,
   floorY:this.vrEnv.floorY,stageCenter:this.vrEnv.stageCenter,origin:this.vrEnv.origin,
   portalCenter:this.vrEnv.portalCenter,portalForward:this.vrEnv.portalForward,
  };
  const nextVrShort=environmentFor(this.environments,this.vrEnv.id==='mr'?this.lastVrEnvId:this.vrEnv.id).short;
  const stageFrame=this.director?.tick(frame,this);
  if(this.venueChange)this.advanceVenue();
  return {...overlays,...stageFrame,pill:pill?.view,intro:this.intro,state:this.ui,virtual:this.virtual,virtualHand:this.virtualHand,handSkin:this.handSkin,wantsVirtualHands:this.wantsVirtualHands,environment:this.stageEnabled?null:environment,isInVr:this.isInVr,nextVrShort,tables:this.show&&!this.display.progress?[]:this.tables,tablePreview,consoles:this.consoles,consolePreview,instances:this.physics.instances,motions,playbackRate:this.playbackRate,handActive,handInputs:frame.inputs,
   display:stageFrame?.opening?{phase:'revealing',progress:stageFrame.opening.actor,transition:null}:{...this.display},panelSize,panelOpacity:opacity||1,openingPreview,snapDetected,snapFeedback:this.snapFeedback,palmMenu:palmMenuUi,realityRip:ripStep.ui,telekinesis:telekinesisUi,
   snapImpact:this.snapImpact,awakenOrigin:this.awakenOrigin,portals:visiblePortals,exitingPortals:this.exitingPortals,portalGlobalReveal,portalPreview,portalHighlight,lens:this.activeLens,stageLight};
 }

 report(){return {stageConfig:this.stageConfig,stageStatus:this.stageStatus,stageError:this.stageError,intro:this.intro,mode:this.mode,virtual:this.virtual,isInVr:this.isInVr,wantsVirtualHands:this.wantsVirtualHands,
  environmentStatus:{id:this.vrEnv.id,transition:this.vrEnv.transition,reveal:this.vrEnv.reveal,yaw:this.vrEnv.yaw,grounded:this.vrEnv.grounded!==false,preview:this.vrEnv.preview},
  hands:this.handCount,planes:this.room.surfaces.size,held:this.held?.mode??null,
  tables:this.tables.map(table=>({id:table.id,matrix:Array.from(table.fixedPose),splats:table.asset.gaussians.count})),
  consoles:this.consoles.map(c=>({id:c.id,matrix:Array.from(c.fixedPose),scale:c.sizeScale,press:c.press})),
  floors:this.room.floors.map(({plane})=>({id:plane.id,y:plane.matrix[13]})),
  ...this.ui,display:{...this.display},pending:this.pending?.entry.name??null,aimedSurface:this.aimedSurface,eligiblePlanes:this.eligiblePlanes,flicks:this.physics.flickCount,
  snapImpactStage:this.snapImpact?snapImpactState(this.snapImpact,this.revealTime??this.snapImpact.startTime)?.stage??null:null,
  portalDetails:{a:this.portals.a?{center:this.portals.a.center,normal:this.portals.a.normal}:null,b:this.portals.b?{center:this.portals.b.center,normal:this.portals.b.normal}:null},
  lastWarp:this.lastWarp,
  motions:this.motions.map(({id,entry,transform,token})=>{
   const metrics=this.media.readMotion(token),phase=legacyMotionPhase(this.display.phase);
   return {id,name:entry.name,playing:phase==='playing'&&this.playbackRate!==0,phase,revealProgress:this.display.progress,position:transform.anchor,
    height:transform.height,yaw:transform.yaw,time:metrics?.time??0,draws:metrics?.drawnFrames??0,modelQuality:metrics?.modelQuality};
  }),
  objects:this.physics.instances.map(({id,asset,body,sizeScale})=>({id,name:asset.name,size:asset.size*sizeScale,position:body.translation(),velocity:body.linvel()}))};}

 dispose(){this.disposed=true;this.cancelVenue();this.stageLoad?.abort();this.performerLoad?.abort();this.director?.dispose();this.restoreController?.abort();this.cancelPlacement();this.clearMotions();this.audio?.stopCharge(true);this.audio?.stopAmbience?.(true);this.physics.dispose();}
}
