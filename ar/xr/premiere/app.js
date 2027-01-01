import {errorDetail,timestamp} from '../../spatial/error-detail.js';
import {FrameEvidence} from './frame-evidence.js';
import {SessionDiagnostics} from '../../spatial/diagnostics.js';
import {WebXRSessionHost,xrLayerOptions} from '../../spatial/webxr-host.js';
import {XRMeasurement} from './measurement.js';
import {premiereAccumulation} from './render-options.js';
import {stageExperiments} from '../objects/stage/experiments.js';
import {openLibrary} from '../show-library.js';
import {STAGES,stageCover} from '../show-blueprint.js';
import {PremiereAudio} from './audio.js';
import {targetHit} from './input.js';
import {hitCinema} from '../objects/stage/cinema-hall.js';
import {loadXrGraphics,saveXrGraphics} from './xr-graphics.js';
import {inspectLocalPlySequence,describeSequence} from '../../ply-sequence-source.js';
import {XRCrashRecorder} from '../objects/crash-recorder.js';
import {loadPremiereCatalog,runPremierePreflight} from './preflight.js';
import {apiURL,offline,singleShow,diagnosticField} from '../offline/api.js';
import {mountFusionControls} from './fusion-controls.js';

const $=id=>document.getElementById(id);
const BUILD='premiere-v2-evidence-2';
const recorder=new XRCrashRecorder({app:'premiere',build:BUILD});
recorder.install();
let faultRunId;
function download(data,name){
 if(!data)return;
 const link=document.createElement('a');
 link.href=URL.createObjectURL(new Blob([JSON.stringify(data,offline?diagnosticField:null,2)],{type:'application/json'}));
 link.download='LUMINA-'+name+'.json';
 link.click();setTimeout(()=>URL.revokeObjectURL(link.href),15000);
}
function notice(message,level='info'){
 const el=$('notice');
 $('noticeText').textContent=message;
 $('dismissNotice').hidden=level!=='error';
 el.dataset.level=level;
 el.hidden=!message;
}
const deliveryText={local:'仅存本机',memory:'仅保留在本页，请立即导出',pending:'上报未确认',delivered:'已送达电脑'};
function refreshDelivery(){
 if(!faultRunId)return;
 const status=recorder.deliveryFor(faultRunId);
 $('exportFault').hidden=$('faultDelivery').hidden=!status;
 $('faultDelivery').textContent=deliveryText[status]??'';
}
recorder.onDelivery=id=>{
 if(id===faultRunId||faultRunId&&!recorder.reportFor(faultRunId))refreshDelivery();
};
function showFault(record){
 if(!record)return;
 faultRunId=record.runId;
 refreshDelivery();
 const failure=record.firstFatal;
 const title=failure?(record.stopReason==='startup-failure'?'演出未能启动':'演出异常退出'):'上次演出没有结束记录，原因待确认';
 const at=record.snapshot?.clockTime;
 const first=failure?' · '+String(failure.message).slice(0,400):'';
 notice(title+' · '+faultRunId+(at!=null?' · '+at+' s':'')+first,'error');
}
$('dismissNotice').onclick=()=>{if(faultRunId)recorder.dismissFault(faultRunId);notice('');};
$('exportFault').onclick=()=>download(recorder.reportFor(faultRunId),'fault-'+faultRunId);
showFault(recorder.recoverPreviousCrash());
const library=await openLibrary(null,AbortSignal.timeout(20000)).catch(error=>{
 $('retryLibrary').hidden=false;$('retryLibrary').onclick=()=>location.reload();
 const previous=$('noticeText').textContent;
 notice('剧目库读取失败 · '+error.message+(previous?' · '+previous:''),'error');
 return {items:[],dynamic:false};
});
const params=new URLSearchParams(location.search);
if(offline){
 for(const key of [...params.keys()])if(!['show','xrQuality','profile','all'].includes(key))params.delete(key);
 params.set('all','1');
}
const connected=library.directorEnabled&&params.get('director')!=='0';
let remote,blackStandby=false,kioskLock=false,launchIntent=null,directorPrompt=null;
function hideDirectorPrompt(){
 directorPrompt?.remove();directorPrompt=null;
}
function showDirectorPrompt(row,autoStart){
 hideDirectorPrompt();
 const el=document.createElement('button');
 el.id='directorLaunch';el.type='button';
 const modeText=autoStart?'轻触画面任意位置 · 立即开始演出':'轻触画面任意位置 · 进入准备阶段';
 el.innerHTML='<span class="dl-kicker">LUMINA · 导演台已下发指令</span><strong></strong><em></em><small>进入沉浸剧场后，后续切换与开演均可由导播后台全程控制</small>';
 el.querySelector('strong').textContent=(autoStart?'开始演出 · ':'一键启幕 · ')+(row?.title||'星穹剧场');
 el.querySelector('em').textContent=modeText;
 el.onclick=()=>{
  hideDirectorPrompt();
  launchIntent={waitForCue:!autoStart,autoStartOnce:!!autoStart};
  start(preferred);
 };
 document.body.append(el);
 directorPrompt=el;
}
let picoExact=!offline&&params.get('renderMode')==='pico';
function selectRenderMode(pico){
 picoExact=pico;
 $('picoEntry').setAttribute('aria-pressed',String(pico));
 const url=new URL(location.href);
 if(pico)url.searchParams.set('renderMode','pico');
 else url.searchParams.delete('renderMode');
 history.replaceState(history.state,'',url);
}
const isPico=/PicoBrowser|LuminaPicoHost/i.test(navigator.userAgent);
const needsXR=offline&&/Android|Pico/i.test(navigator.userAgent);
let xrGraphics=loadXrGraphics(params);
const defaultXrScale=.85;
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
const FEATURED=['opening-antigravity','latin-neon-arena','snow-sunrise-16k','yangshuo-karst','xiata-ancient-path','heidu-mountain','coastal-retreat','madagascar-island','seychelles-beach','sponza-courtyard','xiata-valley','basketball-arena','dunhuang-grotto','bistro-plaza','snowfield-sunrise','steppe-horizon'];
const requestedShow=params.get('show')??params.get('stage');
const featuredIds=[...new Set([library.defaultShowId,...FEATURED])];
const featured=featuredIds.map(id=>library.items.find(row=>row.id===id)).filter(Boolean);
const curated=featured.some(row=>FEATURED.includes(row.id)&&!Object.hasOwn(STAGES,row.id));
const shows=connected||params.get('all')==='1'||!curated||(requestedShow&&!featured.some(row=>row.id===requestedShow))
 ?library.items:featured;
