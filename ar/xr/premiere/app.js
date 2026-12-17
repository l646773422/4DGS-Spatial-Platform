import {SessionDiagnostics} from '../../spatial/diagnostics.js';
import {WebXRSessionHost} from '../../spatial/webxr-host.js';
import {XRMeasurement,measureSegment} from './measurement.js';
import {openLibrary} from '../show-library.js';
import {STAGES} from '../show-blueprint.js';
import {PremiereAudio} from './audio.js';
import {targetHit} from './input.js';
import {inspectLocalPlySequence,describeSequence} from '../../ply-sequence-source.js';

const $=id=>document.getElementById(id);
const library=await openLibrary();
const params=new URLSearchParams(location.search);
const isPico=/PicoBrowser/i.test(navigator.userAgent);
const defaultXrScale=isPico?.625:.85;
function selectCadence(session,cur){
 if(!isPico||params.get('xrRate')==='native')return;
 if(!Array.from(session?.supportedFrameRates??[]).includes(72)||!session.updateTargetFrameRate)return;
 if(session.frameRate===72)return;
 Promise.resolve().then(()=>session.updateTargetFrameRate(72)).then(()=>{
  if(cur)cur.refreshHz=session.frameRate??72;
 }).catch(error=>{
  if(cur)cur.rateError=error.name;
 });
}
const FEATURED=['opening-antigravity','latin-neon-arena'];
const requestedShow=params.get('show')??params.get('stage');
const featured=FEATURED.map(id=>library.items.find(row=>row.id===id)).filter(Boolean);
const shows=params.get('all')==='1'||!featured.length||(requestedShow&&!featured.some(row=>row.id===requestedShow))
 ?library.items:featured;
const lightEntry=params.get('xrQuality')==='light';
const traceMode=params.get('trace');
const trace=['1','lan'].includes(traceMode)?
 new (await import('./trace.js')).PremiereTrace(traceMode==='lan'):null;
