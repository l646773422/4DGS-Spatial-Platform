import {loadCatalog,loadObject,demoObject} from '../../objects/assets.js';
import {loadContentCatalog} from '../../content.js';
import {experienceUrl} from '../../experience.js';
import {SessionDiagnostics} from '../../spatial/diagnostics.js';
import {WebXRSessionHost} from '../../spatial/webxr-host.js';
import {XRObjectRenderer} from './renderer.js';
import {XRObjectScene} from './scene.js';
import {SnapTrace} from './snap-trace.js';
import {EFFECTS,effectFor} from './effects.js';
import {loadDisplayTable,TABLE_ENTRY,TABLE_SLOTS} from './table.js';
import {CONSOLE_ENTRY} from './console.js';
import {STAGE_IDS,PRESET_KEY,ROOM_PRESET_KEY,validatePreset,inspectPresetLocalSequence} from './scene-preset.js';
import {isFloor,findRoomFloor} from './room.js';
import {paintOpening} from './curtain.js';
import {ShowAudio} from './show-audio.js';
import {BUILTIN_ENVIRONMENTS,VR_TRANSITIONS,environmentFor,vrTransitionFor,loadEnvironmentCatalog} from './vr-environment.js';
import {HAND_SKINS,handSkinFor} from './virtual-hand.js';
import {inspectLocalPlySequence,describeSequence} from '../../ply-sequence-source.js';
import {XRCrashRecorder} from './crash-recorder.js';

const $=id=>document.getElementById(id);
const diagnostics=new SessionDiagnostics('webxr-assets-v50','webxr-asset-scene');
const DEFAULT_LOCAL_SEQ_HINT=$('local-seq-status')?.textContent??'';
const showAudio=new ShowAudio();
$('xr-build').textContent=diagnostics.build;
const support={ar:false,vr:false};
let engine,scene,trace,savingTrace=false,partialCatalog=false,ready=false;
const catalog=[...[{id:'cup',name:'测试杯'},{id:'ball',name:'对照球'},{id:'box',name:'方块'}].map(item=>({...item,kind:'object',demo:true})),CONSOLE_ENTRY];
const query=new URLSearchParams(location.search),preferred=query.get('content'),traceEnabled=query.get('snapTrace')==='1';
let activePreferred=preferred,localSequenceEntry=null,localSeqError='',localCheck=null;
const showcaseMode=query.get('showcase')==='1';
const fromLocal=showcaseMode&&preferred==='local-3dgs-sequence';
let introConfig=null,fragment='';
if(location.hash.startsWith('#introConfig=')){
 const {readIntroLink,introFragment}=await import('./stage/intro-link.js');
 introConfig=readIntroLink();
 fragment=introFragment(introConfig);
}
$('venueReview').href='./review.html'+location.search+fragment;
for(const [next,original] of [['venueAr','start-ar'],['venueVr','start-vr'],['venuePick','pick-local-seq-files']]){
 $(next).onclick=()=>$(original).click();
}
const snapMode=query.get('snap')==='quick'?'quick':'charge';
const lensSource=query.get('lens')??'hand',lensStyle=query.get('lensStyle')??'core';
$('snap-trace').hidden=!traceEnabled;
let savedPreset=null,practicePreset=null,launchPreset=null,launchRoomHandle=null,presetError='',launchShow=false,launchRoom=false;
function readPreset(){
 savedPreset=null;practicePreset=null;presetError='';
 try{
  const raw=localStorage.getItem(ROOM_PRESET_KEY);
  if(raw!==null)savedPreset=validatePreset(JSON.parse(raw),2);
 }catch{presetError='无法读取房间布局，请重新编辑并保存。';}
 try{
  const raw=localStorage.getItem(PRESET_KEY);
  if(raw!==null)practicePreset=validatePreset(JSON.parse(raw));
 }catch{}
}
readPreset();

for(const [direction,presets] of Object.entries(EFFECTS)){
 const select=$(`${direction}-effect`),key=`4dgs-xr-${direction}-effect`;
 for(const {id,label} of presets)select.add(new Option(label,id));
 let preference;
 try{preference=localStorage.getItem(key);}catch{}
 select.value=effectFor(direction,query.get(direction)??preference).id;
 select.onchange=()=>saveEffect(direction,select.value);
}