const lightEntry=params.get('xrQuality')==='light';
const traceMode=params.get('trace');
const trace=['1','lan'].includes(traceMode)?
 new (await import('./trace.js')).PremiereTrace(traceMode==='lan'):null;
let selected=shows.find(row=>row.id===requestedShow)??shows[0];
const audio=new PremiereAudio(),diagnostics=new SessionDiagnostics(BUILD);
let preferred=null,mode=null,session,immersive,runtime,busy=false,measurement,stressSweep=null,cinemaLaunch=false;
let focus,xrRenderer=null;
const fusionControls=mountFusionControls({
 getSession:()=>session,
 getRenderer:()=>xrRenderer??session?.renderer??null,
 getActorFusion:()=>xrGraphics.actorFusion!==false,
 rootEl:$('theatre'),
 toolsEl:$('renderTools')
});
const cinemaSupported=()=>shows.length>1&&!emptyStageMode&&!stressSweepMode;
const requestedSeq=params.get('seq');
const emptyStageMode=params.get('emptyStage')==='1';
const stressSweepMode=params.get('stressSweep')==='1';
const stressSweepMod=stressSweepMode?await import('./stress-sweep.js'):null;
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
 if(data)download(data,data.mode+'-'+Date.now());
};
let reduced=params.get('motion')==='reduced'||matchMedia('(prefers-reduced-motion: reduce)').matches;
let catalog,pickerReady=false,deviceReady=false,generation=0,preflightAbort,lastPreflight,activeSelection;
const castId=params.get('cast'),content=params.get('content');
const allowRemoteSequence=offline||params.get('allowRemoteSequence')==='1';
const admits=result=>result?.status==='ok'||result?.status==='warn';
function syncEntry(){
 const ready=kind=>!busy&&deviceReady&&lastPreflight?.generation===generation&&admits(lastPreflight.modes[kind]);
 const cinemaBtn=$('enterCinema');
 if(cinemaBtn){
  cinemaBtn.hidden=!cinemaSupported();
  cinemaBtn.disabled=busy||!deviceReady||!pickerReady||(needsXR&&!preferred);
 }
 $('enter').disabled=!ready(preferred?'xr':'desktop')||needsXR&&!preferred;
 $('picoEntry').disabled=$('desktop').disabled=!ready('desktop');
 $('vrOnly').disabled=retry.disabled=!ready('xr');
 for(const el of [$('castSelect'),$('pickLatin'),$('pickLocalSeq'),$('localSeqInput')])el.disabled=busy||!pickerReady;
 for(const el of $('venues').children)el.disabled=busy;
}
function renderPreflight(state){
 const local=state.status==='needs-local-file',link=$('downloadSequence');
 $('castBar').classList.toggle('required',local);
 $('localHint').hidden=link.hidden=!local;
 $('castStatus').hidden=local;
 $('pickLocalSeq').textContent=local?'选择本机文件':'打开本机序列 (.gsseq/.ply/.i3dv)';
 if(local){
  link.href=state.downloadUrl;
  link.download=state.filename;
  $('localHint').textContent=(state.measuredMbps?'当前网络带宽不足以稳定播放这段序列。':'未能测出网络速度。')+
   '请直接选择本机文件，或下载后从 Download 目录选择。';
 }else{
  link.removeAttribute('href');
  link.removeAttribute('download');
 }
 const el=$('castPreflight');
 el.hidden=false;
 el.dataset.status=state.status;
 el.textContent='';
 const head=document.createElement('div');head.className='pf-head';
 const dot=document.createElement('span');dot.className='pf-dot';
 const label=document.createElement('strong');label.textContent=state.headline;
 const sum=document.createElement('span');sum.className='pf-sum';sum.textContent=state.summary||'';
 head.append(dot,label,sum);
 el.append(head);
 const notes=(state.issues||[]).filter(i=>i.level!=='error'||i.text!==state.summary);
 if(notes.length){
  const details=document.createElement('details'),summary=document.createElement('summary');
  summary.textContent='查看全部提示（'+notes.length+'）';
  const ul=document.createElement('ul');ul.className='pf-list';
  for(const item of notes){
   const li=document.createElement('li');
   li.dataset.level=item.level;
   li.textContent=item.text;
   ul.append(li);
  }
  details.append(summary,ul);el.append(details);
 }
 if(local||state.status==='unknown'||state.status==='error'||catalog?.mediaError){
  const button=document.createElement('button');
  button.type='button';button.textContent='重新预检';button.onclick=populateCastPicker;
  el.append(button);
 }
}
function checking(headline){
 generation++;
 preflightAbort?.abort();
 preflightAbort=new AbortController();
 lastPreflight=null;
 syncEntry();
 renderPreflight({status:'checking',headline});
 return generation;
}
function showCheck(){
 if(!lastPreflight)return;
 const result=lastPreflight.modes[preferred?'xr':'desktop'];
 lastPreflight.result=result;
 renderPreflight(result);
 syncEntry();
}
async function refreshPreflight(){
 if(!pickerReady||!selected||busy)return;
 const id=checking('正在预检，请稍候');
 const showRow=selected,actorOverride=selectedActor(),signal=preflightAbort.signal;
 const castValue=castState(showRow.id).value;
 try{
  const check=await runPremierePreflight({showRow,library,actorOverride,castId,content,catalog,signal,
   isXr:!!preferred,allowRemoteSequence,maxTextureSize:recorder.glCaps?.maxTex});
  if(id!==generation||signal.aborted)return;
  const modes=check.modes??{xr:check,desktop:check};
  lastPreflight={generation:id,showId:showRow.id,castValue,modes,selection:check.selection};
  showCheck();
 }catch(err){
  if(id!==generation||signal.aborted)return;
  const result={status:'unknown',headline:'预检未完成',summary:err.message};
  lastPreflight={generation:id,showId:showRow.id,castValue,modes:{xr:result,desktop:result}};
  showCheck();
 }
}
const castByShow=new Map();
function castState(id=selected?.id){
 if(!id)return {value:'',fileActor:null};
 let st=castByShow.get(id);
 if(!st){st={value:requestedSeq?'seq:'+requestedSeq:'',fileActor:null};castByShow.set(id,st);}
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
 for(const option of [...sel.options])if(option.dataset.unavailable)option.remove();
 if(st.value&&![...sel.options].some(o=>o.value===st.value)){
  const pending=new Option('上次选择 · 目录中暂不可用',st.value);
  pending.dataset.unavailable='1';
  sel.add(pending);
 }
 sel.value=st.value;
 $('pickLatin').hidden=selected.stageId!=='snowfield-sunrise'||st.value==='seq:latin-solo'||
  !(catalog?.sequences??[]).some(seq=>seq.id==='latin-solo');
 if(!status)return;
 if(!st.value)status.textContent=catalog?.mediaError?'本地媒体目录读取失败，可重新预检':'';
 else if(st.value==='file'&&st.fileActor)status.textContent=describeSequence(st.fileActor.localSequence);
 else status.textContent='已指定当前剧目舞者';
}
function selectedActor(id=selected?.id){
 if(offline)return null;
 const st=castState(id);
 if(!st.value)return null;
 if(st.value==='file')return st.fileActor;
 if(st.value.startsWith('seq:'))return {kind:'local-media',mediaId:st.value.slice(4)};
 if(st.value.startsWith('cat:'))return {kind:'catalog',assetId:st.value.slice(4)};
 return null;
}
function select(row){
 selected=row;
 if(directorPrompt)showDirectorPrompt(row,!!launchIntent?.autoStartOnce);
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
 return refreshPreflight();
}
$('venues').dataset.count=String(shows.length);
if(singleShow){
 $('venues').hidden=true;
 for(const button of document.querySelectorAll('[data-action="venue"]'))button.hidden=true;
}
shows.forEach((row,i)=>{
 const img=new Image();img.src=stageCover(row.stageId);img.alt='';
 $('art').append(img);
 const b=document.createElement('button');b.className='programme';
 b.onclick=()=>{
  if(busy)return;
  if(offline&&selected===row&&!$('enter').disabled){$('enter').click();return;}
  select(row);
 };
 b.dataset.show=row.id;b.append(img.cloneNode());
 const title=document.createElement('span'),num=document.createElement('small');
 const stage=STAGES[row.stageId].name;
 num.textContent=String(i+1).padStart(2,'0')+' · '+(row.id===library.defaultShowId?'首映':stage);
 b.title=stage+' · '+row.title;
 title.append(num,row.title);b.append(title);$('venues').append(b);
});
if(selected)select(selected);
const dust=$('dust'),ctx=dust.getContext('2d');
const sparks=Array.from({length:96},()=>Array.from({length:4},Math.random));
let paintFrame=null;
function queuePaint(){
 if(!busy&&!reduced)paintFrame??=requestAnimationFrame(paint);
}
function paint(t){
 paintFrame=null;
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
 queuePaint();
}
function preferences(){
 document.body.classList.toggle('reduced',reduced);
 $('motion').setAttribute('aria-pressed',String(reduced));
 $('sound').setAttribute('aria-pressed',String(!audio.muted));
 $('sound').querySelector('span').textContent=audio.muted?'声音关闭':'声音开启';
}
preferences();queuePaint();
$('sound').onclick=()=>{audio.muted=!audio.muted;preferences();};
$('motion').onclick=()=>{reduced=!reduced;preferences();queuePaint();};
function release(record,stage,fn){
 try{fn();}catch(e){record.secondary.push(errorDetail(stage,e));}
}
function close(record){
 if(!busy)return;
 const live=session?.scene??immersive;
 $('theatre').classList.remove('blackout');
 if(record.firstFatal)remote?.fault(record.firstFatal.message);
 const row=shows.find(s=>s.id===(live?.blueprint?.id??activeSelection?.showId))??selected;
 if(live)reduced=live.intro.reducedMotion;
 if(record.firstFatal)release(record,'trace-error',()=>trace?.error(record.firstFatal.stage,record.firstFatal));
 const secondary=(stage,error)=>record.secondary.push(errorDetail(stage,error));
 if(session&&recorder.context){
  const stage=session.renderer?.stage;
  recorder.context.measurement={frames:session.frameId,stageExperiments:stage?.box?.experiments??stageExperiments(params),
   stageTarget:stage?.stageTarget??null};
 }
 release(record,'desktop-release',()=>session?.dispose(secondary));session=null;
 immersive=null;xrRenderer=null;
 release(record,'audio-release',()=>audio.releaseVenue());
 release(record,'trace-stop',()=>trace?.stop());
 const sweepSummary=stressSweep?stressSweep.report():null;
 if(sweepSummary&&recorder.context){
  recorder.context.stressSweep=sweepSummary;
 }
 if(sweepSummary){
  const key=params.get('labGroup');
  if(key){
   try{
    const map=JSON.parse(sessionStorage.getItem('lumina-lab-stress-status')||'{}');
    map[key]={done:sweepSummary.done,completedSteps:sweepSummary.completedSteps,totalSteps:sweepSummary.totalSteps,at:Date.now()};
    sessionStorage.setItem('lumina-lab-stress-status',JSON.stringify(map));
   }catch{}
  }
 }
 stressSweep=null;
 if(measurement&&recorder.context){
  const m=measurement.report(diagnostics.current);
  recorder.context.measurement={frames:m.frames,stereo:m.stereo,refreshHz:m.refreshHz,
   stageExperiments:m.stageExperiments,stageTarget:m.stageTarget,actorScale:m.actorScale,
   layerScale:m.layerScale,layerAntialias:m.layerAntialias,fixedFoveation:m.fixedFoveation,
   floatAccum:m.floatAccum,full:m.full,steady:m.steady,
   gpuP95Ms:m.gpuTime?.p95Ms??null,peakGpu:m.peakGpu,peakLoadEstimate:m.peakLoadEstimate};
 }
 const evidence=recorder.finish(record);
 activeSelection=null;busy=false;launchIntent=null;cinemaLaunch=false;
 $('output').style.cursor='';
 $('theatre').hidden=true;$('foyer').hidden=false;
 $('receipt').hidden=!measurement&&!trace?.entries;
 controls();fusionControls.sync();$('credits').hidden=true;
 preferences();
 if(sweepSummary){
  const tag=(sweepSummary.sceneKind==='empty'?'空场景':sweepSummary.sceneKind)+' · '+sweepSummary.shLabel;
  if(sweepSummary.done){
   notice('压测已完成（'+sweepSummary.completedSteps+'/'+sweepSummary.totalSteps+' 阶 · '+tag+'），数据已自动上报至电脑。可点浏览器返回键回到实验台继续下一组。','info');
  }else{
   notice('压测提前退出（仅完成 '+sweepSummary.completedSteps+'/'+sweepSummary.totalSteps+' 阶 · '+tag+'），本轮数据不完整，建议重新完整跑完。','error');
  }
 }else notice('');
 if(record.firstFatal)showFault(evidence);
 if(record.stopReason!=='pagehide'){
  select(row);
  queuePaint();
 }
}
function stopDesktop(reason='user-exit',error,stage=reason){
 if(!busy||activeSelection?.deviceMode!=='desktop')return;
 const record={stopReason:reason,stopIntent:{reason,frameId:session?.frameId??0,...timestamp()},
  secondary:[],firstFatal:error?errorDetail(stage,error):null};
 if(error){
  record.firstFatal.frameId=record.stopIntent.frameId;
  recorder.recordError(stage,record.firstFatal,false);
 }
 recorder.stopIntent(record);
 close(record);
}
function error(e,reason='startup-failure'){
 if(!busy||e?.name==='AbortError'&&reason!=='actor-midshow')return;
 if(activeSelection.deviceMode==='xr')host.stop(reason,e);
 else stopDesktop(reason,e);
}
function controls(){
 const scene=session?.scene;
 const inLobby=!!scene?.inCinemaLobby;
 const hidden=inLobby||!scene?.standby;
 // Standby controls yield to the performance. Keep the display tools reachable.
 const tools=$('renderTools'),parent=$(hidden?'theatre':'controls');
 if(tools.parentElement!==parent)parent.append(tools);
 tools.hidden=inLobby||!scene?.canPerform;
 $('renderReset').hidden=!hidden||!picoExact||inLobby;
 for(const b of document.querySelectorAll('[data-action="venue"]')){
  const want=scene?.cinemaMode?'返回影院':'下一场';
  if(b.textContent!==want&&b.closest('#controls'))b.textContent=want;
 }
 if($('controls').hidden===hidden)return;
 $('controls').hidden=hidden;
 if(hidden)closeExtras();
}
function update({clock,stageState,zone}){
 const s=session?.scene;
 if(!s)return;
 $('theatre').classList.toggle('blackout',!!s.blackStandby&&s.standby);
 remote?.frame();
 controls();
 fusionControls.sync();
 if(s.inCinemaLobby){
  $('credits').hidden=true;
  const seat=$('seatNotice');
  if(!seat.hasAttribute('inert')){seat.setAttribute('inert','');seat.setAttribute('aria-hidden','true');}
  return;
 }
 const {rig,target}=session;
 $('renderFov').hidden=$('renderStatus').hidden=!picoExact;
 const label=(id,value)=>{if($(id).textContent!==value)$(id).textContent=value;};
 label('renderMode',picoExact?'桌面 HDR':'头盔 1:1');
 if(picoExact){
  label('renderFov',rig.headsetFov?'49° 影院视场':'92° 头盔视场');
  const aa=target.samples?target.samples+'× MSAA':'单采样';
  const path=s.director.accumulation==='direct'?'Direct':'Float';
  label('renderStatus',`PICO 1:1 · ${path} SDR · ${aa} · ${Math.round(rig.camera.fov)}°`);
 }
 $('credits').hidden=!clock.ended||clock.previewSeekTime!=null;
 const d=s.director;
 const onStage=!s.standby&&clock.time>=d.clock.line.awakenAtSec&&!clock.ended;
 $('palmDancer').hidden=!onStage||s.compiled?.interactions.allowPalmMode===false;
 const swapBtn=$('swapActor');
 if(swapBtn){
  const canSwap=onStage&&s.swapCast?.length>1;
  swapBtn.hidden=!canSwap;
  swapBtn.disabled=!!s.actorSwap;
  if(canSwap){
   const next=s.swapCast[(s.swapCastIndex+1)%s.swapCast.length];
   const nextName=next?.mediaId?.includes('gold')?'金衣':next?.mediaId?.includes('blue')?'蓝衣':'下一位';
   label('swapActor',s.actorSwap?'切换中…':'换装 · '+nextName);
  }
 }
 $('actorReset').hidden=!onStage||!s.hasPlacement;
 label('palmDancer',s.palmMode?'归台':'掌上');
 $('palmDancer').setAttribute('aria-pressed',String(!!s.palmMode));
 const stage=s.blueprint?.stage.id??stageState.id;
 const id=s.blueprint?.id??stage;
 const current=$('current');
 if(current.dataset.show!==id||current.dataset.stage!==stage){
  current.dataset.show=id;
  current.dataset.stage=stage;
  current.textContent=s.blueprint?.title??STAGES[stage]?.name??'';
 }
 const notice=$('seatNotice'),away=!!zone?.outside&&!s.preview;
 if(away===notice.hasAttribute('inert')){
  notice.toggleAttribute('inert',!away);
  notice.setAttribute('aria-hidden',String(!away));
 }
 if(clock.previewSeekTime==null)$('seek').value=Math.min(clock.time,d.clock.line.duration);
 $('seek').max=d.clock.line.duration;
 $('controls').classList.toggle('paused',!d.playing);
 $('skipIntro').hidden=s.standby||!(clock.time<d.clock.line.introDuration);
 $('seek').disabled=s.standby||s.kioskLock;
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
async function checkNextShow(row,signal){
 const owner=activeSelection;
 const isXr=owner.deviceMode==='xr';
 const check=await runPremierePreflight({showRow:row,library,actorOverride:selectedActor(row.id),content,signal,isXr,
  allowRemoteSequence,maxTextureSize:recorder.glCaps?.maxTex});
 signal.throwIfAborted();
 if(owner!==activeSelection)return null;
 if(!admits(check)){
  const reason=check.status==='needs-local-file'?'请返回大厅选择本机文件':'换场预检未通过';
  notice(reason+' · '+check.summary,'error');return null;
 }
 return Object.freeze({...check.selection,deviceMode:owner.deviceMode,generation,castValue:castState(row.id).value,
  result:check.modes[owner.deviceMode]});
}
function selectedContext(selection){
 const {showId,stageId,revision,etag,source,mediaDigest,deviceMode,generation,result}=selection;
 return {showId,stageId,revision,etag,source,mediaDigest,deviceMode,generation,codec:result.metrics?.codec};
}
function options(){
 const {stageId,showId,castId,content,blueprint,actor}=activeSelection;
 const runId=recorder.runId;
 return {audio,library,stage:stageId,showId,castId,content,blueprint,checkedActor:actor,checkNextShow,
  cinemaMode:cinemaLaunch,cinemaCatalog:shows,
  graphics:xrGraphics,
  getGraphicsStatus:()=>host.getGraphicsStatus(),
  onGraphicsChange(next){
   xrGraphics=saveXrGraphics(next);
   const r=xrRenderer??host.renderer??session?.renderer;
   r?.setSplatCutoff?.(xrGraphics.splatCutoff);
   fusionControls.sync();
   const res=host.reconfigureGraphics({
    renderScale:xrGraphics.renderScale,
    antialias:xrGraphics.msaa,
    fixedFoveation:xrGraphics.fixedFoveation
   });
   if(busy&&recorder.runId===runId)recorder.checkpoint('xr-graphics-change',{...xrGraphics,applied:res.applied,deferred:res.deferred});
   return res;
  },
  blackStandby,waitForCue:!!launchIntent?.waitForCue,autoStartOnce:!!launchIntent?.autoStartOnce,kioskLock,
  onPlaybackAction(action,clockTime){
   if(busy&&recorder.runId===runId)recorder.mark('playback-action',{action,clockTime,showId:activeSelection.showId});
  },
  onCinemaLobby(){
   if(!busy||recorder.runId!==runId)return;
   recorder.checkpoint('cinema-lobby',{});
  },
  onShowChange:next=>{
   if(!busy||recorder.runId!==runId)return;
   activeSelection=next;
   Object.assign(recorder.context,selectedContext(next));
   recorder.checkpoint('show-change',selectedContext(next));
  },reduced,evidence:recorder.frames,
  error:(e,reason)=>{if(recorder.runId===runId)error(e,reason);},
  notify:notice,update,exit:()=>stopDesktop()};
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
   trace?.mark('focus-timeout');
   host.stop('focus-timeout',Error('头显系统窗口仍占用焦点，已退出本次入场。请先处理系统提示，再重新进入。'));
   return null;
  }
  return panel;
 }
 if(!wasActive)trace?.mark('focus-ready');
 if(!immersive){
  const serial=host.serial;
  immersive=runtime.mount({...options(),media:focus.media,trace,spaceId:frame.spaceId,
   virtual:mode==='immersive-vr',exit:()=>setTimeout(()=>{if(host.serial===serial)host.stop('user-exit');},0)});
 }
 const output=immersive.frame({...frame,callbackHz:diagnostics.current.callbackHz});
 remote?.frame();
 if(stressSweep&&output)stressSweep.applyOutput(output,immersive,frame.time,frame);
 if(output?.clock?.playing&&output.clock.time>0)focus.started=true;
 if(output)output.measureSegment=measurement.tag(output.clock,output.line,output.state?.arrival||immersive.venueChange);
 return output;
}
const host=new WebXRSessionHost($('immersive'),diagnostics,{
 trace,
 evidence:()=>recorder.frames,
 measure(time,views){
  measurement?.tick(time,views,immersive,host.renderer,focus?.active,diagnostics.current);
  stressSweep?.sample(time,views,immersive,host.renderer,focus?.active,diagnostics.current);
  trace?.frame(views);
 },
 ready(media){
  trace?.step('renderer-ready',{width:host.layer.framebufferWidth,height:host.layer.framebufferHeight});
  recorder.mark('xr-ready',{showId:selected?.id,stageId:selected?.stageId,mode,scale:host.options.renderScale,w:host.layer?.framebufferWidth,h:host.layer?.framebufferHeight},true);
  recorder.startHeartbeat();
  measurement=new XRMeasurement();
  const renderer=host.renderer;
  xrRenderer=renderer;
  renderer.setSplatCutoff?.(xrGraphics.splatCutoff);
  fusionControls.sync();
  renderer.resourceEvent=measurement.resource.bind(measurement,renderer);
  diagnostics.current.refreshHz=host.session?.frameRate??null;
  selectCadence(host.session,diagnostics.current);
  host.renderer.traceWarmGpu=params.get('gpuTimer')!=='off';
  focus=new runtime.PremiereFocus(media);
 },
 frame:showFrame,
 hidden:interrupt,
 beforeRelease(record){
  release(record,'trace-eyes',()=>{trace?.releaseEyes();trace?.mark('release');});
  immersive?.dispose();
 },
 end(record){
  xrRenderer=null;
  retry.hidden=!focus?.offerRetry;
  focus=null;
  close(record);
 }
},{
 ...xrLayerOptions(params,premiereAccumulation(params),{defaultAntialias:xrGraphics.msaa,defaultFoveation:xrGraphics.fixedFoveation}),
 renderScale:xrGraphics.renderScale,ignoreDepthValues:true,trackHandMeshes:()=>!!(immersive?.wantsVirtualHands||immersive?.inCinemaLobby||remote?.isConnected?.()),
 prepareRenderer:prepareTheatre,
 rendererFactory:gl=>runtime.renderer(gl)
});
const reportEndpoint=library.reportEnabled?new URL('../../report',import.meta.url).href:null;
if(reportEndpoint){
 recorder.faultUrl=reportEndpoint;
 if(isPico||params.get('crashLog')==='1')recorder.reportUrl=reportEndpoint;
 recorder.retryPending();
}
recorder.getSnapshot=()=>{
 const live=session?.scene??immersive,clock=live?.director?.clock;
 const renderer=(host.renderer??session?.renderer)?.diagnosticsSnapshot?.();
 const check=activeSelection?.result;
 const layer=session?null:diagnostics.current?.layerOptions;
 return {picoExact:!!session?.rig.picoExact,desktop:session?.renderer.stage?.desktop??false,
  hdr:session?.target.hdr??false,msaaSamples:session?.target.samples??renderer?.stage?.stageTarget?.samples??0,
  fov:session?.rig.camera.fov,pmremWidth:renderer?.stage?.ledger?.pmremWidth,accumulation:live?.director?.accumulation,
  phase:session?'desktop':host.phase,mode:activeSelection?.deviceMode==='desktop'?'desktop':mode,
  layerAntialias:layer?.layerAntialias??null,fixedFoveation:layer?.fixedFoveation??null,floatAccum:renderer?.floatAccum??null,
  showId:live?.blueprint?.id??activeSelection?.showId,stageId:live?.blueprint?.stage?.id??activeSelection?.stageId,
  standby:live?.standby,clockTime:clock?.time!=null?+clock.time.toFixed(3):null,clockSource:live?.snapshot?.clock?.source,
  preflight:check?{status:check.status,metrics:check.metrics}:null,renderer,
  actorError:renderer?.motions?.find(m=>m.error)?.error??null,audio:audio.diagnosticsSnapshot?.()};
};
window.__premiereDiag=()=>recorder.getSnapshot();

