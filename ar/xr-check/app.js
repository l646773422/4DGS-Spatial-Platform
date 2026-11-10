import {BUILD,ProbeState} from './probe-state.js';
import {WebXRProbeHost} from './webxr-host.js';
import {HUD_BUTTONS,PANEL_WIDTH,PANEL_HEIGHT,panelMatrix} from './probe-renderer.js';
import {identity,pickPlane,hitPanel} from './math.js';

const $=id=>document.getElementById(id),state=new ProbeState();let origin=null,placement=null,saveAfterEnd=false;
function originAt(viewer){const m=identity(),n=Math.hypot(viewer[8],viewer[10]);if(n>.001){m[0]=m[10]=viewer[10]/n;m[8]=viewer[8]/n;m[2]=-viewer[8]/n;}m.set(viewer.slice(12,15),12);return m;}
function aim(ray,planes,panel){const ui=hitPanel(ray,panel,PANEL_WIDTH,PANEL_HEIGHT);if(ui)return{ui,button:HUD_BUTTONS.find(b=>ui.u>=b.x&&ui.u<=b.x+b.w&&ui.v>=b.y&&ui.v<=b.y+b.h)?.id};return{hit:pickPlane(ray,planes)};}
function clearPlacement(){placement=null;if(state.current)state.current.placement=null;state.event('placement-cleared');update();}
function confirm(kind){
 const r=state.current;if(host.phase!=='running'||!r)return;
 if(kind==='stereo'&&!(r.eyes.includes('left')&&r.eyes.includes('right')&&r.lastRenderedViews===r.viewCount&&r.viewCount>=2)){state.event('confirmation-rejected',{kind,reason:'尚未实际提交左右眼视图'});return;}
 r.manual[kind]=true;state.event('manual-confirmation',{kind});update();
}
function action(id){if(id==='passthrough')confirm('passthrough');else if(id==='stereo')confirm('stereo');else if(id==='clear')clearPlacement();else if(id==='save-exit'){saveAfterEnd=true;host.stop();}}
const host=new WebXRProbeHost($('xrCanvas'),state,{
 frame(frame){
  origin??=originAt(frame.viewerMatrix);const panel=panelMatrix(frame.viewerMatrix),hits=[],rays=[];let hover=null;
  for(const input of frame.inputs){if(!input.ray)continue;const result=aim(input.ray,frame.planes,panel);if(result.hit)hits.push(result.hit);hover??=result.button;rays.push({...input.ray,kind:input.kind,end:result.ui?.position||result.hit?.position});}
  return{state:state.current,origin,panel,hits,rays,hover,placement};
 },
 select(input,planes,viewer){
  if(!input.ray||!viewer)return;const result=aim(input.ray,planes,panelMatrix(viewer));
  if(result.ui){if(result.button)action(result.button);return;}
  if(!result.hit){state.event('select-missed',{sourceId:input.id});return;}
  const hit=result.hit;placement=new Float32Array(hit.matrix);state.current.placements++;
  state.current.placement={planeId:hit.planeId,spaceId:state.current.spaceId,position:hit.position,normal:Array.from(placement.slice(4,7)),sourceId:input.id,sourceKind:input.kind};
  state.event('placed',{planeId:hit.planeId,position:hit.position,sourceId:input.id});update();
 },
 reset(){origin=null;clearPlacement();},
 hidden(){/* No stale ray or plane is retained by the host when pose is unavailable. */},
 end(){origin=null;placement=null;if(saveAfterEnd){saveAfterEnd=false;save();}},
 change:update
});