function saveEffect(direction,id){
 $(`${direction}-effect`).value=id;
 try{localStorage.setItem(`4dgs-xr-${direction}-effect`,id);}catch{}
}
const stageSelect=$('show-stage');
let stageOverride=STAGE_IDS.includes(query.get('stage'))?query.get('stage'):null;
if(stageOverride)stageSelect.value=stageOverride;
const introOptions=()=>{
 const enabled=stageSelect.value!=='off'&&stageSelect.value!=='studio';
 for(const e of document.querySelectorAll('.show-option'))e.hidden=!enabled;
};
const introSelect=$('show-intro'),modeSelect=$('show-mode'),motionSelect=$('show-motion');
for(const [el,key] of [[introSelect,'intro'],[modeSelect,'mode'],[motionSelect,'motion']]){
 if(Array.from(el.options).some(o=>o.value===query.get(key)))el.value=query.get(key);
}
if(!query.has('motion')&&matchMedia('(prefers-reduced-motion: reduce)').matches)motionSelect.value='reduced';
stageSelect.onchange=()=>{stageOverride=stageSelect.value;introOptions();update();};
introSelect.onchange=modeSelect.onchange=motionSelect.onchange=()=>update();
introOptions();
const stageLightSelect=$('stage-light');
const STAGE_LIGHT_KEY='4dgs-xr-stage-light';
if(stageLightSelect){
 let storedLight=null;
 try{storedLight=localStorage.getItem(STAGE_LIGHT_KEY);}catch{}
 const initial=query.get('stageLight')==='1'?'on':query.get('stageLight')==='0'?'off':storedLight==='on'?'on':'off';
 stageLightSelect.value=initial;
 stageLightSelect.onchange=()=>saveStageLight(stageLightSelect.value==='on');
}
function saveStageLight(enabled){
 if(stageLightSelect)stageLightSelect.value=enabled?'on':'off';
 try{localStorage.setItem(STAGE_LIGHT_KEY,enabled?'on':'off');}catch{}
}

let environments=[...BUILTIN_ENVIRONMENTS];
let userPickedEnv=false;
const vrEnvSelect=$('vr-environment'),vrTransitionSelect=$('vr-transition');
const VR_ENV_KEY='4dgs-xr-vr-env',VR_TRANSITION_KEY='4dgs-xr-vr-transition';
function saveEnvironment({id,transition}={}){
 if(id!==undefined&&vrEnvSelect){
  const validId=environmentFor(environments,id).id;
  if(environments.some(item=>item.id===validId)){
   vrEnvSelect.value=validId;
   userPickedEnv=true;
   try{localStorage.setItem(VR_ENV_KEY,validId);}catch{}
  }
 }
 if(transition!==undefined&&vrTransitionSelect){
  const valid=vrTransitionFor(transition).id;
  vrTransitionSelect.value=valid;
  try{localStorage.setItem(VR_TRANSITION_KEY,valid);}catch{}
 }
}
function populateEnvironments(list){
 environments=list.length?list:[...BUILTIN_ENVIRONMENTS];
 if(!vrEnvSelect)return;
 let storedEnv=null;
 try{storedEnv=localStorage.getItem(VR_ENV_KEY);}catch{}
 const preferredEnv=userPickedEnv?vrEnvSelect.value:(query.get('env')||storedEnv||vrEnvSelect.value);
 const chosen=environmentFor(environments,preferredEnv).id;
 vrEnvSelect.replaceChildren();
 for(const {id,name} of environments)vrEnvSelect.add(new Option(name,id));
 vrEnvSelect.value=chosen;
 vrEnvSelect.onchange=()=>{userPickedEnv=true;saveEnvironment({id:vrEnvSelect.value});};
}
if(vrTransitionSelect){
 let storedTr=null;
 try{storedTr=localStorage.getItem(VR_TRANSITION_KEY);}catch{}
 vrTransitionSelect.replaceChildren();
 for(const {id,label} of VR_TRANSITIONS)vrTransitionSelect.add(new Option(label,id));
 vrTransitionSelect.value=vrTransitionFor(query.get('vrTransition')??storedTr).id;
 vrTransitionSelect.onchange=()=>saveEnvironment({transition:vrTransitionSelect.value});
}
populateEnvironments(environments);