let selected=shows.find(row=>row.id===requestedShow)??shows[0];
const audio=new PremiereAudio(),diagnostics=new SessionDiagnostics('premiere-v2');
let preferred=null,mode=null,session,immersive,runtime,busy=false,measurement;
let focus;
const retry=document.createElement('button');
retry.id='retryLight';retry.textContent='低负载重试';retry.hidden=true;
$('desktop').after(retry);
const report=()=>{
 const result=measurement?.report(diagnostics.current);
 if(trace?.entries)return {...result,trace:trace.entries};
 return result;
};
$('receipt').onclick=()=>{
 const data=report();
 if(!data)return;
 const link=document.createElement('a');
 link.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
 link.download='LUMINA-'+data.mode+'-'+Date.now()+'.json';
 link.click();setTimeout(()=>URL.revokeObjectURL(link.href),15000);
};
let reduced=params.get('motion')==='reduced'||matchMedia('(prefers-reduced-motion: reduce)').matches;
function notice(message){$('notice').textContent=message;$('notice').hidden=!message;}
const castByShow=new Map();
function castState(id=selected?.id){
 if(!id)return {value:'',fileActor:null};
 let st=castByShow.get(id);
 if(!st){st={value:'',fileActor:null};castByShow.set(id,st);}
 return st;
}
function syncCastUI(){
 const sel=$('castSelect'),status=$('castStatus');
 if(!sel||!selected)return;
 const st=castState(selected.id);
 let fileOpt=[...sel.options].find(o=>o.value==='file');
 if(st.fileActor){
  if(!fileOpt){fileOpt=new Option('','file');sel.add(fileOpt);}
  fileOpt.textContent='本机文件 · '+st.fileActor.name;
 }else if(fileOpt){
  fileOpt.remove();
 }
 sel.value=[...sel.options].some(o=>o.value===st.value)?st.value:'';
 if(sel.value!==st.value)st.value=sel.value;
 if(!status)return;
 if(!st.value)status.textContent='';
 else if(st.value==='file'&&st.fileActor)status.textContent=describeSequence(st.fileActor.localSequence);
 else status.textContent='已指定当前剧目舞者';
}
function selectedActor(){
 const st=castState(selected?.id);
 if(!st.value)return null;
 if(st.value==='file')return st.fileActor;
 if(st.value.startsWith('seq:'))return {kind:'local-media',mediaId:st.value.slice(4)};
 if(st.value.startsWith('cat:'))return {kind:'catalog',assetId:st.value.slice(4)};
 return null;
}
function select(row){
 selected=row;
 $('title').textContent=row.title;
 $('english').textContent=(row.subtitle||STAGES[row.stageId].subtitle).toUpperCase();
 $('story').textContent=row.description||STAGES[row.stageId].description;
 $('number').textContent=String(shows.indexOf(row)+1).padStart(2,'0');
 $('foyer').dataset.show=row.id;
 for(const [i,b] of Array.from($('venues').children).entries()){
  b.setAttribute('aria-pressed',String(row===shows[i]));
  $('art').children[i].classList.toggle('selected',row===shows[i]);
 }
 syncCastUI();
}
$('venues').dataset.count=String(shows.length);
shows.forEach((row,i)=>{
 const img=new Image();img.src='./review/'+row.stageId+'.jpg';img.alt='';
 $('art').append(img);
 const b=document.createElement('button');b.className='programme';b.onclick=()=>{if(!busy)select(row);};
 b.dataset.show=row.id;b.append(img.cloneNode());
 const title=document.createElement('span'),num=document.createElement('small');
 num.textContent=String(i+1).padStart(2,'0')+(i===0?' · 首映':'');title.append(num,row.title);b.append(title);$('venues').append(b);
});
select(selected);
const dust=$('dust'),ctx=dust.getContext('2d');
const sparks=Array.from({length:96},()=>Array.from({length:4},Math.random));
function paint(t){
 if(!reduced&&!busy&&!document.hidden){
  if(dust.width!==innerWidth||dust.height!==innerHeight){dust.width=innerWidth;dust.height=innerHeight;}
  const w=dust.width,h=dust.height;
  ctx.clearRect(0,0,w,h);
  for(const [x,y,v,k] of sparks){
   const b=.5+.45*Math.sin(k*42+t*.001*v);
   ctx.globalAlpha=b;ctx.fillStyle='#ffdc9f';ctx.shadowBlur=v*7;ctx.shadowColor='#ffbc57';
   ctx.beginPath();ctx.arc(x*w+15*Math.sin(t*.00023+k*77),((y+1-(t*.00002*(v+.3))%1)%1)*h,.45+v*.94,0,2*Math.PI);ctx.fill();
  }
 }
 if(!busy&&!reduced)requestAnimationFrame(paint);
}
function preferences(){
 document.body.classList.toggle('reduced',reduced);
 $('motion').setAttribute('aria-pressed',String(reduced));
 $('sound').setAttribute('aria-pressed',String(!audio.muted));
 $('sound').querySelector('span').textContent=audio.muted?'声音关闭':'声音开启';
}
preferences();requestAnimationFrame(paint);
$('sound').onclick=()=>{audio.muted=!audio.muted;preferences();};
$('motion').onclick=()=>{reduced=!reduced;preferences();if(!reduced)requestAnimationFrame(paint);};
function close(){
 if(!busy)return;
 busy=false;
 const live=session?.scene??immersive;
 if(live){
  const row=shows.find(s=>s.id===(live.blueprint?.id??live.stageConfig.id));
  if(row)select(row);
  reduced=live.intro.reducedMotion;
 }
 session?.dispose();session=null;
 immersive?.dispose();immersive=null;
 audio.releaseVenue();
 $('theatre').hidden=true;$('foyer').hidden=false;
 $('enter').disabled=$('desktop').disabled=$('vrOnly').disabled=false;
 $('receipt').hidden=!measurement&&!trace?.entries;
 controls();$('credits').hidden=true;
 preferences();notice('');
 requestAnimationFrame(paint);
}
let startupError='';
function error(e){
 if(e?.name==='AbortError')return;
 trace?.error('boot',e);
 console.error(e);
 startupError=e.message;
 if(host.phase==='running')host.stop();else close();
 notice(e.message);
}
function controls(){
 const hidden=!session?.scene.standby;
 if($('controls').hidden===hidden)return;
 $('controls').hidden=hidden;
 if(hidden)closeExtras();
}
function update({clock,stageState,zone}){
 const s=session?.scene;
 if(!s)return;
 controls();
 $('credits').hidden=!clock.ended||clock.previewSeekTime!=null;
 const d=s.director;
 const stage=s.blueprint?.stage.id??stageState.id;
 const id=s.blueprint?.id??stage;
 const current=$('current');
 if(current.dataset.show!==id||current.dataset.stage!==stage){
  current.dataset.show=id;
  current.dataset.stage=stage;
  current.textContent=s.blueprint?.title??STAGES[stage]?.name??'';
 }
 const notice=$('seatNotice'),away=!!zone?.outside;
 if(away===notice.hasAttribute('inert')){
  notice.toggleAttribute('inert',!away);
  notice.setAttribute('aria-hidden',String(!away));
 }
 if(clock.previewSeekTime==null)$('seek').value=Math.min(clock.time,d.clock.line.duration);
 $('seek').max=d.clock.line.duration;
 $('controls').classList.toggle('paused',!d.playing);
 $('skipIntro').hidden=s.standby||!(clock.time<d.clock.line.introDuration);
 $('seek').disabled=s.standby;
 $('now').textContent=clock.time.toFixed(1);
 $('duration').textContent=d.clock.line.continuous?'∞':d.clock.line.duration.toFixed(1);
 if(!s.standby)return;
 for(const id of ['reality','mute']){
  const b=document.querySelector('[data-action='+id+']');
  const label=id==='reality'?s.isInVr?'MR':'VR':audio.muted?'开声音':'静音';
  if(b.textContent!==label)b.textContent=label;
 }
 for(const [id,value] of Object.entries({lens:d.viewerLens,palm:s.palmMode,comfort:s.intro.reducedMotion,sandbox:s.sandbox})){
  const b=document.querySelector('[data-action='+id+']');
  if(b.getAttribute('aria-pressed')!==String(!!value))b.setAttribute('aria-pressed',String(!!value));
 }
}
function options(){
 return {audio,library,stage:selected.stageId,showId:selected.id,castId:params.get('cast'),content:params.get('content'),localActor:selectedActor(),reduced,error,notify:notice,update,exit:close};
}
async function prepareTheatre(){
 runtime??=await import('./runtime.js');
 await runtime.prepare();
}
function interrupt(){
 if(!focus)return;
 const wasActive=focus.active;
 focus.interrupt();
 if(!wasActive)return;
 immersive?.suspend();
 trace?.mark('focus-lost');
}
function showFrame(frame){
 trace?.beginFrame();
 // Check actual XR frames as well as visibilitychange. The flat browser
 // surface can be hidden throughout an otherwise healthy immersive show.
 if(frame.visibility!=='visible'&&focus.active){
  host.renderer.suspend();
  interrupt();
 }
 const wasActive=focus.active;
 const panel=focus.update(frame);
 if(panel){
  if(focus.expired){
   startupError='头显系统窗口仍占用焦点，已退出本次入场。请先处理系统提示，再重新进入。';
   trace?.mark('focus-timeout');
   const owner=host.session;
   queueMicrotask(()=>{if(host.session===owner)host.stop();});
  }
  return panel;
 }
 if(!wasActive)trace?.mark('focus-ready');
 if(!immersive){
  immersive=runtime.mount({...options(),media:focus.media,trace,spaceId:frame.spaceId,
   virtual:mode==='immersive-vr',exit:()=>host.stop()});
 }
 const output=immersive.frame({...frame,callbackHz:diagnostics.current.callbackHz});
 if(output?.clock?.playing&&output.clock.time>0)focus.started=true;
 if(output)output.measureSegment=measureSegment(output.clock,output.state?.arrival||immersive.venueChange);
 return output;
}
const host=new WebXRSessionHost($('immersive'),diagnostics,{
 trace,
 measure(time,views){measurement?.tick(time,views,immersive,host.renderer,focus?.active,diagnostics.current);trace?.frame(views);},
 ready(media){
  trace?.step('renderer-ready',{width:host.layer.framebufferWidth,height:host.layer.framebufferHeight});
  measurement=new XRMeasurement();
  diagnostics.current.refreshHz=host.session?.frameRate??null;
  selectCadence(host.session,diagnostics.current);
  host.renderer.traceWarmGpu=params.get('gpuTimer')!=='off';
  focus=new runtime.PremiereFocus(media);
 },
 frame:showFrame,
 hidden:interrupt,
 beforeRelease(){trace?.releaseEyes();trace?.mark('release');immersive?.dispose();},
 end(){
  const fail=diagnostics.current?.errors.at(-1);
  if(fail&&trace?.failure!==fail)trace?.error(fail.stage,fail);
  retry.hidden=!focus?.offerRetry;
  focus=null;
  trace?.stop();close();if(startupError)notice(startupError);
 },
 change(){
  const fail=diagnostics.current?.errors.at(-1);
  if(fail&&trace?.active&&trace.failure!==fail){
   trace.failure=fail;trace.error(fail.stage,fail);
   if(host.phase==='idle')trace.stop();
  }
  if(fail&&host.phase==='idle'){close();notice('头显会话未能启动 · '+fail.message);}
 }
},{
 renderScale:defaultXrScale,ignoreDepthValues:true,trackHandMeshes:()=>!!immersive?.wantsVirtualHands,
 prepareRenderer:prepareTheatre,
 rendererFactory:gl=>runtime.renderer(gl)
});
async function start(xr,light=lightEntry){
 if(busy)return;
 retry.hidden=true;
 startupError='';
 busy=true;$('enter').disabled=$('desktop').disabled=$('vrOnly').disabled=true;
 if(xr){measurement=null;mode=xr;$('receipt').hidden=true;trace?.start(host,()=>immersive,audio,mode,selected.stageId);}
 notice(xr?'请在头显中确认进入剧场…':'正在搭建'+selected.title+'…');
 // Both privileged operations must start before the first asynchronous boundary.
 audio.unlock();
 if(xr){
  // Match classic XR's verified 72 Hz PICO balanced scale (0.625) by default on
  // PicoBrowser while preserving explicit quality overrides and non-PICO defaults.
  const xrQuality=params.get('xrQuality');
  host.options.renderScale=light?.60:xrQuality==='clear'?1:xrQuality==='high'?.85:defaultXrScale;
  // Request XR in the click turn. Overlap the module graph and physics with
  // system confirmation. The host awaits the same work before creating GL resources.
  const entering=host.start('premiere',mode);
  const preparation=prepareTheatre();
  if(trace)preparation.then(()=>trace.mark('engine-ready'),e=>trace.error('engine',e));
  else preparation.catch(()=>{});
  await entering;return;
 }
 try{
  runtime=await import('./runtime.js');
  $('theatre').hidden=false;$('foyer').hidden=true;
  session=await runtime.desktop($('output'),options());
  controls();
 }catch(e){error(e);}
}
$('enter').onclick=()=>start(preferred);
$('vrOnly').onclick=()=>start('immersive-vr');
retry.onclick=()=>start(mode,true);
$('desktop').onclick=()=>start(false);
for(const b of document.querySelectorAll('[data-action]'))b.onclick=()=>{
 const action=b.dataset.action;
 if(action==='more'){
  $('extras').hidden=!$('extras').hidden;
  b.setAttribute('aria-expanded',String(!$('extras').hidden));
 }else{
  session?.scene.command({action});
  if(action==='sandbox')closeExtras();
 }
 controls();
};
$('resetSeat').onclick=$('backToSeat').onclick=()=>session?.rig.resetSeat();
$('seek').oninput=e=>session?.scene.director?.clock.preview(+e.target.value);
$('seek').onchange=e=>session?.scene.director?.clock.commitPreview(+e.target.value);
$('seek').onpointercancel=()=>session?.scene.director?.clock.commitPreview();
$('theatre').addEventListener('pointermove',controls);
function closeExtras(){
 $('extras').hidden=true;
 document.querySelector('[data-action=more]').setAttribute('aria-expanded','false');
}
$('output').addEventListener('pointerdown',()=>{controls();closeExtras();});
$('output').addEventListener('click',e=>{
 const s=session?.scene,d=s?.director;
 if(!d?.clock.running||s.standby||!(s.snapshot.opening?.canTurn||s.core))return;
 const bounds=$('output').getBoundingClientRect(),camera=session.rig.camera;
 const pos=camera.position.clone(),at=pos.clone().set(2*(e.clientX-bounds.left)/bounds.width-1,
  1-2*(e.clientY-bounds.top)/bounds.height,.5).unproject(camera);
 const ray={origin:pos.toArray(),direction:at.sub(pos).normalize().toArray()};
 if(s.snapshot.opening?.canTurn){
  s.cardInput?.({active:true,state:s.snapshot.opening,options:{mode:'hybrid'},advance:()=>s.turnCard()},
   {inputs:[{kind:'controller',pressed:true,ray}],viewerMatrix:camera.matrixWorld.elements},s.snapshot.stageRoot);
 }
 if(s.core&&targetHit({ray},s.core,.22))s.command({action:'ignite',position:s.core});
});
addEventListener('keydown',e=>{
 if(!session||e.altKey||e.ctrlKey||e.metaKey||e.isComposing)return;
 if(e.key.toLowerCase()==='s'&&!e.target.matches('input:not([type=range]),textarea,[contenteditable]')){
  if(!e.repeat)session.scene.command({action:'snap'});
  e.preventDefault();controls();return;
 }
 if(e.target.matches('button,input,select'))return;
 const action={Escape:'exit',' ':'play',m:'mute',r:'replay',v:'reality',l:'lens'}[e.key];
 if(action){e.preventDefault();session.scene.command({action});controls();}
});
// The 2D browser window can disappear while an XR layer remains visible.
// Only the XR session's own visibility / tracking callbacks pause that layer.
document.addEventListener('visibilitychange',()=>{if(document.hidden)session?.scene.suspend();});
addEventListener('pagehide',()=>{trace?.flush();host.stop();close();audio.dispose();});
window.premiere={get session(){return session;},get scene(){return session?.scene??immersive;},host,audio,diagnostics,report,trace};
async function capabilities(){
 const check=async name=>{try{return !!await navigator.xr?.isSessionSupported(name);}catch{return false;}};
 const [ar,vr]=await Promise.all(['immersive-ar','immersive-vr'].map(check));
 preferred=ar?'immersive-ar':vr?'immersive-vr':null;
 $('device').textContent=ar?'头显就绪 · 支持 VR 与 MR 切换':vr?'头显就绪 · VR 模式':'桌面影院 · 建议佩戴耳机';
 if(preferred&&lightEntry)$('device').textContent+=' · 低负载模式';
 if(trace)$('device').textContent+=trace.lan?' · 诊断时序回传局域网电脑':' · 诊断时序仅存浏览器';
 $('vrOnly').hidden=!(ar&&vr);
 $('desktop').hidden=!preferred;
 $('enter').disabled=false;
}
async function populateCastPicker(){
 const sel=$('castSelect');
 if(!sel)return;
 try{
  const res=await fetch(new URL('../../content/catalog.json',import.meta.url),{cache:'no-store'});
  if(res.ok){
   const cat=await res.json();
   for(const item of (cat.items||[]).filter(a=>a.type==='4dgs')){
    sel.add(new Option('内置 · '+(item.name||item.id),'cat:'+item.id));
   }
  }
 }catch{}
 if(library.dynamic)try{
  const res=await fetch('/api/local-media',{cache:'no-store'});
  if(res.ok){
   const data=await res.json();
   for(const seq of data.sequences||[]){
    sel.add(new Option('本地库 · '+seq.id,'seq:'+seq.id));
   }
  }
 }catch{}
 syncCastUI();
}
if($('pickLocalSeq'))$('pickLocalSeq').onclick=()=>$('localSeqInput').click();
if($('localSeqInput'))$('localSeqInput').onchange=async e=>{
 const files=[...e.target.files];
 e.target.value='';
 if(!files.length||!selected)return;
 const showId=selected.id,status=$('castStatus');
 status.textContent='正在读取本机序列…';
 try{
  const seq=await inspectLocalPlySequence(files);
  if(seq.codec==='sog-quantized'&&!seq.actorCalibration)seq.filterIsolated=true;
  const st=castState(showId);
  st.fileActor={id:'local-file-sequence',kind:'motion',type:'4dgs',name:seq.name,
   defaultHeight:seq.actorCalibration?.referenceHeight??1.6,localSequence:seq};
  st.value='file';
  if(selected?.id===showId)syncCastUI();
 }catch(err){
  if(selected?.id===showId)status.textContent='读取失败：'+(err?.message||err);
 }
};
if($('castSelect'))$('castSelect').onchange=()=>{
 if(!selected)return;
 castState(selected.id).value=$('castSelect').value;
 syncCastUI();
};
populateCastPicker();
capabilities();