function badge(id,text,tone=''){const el=$(id);el.textContent=text;el.dataset.tone=tone;}
function update(){
 const r=state.current,running=host.phase==='running',busy=host.phase!=='idle';
 $('start').disabled=$('basicStart').disabled=busy||!state.available.ar;$('stop').hidden=!busy;$('stop').disabled=host.phase==='stopping';
 $('download').disabled=$('save').disabled=busy;$('confirmPassthrough').disabled=!running||!r?.frames;
 const stereo=!!r?.eyes.includes('left')&&r.eyes.includes('right')&&r.lastRenderedViews===r.viewCount;
 $('confirmStereo').disabled=!running||!stereo;
 $('availability').textContent=busy?(host.phase==='running'?`${r.mode==='full'?'完整':'基础'} MR 运行中`:(host.phase==='stopping'?'正在结束会话…':'正在请求会话与空间权限…')):!state.available.secure?'需要可信 HTTPS；通过 adb 连接后也请使用 HTTPS 地址。':!state.available.xr?'此浏览器未暴露 WebXR。':!state.available.ar?'未检测到 immersive-ar 支持；请在头显浏览器中打开。':r?.errors.length?'上次测试有错误，可查看记录后重新尝试。':'浏览器支持 immersive-ar，可以开始测试。';
 if(r){
  badge('arBadge',r.manual.passthrough?'人工已确认':r.frames?'会话已运行':r.errors.length?'申请失败':'申请中',r.manual.passthrough?'good':r.errors.length&&!r.frames?'bad':'warn');
  $('arDetail').textContent=`合成模式 ${r.environmentBlendMode||'尚未取得'}。${r.manual.passthrough?'已人工确认真实环境可见。':'透视是否可见，需要在头显内确认。'}`;
  badge('planeBadge',r.locatedPlanes?'收到真实平面':r.planeApi?(r.planeCount?'平面暂不可绘制':'等待平面数据'):r.frames?'未观测到接口':'待测试',r.locatedPlanes?'good':'warn');
  $('planeDetail').textContent=r.planeApi?`浏览器返回 ${r.planeCount} 个，当前可绘制 ${r.locatedPlanes} 个；最多收到 ${r.planeCountMax} 个。`:'尚未观测到 detectedPlanes。空数据与接口缺失会分别记录。';$('planeCount').firstChild.textContent=`${r.locatedPlanes} `;
  badge('stereoBadge',r.manual.stereo?'人工已确认':stereo?'双眼已提交':r.viewCount?'视图待核验':'待测试',r.manual.stereo?'good':'warn');
  $('stereoDetail').textContent=`${r.viewCount} 个视图（${r.eyes.join(' / ')||'—'}），最近绘制 ${r.lastRenderedViews||0} 个；眼距 ${r.ipdMm??'—'} mm。轮流闭眼检查 L / R。`;
  const controllers=r.inputs.filter(i=>i.kind==='controller'&&i.ray).length,hands=r.inputs.filter(i=>i.kind==='hand'&&i.ray).length;
  badge('inputBadge',controllers?'手柄射线就绪':hands?'收到手部射线':r.frames?'等待手柄':'待测试',controllers?'good':'warn');
  $('inputDetail').textContent=`手柄射线 ${controllers}，手部射线 ${hands}；选择事件 ${r.selects} 次，真实平面放置 ${r.placements} 次。`;$('inputCount').firstChild.textContent=`${r.inputs.length} `;
 }
 $('sessionNote').textContent=busy?'在头显中操作右侧测试面板。左眼 L / 右眼 R；绿色为真实平面，黄色为射线命中。':r?.mode==='basic'?'本次是基础测试；完整平面能力需要另行启动“必需平面”测试。':'完整测试要求真实平面接口。若申请失败，可手动选择基础测试；两种结果分别记录。';
 const facts=[['构建版本',BUILD],['安全上下文',String(state.available.secure)],['会话 / 参考空间',`${r?.mode||'—'} / ${r?.referenceSpace||'—'}`],['必需能力',r?.requested.requiredFeatures.join(', ')||'—'],['实际启用能力',r?.enabledFeatures?(r.enabledFeatures.join(', ')||'浏览器报告为空列表'):'浏览器未报告 / 尚未进入'],['空间代次',r?.spaceId||'—'],['帧 / 视图提交',`${r?.frames||0} / ${r?.renderedViews||0}`],['回调频率',r?.callbackHz?`约 ${r.callbackHz} Hz（XR 回调中位数）`:'尚无采样'],['当前追踪',r?.tracking===undefined?'未采样':r.tracking?`有位姿；模拟位置 ${r.emulatedPosition}`:'当前无位姿'],['最近放置',r?.placement?`${r.placement.planeId} · ${r.placement.position.map(v=>v.toFixed(3)).join(', ')} m`:'—'],['用户代理',navigator.userAgent]];
 $('facts').replaceChildren(...facts.flatMap(([key,value])=>{const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=key;dd.textContent=value;return[dt,dd];}));
 $('events').textContent=state.events.map(e=>`${e.at} ${e.type} ${JSON.stringify(Object.fromEntries(Object.entries(e).filter(([key])=>!['at','type'].includes(key))))}`).join('\n')||'尚无事件';
 $('overlayStatus').textContent=`真实平面 ${r?.locatedPlanes||0} · 视图 ${r?.viewCount||0} · 选择 ${r?.selects||0}`;
}
function download(){const blob=new Blob([JSON.stringify(state.report(),null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`webxr-probe-${new Date().toISOString().replace(/[:.]/g,'-')}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);}
async function save(){
 $('saveStatus').textContent='正在保存诊断记录…';const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);
 try{const response=await fetch(new URL('../report',import.meta.url),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(state.report()),signal:controller.signal});if(!response.ok)throw new Error(`HTTP ${response.status}`);const result=await response.json();$('saveStatus').textContent=`已保存到电脑：test-results/ar-reports/${result.id}`;}
 catch(error){$('saveStatus').textContent=`服务保存失败（${error.message}），已尝试下载 JSON，也可点击“下载 JSON”。`;download();}finally{clearTimeout(timer);}
}
$('start').onclick=()=>{origin=placement=null;host.start('full');};$('basicStart').onclick=()=>{origin=placement=null;host.start('basic');};
$('stop').onclick=$('overlayStop').onclick=()=>host.stop();$('overlay').addEventListener('beforexrselect',event=>event.preventDefault());
$('confirmPassthrough').onclick=()=>confirm('passthrough');$('confirmStereo').onclick=()=>confirm('stereo');$('save').onclick=save;$('download').onclick=download;
window.addEventListener('error',event=>{state.error('window',event.error||new Error(event.message));update();});window.addEventListener('unhandledrejection',event=>{state.error('promise',event.reason||new Error('Promise rejected'));update();});
window.addEventListener('pagehide',()=>host.stop());
window.xrProbe={state,host,report:()=>state.report()};$('build').textContent=BUILD;
state.available.secure=isSecureContext;state.available.xr=!!navigator.xr;
update();
if(state.available.secure&&navigator.xr){try{state.available.ar=await navigator.xr.isSessionSupported('immersive-ar');state.event('availability',state.available);}catch(error){state.error('availability',error);}update();}