const handSkinSelect=$('hand-skin');
const HAND_SKIN_KEY='4dgs-xr-hand-skin';
function saveHandSkin(id){
 const valid=handSkinFor(id).id;
 if(handSkinSelect)handSkinSelect.value=valid;
 try{localStorage.setItem(HAND_SKIN_KEY,valid);}catch{}
}
if(handSkinSelect){
 let storedSkin=null;
 try{storedSkin=localStorage.getItem(HAND_SKIN_KEY);}catch{}
 for(const {id,label} of HAND_SKINS)handSkinSelect.add(new Option(label,id));
 handSkinSelect.value=handSkinFor(query.get('handSkin')??storedSkin).id;
 handSkinSelect.onchange=()=>saveHandSkin(handSkinSelect.value);
}

const decodedAssets=new Map();
let recorder;
const host=new WebXRSessionHost($('xrCanvas'),diagnostics,{
 ready(api){
  recorder?.startHeartbeat();
  recorder?.mark('scene-ready',{sessionMode:diagnostics.current?.sessionMode,launchShow,launchRoom,env:vrEnvSelect?.value},true);
  if(traceEnabled){
   trace=new SnapTrace($('trace-kind').value,snapMode);
   $('trace-status').textContent='举起左手开始采样。退出场景后可保存。';
  }
  const cup=decodedAssets.get('cup')??demoObject('cup');
  decodedAssets.set('cup',cup);
  api.install(cup);
  async function getObject(item,signal,deferInstall=false){
   const asset=decodedAssets.get(item.id)??(item.demo?demoObject(item.id):await loadObject(item,signal));
   signal.throwIfAborted();decodedAssets.set(item.id,asset);if(!deferInstall)api.install(asset);return asset;
  }
  async function getTableAsset(signal,deferInstall=false){
   const asset=decodedAssets.get(TABLE_ENTRY.id)??await loadDisplayTable(signal);
   signal.throwIfAborted();decodedAssets.set(TABLE_ENTRY.id,asset);if(!deferInstall)api.install(asset);return asset;
  }
  const virtual=diagnostics.current.sessionMode==='immersive-vr';
  let expectedHandle=launchRoomHandle;
  scene=new XRObjectScene(engine,catalog,{virtual,media:api,preferred:activePreferred,snapMode,exit:()=>queueMicrotask(()=>host.stop()),
   preset:launchPreset,show:launchShow,anchored:launchRoom,audio:showAudio,
   intro:stageOverride||query.has('intro')?{preset:introSelect.value,mode:modeSelect.value,reducedMotion:motionSelect.value==='reduced'}:null,
   stageConfig:stageOverride?{id:stageOverride,transition:query.get('switch')==='instant'?'instant':'blueprint'}:null,
   statueHold:false,
   stageLight:stageLightSelect?stageLightSelect.value==='on':(launchPreset?.stageLight??false),onStageLightChange:saveStageLight,
   environments,
   environment:launchPreset?.environment??{id:vrEnvSelect?.value??'mr',transition:vrTransitionSelect?.value??'rift',yaw:0,grounded:true},
   onEnvironmentChange:saveEnvironment,
   handSkin:handSkinSelect?handSkinSelect.value:undefined,
   onHandSkinChange:saveHandSkin,
   lensSource,lensStyle,
   effects:launchPreset?.effects??{entrance:$('entrance-effect').value,exit:$('exit-effect').value},onEffectChange:saveEffect,
   async savePreset(preset){
    if(!launchRoom){
     localStorage.setItem(PRESET_KEY,JSON.stringify(preset));practicePreset=preset;update();return preset;
    }
    const roomAnchor=host.roomAnchor;
    const previous=expectedHandle;
    const stored=await roomAnchor.save(handle=>{
     readPreset();
     if(expectedHandle!==savedPreset?.anchorHandle)throw new Error('房间布局已在其他页面替换，请重新进入');
     const stored=validatePreset({...preset,version:2,anchorHandle:handle},2);
     localStorage.setItem(ROOM_PRESET_KEY,JSON.stringify(stored));
     expectedHandle=handle;savedPreset=stored;presetError='';
     return stored;
    });
    if(previous&&previous!==stored.anchorHandle){
     try{await roomAnchor.session.deletePersistentAnchor(previous);}catch{}
    }
    update();return stored;
   },
   load:getObject,loadTableAsset:getTableAsset,
   async loadTable(signal){
    const entries=catalog.filter(item=>item.kind==='object'&&Object.hasOwn(TABLE_SLOTS,item.id));
    const deferInstall=true;
    const asset=await getTableAsset(signal,deferInstall);
    const props=[];
    for(const item of entries)props.push(await getObject(item,signal,deferInstall));
    signal.throwIfAborted();
    api.installAll([asset,...props]);
    return {asset,props};
   }});
  scene.introConfig=introConfig;
  if(scene.stageEnabled){
   const owner=scene,requested=owner.stageConfig.id;
   owner.selectStage(requested).catch(error=>{
    if(owner.disposed||error.name==='AbortError'||requested==='studio')throw error;
    diagnostics.error('stage-load',error);
    return owner.selectStage('studio');
   }).then(()=>{
    if(owner.disposed||!owner.director)return;
    owner.director.accumulation=query.get('path')==='direct'?'direct':'float';
    owner.director.quality=query.get('tier')==='lite'?'lite':'high';
    if(!virtual&&query.get('room')==='mr')owner.director.target=owner.director.reveal=0;
    if(!launchPreset&&query.get('showcase')==='1'){
     owner.autoIntro=query.get('preview')!=='1';
     const motion=catalog.find(c=>c.kind==='motion'&&c.id===activePreferred)??catalog.find(c=>c.kind==='motion');
     if(motion)owner.showcase=owner.showcaseEntry=motion;
    }
   }).catch(error=>{
    if(!owner.disposed&&error.name!=='AbortError')diagnostics.error('stage-load',error);
   });
  }
 },
 frame(frame){
  if(diagnostics.current.visibility==='visible-blurred'){
   scene.suspend();frame={...frame,inputs:[]};
  }
  const result=scene.frame(frame);
  if(scene.showcase&&result.stageRoot&&!frame.roomWait){
   const motion=scene.showcase,owner=scene;
   scene.showcase=null;
   owner.previewPerformer(motion).catch(error=>{
    if(!owner.disposed&&error.name!=='AbortError')diagnostics.error('showcase',error);
   });
  }
  trace?.push(frame,result.snapDetected);
  return result;
 },
 hidden(){scene?.suspend();},
 reset(){scene?.reset(diagnostics.current.spaceId);},
 end(){
  recorder?.mark('session-end',{frames:diagnostics.current?.frames??0,errors:diagnostics.current?.errors?.length??0},true);
  recorder?.stopHeartbeat();
  scene?.dispose();scene=null;
  decodedAssets.clear();
  if(trace)$('trace-status').textContent=trace.samples.length?`已采样 ${trace.samples.length} 帧，可以保存。`:'没有追踪到左手，可以重新进入采样。';
 },
 change:update
},{isRoomFloor:isFloor,findRoomFloor,ignoreDepthValues:true,trackHandMeshes:()=>Boolean(scene?.virtualHand||scene?.wantsVirtualHands),rendererFactory:gl=>{
 const renderer=new XRObjectRenderer(gl,$('modelQuality').value);
 renderer.readCallbackHz=()=>diagnostics.current?.callbackHz;
 return renderer;
}});