async function openDesktop(resume){
 const runId=recorder.runId;
 $('renderMode').disabled=true;
 const next=await runtime.desktop($('output'),{...options(),picoExact});
 if(!busy||runId!==recorder.runId){next.dispose();return;}
 next.renderer?.setSplatCutoff?.(xrGraphics.splatCutoff);
 session=next;fusionControls.sync();recorder.captureGl(next.gl);
 recorder.startHeartbeat();controls();
 await next.scene.boot;
 if(next!==session||next.done)return;
 if(resume){
  const {scene}=next;
  scene.standby=resume.standby;
  scene.director.seek(resume.time);
  scene.director.playing=resume.playing;
 }
 $('renderMode').disabled=false;
}
$('renderMode').onclick=async()=>{
 if(!session||session.scene.switching||session.scene.venueChange)return;
 const {director,standby,intro}=session.scene;
 const resume={time:director.clock.time,playing:director.playing,standby};
 reduced=intro.reducedMotion;
 const runId=recorder.runId;
 try{
  session.dispose();session=null;controls();
  selectRenderMode(!picoExact);
  notice('切换渲染模式…');
  await openDesktop(resume);
 }catch(e){if(runId===recorder.runId)error(e);}
};
$('renderFov').onclick=()=>{
 if(session)session.rig.headsetFov=!session.rig.headsetFov;
};
async function startCinema(xr,light=lightEntry){
 if(busy||!deviceReady||!pickerReady||!cinemaSupported())return;
 hideDirectorPrompt();
 const kind=xr?'xr':'desktop';
 cinemaLaunch=true;
 launchIntent=null;
 blackStandby=false;
 remote?.fault(null);
 activeSelection=Object.freeze({
  showId:selected?.id??shows[0]?.id,stageId:'cinema-lobby',
  revision:null,etag:null,source:'cinema-lobby',mediaDigest:null,
  deviceMode:kind,generation,castValue:'',
  result:{status:'ok',metrics:{}}
 });
 retry.hidden=true;
 busy=true;syncEntry();
 const scale=light?.60:params.get('xrQuality')==='clear'?1:xrGraphics.renderScale;
 const glProbe=params.get('glTrace')==='1'?()=>session?.gl??host.gl:null;
 const frames=new FrameEvidence(()=>(session?.scene??immersive)?.director?.clock,
  (tag,data)=>recorder.checkpoint(tag,data),glProbe);
 audio.beginRun();
 const runId=recorder.startRun({...selectedContext(activeSelection),serverRevision:library.serverRevision,mode:xr||'desktop',
  cinemaMode:true,renderScale:xr?scale:null,glTrace:!!glProbe,query:location.search||null},frames);
 measurement=null;stressSweep=null;
 if(xr){mode=xr;$('receipt').hidden=true;trace?.start(host,()=>immersive,audio,mode,'cinema-lobby');}
 notice(xr?'请在头显中确认进入星穹影院…':'正在搭建星穹影院…');
 try{audio.unlock();}catch(e){
  const record={stopReason:'startup-failure',stopIntent:{reason:'startup-failure',...timestamp()},
   firstFatal:errorDetail('audio-unlock',e),secondary:[]};
  recorder.stopIntent(record);close(record);return;
 }
 if(xr){
  host.options.renderScale=scale;
  host.options.antialias=xrGraphics.msaa;
  host.options.fixedFoveation=xrGraphics.fixedFoveation;
  const entering=host.start('premiere',mode);
  const preparation=prepareTheatre();
  if(trace)preparation.then(()=>trace.mark('engine-ready'),e=>trace.error('engine',e));
  else preparation.catch(()=>{});
  await entering;return;
 }
 try{
  runtime=await import('./runtime.js');
  if(!busy||runId!==recorder.runId)return;
  $('theatre').classList.toggle('blackout',false);
  $('theatre').hidden=false;$('foyer').hidden=true;
  await openDesktop();
 }catch(e){if(runId===recorder.runId)error(e);}
}
async function start(xr,light=lightEntry){
 if(busy)return;
 cinemaLaunch=false;
 hideDirectorPrompt();
 const kind=xr?'xr':'desktop';
 const current=lastPreflight,result=current?.modes[kind];
 if(!current||current.generation!==generation||current.showId!==selected.id||!deviceReady){
  notice('正在预检，请稍候');
  return;
 }
 if(!admits(result)){
  notice('预检未通过，已拦截入场 · '+result.summary,'error');
  return;
 }
 const curCast=current.castValue;
 blackStandby=false;
 remote?.fault(null);
 activeSelection=Object.freeze({...current.selection,generation,deviceMode:kind,castValue:curCast,result});
 retry.hidden=true;
 busy=true;syncEntry();
 const scale=light?.60:params.get('xrQuality')==='clear'?1:xrGraphics.renderScale;
 const glProbe=params.get('glTrace')==='1'?()=>session?.gl??host.gl:null;
 const frames=new FrameEvidence(()=>(session?.scene??immersive)?.director?.clock,
  (tag,data)=>recorder.checkpoint(tag,data),glProbe);
 audio.beginRun();
 const runId=recorder.startRun({...selectedContext(activeSelection),serverRevision:library.serverRevision,mode:xr||'desktop',
  renderScale:xr?scale:null,glTrace:!!glProbe,query:location.search||null,labGroup:params.get('labGroup')||null,
  emptyStage:emptyStageMode},frames);
 measurement=null;
 stressSweep=null;
 if(stressSweepMod&&xr){
  const stepSec=Number(params.get('sweepSec'))||3.0;
  const warmupSec=Number(params.get('warmupSec'))||2.0;
  const bidirectional=params.get('sweepFull')==='1';
  const seqName=activeSelection.actor?.name||requestedSeq||'';
  stressSweep=new stressSweepMod.StressSweepController({
   stepSec,warmupSec,settleSec:0.6,bidirectional,finishHoldSec:2.0,
   sceneKind:emptyStageMode?'empty':activeSelection.stageId,
   shLabel:/sh3/i.test(seqName)?'SH3':'SH0',
   onStepComplete(step,summary){
    if(recorder.runId!==runId)return;
    recorder.context.stressSweep=summary;
    recorder.checkpoint('stress-step',step);
   },
   onComplete(summary){
    if(recorder.runId!==runId)return;
    recorder.context.stressSweep=summary;
    recorder.checkpoint('stress-complete',{completedSteps:summary.completedSteps});
    const serial=host.serial;
    setTimeout(()=>{if(host.serial===serial)host.stop('stress-sweep-complete');},0);
   }
  });
 }
 if(xr){mode=xr;$('receipt').hidden=true;trace?.start(host,()=>immersive,audio,mode,selected.stageId);}
 notice(xr?'请在头显中确认进入剧场…':'正在搭建'+selected.title+'…');
 // Both privileged operations must start before the first asynchronous boundary.
 try{audio.unlock();}catch(e){
  const record={stopReason:'startup-failure',stopIntent:{reason:'startup-failure',...timestamp()},
   firstFatal:errorDetail('audio-unlock',e),secondary:[]};
  recorder.stopIntent(record);close(record);return;
 }
 if(xr){
  host.options.renderScale=scale;
  host.options.antialias=xrGraphics.msaa;
  host.options.fixedFoveation=xrGraphics.fixedFoveation;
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
  if(!busy||runId!==recorder.runId)return;
  $('theatre').classList.toggle('blackout',blackStandby);
  $('theatre').hidden=false;$('foyer').hidden=true;
  await openDesktop();
 }catch(e){if(runId===recorder.runId)error(e);}
}
$('enterCinema').onclick=()=>{launchIntent=null;startCinema(preferred);};
$('enter').onclick=()=>{launchIntent=null;start(preferred);};
$('vrOnly').onclick=()=>{launchIntent=null;start('immersive-vr');};
retry.onclick=()=>cinemaLaunch?startCinema(mode,true):start(mode,true);
$('desktop').onclick=()=>{launchIntent=null;start(false);};
$('picoEntry').onclick=()=>{launchIntent=null;selectRenderMode(true);start(false);};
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
$('renderReset').onclick=$('resetSeat').onclick=$('backToSeat').onclick=()=>session?.rig.resetSeat();
$('seek').oninput=e=>session?.scene.director?.clock.preview(+e.target.value);
$('seek').onchange=e=>session?.scene.director?.clock.commitPreview(+e.target.value);
$('seek').onpointercancel=()=>session?.scene.director?.clock.commitPreview();
$('theatre').addEventListener('pointermove',controls);
function closeExtras(){
 $('extras').hidden=true;
 document.querySelector('[data-action=more]').setAttribute('aria-expanded','false');
}
function outputRay(e){
 const bounds=$('output').getBoundingClientRect(),camera=session.rig.camera;
 const pos=camera.position.clone(),at=pos.clone().set(2*(e.clientX-bounds.left)/bounds.width-1,
  1-2*(e.clientY-bounds.top)/bounds.height,.5).unproject(camera);
 return {origin:pos.toArray(),direction:at.sub(pos).normalize().toArray()};
}
$('output').addEventListener('pointerdown',()=>{controls();closeExtras();});
$('output').addEventListener('pointermove',e=>{
 const s=session?.scene;
 if(!s?.inCinemaLobby||!s.cinemaLayout||!s.snapshot?.stageRoot||s.cinemaLoadingId){
  if($('output').style.cursor)$('output').style.cursor='';
  return;
 }
 const hit=hitCinema(outputRay(e),s.snapshot.stageRoot,s.cinemaLayout);
 s.cinemaHoverId=hit?.id??null;
 $('output').style.cursor=hit?'pointer':'';
});
$('output').addEventListener('click',e=>{
 const s=session?.scene,d=s?.director;
 if(s?.inCinemaLobby&&s.cinemaLayout&&s.snapshot?.stageRoot&&!s.cinemaLoadingId){
  const hit=hitCinema(outputRay(e),s.snapshot.stageRoot,s.cinemaLayout);
  if(hit)s.activateCinemaItem(hit.id);
  return;
 }
 if(!d?.clock.running||s.kioskLock||s.standby||!(s.snapshot.opening?.canTurn||s.core))return;
 const camera=session.rig.camera;
 const ray=outputRay(e);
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
 const action={Escape:'exit',' ':'play',m:'mute',r:'replay',v:'reality',l:'lens',c:'swap-actor'}[e.key];
 if(action){e.preventDefault();session.scene.command({action});controls();}
});
// The 2D browser window can disappear while an XR layer remains visible.
// Only the XR session's own visibility / tracking callbacks pause that layer.
document.addEventListener('visibilitychange',()=>{if(document.hidden)session?.scene.suspend();});
addEventListener('pagehide',()=>{
 trace?.flush();
 if(activeSelection?.deviceMode==='xr')host.stop('pagehide');
 else stopDesktop('pagehide');
 audio.dispose();
});
addEventListener('pageshow',e=>{if(e.persisted&&!busy&&selected){select(selected);queuePaint();}});
window.premiere={get session(){return session;},get scene(){return session?.scene??immersive;},host,audio,diagnostics,report,trace,recorder,get preflight(){return lastPreflight;},
 startCinema:(xr=preferred)=>startCinema(xr),
 director:{
  enable:()=>enableDirector(),
  disable:()=>{remote?.disconnect?.();},
  isConnected:()=>!!remote?.isConnected?.()
 }};
