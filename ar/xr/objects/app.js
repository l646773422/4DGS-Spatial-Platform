import {loadCatalog,loadObject,demoObject} from '../../objects/assets.js';
import {loadContentCatalog} from '../../content.js';
import {experienceUrl} from '../../experience.js';
import {SessionDiagnostics} from '../../spatial/diagnostics.js';
import {WebXRSessionHost} from '../../spatial/webxr-host.js';
import {XRObjectRenderer} from './renderer.js';
import {XRObjectScene} from './scene.js';

const $=id=>document.getElementById(id);
const diagnostics=new SessionDiagnostics('webxr-assets-v5','webxr-asset-scene');
const support={ar:false,vr:false};
let engine,scene,partialCatalog=false,ready=false;
const catalog=[{id:'cup',name:'测试杯'},{id:'ball',name:'对照球'},{id:'box',name:'方块'}].map(item=>({...item,kind:'object',demo:true}));
const preferred=new URLSearchParams(location.search).get('content');

const host=new WebXRSessionHost($('xrCanvas'),diagnostics,{
 ready(api){
  const cup=demoObject('cup'),cache=new Map([[cup.id,cup]]);
  api.install(cup);
  scene=new XRObjectScene(engine,catalog,{virtual:diagnostics.current.sessionMode==='immersive-vr',media:api,preferred,exit:()=>queueMicrotask(()=>host.stop()),
   async load(item,signal){
    const asset=cache.get(item.id)??(item.demo?demoObject(item.id):await loadObject(item,signal));
    signal.throwIfAborted();api.install(asset);cache.set(item.id,asset);return asset;
   }});
 },
 frame(frame){
  if(diagnostics.current.visibility==='visible-blurred'){
   scene.suspend();return scene.frame({...frame,inputs:[]});
  }
  return scene.frame(frame);
 },
 hidden(){scene?.suspend();},
 reset(){scene?.reset(diagnostics.current.spaceId);},
 end(){scene?.dispose();scene=null;},
 change:update
},{rendererFactory:gl=>new XRObjectRenderer(gl,$('modelQuality').value)});

function update(){
 const busy=host.phase!=='idle',record=diagnostics.current;
 for(const mode of ['ar','vr'])$(`start-${mode}`).disabled=!ready||!engine||busy||!support[mode];
 $('quality').disabled=$('modelQuality').disabled=busy;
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
addEventListener('pagehide',()=>host.stop());
$('ordinaryAr').href=experienceUrl(location.href,'ar');
window.xrAssets=window.xrObjects={host,report:()=>({session:diagnostics.report(),preferred,catalog:catalog.map(({id,kind,name})=>({id,kind,name})),scene:scene?.report()})};
update();

await Promise.allSettled([
 (async()=>{const {default:R}=await import('../../vendor/objects/rapier.js');await R.init();engine=R;})(),
 (async()=>{if(isSecureContext&&navigator.xr)await Promise.allSettled(['ar','vr'].map(async mode=>{support[mode]=await navigator.xr.isSessionSupported(`immersive-${mode}`);}));})(),
 loadCatalog().then(items=>catalog.push(...items.map(item=>({...item,kind:'object'}))),()=>{partialCatalog=true;}),
 loadContentCatalog().then(({items})=>catalog.push(...items.filter(item=>item.type==='4dgs').map(item=>({...item,kind:'motion'}))),()=>{partialCatalog=true;})
]);
Object.assign(diagnostics.available,{secure:isSecureContext,xr:!!navigator.xr,...support});
ready=true;update();