recorder=new XRCrashRecorder({
 build:diagnostics.build,
 reportUrl:new URL('../../report',import.meta.url).href,
 getSnapshot:()=>{
  const cur=diagnostics.current;
  return {
   phase:host.phase,
   mode:cur?.mode??null,
   sessionMode:cur?.sessionMode??null,
   visibility:cur?.visibility??null,
   frames:cur?.frames??0,
   callbackHz:cur?.callbackHz??null,
   framebuffer:cur?.framebuffer??null,
   planes:cur?.planeCount??0,
   contextLost:host.contextLost,
   consecutiveFrameErrors:host.consecutiveFrameErrors,
   decodedAssetsCount:decodedAssets.size,
   renderer:host.renderer?.diagnosticsSnapshot?.()??null,
   scene:scene?{
    menu:scene.menu,show:scene.show,virtual:scene.virtual,anchored:scene.anchored,
    displayPhase:scene.display?.phase,displayProgress:scene.display?.progress,
    showEnding:scene.showEnding,showAssetsReady:scene.showAssetsReady,
    envId:scene.vrEnv?.id,envReveal:scene.vrEnv?.reveal,
    motions:scene.motions?.length??0,objects:scene.physics?.instances?.length??0,
    tables:scene.tables?.length??0,consoles:scene.consoles?.length??0,
    portals:(scene.portals?.a?1:0)+(scene.portals?.b?1:0),
    telekinesis:scene.telekinesis?.phase??'idle',
    handCount:scene.handCount,loading:scene.loadingItem?.id??null,loadStage:scene.loadStage,
    status:scene.status,
   }:null,
  };
 },
});
recorder.install();