async function capabilities(){
 const check=async name=>{try{return !!await navigator.xr?.isSessionSupported(name);}catch{return false;}};
 const [ar,vr]=await Promise.all(['immersive-ar','immersive-vr'].map(check));
 deviceReady=true;
 preferred=ar?'immersive-ar':vr?'immersive-vr':null;
 const enterCinema=$('enterCinema');
 if(enterCinema?.firstChild?.nodeType===3){
  enterCinema.firstChild.textContent=preferred?'进入 XR 影院 ':'进入 3D 影院 ';
 }
 if(offline){
  const enter=$('enter');
  if(enter?.firstChild?.nodeType===3)enter.firstChild.textContent=cinemaSupported()?'直达当前剧目 ':'开始播放 ';
  $('vrOnly').textContent='仅 VR 模式';
 }
 $('device').textContent=offline
  ?(ar?'离线就绪 · 支持 MR 与 VR 切换':vr?'离线就绪 · VR 模式':'离线影院预览')
  :(ar?'头显就绪 · 支持 VR 与 MR 切换':vr?'头显就绪 · VR 模式':'桌面影院 · 建议佩戴耳机');
 if(preferred&&lightEntry)$('device').textContent+=' · 低负载模式';
 if(trace)$('device').textContent+=trace.lan?' · 诊断时序回传局域网电脑':' · 诊断时序仅存浏览器';
 $('vrOnly').hidden=!(ar&&vr);
 $('desktop').hidden=offline?true:!preferred;
 $('picoEntry').hidden=offline||isPico;
 $('picoEntry').setAttribute('aria-pressed',String(picoExact));
 if(needsXR&&!preferred){
  $('device').textContent=window.LuminaHost?.canOpenBrowser?.()
   ?'当前内嵌视图未提供沉浸式 WebXR，可在右上角「管理」切换系统浏览器模式'
   :'当前运行时未提供沉浸式 WebXR，请检查系统组件';
  $('desktop').hidden=false;
 }
 if(lastPreflight)showCheck();else syncEntry();
}
async function populateCastPicker(){
 if(busy)return;
 pickerReady=false;
 const id=checking('正在读取素材目录…');
 const signal=AbortSignal.any([preflightAbort.signal,AbortSignal.timeout(20000)]);
 const [next]=await Promise.all([loadPremiereCatalog(library,signal),deviceCheck]);
 if(id!==generation)return;
 catalog=next;
 const sel=$('castSelect');
 for(const option of [...sel.options])if(option.value&&option.value!=='file')option.remove();
 for(const item of catalog.actors)sel.add(new Option('内置 · '+(item.name||item.id),'cat:'+item.id));
 for(const seq of catalog.sequences??[])sel.add(new Option('本地库 · '+seq.id,'seq:'+seq.id));
 pickerReady=true;
 syncCastUI();
 return refreshPreflight();
}
$('pickLatin').onclick=()=>{
 if(busy||!pickerReady)return;
 $('castSelect').value='seq:latin-solo';
 $('castSelect').dispatchEvent(new Event('change'));
};
$('pickLocalSeq').onclick=()=>{if(!busy)$('localSeqInput').click();};
$('localSeqInput').onchange=async e=>{
 const files=[...e.target.files];
 e.target.value='';
 if(!files.length||!selected||busy||!pickerReady)return;
 const showId=selected.id,id=checking('正在解析本机序列…');
 $('castStatus').textContent='正在读取本机序列…';
 try{
  const seq=await inspectLocalPlySequence(files);
  if(id!==generation||busy)return;
  if(seq.codec==='sog-quantized'&&!seq.actorCalibration)seq.filterIsolated=params.get('filterIsolated')!=='0';
  const st=castState(showId);
  st.fileActor={id:'local-file-sequence',kind:'motion',type:'4dgs',name:seq.name,
   defaultHeight:seq.actorCalibration?.referenceHeight??1.6,localSequence:seq};
  st.value='file';
  notice('');
 }catch(err){
  if(id!==generation||busy)return;
  notice('候选文件读取失败，已保留原舞者 · '+err.message,'error');
 }
 syncCastUI();
 return refreshPreflight();
};
$('castSelect').onchange=()=>{
 if(!selected||!pickerReady||busy)return;
 castState(selected.id).value=$('castSelect').value;
 notice('');syncCastUI();
 refreshPreflight();
};
async function openShow({showId,autoStart=false}={}){
 if(busy)return;
 const row=showId?shows.find(s=>s.id===showId)??library.items.find(s=>s.id===showId):selected;
 if(!row)throw Error(offline?'该离线包未内置此剧目':'找不到该剧目');
 if(row.id!==selected?.id)await select(row);
 const deadline=performance.now()+12000;
 while((!deviceReady||!lastPreflight||lastPreflight.generation!==generation)&&performance.now()<deadline){
  await new Promise(r=>setTimeout(r,60));
 }
 const kind=preferred?'xr':'desktop',result=lastPreflight?.modes?.[kind];
 if(!deviceReady||!result)throw Error('设备预检尚未完成，请稍后重试');
 if(!admits(result))throw Error('预检未通过 · '+(result.summary||'无法入场'));
 launchIntent={waitForCue:!autoStart,autoStartOnce:!!autoStart};
 if(!preferred){
  await start(false);
  if(session?.scene?.boot)await session.scene.boot;
  return {message:autoStart?'已打开片源并开始演出':'已打开片源，进入准备阶段'};
 }
 if(navigator.userActivation&&!navigator.userActivation.isActive){
  showDirectorPrompt(row,autoStart);
  return {status:'pending-tap',message:autoStart
   ?'已下发开演，因浏览器 WebXR 权限限制，请在头显轻触画面任意处确认入场（进入后全程免触控）'
   :'已下发启幕，因浏览器 WebXR 权限限制，请在头显轻触画面任意处进入准备阶段（进入后全程免触控）'};
 }
 await start(preferred);
 return {message:autoStart?'正在进入 XR 并开始演出':'正在进入 XR 准备阶段'};
}
async function openCinema(){
 if(busy)return;
 if(!cinemaSupported())throw Error('当前模式不支持星穹影院大厅');
 if(!preferred){
  await startCinema(false);
  if(session?.scene?.boot)await session.scene.boot;
  return {message:'已进入星穹影院大厅'};
 }
 throw Error('头显尚未进入 XR，请先在头显点击「进入 XR 影院」');
}
async function enableDirector(){
 if(!library.directorEnabled||!selected)return false;
 if(remote){if(!remote.isConnected())remote.reconnect();return true;}
 const {connectDirector}=await import('./remote-director.js');
 remote=connectDirector({
  library,shows,params,audio,castState,select,openShow,openCinema,host,stopDesktop,
  state:()=>({scene:session?.scene??immersive,busy,selected,catalog,reduced,kioskLock,
   selection:busy?activeSelection:lastPreflight?.selection,xr:busy?activeSelection?.deviceMode==='xr':!!preferred}),
  lock(enabled){kioskLock=enabled;},
  comfort(enabled){reduced=enabled;preferences();},
  preferences,
  async changeCast(value){
   const live=session?.scene??immersive;
   const id=live?.blueprint?.id??selected.id,st=castState(id),previous=st.value;
   st.value=value;
   try{
    if(live){
     if(!await live.changeShow(id,{restart:false}))throw Error('舞者预检未通过');
    }else{
     syncCastUI();await refreshPreflight();
     if(!admits(lastPreflight?.modes[preferred?'xr':'desktop']))throw Error('舞者预检未通过');
    }
   }catch(error){
    st.value=previous;
    if(!busy){syncCastUI();await refreshPreflight();}
    throw error;
   }
  }
 });
 return true;
}
const deviceCheck=selected&&capabilities();
async function bootstrapDirector(){
 if(!connected||!selected)return;
 if(offline){
  for(let attempt=0;attempt<2;attempt++){
   try{
    const response=await fetch(apiURL('director/status'+(attempt?'?probe=1':'')),{cache:'no-store',mode:'same-origin',redirect:'error',signal:AbortSignal.timeout(2500)});
    if(!response.ok)continue;
    const info=await response.json();
    if(info.manualOnly)return;
    if(info.available){await enableDirector();return;}
   }catch{}
   await new Promise(r=>setTimeout(r,1200));
  }
  return;
 }
 await enableDirector();
}
if(selected){
 populateCastPicker().catch(()=>{});
 Promise.resolve(deviceCheck).catch(()=>{}).then(()=>bootstrapDirector());
}
