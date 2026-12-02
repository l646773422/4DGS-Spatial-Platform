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

const $=id=>document.getElementById(id);
const diagnostics=new SessionDiagnostics('webxr-assets-v8','webxr-asset-scene');
const support={ar:false,vr:false};
let engine,scene,trace,savingTrace=false,partialCatalog=false,ready=false;
const catalog=[{id:'cup',name:'测试杯'},{id:'ball',name:'对照球'},{id:'box',name:'方块'}].map(item=>({...item,kind:'object',demo:true}));
const query=new URLSearchParams(location.search),preferred=query.get('content'),traceEnabled=query.get('snapTrace')==='1';
const snapMode=query.get('snap')==='quick'?'quick':'charge';
$('snap-trace').hidden=!traceEnabled;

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

const host=new WebXRSessionHost($('xrCanvas'),diagnostics,{
 ready(api){
  if(traceEnabled){
   trace=new SnapTrace($('trace-kind').value,snapMode);
   $('trace-status').textContent='举起右手开始采样。退出场景后可保存。';
  }
  const cup=demoObject('cup'),cache=new Map([[cup.id,cup]]);
  api.install(cup);
  async function getObject(item,signal){
   const asset=cache.get(item.id)??(item.demo?demoObject(item.id):await loadObject(item,signal));
   signal.throwIfAborted();cache.set(item.id,asset);return asset;
  }
  scene=new XRObjectScene(engine,catalog,{virtual:diagnostics.current.sessionMode==='immersive-vr',media:api,preferred,snapMode,exit:()=>queueMicrotask(()=>host.stop()),
   effects:{entrance:$('entrance-effect').value,exit:$('exit-effect').value},onEffectChange:saveEffect,
   async load(item,signal){
    const asset=await getObject(item,signal);
    signal.throwIfAborted();api.install(asset);return asset;
   },
   async loadTable(signal){
    const entries=catalog.filter(item=>item.kind==='object'&&Object.hasOwn(TABLE_SLOTS,item.id));
    const [asset,...props]=await Promise.all([
     cache.get(TABLE_ENTRY.id)??loadDisplayTable(signal),...entries.map(item=>getObject(item,signal))
    ]);
    signal.throwIfAborted();
    for(const model of [...props,asset])api.install(model);
    cache.set(TABLE_ENTRY.id,asset);
    return {asset,props};
   }});
 },
 frame(frame){
  if(diagnostics.current.visibility==='visible-blurred'){
   scene.suspend();frame={...frame,inputs:[]};
  }
  const result=scene.frame(frame);
  trace?.push(frame,result.snapDetected);
  return result;
 },
 hidden(){scene?.suspend();},
 reset(){scene?.reset(diagnostics.current.spaceId);},
 end(){
  scene?.dispose();scene=null;
  if(trace)$('trace-status').textContent=trace.samples.length?`已采样 ${trace.samples.length} 帧，可以保存。`:'没有追踪到右手，可以重新进入采样。';
 },
 change:update
},{ignoreDepthValues:true,trackHandMeshes:()=>scene?.virtualHand,rendererFactory:gl=>new XRObjectRenderer(gl,$('modelQuality').value)});

function update(){
 const busy=host.phase!=='idle',record=diagnostics.current;
 for(const mode of ['ar','vr'])$(`start-${mode}`).disabled=!ready||!engine||busy||!support[mode];
 $('quality').disabled=$('modelQuality').disabled=busy;
 $('entrance-effect').disabled=$('exit-effect').disabled=busy;
 if(traceEnabled){
  $('trace-kind').disabled=busy;
  $('save-trace').disabled=busy||savingTrace||!trace?.samples.length;
 }
 $('stop').hidden=!busy;$('stop').disabled=host.phase==='stopping';
 const error=record?.errors.at(-1);
 $('status').textContent=host.phase==='running'?(scene?.handCount?'已进入场景。捏合右侧的「放置数字资产」开始。':'已进入场景。举起右手，等待手部追踪。'):
  busy?'正在切换头显会话…':error?.name==='NotSupportedError'?'会话需要 WebXR 手部关节追踪和地面参考空间。请在头显系统中开启手部追踪后重试。':
   error?`会话未完成 · ${error.message}`:!isSecureContext?'请从可信 HTTPS 或头显本机回环地址打开。':
   !ready?'正在准备物理引擎…':!engine?'物理引擎加载失败':!(support.ar||support.vr)?'当前浏览器未提供沉浸式 WebXR。':
    `选择一种方式进入。请开启头显的手部追踪。${partialCatalog?' 部分资产暂时不可用。':''}`;
}

for(const mode of ['ar','vr'])$(`start-${mode}`).onclick=()=>{
 host.options.renderScale=Number($('quality').value);
 return host.start('hands',`immersive-${mode}`);
};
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
window.xrAssets=window.xrObjects={host,report:()=>({session:diagnostics.report(),preferred,catalog:catalog.map(({id,kind,name})=>({id,kind,name})),scene:scene?.report()})};
update();

await Promise.allSettled([
 (async()=>{const {default:R}=await import('../../vendor/objects/rapier.js');await R.init();engine=R;})(),
 (async()=>{if(isSecureContext&&navigator.xr)await Promise.allSettled(['ar','vr'].map(async mode=>{support[mode]=await navigator.xr.isSessionSupported(`immersive-${mode}`);}));})(),
 loadCatalog().then(items=>{
  catalog.push(...items.map(item=>({...item,kind:'object'})));
  if(Object.keys(TABLE_SLOTS).every(id=>items.some(item=>item.id===id)))catalog.push(TABLE_ENTRY);
 },()=>{partialCatalog=true;}),
 loadContentCatalog().then(({items})=>catalog.push(...items.filter(item=>item.type==='4dgs').map(item=>({...item,kind:'motion'}))),()=>{partialCatalog=true;})
]);
Object.assign(diagnostics.available,{secure:isSecureContext,xr:!!navigator.xr,...support});
ready=true;update();