function localSequenceWarningState(){
 const room=inspectPresetLocalSequence(savedPreset);
 const practice=inspectPresetLocalSequence(practicePreset);
 const expectedNames=[...new Set([...room.names,...practice.names])];
 const required=room.required||practice.required;
 const selectedName=localSequenceEntry?.localSequence?.name??null;
 const missing=required&&!localSequenceEntry;
 const mismatch=required&&!!selectedName&&expectedNames.some(name=>name!==selectedName);
 return {required,missing,mismatch,roomRequired:room.required,practiceRequired:practice.required,expectedNames,selectedName};
}

function update(){
 const busy=host.phase!=='idle',record=diagnostics.current;
 for(const mode of ['ar','vr'])$(`start-${mode}`).disabled=!ready||!engine||busy||!!localCheck||!support[mode];
 $('start-room').disabled=$('start-new').disabled=$('start-ar').disabled;
 $('start-new').hidden=!savedPreset;
 $('start-show').disabled=$('start-room').disabled||!savedPreset;
 $('start-room').textContent=savedPreset?'继续编辑房间':'编辑标定房间';
 $('start-practice-show').hidden=!practicePreset;
 $('start-practice-show').disabled=$('start-vr').disabled||!practicePreset;
 const seqState=localSequenceWarningState();
 const targetLabel=seqState.roomRequired&&seqState.practiceRequired?'已存房间布局和练习场预设':
  seqState.roomRequired?'已存房间布局':'练习场预设';
 const nameHint=seqState.expectedNames.length?`「${seqState.expectedNames.join(' / ')}」`:'';
 const seqSection=document.querySelector('.local-sequence');
 if(seqSection){
  if(seqState.missing)seqSection.setAttribute('data-missing','true');
  else seqSection.removeAttribute('data-missing');
 }
 const seqAlert=$('local-seq-alert'),seqAlertText=$('local-seq-alert-text');
 const alertPickFiles=$('alert-pick-files'),alertPickDir=$('alert-pick-dir');
 if(seqAlert&&seqAlertText){
  if(seqState.missing){
   seqAlert.hidden=false;
   seqAlert.dataset.tone='warn';
   seqAlertText.textContent=`${targetLabel}包含本地 3DGS 序列${nameHint}。刷新后请重新选择文件。也可以先进入编辑，缺失的序列会跳过，其余布局会保留。`;
  }else if(seqState.mismatch){
   seqAlert.hidden=false;
   seqAlert.dataset.tone='info';
   const replaced=seqState.expectedNames.filter(name=>name!==seqState.selectedName);
   seqAlertText.textContent=`已选「${seqState.selectedName}」。加载使用「${replaced.join(' / ')}」的场景时，将用当前文件代替原序列。`;
  }else{
   seqAlert.hidden=true;
   delete seqAlert.dataset.tone;
  }
  for(const button of [alertPickFiles,alertPickDir])if(button)button.disabled=busy||!!localCheck;
 }
 const seqStatus=$('local-seq-status');
 if(seqStatus){
  if(localCheck){
   delete seqStatus.dataset.state;
   seqStatus.textContent='正在检查本地 3DGS 序列…';
  }else if(localSequenceEntry&&!localSeqError){
   seqStatus.dataset.state='ready';
  }else if(!localSeqError){
   if(seqState.missing){
    seqStatus.dataset.state='warn';
    seqStatus.textContent=`⚠ ${targetLabel}需要本地 3DGS 序列${nameHint}。请重新选择文件，或进入编辑替换序列。`;
   }else{
    delete seqStatus.dataset.state;
    if(DEFAULT_LOCAL_SEQ_HINT)seqStatus.textContent=DEFAULT_LOCAL_SEQ_HINT;
   }
  }
 }
 const savedEnv=savedPreset?.environment?.id&&savedPreset.environment.id!=='mr'?environmentFor(environments,savedPreset.environment.id):null;
 const consoleCount=savedPreset?.consoles?.length??0;
 const missingRoomSeqSuffix=seqState.roomRequired&&!localSequenceEntry?' · ⚠ 缺少本地序列权限':'';
 $('preset-summary').textContent=presetError||(savedPreset?
  `已存房间布局 · ${savedPreset.motions.length} 个动画、${savedPreset.objects.length} 件物品、${savedPreset.tables.length} 张展示桌${consoleCount?`、${consoleCount} 座操作台`:''} · ${effectFor('entrance',savedPreset.effects.entrance).label}入场${savedEnv?` · ${savedEnv.short} VR`:''} · ${savedPreset.opening?'自定义开场牌':'自动开场牌'}${missingRoomSeqSuffix}`:
  '在标定房间摆放并保存后，下次可直接原位演出。');
 $('quality').disabled=$('modelQuality').disabled=stageSelect.disabled=introSelect.disabled=modeSelect.disabled=motionSelect.disabled=busy;
 $('entrance-effect').disabled=$('exit-effect').disabled=busy;
 if(stageLightSelect)stageLightSelect.disabled=busy;
 if(vrEnvSelect)vrEnvSelect.disabled=busy;
 if(vrTransitionSelect)vrTransitionSelect.disabled=busy;
 if(handSkinSelect)handSkinSelect.disabled=busy;
 $('pick-local-seq-dir').disabled=$('pick-local-seq-files').disabled=$('local-seq-fps').disabled=busy;
 if(traceEnabled){
  $('trace-kind').disabled=busy;
  $('save-trace').disabled=busy||savingTrace||!trace?.samples.length;
 }
 $('stop').hidden=!busy;$('stop').disabled=host.phase==='stopping';
 const presenting=showcaseMode&&stageSelect.value!=='off';
 $('venueWelcome').hidden=!presenting;
 if(presenting){
  const needFile=fromLocal&&!localSequenceEntry;
  const actor=catalog.find(c=>c.kind==='motion'&&c.id===activePreferred)??catalog.find(c=>c.kind==='motion');
  $('venueSummary').textContent=[stageSelect.selectedOptions[0].textContent,
    stageSelect.value==='studio'?'排练':introSelect.selectedOptions[0].textContent,
    stageSelect.value!=='studio'?introConfig?.title:null,needFile?'本地舞者':actor?.name].filter(Boolean).join(' · ');
  $('venueNote').textContent=needFile?'请先选本地文件。文件留在设备上。':
   !isSecureContext?'请使用可信 HTTPS 或头显回环地址。':
   ready&&!support.ar&&!support.vr?'此浏览器未提供沉浸式 WebXR。桌面可返回验收台进入看片台。':
   query.get('room')==='mr'?'选择透视会话从真实房间起演。纯 VR 会始终显示舞台。':'需要 VR 与 MR 互切时，请从透视会话进入。抬左掌唤出控制条。';
  $('venuePick').hidden=!fromLocal;
  $('venuePick').disabled=busy;
  if(needFile)$('start-ar').disabled=$('start-vr').disabled=true;
  $('venueAr').disabled=$('start-ar').disabled;
  $('venueVr').disabled=$('start-vr').disabled;
 }
 const error=record?.errors.at(-1);
 const status=$('status'),plaque=$('launch-plaque');
 let showLoading=launchShow&&host.phase==='starting';
 status.textContent=host.phase==='running'?sessionStatus():
  busy?(showLoading?'等等演员就位':'正在切换头显会话…'):error?.name==='NotSupportedError'?(launchRoom?'房间模式需要透视、平面检测、空间锚点和手部追踪。请检查头显设置及空间权限。':'会话需要 WebXR 手部关节追踪和地面参考空间。请在头显系统中开启手部追踪后重试。'):
   error?`会话未完成 · ${error.message}`:!isSecureContext?'请从可信 HTTPS 或头显本机回环地址打开。':
   !ready?'正在准备场景…':!engine?'场景加载失败，请刷新重试':!(support.ar||support.vr)?'当前浏览器未提供沉浸式 WebXR。':
    `选择一种方式进入。请开启头显的手部追踪。${partialCatalog?' 部分资产暂时不可用。':''}`;
 if(showLoading&&plaque.hidden){
  const ctx=plaque.getContext('2d');
  if(ctx){
   ctx.clearRect(0,0,plaque.width,plaque.height);ctx.save();ctx.translate(0,-80);
   paintOpening(ctx,{menu:'preset-load',presentation:true});ctx.restore();
  }else showLoading=false;
 }
 plaque.hidden=!showLoading;status.toggleAttribute('data-on-plaque',showLoading);
}

