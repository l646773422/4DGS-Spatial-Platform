import {ObjectPhysics,poseMatrix} from '../../objects/physics.js';
import {add,sub,scale,norm,cross,unit} from '../../objects/hand-space.js';
import {hitPanel,pickPlane,multiply,point,translated,identity} from '../../spatial/math.js';
import {surfaceFromPlane} from '../../spatial/placement.js';
import {XRRoom,entryFloorPose,isTable,practicePlanes} from './room.js';
import {buttons,panelCovers,WIDTH,HEIGHT,PAGE_SIZE} from './panel.js';
import {measureFingers,graspExtension,graspContact,updateFlick,updateSnap,snapFeedback,GRASP_CLOSED,GRASP_OPEN} from './hand-interaction.js';
import {EFFECTS,effectFor} from './effects.js';
import {updateMenuPinch} from './menu-gesture.js';
import {TABLE_ID,TABLE_SLOTS,displayTablePose,tabletop,adjustTable} from './table.js';
import {MAX_PROPS,capturePreset,restorePreset} from './scene-preset.js';
import {snapDemonstration} from './curtain.js';

const AXES=[[1,0,0],[0,1,0],[0,0,1]],SIZES=[.5,1,1.5,2,3,5,10,15],CONTACT=.018;
const DISPLAY_HINTS={hidden:'场景已隐藏',revealing:'场景正在显现',hiding:'场景正在退场'};
const SNAP_HINTS={charging:'保持指腹贴合，等雾丝聚拢',ready:'金光已凝聚，松开拇指和中指',released:'响指已触发'};
const xyz=([x,y,z])=>({x,y,z});
const center=(a,b)=>scale(add(a,b),.5);
const at=(ray,distance)=>add(ray.origin,scale(ray.direction,distance));
const surfaceName=(plane,floor)=>plane.id==='reference-floor'?plane.label:plane.id==='practice-table'?'练习桌':
 plane.id.startsWith(`${TABLE_ID}-`)?'展示桌':floor?'地面':isTable(plane)?'桌面':'水平面';
