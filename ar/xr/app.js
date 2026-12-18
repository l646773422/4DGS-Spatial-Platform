import {loadContentCatalog} from '../content.js';
import {experienceUrl} from '../experience.js';
import {SessionDiagnostics} from '../spatial/diagnostics.js';
import {WebXRSessionHost} from '../spatial/webxr-host.js';
import {SpatialPlacement} from '../spatial/placement.js';
import {hitPanel,pickPlane} from '../spatial/math.js';
import {panelMatrix} from '../spatial/webgl-scene.js';
import {XRPlayerRenderer} from './player-renderer.js';
import {getButtons,buttonEnabled,roomCaptureMessage,roomCaptureButtonLabel,PANEL_WIDTH,PANEL_HEIGHT} from './controls.js';
import {inspectLocalPlySequence,describeSequence} from '../ply-sequence-source.js';

export const BUILD='2026-12-11-webxr-ply-seq-v5';
const $=id=>document.getElementById(id),diagnostics=new SessionDiagnostics(BUILD,'4dgs-webxr-player'),placement=new SpatialPlacement();
const state={content:null,catalog:[],asset:{ready:false,loading:false},playing:true,showGrid:false,menuCollapsed:false,error:null},gestures=new Map();let media=null,saveAfterEnd=false,lastFrame=null;
const readUi=()=>({...state,placement:placement.snapshot(),session:diagnostics.current});
function aim(input,planes,panel){
 if(!input?.ray)return{};const ui=hitPanel(input.ray,panel,PANEL_WIDTH,PANEL_HEIGHT);
 if(ui){const button=getButtons(readUi()).find(b=>ui.u>=b.x&&ui.u<=b.x+b.w&&ui.v>=b.y&&ui.v<=b.y+b.h)?.id;if(!state.menuCollapsed||button)return{ui,button};}
 return{hit:pickPlane(input.ray,planes)};
}
async function loadSelected(){
 if(!media||!state.content)return;state.asset={ready:false,loading:true};update();
 try{await media.load(state.content,$('modelQuality').value);}catch(error){diagnostics.error('content',error);state.asset={ready:false,error:error.message};}update();
}
function selectContent(id){state.menuCollapsed=false;state.content=state.catalog.find(c=>c.id===id)||state.catalog[0];$('content').value=state.content?.id||'';diagnostics.event('content-selected',{id:state.content?.id});loadSelected();update();}
function action(id){
 if(!buttonEnabled(id,readUi()))return;
 if(id==='confirm'){if(placement.confirm()){state.menuCollapsed=true;diagnostics.current.placements++;diagnostics.event('placed',{position:placement.placed.position,planeId:placement.placed.surface.id,sourceId:placement.activeSourceId});}}
 else if(id==='position'){if(placement.phase!=='placed'&&placement.placed)placement.cancel();else placement.reposition();}
 else if(id==='play'){state.playing=!state.playing;media?.setPlaying(state.playing);}
 else if(id==='next'){const i=state.catalog.findIndex(c=>c.id===state.content.id);selectContent(state.catalog[(i+1)%state.catalog.length].id);}
 else if(id==='smaller')placement.height=Math.max(.08,placement.height*.8);
 else if(id==='bigger')placement.height=Math.min(3.2,placement.height/ .8);
 else if(id==='left')placement.yaw-=Math.PI/12;
 else if(id==='right')placement.yaw+=Math.PI/12;
 else if(id==='alignment')placement.alignment=placement.alignment==='upright'?'surface':'upright';
 else if(id==='grid')state.showGrid=!state.showGrid;
 else if(id==='menu')state.menuCollapsed=!state.menuCollapsed;
 else if(id==='retry')loadSelected();
 else if(id==='scan-room')host.captureRoom();
 else if(id==='save-exit'){saveAfterEnd=true;host.stop();}
 diagnostics.event('control',{id});update();
}
const host=new WebXRSessionHost($('xrCanvas'),diagnostics,{
 ready(api){gestures.clear();placement.reset(diagnostics.current.spaceId);media=api;media.setPlaying(state.playing);loadSelected();},
 frame(frame){
  lastFrame=frame;
  if(placement.spaceId!==frame.spaceId)placement.reset(frame.spaceId);
  const panel=panelMatrix(frame.viewerMatrix),rays=[],hits=[];let hover=null;
  for(const input of frame.inputs){if(!input.ray)continue;const dragging=placement.dragSourceId===input.id;if(dragging)placement.drag(input);const result=aim(input,frame.planes,panel);if(!dragging)hover??=result.button;if(result.hit)hits.push(result.hit);rays.push({...input.ray,kind:input.kind,end:dragging?placement.pending?.position:result.ui?.position||result.hit?.position});}
  const markers=placement.phase==='preview'?[{planeId:placement.selected.id,matrix:placement.previewMatrix}]:placement.phase==='choose'?hits:[];
  const scanning=diagnostics.current.roomCapture.busy;
  return{state:diagnostics.current,panel,rays,hits:scanning?[]:markers,hover,transform:scanning?null:placement.transform,placementPhase:placement.phase,preview:scanning?null:placement.previewMatrix,height:placement.height,planesVisible:!scanning&&(state.showGrid||placement.phase!=='placed')};
 },
 press(input,planes,viewer){
  if(!viewer)return;const result=aim(input,planes,panelMatrix(viewer));
  if(result.ui){gestures.set(input.id,{kind:'panel',button:result.button,enabled:result.button&&buttonEnabled(result.button,readUi())});return;}
  const started=placement.beginDrag(input,planes,viewer.slice(12,15));gestures.set(input.id,{kind:started?'placement':'none'});
  if(started)diagnostics.event('drag-start',{id:placement.selected.id,sourceId:input.id,kind:input.kind});update();
 },
 release(input){
  placement.endDrag(input);const gesture=gestures.get(input.id);if(gesture){gesture.released=true;if(gesture.handled)gestures.delete(input.id);}diagnostics.event('drag-end',{sourceId:input.id,position:placement.pending?.position});update();
 },
 cancel(input){placement.endDrag(input);gestures.delete(input.id);update();},
 select(input,planes,viewer){
  if(!viewer)return;const result=aim(input,planes,panelMatrix(viewer));
  const gesture=gestures.get(input.id);
  if(gesture){
   if(gesture.handled)return;gesture.handled=true;
   if(gesture.kind==='panel'&&gesture.enabled&&gesture.button===result.button)action(gesture.button);
   if(gesture.released)gestures.delete(input.id);update();return;
  }
  if(result.ui){if(result.button)action(result.button);return;}
  if(placement.choose(input,planes,viewer.slice(12,15)))diagnostics.event('plane-selected',{id:placement.selected.id,sourceId:input.id,kind:input.kind});update();
 },
 reset(){gestures.clear();lastFrame=null;state.menuCollapsed=false;placement.reset(diagnostics.current.spaceId);diagnostics.event('placement-invalidated');update();},
 end(){gestures.clear();if(media)state.asset=media.read();media=null;lastFrame=null;state.menuCollapsed=false;placement.reset(null);if(saveAfterEnd){saveAfterEnd=false;save();}},
 change:update
},{rendererFactory:gl=>new XRPlayerRenderer(gl,{readUi,onProgress:metrics=>{state.asset=metrics;if(metrics.error)state.menuCollapsed=false;update();}}),renderScale:.75});