function sessionStatus(){
 if(scene?.roomWait)return scene.show?'等等演员就位':scene.roomWait;
 if(scene?.menu==='preset-error')return `场景加载失败 · ${scene.status}`;
 if(scene?.menu==='preset-load')return scene.show?'等等演员就位':scene.status;
 if(scene?.show&&scene?.menu==='show'&&(scene.display.phase==='hidden'||scene.display.phase==='statue')&&!scene?.showAssetsReady){
  return scene.environmentReady===false?'正在加载高画质背景':'等等演员就位';
 }
 if(scene?.show)return scene.display.phase==='hidden'?'等待好戏开幕':'正在演出。';
 return scene?.handCount?'已进入场景。捏合右侧面板进行编辑。':'已进入场景。举起右手，等待手部追踪。';
}

for(const mode of ['ar','vr','room','new','show','practice-show'])$(`start-${mode}`).onclick=()=>{
 if(host.phase!=='idle'||$(`start-${mode}`).disabled)return;
 showAudio.unlock();
 launchRoom=['room','new','show'].includes(mode);
 launchShow=mode==='show'||mode==='practice-show';
 const practice=mode==='vr'||mode==='practice-show';
 const showcase=mode==='vr'&&query.get('showcase')==='1'&&stageSelect.value!=='off';
 launchPreset=showcase?null:practice?practicePreset:mode==='ar'||mode==='new'?null:savedPreset;
 launchRoomHandle=savedPreset?.anchorHandle;
 host.options.roomHandle=launchPreset?.anchorHandle;
 const qVal=$('quality').value;
 host.options.renderScale=qVal==='native'?'native':Number(qVal);
 recorder?.mark('launch-click',{mode,launchRoom,launchShow,practice,renderScale:host.options.renderScale,modelQuality:$('modelQuality').value,vrEnv:vrEnvSelect?.value,hasPreset:!!launchPreset,missingLocalSeq:localSequenceWarningState().missing,localSeq:localSequenceEntry?.localSequence?{name:localSequenceEntry.localSequence.name,codec:localSequenceEntry.localSequence.codec,frames:localSequenceEntry.localSequence.frames.length}:null},true);
 return host.start(launchRoom?'room':'hands',practice?'immersive-vr':'immersive-ar');
};
addEventListener('storage',event=>{if([ROOM_PRESET_KEY,PRESET_KEY,null].includes(event.key)){readPreset();update();}});
$('stop').onclick=()=>host.stop();
$('save-trace').onclick=async()=>{
 if(!trace?.samples.length||savingTrace||host.phase!=='idle')return;
 savingTrace=true;update();
 try{
  const response=await fetch(new URL('../../report',import.meta.url),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(trace.report())});
  if(!response.ok)throw new Error(`HTTP ${response.status}`);
  const {id}=await response.json();
  $('trace-status').textContent=`已保存到电脑 · ${id}`;
 }catch(error){$('trace-status').textContent=`保存失败，请重试 · ${error.message}`;}
 finally{savingTrace=false;update();}
};
addEventListener('pagehide',()=>host.stop());
$('ordinaryAr').href=experienceUrl(location.href,'ar');
async function selectLocalSequence(fileList){
 if(host.phase!=='idle')return;
 const request=localCheck={};
 const fps=Number($('local-seq-fps').value)||25;
 localSeqError='';
 update();
 try{
  const seq=await inspectLocalPlySequence(fileList,{fps});
  if(localCheck!==request)return;
  const fpsSelect=$('local-seq-fps');
  if(seq.kind==='gsseq'){
   if(![...fpsSelect.options].some(o=>Number(o.value)===seq.fps))fpsSelect.add(new Option(`${seq.fps} fps`,String(seq.fps)));
   fpsSelect.value=String(seq.fps);
  }
  const index=catalog.findIndex(item=>item.id==='local-3dgs-sequence');
  if(index>=0)catalog.splice(index,1);
  localSequenceEntry={id:'local-3dgs-sequence',kind:'motion',type:'4dgs',name:`${seq.name} · 本地`,defaultHeight:seq.actorCalibration?.referenceHeight??1.6,localSequence:seq};
  catalog.unshift(localSequenceEntry);
  activePreferred=localSequenceEntry.id;
  recorder?.mark('local-seq-selected',{name:seq.name,kind:seq.kind,version:seq.version,codec:seq.codec,frames:seq.frames.length,fps:seq.fps,totalMiB:+(seq.totalBytes/1048576).toFixed(1),maxSlots:seq.maxSlots},true);
  $('local-seq-status').textContent=`${describeSequence(seq)} · 进入场景后在「放置数字资产 → 播放动画」选择。`;
 }catch(error){
  if(localCheck!==request)return;
  localSeqError=error.message||String(error);
  $('local-seq-status').textContent=`无法读取本地序列：${localSeqError}`;
  $('local-seq-status').dataset.state='warn';
 }finally{
  if(localCheck===request){localCheck=null;update();}
 }
}
$('pick-local-seq-dir').onclick=()=>$('local-seq-dir').click();
$('pick-local-seq-files').onclick=()=>$('local-seq-files').click();
if($('alert-pick-files'))$('alert-pick-files').onclick=()=>$('local-seq-files').click();
if($('alert-pick-dir'))$('alert-pick-dir').onclick=()=>$('local-seq-dir').click();
$('local-seq-dir').onchange=e=>{const files=[...e.target.files];e.target.value='';if(files.length)selectLocalSequence(files);};
$('local-seq-files').onchange=e=>{const files=[...e.target.files];e.target.value='';if(files.length)selectLocalSequence(files);};
$('local-seq-fps').onchange=()=>{
 if(!localSequenceEntry)return;
 localSequenceEntry.localSequence.fps=Number($('local-seq-fps').value)||25;
 $('local-seq-status').textContent=`${describeSequence(localSequenceEntry.localSequence)} · 进入场景后在「放置数字资产 → 播放动画」选择。`;
};
window.xrAssets=window.xrObjects={host,get scene(){return query.get('showcase')==='1'?scene:null;},report:()=>({session:diagnostics.report(),preferred:activePreferred,catalog:catalog.map(({id,kind,name})=>({id,kind,name})),localSequenceAlert:localSequenceWarningState(),scene:scene?.report()})};
update();

await Promise.allSettled([
 (async()=>{const {default:R}=await import('../../vendor/objects/rapier.js');await R.init();engine=R;})(),
 (async()=>{if(isSecureContext&&navigator.xr)await Promise.allSettled(['ar','vr'].map(async mode=>{support[mode]=await navigator.xr.isSessionSupported(`immersive-${mode}`);}));})(),
 loadCatalog().then(items=>{
  catalog.push(...items.map(item=>({...item,kind:'object'})));
  if(Object.keys(TABLE_SLOTS).every(id=>items.some(item=>item.id===id)))catalog.push(TABLE_ENTRY);
 },()=>{partialCatalog=true;}),
 loadContentCatalog().then(({items})=>catalog.push(...items.filter(item=>item.type==='4dgs').map(item=>({...item,kind:'motion'}))),()=>{partialCatalog=true;}),
 loadEnvironmentCatalog().then(list=>{populateEnvironments(list);update();},()=>{})
]);
Object.assign(diagnostics.available,{secure:isSecureContext,xr:!!navigator.xr,...support});
ready=true;update();