const key=(kind,id)=>`${kind}:${id}`;
const kindOf=item=>item?.kind??'object';
const nameOf=item=>item?.entry?.name??item?.asset.name;
const kindLabels={motion:'动画',object:'物品',table:'成套'};
const legacyMotionPhase=phase=>phase==='visible'?'playing':phase;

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
 constructor(R,items,{load,loadTable,loadTableAsset,media,preferred,exit,virtual,anchored=false,effects={},onEffectChange=()=>{},snapMode='charge',preset=null,show=false,savePreset}){
  Object.assign(this,{R,items,load,loadTable,loadTableAsset,media,preferred,exit,virtual,anchored,onEffectChange,snapMode,preset,show,savePreset});
  this.effects={entrance:effectFor('entrance',effects.entrance).id,exit:effectFor('exit',effects.exit).id};
  this.mode='touch';this.bones=false;this.virtualHand=false;this.collapsed=false;this.tab=items.some(item=>item.kind==='motion'&&item.id===preferred)?'motion':'object';
  this.motions=[];this.tables=[];this.motionSerial=0;this.tableSerial=0;this.reset(null);
 }

 reset(spaceId){
  const hadAssets=this.motions.length||this.tables.length||this.physics?.instances.length;
  this.restoreController?.abort();this.restoreController=null;this.entryPose=null;
  this.cancelPlacement();this.clearMotions();
  this.physics?.dispose();this.physics=new ObjectPhysics(this.R);this.room=new XRRoom(this.physics);
  this.spaceId=spaceId;this.practice=null;this.tables=[];this.hands=new Map();this.held=null;this.selected=null;this.handCount=0;
  this.menu=this.preset?'preset-load':'home';this.page=0;this.effectTab='entrance';this.failed=null;this.eligiblePlanes=0;this.collapsed=false;this.removal=null;
  this.nativePlanes=0;this.nativeRaised=0;
  this.presentation=false;this.menuPinch=null;
  this.fine=true;this.waitSince=null;this.guide=null;
  this.flickHitUntil=0;this.snapFeedback=null;this.resetDisplay();
  this.status=hadAssets?'空间已重新定位，请重新放置资产':'';
 }

 async loadPreset(){
  const controller=new AbortController();
  this.restoreController=controller;this.menu='preset-load';
  try{
   await restorePreset(this,this.preset,controller.signal);
   controller.signal.throwIfAborted();
   this.hands.clear();this.snapFeedback=null;
   if(this.show){
    this.menu='show';this.resetDisplay();
   }else{
    this.menu='home';this.display={phase:'visible',progress:1,transition:null};
   }
   this.status='已加载保存的场景';
  }catch(error){
   if(!controller.signal.aborted){this.menu='preset-error';this.status=error.message;}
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

 get count(){return this.motions.length+this.physics.instances.length+this.tables.length;}
 get revealable(){return this.motions.length+this.physics.instances.length>0||this.show&&this.tables.length>0;}
 get placed(){return [...this.motions,...this.tables,...this.physics.instances];}

 get item(){const placed=this.placed;return placed.includes(this.selected)?this.selected:placed.at(-1);}

 tuning(item){
  const motion=item.kind==='motion',table=item.kind==='table';
  const base=motion?item.entry.defaultHeight:(table?0.75:item.asset.size);
  const scale=motion?item.transform.height/base:item.sizeScale??1;
  const pose=motion?null:table?item.fixedPose:poseMatrix(item.body);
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
  else if(item.kind==='motion'){
   if(turning)item.transform.yaw+=turn;
   else item.transform.height=item.entry.defaultHeight*size;
  }else if(turning)this.physics.turn(item,turn);
  else this.physics.resize(item,size);
 }

 get options(){
  if(this.menu==='library'){
   const items=this.items.filter(item=>item.kind===this.tab||this.tab==='object'&&item.kind==='table');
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
  const hint=!this.handCount?'举起右手，等待手部追踪':SNAP_HINTS[snapPhase]||this.status||(this.loading?`正在准备 ${this.loadingItem.name}`:
   this.held?(this.held.mode==='grasp'?'已握住 · 张开手放下或投掷':'松开捏合，放下或投掷'):
   pending?(this.aimedSurface?'瞄准圆环，捏一下放置':pending.entry.kind==='table'?'指向地面预览展示桌':this.eligiblePlanes?'指向地面或桌面，直到出现圆环':'尚未找到平面，慢慢看向地面'):
   this.flickHitUntil?'弹击命中':
   this.confirmation?`已放置 ${this.confirmation.name}`:!item?'指向「放置数字资产」，捏一下':
   motionError?'动画加载中断':DISPLAY_HINTS[displayPhase]??(kind==='motion'?'动画正在播放':
   this.mode==='touch'?'伸手够到后握住，也可以用食指弹':this.mode==='ray'?'指向物品，捏一下抓起':'在空中捏合，吸起选中的物品'));
  const detail=this.loading?({download:'正在下载素材',config:'正在读取素材',decode:'正在解码动画',render:'正在准备画面'}[this.loadStage]||'完成后会显示放置提示'):
   pending?`待放 ${pending.entry.name}${this.aimedSurface?` · ${this.aimedSurface}`:size?` · ${size}`:''}`:
   this.failed?'可以重试，也可以选择其他资产':
   this.confirmation&&kind==='object'&&displayPhase==='visible'&&this.mode==='touch'?'右手握住，或用食指弹击':
   this.count?`${size?`${size} · `:''}右手打响指，或用入场、退场按钮`:'用右手拇指和食指捏合';
  const options=this.options;
  return {menu:this.menu,tab:this.tab,page:this.page,options:options.slice(this.page*PAGE_SIZE,(this.page+1)*PAGE_SIZE),pages:Math.ceil(options.length/PAGE_SIZE),
   count:this.count,revealable:this.revealable,displayPhase,snapMode:this.snapMode,snapPhase,snapProgress:this.snapFeedback?.progress??0,effectTab:this.effectTab,effects:{...this.effects},
   objectCount:this.physics.instances.length,selected:nameOf(item),selectedId:item?key(kind,item.id):null,kind,playing:motionPhase==='playing',motionPhase,
   removeName:this.placed.includes(this.removal)?nameOf(this.removal):null,
   mode:this.mode,bones:this.bones,virtualHand:this.virtualHand,virtualHandStatus:this.media.virtualHandStatus?.(),virtual:this.virtual,floorOffsetCm:this.room.floorOffsetCm,
   anchored:this.anchored,roomWait:this.roomWait,saving:this.saving,collapsed:this.collapsed,presentation:this.presentation,show:this.show,presetStatus:this.status,pending:!!pending,loading:!!this.loading,
   nativePlanes:this.nativePlanes,nativeRaised:this.nativeRaised,
   tuning:this.menu==='tune'&&item?this.tuning(item):null,guide:this.guide,
   scalable:!!asset&&!this.loading,failed:!!this.failed,hint,detail};
 }

 async saveLayout(enterShow=false){
  if(this.saving)return;
  const physics=this.physics;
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
  this.status='';const item=this.item;
  if(id==='retry-preset'&&this.menu==='preset-error')this.loadPreset();
  if(id==='new-scene'&&!this.show&&this.menu==='preset-error'){this.preset=null;this.menu='home';}
  const savingRoom=id==='save-show'&&this.anchored;
  const savingLayout=id==='save-preset'&&(this.anchored||this.virtual);
  if((savingRoom||savingLayout)&&!this.show&&this.count&&!this.pending&&!this.loading)this.saveLayout(savingRoom);
  if(['touch','ray','attach'].includes(id)){this.drop(false);this.mode=id;}
  if(id==='menu')this.collapsed=!this.collapsed;
  if(id==='presentation'){this.presentation=true;this.menuPinch=null;}
  if(id==='exit')this.exit();
  if(id==='bones'){this.bones=!this.bones;if(this.bones)this.virtualHand=false;}
  if(id==='virtual-hand'){this.virtualHand=!this.virtualHand;if(this.virtualHand)this.bones=false;}
  if(id==='cancel')this.cancelPlacement();
  if(id==='retry'&&this.failed)this.stage(this.failed);
  if(id==='add'){this.menu='library';this.page=0;}
  if(id==='scene'){this.menu='scene';this.page=0;}
  if(id==='tune'&&item&&!this.show){this.menu='tune';this.selected=item;}
  if(this.menu==='tune'&&this.placed.includes(this.selected)&&!this.show){
   if(id==='fine'||id==='coarse')this.fine=id==='fine';
   if(['turn-left','turn-right','size-up','size-down'].includes(id))this.tune(this.selected,id);
  }
  if(id==='effects')this.menu='effects';
  if(id==='effects:entrance'||id==='effects:exit')this.effectTab=id.slice(8);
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
  if(id==='back'){this.menu='home';this.removal=null;}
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
  }
  if(id==='remove'&&item){this.menu='remove';this.removal=item;}
  if(id==='confirm-remove'&&this.placed.includes(this.removal)){
   this.drop(false);
   const removal=this.removal;
   if(removal.kind==='motion'){this.media.releaseMotion(removal.token);this.motions=this.motions.filter(motion=>motion!==removal);}
   else if(removal.kind==='table')this.removeTable(removal);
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

 suspend(){this.drop(false);this.hands.clear();this.handCount=0;this.menuPinch=null;this.snapFeedback=null;this.revealTime=null;this.waitSince=null;this.guide=null;this.physics.pause();}

 resetDisplay(){this.display={phase:'hidden',progress:0,transition:null};this.revealTime=null;}

 startDisplay(direction){
  if(!this.revealable)return;
  const entering=direction==='entrance';
  this.display={phase:entering?'revealing':'hiding',progress:entering?0:1,transition:{...effectFor(direction,this.effects[direction])}};
  this.status='';this.drop(false);this.flickHitUntil=0;
 }

 toggleDisplay(){
  if(!this.revealable)return;
  if(!this.display.transition){this.startDisplay(this.display.phase==='visible'?'exit':'entrance');return;}
  this.status='';
  const hiding=this.display.phase==='revealing';
  this.display.phase=hiding?'hiding':'revealing';
  if(hiding){this.drop(false);this.flickHitUntil=0;}
 }

 advanceDisplay(time){
  const elapsed=Math.min(100,Math.max(0,time-(this.revealTime??time)));
  this.revealTime=time;
  const display=this.display,revealing=display.phase==='revealing';
  if(!display.transition)return;
  const step=elapsed/display.transition.duration;
  const end=revealing?1:0;
  if(Math.abs(end-display.progress)<=step+1e-9){
   display.progress=end;display.phase=revealing?'visible':'hidden';display.transition=null;
  }else display.progress+=revealing?step:-step;
 }

 adjustFloor(cm){
  const delta=this.room.setFloorOffset(cm);
  for(const motion of this.motions)if(motion.onFloor){
   motion.transform.anchor.y+=delta;motion.transform.surface.origin.y+=delta;
  }
 }

 pinch(id,pose,target,planes,viewer){
  if(target.button){this.action(target.button);return;}
  if(target.overPanel||this.loading||this.held)return;
  if(this.show){
   if(target.contact)this.hold(id,target.grabMode,pose,target.contact);
   return;
  }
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
   }else{
    if(this.physics.instances.length+this.tables.length>=MAX_PROPS){this.status='物品已满，请先移除一件';return;}
    this.selected=this.physics.place(pending.asset,xyz(position),surface,pending.size);
   }
   if(this.virtual||this.anchored)this.display={phase:'visible',progress:1,transition:null};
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
  if(target.contact)this.hold(id,this.mode,pose,target.contact);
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
  const grasp=this.held.mode==='grasp',grip=this.gripPose(pose);
  const lostFingers=grasp&&this.held.trackedFingers.some((tracked,i)=>tracked&&!pose.fingers[i]);
  if(!grip||lostFingers||!grasp&&pose.gap===null){this.drop(false);return;}
  if(grasp&&pose.grasp>=GRASP_OPEN){this.drop(true);return;}
  this.physics.follow(grip);
  if(!grasp&&pose.gap>.038)this.drop(true);
 }

 frame(frame){
  if(frame.spaceId!==this.spaceId)this.reset(frame.spaceId);
  this.roomWait=frame.roomWait;
  if(this.roomWait){
   this.suspend();
   return {state:this.ui,panel:multiply(frame.viewerMatrix,translated(0,0,-1.22)),guides:[],hits:[],rays:[],motions:[],instances:[],tables:[],handInputs:[],
    display:{phase:'hidden',progress:0,transition:null}};
  }
  if((this.anchored||this.virtual)&&!this.entryPose){
   // The host already supplies room-mode views, planes and hands in anchor coordinates.
   this.entryPose=this.anchored?identity():entryFloorPose(frame.viewerMatrix);
   if(this.preset)this.loadPreset();
  }
  this.advanceDisplay(frame.time);
  this.practice??=this.anchored?[]:practicePlanes(frame.viewerMatrix,this.virtual);
  this.room.update(frame.planes);
  const roomHasFloor=this.room.floors.some(({source})=>source.id!=='reference-floor');
  if(roomHasFloor)this.room.remove('reference-floor');
  const roomPlanes=this.room.update(this.practice.filter(p=>p.id!=='reference-floor'||!roomHasFloor));
  const viewer=frame.viewerMatrix.slice(12,15);
  const horizontal=roomPlanes.filter(p=>Math.abs(p.matrix[5])>.85&&p.label?.toLowerCase()!=='ceiling'&&
   (isTable(p)||p.matrix[13]<=Math.max(1.15,viewer[1]-.05)));
  const nativeIds=new Set(frame.planes.map(p=>p.id));
  this.nativePlanes=frame.planes.length;
  this.nativeRaised=horizontal.filter(p=>nativeIds.has(p.id)&&!this.room.surfaces.get(p.id)?.floor).length;
  const pendingKind=this.pending?.entry.kind;
  const validPlanes=pendingKind==='table'?horizontal.filter(p=>this.room.surfaces.get(p.id)?.floor):
   pendingKind==='motion'&&!this.virtual?horizontal.filter(p=>p.id!=='reference-floor'):horizontal;
  this.eligiblePlanes=validPlanes.length;
  const beforeShow=this.show&&this.display.phase==='hidden';
  const panel=multiply(frame.viewerMatrix,translated(beforeShow?0:.43,beforeShow?-.035:.06,-1.22));
  const left=frame.inputs.find(input=>input.kind==='hand'&&input.handedness==='left');
  const menuPinch=updateMenuPinch(this.menuPinch,left?.joints,frame.time);
  const presetBusy=this.menu==='preset-load'||this.menu==='preset-error';
  const waitingForCue=this.show&&this.menu==='show'&&this.display.phase==='hidden';
  const performing=this.show&&this.menu==='show'&&this.display.phase==='visible';
  if(!presetBusy&&!waitingForCue&&menuPinch?.phase==='latched'&&this.menuPinch?.phase!=='latched')this.presentation=!this.presentation;
  this.menuPinch=menuPinch;
  const tracked=frame.inputs.flatMap(input=>{const pose=handPose(input,frame.time,viewer);return pose?[{id:input.id,pose}]:[];});
  this.handCount=tracked.length;
  if(this.confirmation&&frame.time>this.confirmation.until)this.confirmation=null;
  if(frame.time>=this.flickHitUntil)this.flickHitUntil=0;
  const active=new Set(tracked.map(input=>input.id));
  for(const [id,state] of this.hands)if(!active.has(id)||frame.time-(state.last?.time??frame.time)>175){
   if(this.held?.id===id)this.drop(false);this.hands.delete(id);
  }
  // Detect a snap before following a held object so hiding can release it without throwing.
  let snapDetected=false;
  this.snapFeedback=null;
  for(const hand of tracked){
   const {id,pose}=hand;
   if(!this.hands.has(id))this.hands.set(id,{pinch:'waiting',graspArmed:false,graspUntil:0,flick:'waiting',snap:null,last:null});
   const state=this.hands.get(id);
   const pinched=state.pinch==='ready'&&pose.gap!==null&&pose.gap<.024;
   const snapReady=this.snapMode==='charge'&&state.snap?.phase==='ready';
   hand.pinched=pinched&&!snapReady;
   if(pose.gap===null)state.pinch='waiting';
   else if(pose.gap>.038)state.pinch='ready';
   else if(pinched)state.pinch='closed';
   if(!presetBusy&&(!this.show||waitingForCue)){
    if(this.snapMode==='charge'&&(hand.pinched||this.held?.id===id))state.snap=null;
    else if(updateSnap(state,pose,this.snapMode))snapDetected=true;
   }
   hand.snapFeedback=snapFeedback(state,pose.time);
   this.snapFeedback??=hand.snapFeedback;
  }
  if(snapDetected&&!tracked.some(hand=>hand.pinched)){
   if(this.show){this.startDisplay('entrance');this.presentation=true;}
   else this.toggleDisplay();
  }
  if(waitingForCue&&this.display.phase==='hidden'&&!this.snapFeedback){
   this.waitSince??=frame.time;
   this.guide=snapDemonstration(frame.time-this.waitSince,this.snapMode==='quick');
  }else{this.waitSince=null;this.guide=null;}
  const rays=[],targets=[];let hover=null;
  for(const {id,pose,pinched,snapFeedback:snapCue} of tracked){
   const state=this.hands.get(id),ray=pose.ray;
   const view=this.ui,ui=this.presentation?null:hitPanel(ray,panel,WIDTH,HEIGHT);
   const button=ui&&buttons(view).find(b=>ui.u>=b.x&&ui.u<=b.x+b.w&&ui.v>=b.y&&ui.v<=b.y+b.h);
   const overPanel=!!(ui&&(button||panelCovers(view,ui.v)));
   const placing=!this.presentation&&this.pending&&this.menu==='home';
   const hit=placing&&!overPanel?pickPlane(ray,validPlanes):null;
   const canManipulate=performing||(!this.show&&this.display.phase==='visible'&&!this.pending&&(this.presentation||this.menu==='home')&&!this.loading);
   const canGrab=canManipulate&&!overPanel;
   const touch=performing||this.mode==='touch';
   const rayContact=canGrab&&ray&&(performing||this.mode==='ray')?this.physics.aim(ray.origin,ray.direction,performing):null;
   if(button&&this.held?.id!==id)hover??=button.id;
   if(hit)targets.push(hit);
   if(performing&&rayContact&&!this.held){
    rays.push({...ray,kind:'hand',end:rayContact.hit});
   }else if(!this.presentation&&ray&&(overPanel||!this.show&&(this.menu!=='home'||placing||this.mode==='ray'||!this.count))&&this.held?.id!==id){
    const panelHit=overPanel?(button?.enabled?'button':'surface'):null;
    rays.push({...ray,kind:'hand',panelHit,end:panelHit?ui.position:rayContact?.hit||hit?.position||at(ray,2)});
   }
   if(this.held?.id===id){this.followHeld(pose);resetGrasp(state);state.flick='waiting';}
   else{
    if(pinched){
     const near=canGrab&&touch&&pose.motionPoint?this.physics.contact(pose.pinch,CONTACT):null;
     this.pinch(id,pose,{button,overPanel,hit,contact:near??rayContact,grabMode:near?'touch':'ray'},validPlanes,viewer);
    }
    if(canGrab&&touch&&!this.held&&!snapCue)this.natural(id,state,pose);
    else resetGrasp(state);
    if(canManipulate&&!this.held&&!snapCue&&!(pinched&&button)){
     if(updateFlick(this.physics,state,pose)){state.flickUntil=pose.time+210;this.flickHitUntil=pose.time+850;}
    }else state.flick='waiting';
   }
   state.last=pose;
  }
  if(!this.show||performing)this.physics.advance(frame.time);
  if(this.menu==='tune'&&!this.placed.includes(this.selected)){this.selected=null;this.menu='home';}
  if(this.held&&!this.physics.held)this.held=null;
  if(!this.revealable&&this.display.phase!=='hidden')this.resetDisplay();
  if(this.menu==='scene')this.page=Math.min(this.page,Math.max(0,Math.ceil(this.count/PAGE_SIZE)-1));
  const aiming=!this.presentation&&this.pending&&this.menu==='home';
  const aimed=aiming&&validPlanes.find(p=>p.id===targets[0]?.planeId);
  this.aimedSurface=aimed?surfaceName(aimed,this.room.surfaces.get(aimed.id)?.floor):null;
  const plane=aimed||(aiming&&validPlanes.find(p=>p.id!=='reference-floor'));
  const hits=aiming?targets:this.confirmation&&this.menu==='home'?[this.confirmation.hit]:[];
  const practiceTable=this.virtual&&horizontal.find(p=>p.id==='practice-table');
  const guides=this.anchored?roomPlanes.filter(p=>this.room.surfaces.get(p.id)?.floor||p.orientation==='vertical'):
   this.menu==='room'?frame.planes:
   this.menu==='floor'?this.room.floors.map(({plane})=>plane):[...new Set([practiceTable,plane].filter(Boolean))];
  const hand=tracked.find(p=>p.id===this.held?.id)||tracked.find(p=>(this.hands.get(p.id)?.flickUntil??0)>frame.time)||tracked[0];
  const joints=this.bones?hand?.pose.joints:null;
  const handActive=!!hand&&(this.held?.id===hand.id||(this.hands.get(hand.id)?.flickUntil??0)>frame.time);
  const showAnimationPreview=aimed&&this.pending.entry.kind==='motion';
  const tablePreview=aimed&&this.pending.entry.kind==='table'?
   {asset:this.pending.asset,fixedPose:displayTablePose(targets[0].position,viewer),reveal:false}:null;
  const overlays=this.presentation?
   {panel:null,hover:null,rays:performing?rays:[],hits:[],joints:null,guides:[],preview:null,height:0}:
   {panel,hover,rays,hits,joints,guides:this.show||presetBusy?[]:guides,
    preview:showAnimationPreview?translated(...targets[0].position):null,height:showAnimationPreview?this.pending.height:0};
  return {...overlays,state:this.ui,virtual:this.virtual,virtualHand:this.virtualHand,tables:this.show&&!this.display.progress?[]:this.tables,tablePreview,instances:this.physics.instances,motions:this.motions,handActive,handInputs:frame.inputs,
   display:{...this.display},snapDetected,snapFeedback:this.snapFeedback};
 }

 report(){return {mode:this.mode,virtual:this.virtual,hands:this.handCount,planes:this.room.surfaces.size,held:this.held?.mode??null,
  tables:this.tables.map(table=>({id:table.id,matrix:Array.from(table.fixedPose),splats:table.asset.gaussians.count})),
  floors:this.room.floors.map(({plane})=>({id:plane.id,y:plane.matrix[13]})),
  ...this.ui,display:{...this.display},pending:this.pending?.entry.name??null,aimedSurface:this.aimedSurface,eligiblePlanes:this.eligiblePlanes,flicks:this.physics.flickCount,
  motions:this.motions.map(({id,entry,transform,token})=>{
   const metrics=this.media.readMotion(token),phase=legacyMotionPhase(this.display.phase);
   return {id,name:entry.name,playing:phase==='playing',phase,revealProgress:this.display.progress,position:transform.anchor,
    height:transform.height,yaw:transform.yaw,time:metrics?.time??0,draws:metrics?.drawnFrames??0,modelQuality:metrics?.modelQuality};
  }),
  objects:this.physics.instances.map(({id,asset,body,sizeScale})=>({id,name:asset.name,size:asset.size*sizeScale,position:body.translation(),velocity:body.linvel()}))};}

 dispose(){this.disposed=true;this.restoreController?.abort();this.cancelPlacement();this.clearMotions();this.physics.dispose();}
}