function badge(id,text,tone=''){const e=$(id);e.textContent=text;e.dataset.tone=tone;}
function update(){
 if(media)state.asset=media.read();const r=diagnostics.current,a=state.asset,busy=host.phase!=='idle';
 $('start').disabled=busy||!diagnostics.available.ar||!state.content;$('stop').hidden=!busy;$('stop').disabled=host.phase==='stopping';$('quality').disabled=busy;$('modelQuality').disabled=busy;
 $('pick-local-seq-dir').disabled=$('pick-local-seq-files').disabled=$('local-seq-fps').disabled=busy;
 $('content').disabled=!state.catalog.length;$('retry').disabled=!media||!a.error;
 $('scan-room').hidden=host.phase!=='running';$('scan-room').disabled=!buttonEnabled('scan-room',readUi());$('scan-room').textContent=roomCaptureButtonLabel(r);$('roomCaptureStatus').textContent=roomCaptureMessage(r)+(r?.roomCapture?.requested?' 每次 MR 会话仅可请求一次；再次请求需结束后重新进入。':'');
 $('availability').textContent=state.error||(!diagnostics.available.secure?'需要安全上下文，请使用 HTTPS 或 adb 映射的 localhost。':!diagnostics.available.xr?'此浏览器未提供 WebXR。':!diagnostics.available.ar?'请在支持透视的头显浏览器中打开。':busy?(host.phase==='running'?'MR 运行中，可在头显内操作。':'正在申请或结束会话…'):'已检测到 WebXR 透视支持，可以进入。');
 badge('assetBadge',a.error?'加载失败':a.ready?'已就绪':a.loading?'准备中':'待加载',a.error?'bad':a.ready?'good':'warn');$('assetDetail').textContent=a.error||a.loadProgress?.detail||'进入 MR 后准备内容。';
 const p=a.loadProgress;$('progress').value=a.ready?1:p?.total>0?p.completed/p.total:0;
 badge('placementBadge',placement.phase==='placed'?'已放置':placement.dragSourceId?'拖动中':placement.phase==='preview'?'待确认':'待选面',placement.phase==='placed'?'good':'warn');$('planeCount').firstChild.textContent=`${r?.locatedPlanes??'—'} `;$('placementDetail').textContent=placement.phase==='placed'?`高度 ${placement.height.toFixed(2)} m，位置固定在当前参考空间。`:placement.dragSourceId?'按住扳机拖动，松开后锁定落点。':placement.phase==='preview'?'落点已锁定。再次按住网格可拖动，松开后确认放置。':'指向真实网格并按扳机选择平面。';
 badge('playBadge',a.ready?(state.playing?'播放中':'已暂停'):'待就绪',a.ready?'good':'');$('time').firstChild.textContent=`${Number(a.time||0).toFixed(2)} `;$('playDetail').textContent=a.frameCount?`${state.content?.name||'—'} · ${a.frameCount} 帧 @ ${a.fps} fps · 源帧 ${a.sourceFrame??'—'}`:`${state.content?.name||'—'} · ${a.duration||0} 秒循环 · 共用播放时间`;
 badge('eyesBadge',r?.lastRenderedViews===2?'双眼已提交':'待进入',r?.lastRenderedViews===2?'good':'');$('hz').firstChild.textContent=`${r?.callbackHz||'—'} `;$('eyesDetail').textContent=`${r?.viewCount||0} 个视图；高斯双眼绘制 ${a.eyeDraws||0} 次。`;
 const frameFact=a.frameCount?['序列帧',`${(a.currentFrame??0)+1}/${a.frameCount} (源帧 ${a.sourceFrame??'—'}) · ${a.fps||25} fps`]:['段 / 时间',`${a.segment??'—'} / ${Number(a.time||0).toFixed(3)} s`];
 const mlpFact=a.appearanceHz?[['Anchor GPU MLP',`${a.anchors??'—'} anchors · ${a.targetSlots??10} 槽位 · 展开 ${Number(a.mlpExpandMs||0).toFixed(1)} ms · 外观 ${a.appearanceHz} Hz (${Number(a.mlpAppearanceMs||0).toFixed(1)} ms)`]]:[];
 const facts=[['构建',BUILD],['内容',state.content?.name||'—'],['空间',r?.spaceId||'—'],['实际启用能力',r?.enabledFeatures?.join(', ')||'尚未取得'],['参考空间',r?.referenceSpace||'—'],['画面目标',r?.framebuffer?`${r.framebuffer.width} × ${r.framebuffer.height}`:'—'],['模型纹理',`${a.gpuTextureMiB??'—'} MiB`],['排序',`${a.sortHz||30} Hz 目标 · 最近 ${Number(a.sortMs||0).toFixed(1)} ms`],['每帧 / 每眼',`${a.frameUpdates||0} 次内容更新 / ${a.eyeDraws||0} 次绘制`],frameFact,...mlpFact];
 $('facts').replaceChildren(...facts.flatMap(([k,v])=>{const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=k;dd.textContent=v;return[dt,dd];}));
 $('events').textContent=diagnostics.events.map(e=>JSON.stringify(e)).join('\n')||'尚无事件';$('overlayStatus').textContent=`${state.content?.name||'4DGS'} · ${a.ready?'已就绪':'准备中'} · ${r?.locatedPlanes||0} 个平面`;
 if(r){r.actor=state.asset;r.placement=placement.snapshot();}
}
async function save(){
 const body={...diagnostics.report(),scene:placement.snapshot(),actor:state.asset};$('saveStatus').textContent='正在保存…';
 try{const response=await fetch(new URL('../report',import.meta.url),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!response.ok)throw new Error(`HTTP ${response.status}`);const result=await response.json();$('saveStatus').textContent=`已保存：${result.id}`;}
 catch(error){$('saveStatus').textContent=`保存失败：${error.message}`;}
}
$('start').onclick=()=>{host.options.renderScale=Number($('quality').value);host.start('full');};$('stop').onclick=$('overlayStop').onclick=()=>host.stop();$('content').onchange=()=>selectContent($('content').value);$('save').onclick=save;$('retry').onclick=loadSelected;$('overlay').addEventListener('beforexrselect',e=>e.preventDefault());
$('scan-room').onclick=()=>action('scan-room');
function rebuildContentSelect(){
 $('content').replaceChildren(...state.catalog.map(c=>{const o=document.createElement('option');o.value=c.id;o.textContent=c.name;return o;}));
}
async function selectLocalSequence(fileList){
 const fps=Number($('local-seq-fps').value)||25;
 $('local-seq-status').textContent='正在检查本地 3DGS 序列…';
 try{
  const seq=await inspectLocalPlySequence(fileList,{fps});
  const fpsSelect=$('local-seq-fps');
  if(seq.kind==='gsseq'){
   if(![...fpsSelect.options].some(o=>Number(o.value)===seq.fps))fpsSelect.add(new Option(`${seq.fps} fps`,String(seq.fps)));
   fpsSelect.value=String(seq.fps);
  }
  state.catalog=state.catalog.filter(item=>item.id!=='local-3dgs-sequence');
  const entry={id:'local-3dgs-sequence',type:'4dgs',name:`${seq.name} · 本地`,defaultHeight:1.6,localSequence:seq};
  state.catalog.unshift(entry);
  rebuildContentSelect();
  selectContent(entry.id);
  $('local-seq-status').textContent=describeSequence(seq);
 }catch(error){
  $('local-seq-status').textContent=`无法读取本地序列：${error.message}`;
 }
}
$('pick-local-seq-dir').onclick=()=>$('local-seq-dir').click();
$('pick-local-seq-files').onclick=()=>$('local-seq-files').click();
$('local-seq-dir').onchange=e=>{const files=[...e.target.files];e.target.value='';if(files.length)selectLocalSequence(files);};
$('local-seq-files').onchange=e=>{const files=[...e.target.files];e.target.value='';if(files.length)selectLocalSequence(files);};
$('local-seq-fps').onchange=()=>{
 const entry=state.catalog.find(item=>item.id==='local-3dgs-sequence');
 if(!entry)return;
 entry.localSequence.fps=Number($('local-seq-fps').value)||25;
 $('local-seq-status').textContent=describeSequence(entry.localSequence);
 update();
};
window.addEventListener('pagehide',()=>host.stop('pagehide'));window.addEventListener('error',e=>{diagnostics.error('window',e.error||e.message);update();});window.addEventListener('unhandledrejection',e=>{diagnostics.error('promise',e.reason);update();});
window.xrPlayer={state,host,placement,action,get frame(){return lastFrame;},report:()=>({...diagnostics.report(),scene:placement.snapshot(),actor:state.asset})};$('build').textContent=BUILD;$('ordinaryAr').href=experienceUrl(location.href,'ar');
diagnostics.available.secure=isSecureContext;diagnostics.available.xr=!!navigator.xr;update();
await Promise.allSettled([
 (async()=>{if(isSecureContext&&navigator.xr)diagnostics.available.ar=await navigator.xr.isSessionSupported('immersive-ar');})(),
 (async()=>{const catalog=await loadContentCatalog();const existingLocal=state.catalog.filter(c=>c.localSequence);state.catalog=[...existingLocal,...catalog.items.filter(c=>c.type==='4dgs')];if(!state.catalog.length)throw new Error('内容库没有可播放的 4DGS。');rebuildContentSelect();selectContent(existingLocal[0]?.id||new URLSearchParams(location.search).get('content')||catalog.defaultContent);})()
]).then(results=>{for(const r of results)if(r.status==='rejected')state.error=r.reason.message;update();});
