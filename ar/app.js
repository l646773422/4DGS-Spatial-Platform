import {CubeRenderer,cameraView,lookAt,perspective} from './gl-renderer.js';
import {SurfacePlacement,surfaceKinds} from './surfaces.js';
import {SurfaceDiscovery,pickSurface} from './surface-detection.js';
import {createContentSource} from './content-source.js';
import {LocalAssetSource} from './local-source.js';
import {inspectLocalPlySequence,describeSequence} from './ply-sequence-source.js';
import {wrapDegrees} from './model-orientation.js';
import {ActorPlayer} from './actor.js';
import {PoseStabilizer} from './pose-stabilizer.js';
import {loadContentCatalog,selectCatalogItem} from './content.js';
import {LoadProgress} from './load-progress.js';
import {StartupStatus,startupSteps} from './startup-status.js';
import {beginStartupBenchmark} from './startup-benchmark.js';
const $=id=>document.getElementById(id),canvas=$('camera');
const assetSteps=[['config','读取配置'],['download','下载素材'],['decode','解码素材'],['render','准备画面']];
const localSteps=[['config','检查本地文件'],['download','读取文件'],['decode','解码素材'],['render','准备画面']];
const assetLoading=new LoadProgress($('assetProgress'),assetSteps);
const startupLoading=new LoadProgress($('startupProgress'),[['catalog','读取内容列表']]);
const DEFAULT_ACTOR_SCALE=.1;
const startupStatus=new StartupStatus(),startupRows=new Map();
for(const [id,label] of startupSteps){const item=document.createElement('li'),name=document.createElement('span'),value=document.createElement('output');item.dataset.stage=id;name.textContent=label;item.append(name,value);$('startupStages').append(item);startupRows.set(id,{item,value});}
const iosDevice=/iPhone|iPad|iPod/i.test(navigator.userAgent)||(/Macintosh/i.test(navigator.userAgent)&&(navigator.maxTouchPoints||0)>1);
const mobile=/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)||iosDevice||matchMedia('(pointer:coarse)').matches;
const state={phase:'idle',mode:'none',tracking:'NOT_STARTED',reason:'',cameraStatus:'',
  size:.3,anchor:null,placementType:null,hitType:null,camera:null,fps:0,frames:0,
  engine:'@8thwall/engine-binary@1.0.0',secure:isSecureContext,sessionId:globalThis.crypto?.randomUUID?.()||String(Date.now()),
  startedAt:null,error:null,returns:[],events:[],poseDistance:0,build:'2026-12-12-mobile-gsseq-v11',
  groundOffset:0,groundReason:null,rawHitTypes:[],rawHitCount:0,recenters:0,normalForMs:0,
  content:null,baseHeight:1.6,height:.16,actorScale:DEFAULT_ACTOR_SCALE,yaw:0,pitch:0,roll:0,quality:'mobile',modelQuality:'high',actor:null,
  calibrating:false,groundCalibrations:0,uiCollapsed:false,renderCamera:null,renderReady:false};
const stabilizer=new PoseStabilizer('standard');state.stabilization=stabilizer.metrics;
const placement=new SurfacePlacement();
const discovery=new SurfaceDiscovery();
Object.defineProperties(state,{anchor:{get:()=>placement.anchor,enumerable:true},placementType:{get:()=>placement.anchor?placement.plane?.source:null,enumerable:true}});
let contentCatalog=null,renderer,actor,actorContentId=null,latestReality,candidate,firstPose,placementCamera,starting=false,previewFrame=0,previewYaw=.2;
let previousFrame=performance.now(),fpsTime=previousFrame,fpsFrames=0,lastHitCheck=0,lastDiagnostics=0;
let pendingEngine=null,startupTimer,normalSince=0,resumeAfterGroundFit=false,previewLayout=null;
let pendingSource=null,unsubscribePending=null,engineWarmup=null;
let previewReality=null;
let assetComplete=false,popupReturnFocus=null;
let repositioning=false;
let startupTicker=null,lastStartupUI=-Infinity;
let startupBench=null;
let loadTraceTimer=null;
let localEntry=null,localCandidate=null,localPickSerial=0;
const objectQuery=new URLSearchParams(location.search),requestedObjects=objectQuery.get('objects');
let objectMode=['1','probe'].includes(requestedObjects)?requestedObjects:null;
let objects=null,objectSerial=0,objectPromise=null,lastObjectPose=-Infinity;
function startLoadTrace(){
 if(new URLSearchParams(location.search).get('trace')!=='1')return;
 let count=0,busy=false;
 loadTraceTimer=setInterval(()=>{
  if(isLocalContent(currentContent())){clearInterval(loadTraceTimer);return;}
  const a=actor?.metrics;if(busy||!a)return;
  if(count>=120){clearInterval(loadTraceTimer);return;}
  const report={kind:'ar-load-trace-v1',sessionId:state.sessionId,build:state.build,at:new Date().toISOString(),
   userAgent:navigator.userAgent,contentId:state.content,mode:state.mode,frames:state.frames,tracking:state.tracking,reason:state.reason,
   actor:{loading:a.loading,ready:a.ready,error:a.error,stage:a.loadingStage,decoder:a.decoder,field:a.decodeField,phase:a.decodePhase,progress:a.loadProgress,
    segments:a.segments?.map(s=>({totalMs:s.totalMs,codec:s.codec,directFields:s.directFields,avoidedCopyBytes:s.avoidedCopyBytes}))}};
  busy=true;count++;
  fetch(new URL('./report',import.meta.url),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(report)})
   .catch(()=>{}).finally(()=>busy=false);
  if(a.ready||a.error)clearInterval(loadTraceTimer);
 },250);
}
state.sessionStarts=0;state.surface=placement.snapshot();
const currentContent=()=>contentCatalog?.items.find(item=>item.id===state.content);
const is4DGS=()=>currentContent()?.type==='4dgs';
const isLocalContent=item=>Boolean(item?.localFile||item?.localSequence);
const currentAssetSteps=()=>isLocalContent(currentContent())?localSteps:assetSteps;
const fallbackCatalog=()=>({schemaVersion:1,defaultContent:'cube',items:[{id:'cube',name:'测试立方体',type:'cube'}]});
function populateContentPicker(){
 const select=$('content');select.replaceChildren();
 for(const item of contentCatalog.items){const option=document.createElement('option');option.value=item.id;option.textContent=isLocalContent(item)?`${item.name} · 本地`:item.name;select.append(option);}
 select.value=state.content;select.disabled=false;
}
function localFileStatus(text){$('localFileStatus').textContent=text;$('localMenuStatus').textContent=text;}
function sequenceCodecLabel(seq){
 if(!seq)return '';
 if(seq.codec==='i3dv-anchor')return seq.kind==='gsseq'?'gsseq v3 Anchor GPU MLP':'i3DV Anchor GPU MLP';
 if(seq.codec==='chunk-4dv')return 'gsseq v4 4DV';
 if(seq.codec==='sog-quantized')return 'gsseq v2 SOG';
 return seq.kind==='gsseq'?'gsseq v1 PLY':'PLY 序列';
}
function syncLocalSeqFps(seq){
 const row=$('localSeqFpsRow'),select=$('localSeqFps');
 if(!row||!select)return;
 row.hidden=!seq;
 if(!seq)return;
 const fps=Math.max(1,Math.round(Number(seq.fps)||25));
 if(![...select.options].some(o=>Number(o.value)===fps))select.add(new Option(`${fps} fps`,String(fps)));
 select.value=String(fps);
}
function formatLocalSeqStatus(seq){
 const codec=sequenceCodecLabel(seq);
 return `${describeSequence(seq)}${codec?` · ${codec}`:''} · 仅本次使用。可在“调整 → 转正”修正方向。`;
}
async function openLocalFile(file){
 if(!file)return;
 const serial=++localPickSerial;localCandidate?.abort();
 const entry={id:`local-${state.sessionId}-${serial}`,name:file.name.replace(/\.ftc$/i,''),type:'4dgs',defaultHeight:1.6,localFile:file};
 const source=new LocalAssetSource(entry);localCandidate=source;localFileStatus('正在检查本地文件…');
 try{
  await source.promise;if(serial!==localPickSerial)return;
  entry.localMetadata=source.metadata;source.abort();localCandidate=null;localEntry=entry;
  if(objectMode){disposeObjects();objectMode=null;}
  contentCatalog ||= fallbackCatalog();contentCatalog.items=contentCatalog.items.filter(item=>!isLocalContent(item));contentCatalog.items.push(entry);
  state.content=entry.id;populateContentPicker();closeFloating();contentChanged();environment();$('preview').disabled=false;
  $('errorPanel').hidden=true;
  localFileStatus(`${file.name} · ${(file.size/1048576).toFixed(1)} MiB · 仅本次使用。可在“调整 → 转正”修正方向。`);
 }catch(error){if(serial===localPickSerial&&error.name!=='AbortError'){localCandidate=null;localFileStatus(`无法打开：${error.message}`);}}
}
async function openLocalSequence(fileList){
 if(!fileList?.length)return;
 const serial=++localPickSerial;localCandidate?.abort();localCandidate=null;
 localFileStatus('正在检查本地 3DGS 序列…');
 try{
  const defaultFps=Number($('localSeqFps')?.value)||25;
  const seq=await inspectLocalPlySequence(fileList,{fps:defaultFps});
  if(serial!==localPickSerial)return;
  const entry={id:`local-seq-${state.sessionId}-${serial}`,name:seq.name,type:'4dgs',defaultHeight:1.6,localSequence:seq};
  localEntry=entry;
  if(objectMode){disposeObjects();objectMode=null;}
  contentCatalog ||= fallbackCatalog();contentCatalog.items=contentCatalog.items.filter(item=>!isLocalContent(item));contentCatalog.items.push(entry);
  state.content=entry.id;populateContentPicker();closeFloating();contentChanged();environment();$('preview').disabled=false;
  $('errorPanel').hidden=true;
  localFileStatus(formatLocalSeqStatus(seq));
 }catch(error){if(serial===localPickSerial)localFileStatus(`无法打开：${error.message}`);}
}
if(iosDevice||!('webkitdirectory' in $('localSeqDirInput')))$('openLocalSeqDir').hidden=true;
$('openLocalFile').onclick=$('openLocalMenu').onclick=()=>$('localFileInput').click();
$('localFileInput').onchange=e=>{const file=e.target.files[0];e.target.value='';openLocalFile(file);};
$('openLocalSeqDir').onclick=()=>$('localSeqDirInput').click();
$('openLocalSeqFiles').onclick=$('openLocalSeqMenu').onclick=()=>$('localSeqFileInput').click();
$('localSeqDirInput').onchange=e=>{const files=[...e.target.files];e.target.value='';openLocalSequence(files);};
$('localSeqFileInput').onchange=e=>{const files=[...e.target.files];e.target.value='';openLocalSequence(files);};
$('localSeqFps').onchange=()=>{
 const seq=currentContent()?.localSequence;if(!seq)return;
 const fps=Number($('localSeqFps').value)||25;
 seq.fps=fps;seq.duration=seq.frames.length/fps;
 localFileStatus(formatLocalSeqStatus(seq));
 event('local-seq-fps',{fps});updateDiagnostics();
};
const event=(type,detail={})=>{
  state.events.push({time:new Date().toISOString(),type,...detail});if(state.events.length>100)state.events.shift();
};
const setInstruction=(text,ready=false)=>{
  if($('instruction').textContent!==text)$('instruction').textContent=text;
  if(setInstruction.ready!==ready){$('trackingDot').style.background=ready?'#c3ed9c':'#d6ad64';setInstruction.ready=ready;}
};
function playbackUI(){
 const playing=actor?.playing!==false;
 $('playback').dataset.playing=String(playing);$('playbackLabel').textContent=playing?'暂停':'播放';
 $('playback').setAttribute('aria-label',playing?'暂停内容':'播放内容');
}
function floatingPanel(){
 if(!$('objectPicker').hidden)return $('objectPicker');
 if(!$('menuPanel').hidden)return $('menuPanel');
 if(!$('startupDetails').hidden)return $('startupDetails');
 if(!$('details').hidden)return $('details');
 if($('appearance').open)return $('appearance');
 if(!$('assetLoad').hidden&&$('assetLoad').open)return $('assetLoad');
 return null;
}
function syncChrome(){
 document.body.dataset.screen=$('welcome').hidden?'active':'welcome';
 $('panelScrim').hidden=!floatingPanel();
 $('menuButton').setAttribute('aria-expanded',String(!$('menuPanel').hidden));
 $('detailsButton').setAttribute('aria-expanded',String(!$('details').hidden));
 $('loadHistory').hidden=!is4DGS()||!actor&&!pendingSource;
 $('startupHistory').hidden=startupStatus.started===null;
 $('minimalStatus').disabled=startupStatus.started===null;
 $('minimalStatus').setAttribute('aria-expanded',String(!$('startupDetails').hidden));
 const active=state.mode==='ar'&&!!objectMode&&!state.menuOpen;
 document.body.dataset.objects=String(active);
 $('objectModeLabel').hidden=!active;$('objectDock').hidden=!active;
 $('enterObjects').hidden=state.mode!=='ar'||!!objectMode;$('exitObjects').hidden=!active;
 $('objectDebugRow').hidden=!active||objectMode==='probe';$('objectRetryHand').hidden=!active;
 $('objectHandRow').hidden=!active;$('objectRescan').hidden=!active;
}
function closeFloating(except=null,restoreFocus=false){
 if(except!=='objectPicker')$('objectPicker').hidden=true;
 if(except!=='menuPanel')$('menuPanel').hidden=true;
 if(except!=='startupDetails')$('startupDetails').hidden=true;
 if(except!=='details')$('details').hidden=true;
 if(except!=='appearance')$('appearance').open=false;
 if(except!=='groundFit')closeGroundFit();
 if(except!=='assetLoad'){$('assetLoad').open=false;if(assetComplete)$('assetLoad').hidden=true;}
 syncChrome();
 if(restoreFocus&&popupReturnFocus?.isConnected)popupReturnFocus.focus({preventScroll:true});
}
function openSheet(id,trigger){
 const panel=$(id),opening=panel.hidden;closeFloating();
 if(opening){popupReturnFocus=trigger;panel.hidden=false;syncChrome();if(id==='startupDetails')renderStartupStatus(true);panel.querySelector('button,select')?.focus({preventScroll:true});}
}
function renderStartupStatus(force=false){
 const now=performance.now();if(!force&&now-lastStartupUI<300)return;lastStartupUI=now;
 const status=startupStatus.snapshot(),o=status.observations;
 const live=startupStatus.running&&(starting||state.mode==='ar');
 const poseGap=status.blocker==='pose'&&startupStatus.steps.camera.state==='done';
 const waiting=live&&!status.paused&&(!state.renderReady||poseGap||placement.phase==='choose'&&!o.planes||placement.phase==='preview'&&is4DGS()&&!actor?.metrics.ready);
 $('controls').dataset.waiting=String(waiting);$('controls').dataset.slow=String(waiting&&status.slow);
 $('startupElapsed').hidden=!waiting;$('startupElapsed').textContent=waiting&&status.waitSeconds?`${status.waitSeconds}s`:'';
 if(live){
  const labels={permissions:'授权',runtime:'引擎',slam:'模块',camera:'相机',pose:'位姿',tracking:'定位',stability:'稳定',surface:'找面',content:'内容',ready:'已定位'};
  $('minimalStatus').textContent=status.paused?'已暂停':waiting?`${labels[status.blocker]}${status.waitSeconds?' '+status.waitSeconds+'s':''}`:'已定位';
  $('minimalStatus').dataset.ready=String(state.renderReady&&!status.paused&&!poseGap);
  $('minimalStatus').title='查看启动与定位状态';
  if(waiting&&state.mode==='ar')setInstruction(status.title+(state.anchor?' · 内容暂时隐藏':status.slow?' · 点顶部状态查看详情':''),false);
 }
 if($('startupDetails').hidden)return;
 const stopped=!startupStatus.running&&!status.error;
 $('startupBlocker').textContent=status.paused?'已暂停 · 后台时间不计入等待':stopped?'相机已关闭 · 上次启动记录':`${status.title}${status.waitSeconds?' · 当前 '+status.waitSeconds+'s':''}`;
 $('startupObservation').textContent=`本次前台用时 ${(status.elapsedMs/1000).toFixed(1)}s`+(status.firstTrackingReadyMs!==null?` · 首次定位就绪 ${(status.firstTrackingReadyMs/1000).toFixed(1)}s`:'')+'。'+status.detail;
 $('startupAdvice').textContent=status.error||status.hint;
 for(const step of status.steps){const row=startupRows.get(step.id);row.item.dataset.state=step.state;row.value.textContent=step.prewarmed?'已预热':step.state==='pending'?'等待':step.state==='error'?'失败':step.state==='done'?`完成 · ${(step.elapsedMs/1000).toFixed(1)}s`:`${(step.elapsedMs/1000).toFixed(1)}s`;}
 $('startupTracking').textContent=(o.tracking||'尚未回调')+(o.reason?' / '+o.reason:'');
 $('startupFrames').textContent=`${o.frames||0}`+(o.invalidFrames?`（空/无效 ${o.invalidFrames}）`:'');
 $('startupLastPose').textContent=o.lastPoseAgeMs===null?'尚未收到':`${(o.lastPoseAgeMs/1000).toFixed(1)}s 前`;
 $('startupPoints').textContent=`${o.worldPoints??0} / ${o.planes??0}`;
 $('restartTracking').hidden=!live||status.waitSeconds<15||!['pose','tracking','stability','surface'].includes(status.blocker)||state.mode!=='ar';
}
function beginStartupStatus(){
 startupStatus.begin({cube:objectMode!==null||!is4DGS()});startupBench=beginStartupBenchmark('8th-wall');clearInterval(startupTicker);startupTicker=setInterval(()=>renderStartupStatus(),500);syncChrome();renderStartupStatus(true);
}
function finishStartupBenchmark(outcome,leaving=false){
 const run=startupBench;if(!run?.open)return;
 const status=startupStatus.snapshot(),steps=status.firstTrackingReadyStages||status.steps;
 const camera=steps.find(step=>step.id==='camera');
 void run.finish(status.firstTrackingReadyMs===null?outcome:'ready',{
  firstTrackingReadyMs:status.firstTrackingReadyMs,elapsedMs:status.elapsedMs,blocker:status.blocker,error:status.error,
  cameraReadyMs:camera.finished===null?null:Math.max(0,camera.finished-startupStatus.started),
  enginePrewarmed:steps.find(step=>step.id==='slam').prewarmed,tracking:status.observations.tracking,content:state.content,
  stages:steps.map(({id,state,elapsedMs})=>({id,state,elapsedMs}))
 },{leaving}).then(saved=>{if(startupBench===run&&!leaving)$('startupSaveStatus').textContent=saved?'本次对照记录已收集':'自动收集失败，可手动保存记录';});
}
function stopStartupStatus(){startupStatus.stop();finishStartupBenchmark('stopped');clearInterval(startupTicker);startupTicker=null;renderStartupStatus(true);}
function setUICollapsed(collapsed){
  closeFloating();
  state.uiCollapsed=!!collapsed;document.body.classList.toggle('ui-collapsed',state.uiCollapsed);
  $('uiToggle').setAttribute('aria-label',state.uiCollapsed?'显示控制':'隐藏控制');$('uiToggle').title=state.uiCollapsed?'显示控制':'隐藏控制';$('uiToggle').setAttribute('aria-expanded',String(!state.uiCollapsed));
  event('ui-collapsed',{collapsed:state.uiCollapsed});
}
function resetDisplayPose(reason){stabilizer.reset(reason);normalSince=0;state.normalForMs=0;state.renderReady=false;state.renderCamera=null;}
function resize(){
  const profile=state.quality==='fast'?{dpr:.8,side:960,pixels:650000}:state.quality==='high'?{dpr:2,side:2560,pixels:4000000}:{dpr:1,side:1440,pixels:1200000};
  const ratio=Math.min(devicePixelRatio||1,profile.dpr),factor=Math.min(ratio,profile.side/Math.max(innerWidth,innerHeight),Math.sqrt(profile.pixels/(innerWidth*innerHeight)));
  canvas.width=Math.max(2,Math.round(innerWidth*factor));canvas.height=Math.max(2,Math.round(innerHeight*factor));
}
resize();addEventListener('resize',resize);
function showError(error){
  clearTimeout(startupTimer);
  disposeObjects();
  actor?.dispose();
  if(state.mode==='ar'){try{window.XR8?.stop();}catch{}state.mode='none';}
  const message=error?.message||String(error);state.error=message;state.phase='error';event('error',{message});
  if(startupStatus.running){startupStatus.fail(message);finishStartupBenchmark('error');clearInterval(startupTicker);startupTicker=null;renderStartupStatus(true);}
  $('minimalStatus').textContent='未就绪';$('minimalStatus').dataset.ready='false';
  startupLoading.fail(message);
  assetLoading.fail(message);
  document.body.classList.remove('starting-ar');pendingSource?.abort();pendingSource=null;unsubscribePending?.();unsubscribePending=null;
  setUICollapsed(false);
  $('errorText').textContent=message;$('errorPanel').hidden=false;$('start').disabled=!contentCatalog;$('preview').disabled=!contentCatalog;starting=false;
  $('modeBadge').textContent='发生错误 · 查看诊断';updateDiagnostics();
}
function environment(){
  if(state.mode==='ar'){$('start').disabled=false;$('start').textContent='继续 AR';$('environment').textContent='当前相机与空间定位保持开启，可直接继续。';return;}
  $('start').disabled=false;
  if(!isSecureContext){
    $('environment').textContent='当前是普通 HTTP。AR 需要可信 HTTPS；桌面预览仍可使用。';$('start').disabled=true;
  }else if(!navigator.mediaDevices?.getUserMedia){
    $('environment').textContent='此浏览器无法访问相机，请使用新版 Safari 或 Chrome。';$('start').disabled=true;
  }else $('environment').textContent=mobile?'安全连接已就绪。开始后请允许相机和必要的运动访问。':'PC 可检查页面与桌面预览；地面和绕行追踪需在手机上测试。';
}
function updateDiagnostics(){
  const localSeq=currentContent()?.localSequence;
  const summary={phase:state.phase,mode:state.mode,secureContext:isSecureContext,engine:state.engine,
    build:state.build,surface:placement.snapshot(),surfaceCandidates:discovery.planes,sessionStarts:state.sessionStarts,groundSource:'引擎估计地面 / 空间点拟合平面',groundOffsetMeters:state.groundOffset,
    startup:startupStatus.snapshot(),
    manualGroundCalibrations:state.groundCalibrations,calibrating:state.calibrating,
    uiCollapsed:state.uiCollapsed,renderReady:state.renderReady,stabilization:state.stabilization,renderCamera:state.renderCamera,
    groundReason:state.groundReason,rawHitTypes:state.rawHitTypes,rawHitCount:state.rawHitCount,normalForMs:state.normalForMs,recenters:state.recenters,
    tracking:state.tracking,trackingReason:state.reason,cameraStatus:state.cameraStatus,
    fps:state.fps,frames:state.frames,hitType:state.hitType,placementType:state.placementType,
    content:state.content,contentType:currentContent()?.type,
    ...(localSeq?{localSequence:{name:localSeq.name,kind:localSeq.kind,version:localSeq.version,codec:localSeq.codec,frames:localSeq.frames.length,fps:localSeq.fps,totalBytes:localSeq.totalBytes}}:{}),
    cubeSizeMeters:state.size,actorScale:state.actorScale,baseHeightMeters:state.baseHeight,displayHeightMeters:state.height,yawDegrees:state.yaw,pitchDegrees:state.pitch,rollDegrees:state.roll,quality:state.quality,actor:state.actor,anchor:state.anchor,camera:state.camera,
    estimatedCameraTravelMeters:+state.poseDistance.toFixed(3),returnMarks:state.returns.length,
    canvas:[canvas.width,canvas.height],userAgent:navigator.userAgent,error:state.error};
  $('diagnostics').textContent=JSON.stringify(summary,null,2);return summary;
}
function loadEngine(){
  if(pendingEngine)return pendingEngine;
  startupStatus.set('runtime','active','等待本机 xr.js 脚本加载完成');
  pendingEngine=new Promise((resolve,reject)=>{
    if(window.XR8){resolve(window.XR8);return;}
    const script=document.createElement('script'),timer=setTimeout(()=>reject(new Error('AR 引擎加载超时，请检查连接后重试。')),60000);
    const done=()=>{if(window.XR8){clearTimeout(timer);resolve(window.XR8);}};
    window.addEventListener('xrloaded',done,{once:true});
    script.src=new URL('./vendor/xr/xr.js',import.meta.url).href;script.async=true;script.dataset.preloadChunks='slam';
    script.onload=done;script.onerror=()=>{clearTimeout(timer);reject(new Error('无法加载本机的 8th Wall 引擎。'));};
    document.head.append(script);
  }).then(XR8=>{startupStatus.set('runtime','done','引擎脚本已加载');return XR8;},error=>{startupStatus.set('runtime','error',error.message);throw error;});return pendingEngine;
}
function warmEngine(){
 if(!engineWarmup)engineWarmup=loadEngine().then(async XR8=>{startupStatus.set('slam','active','等待追踪模块 loadChunk(slam) 完成');await XR8.loadChunk('slam');startupStatus.set('slam','done','追踪模块已准备完成');return XR8;}).catch(error=>{if(startupStatus.steps.slam.state==='active')startupStatus.set('slam','error',error.message);engineWarmup=null;pendingEngine=null;throw error;});
 return engineWarmup;
}
function assetProgress(progress){
 if(progress.reset)assetLoading.reset(currentAssetSteps());
 if(startupStatus.running)startupStatus.content(progress);
 $('retryAsset').hidden=progress.stage!=='error';
 $('assetStatus').textContent=progress.detail;
 if(progress.stage==='error'){
  if(progress.failedStage){
   for(const [id,row] of assetLoading.rows)if(id!==progress.failedStage&&row.state==='active')assetLoading.update(id,{state:'pending',detail:'等待素材恢复后继续'});
   assetLoading.update(progress.failedStage,{state:'error',detail:progress.detail});
  }else assetLoading.fail(progress.detail);
  $('assetLabel').textContent='内容加载失败';$('assetLoad').hidden=false;closeFloating('assetLoad');$('assetLoad').open=true;syncChrome();
 }else if(progress.stage==='ready'){
  assetComplete=true;$('assetLabel').textContent='加载完成';$('assetLoad').open=false;$('assetLoad').hidden=true;syncChrome();
 }else{
  assetComplete=false;$('assetLoad').hidden=false;assetLoading.update(progress.stage,progress);
  const labels={config:isLocalContent(currentContent())?'检查文件':'读取配置',download:isLocalContent(currentContent())?'读取文件':'下载内容',decode:'解码内容',render:'准备画面'};
  const fraction=progress.total>0&&Number.isFinite(progress.completed)?` ${Math.round(progress.completed/progress.total*100)}%`:'';
  $('assetLabel').textContent=progress.retrying?`正在重试 ${progress.retryAttempt}/${progress.retryMax}`:(labels[progress.stage]||'准备内容')+fraction;
 }
}
function startAssetSource({fresh=false}={}){
 const content=currentContent();if(content?.type!=='4dgs')return null;
 if(pendingSource?.content.id===content.id&&!fresh)return pendingSource;
 pendingSource?.abort();unsubscribePending?.();assetLoading.reset(currentAssetSteps());
 pendingSource=createContentSource(content,{fresh});$('assetLoad').hidden=false;$('assetLoad').open=false;$('retryAsset').hidden=true;
 unsubscribePending=pendingSource.subscribe(assetProgress);return pendingSource;
}
const canInteract=()=>state.mode==='preview'||state.renderReady;
const activeReality=()=>state.mode==='preview'?previewReality:
 latestReality&&{...latestReality,...(state.renderCamera||{})};
function syncSurfaceUI(){
 const choosing=placement.phase==='choose',placed=placement.phase==='placed';
 state.surface=placement.snapshot();$('controls').dataset.phase=placement.phase;
 $('objectAlignmentRow').hidden=choosing||!['wall','slope'].includes(placement.kind);$('objectAlignment').value=placement.alignment;
 $('place').hidden=placement.phase!=='preview';$('place').disabled=placement.phase!=='preview'||!candidate||!canInteract()||(is4DGS()&&!actor?.metrics.ready);
 $('fitGround').hidden=!placed;$('fitGround').disabled=!canInteract();$('reset').hidden=!placed;$('reset').disabled=!placed;$('markReturn').disabled=!placed||state.mode!=='ar';
 $('playback').hidden=!placed||!is4DGS();
 $('recenter').disabled=state.mode!=='ar';
 $('surfaceSource').textContent=choosing?'轻点画面中的网格，选择放置表面':(placement.plane?.source==='ENGINE_ESTIMATED_GROUND'?'估计地面':'空间点估算'+surfaceKinds[placement.kind].name)+' · '+(placed?'已固定':'已选中');
 $('appearance').hidden=!placed;
 if(!placed)$('appearance').open=false;
 playbackUI();syncChrome();
}
function selectSurface(selection){
 if(!selection)return false;
 const {plane,hit}=selection;
 if(placement.phase==='preview'&&placement.plane?.id===plane.id){placement.setTarget(hit.position);}
 else{
  closeGroundFit();placement.selectPlane(plane,hit.position);setGroundOffset(0);placementCamera=null;
  if(is4DGS()&&!repositioning)setActorScale(DEFAULT_ACTOR_SCALE);
 }
 state.phase='previewing-placement';candidate={position:placement.previewPosition(),type:placement.plane.source};
 setInstruction('点击或滑动，调整放置点',true);
 lastHitCheck=0;syncSurfaceUI();event('surface-selected',{kind:placement.kind,source:plane.source});return true;
}
function updateHit(now){
 if(placement.phase==='placed'||now-lastHitCheck<100)return;lastHitCheck=now;
 if(!canInteract()){candidate=null;syncSurfaceUI();renderStartupStatus(true);return;}
 discovery.update(activeReality(),now);
 if(startupStatus.running)startupStatus.surfaces(placement.plane?Math.max(1,discovery.planes.length):discovery.planes.length);
 candidate=placement.phase==='preview'&&placement.target?{position:placement.previewPosition(),type:placement.plane.source}:null;
 state.hitType=candidate?.type||null;
 const choosing=placement.phase==='choose',count=discovery.planes.length;
 if(startupStatus.running&&(!count&&choosing||placement.phase==='preview'&&is4DGS()&&!actor?.metrics.ready))renderStartupStatus(true);
 else setInstruction(choosing?(count?'轻点网格，选择平面':'对准有纹理的区域，缓慢移动'):'点击或滑动，调整放置点',count>0||!!candidate);
 syncSurfaceUI();
}
function onReality(reality){
  if(!reality?.position||!reality?.rotation||reality.intrinsics?.length!==16||![reality.position.x,reality.position.y,reality.position.z,reality.rotation.x,reality.rotation.y,reality.rotation.z,reality.rotation.w,...reality.intrinsics].every(Number.isFinite)||Math.hypot(reality.rotation.x,reality.rotation.y,reality.rotation.z,reality.rotation.w)<1e-6){
   startupStatus.observe({valid:false});renderStartupStatus();return;
  }
  latestReality=reality;const now=performance.now();
  lastObjectPose=now;
  const next=reality.trackingStatus||'LIMITED',reason=reality.trackingReason||'';
  const previousTracking=state.tracking;
  if(next!==state.tracking||reason!==state.reason){state.tracking=next;state.reason=reason;event('tracking',{status:next,reason});}
  if(next==='NORMAL'){normalSince||=now;state.normalForMs=Math.round(now-normalSince);}else{normalSince=0;state.normalForMs=0;}
  state.camera={position:{...reality.position},rotation:{...reality.rotation}};
  if(next!=='NORMAL'&&previousTracking==='NORMAL'){stabilizer.reset('tracking-lost');discovery.reset();}
  state.renderCamera=next==='NORMAL'?stabilizer.update(state.camera,now):null;
  state.renderReady=next==='NORMAL'&&state.normalForMs>=500&&!!state.renderCamera;
  if(!state.renderReady){candidate=null;$('place').disabled=true;}
  startupStatus.observe({tracking:next,reason,renderReady:state.renderReady,stableForMs:state.normalForMs,worldPoints:Array.isArray(reality.worldPoints)?reality.worldPoints.length:0,stabilizerStatus:stabilizer.metrics.status});
  if(state.renderReady&&startupBench?.open)finishStartupBenchmark('ready');
  if(state.anchor)startupStatus.surfaces(1);
  $('controls').dataset.warning=String(!state.renderReady);
  firstPose||={...reality.position};state.poseDistance=Math.hypot(reality.position.x-firstPose.x,reality.position.y-firstPose.y,reality.position.z-firstPose.z);
  state.frames++;fpsFrames++;
  if(now-fpsTime>1000){state.fps=+(fpsFrames*1000/(now-fpsTime)).toFixed(1);fpsFrames=0;fpsTime=now;$('fps').textContent=`${Math.round(state.fps)} FPS`;}
  if(objectMode&&state.mode==='ar'){
    if(state.renderReady){discovery.update(reality,now);startupStatus.surfaces(discovery.planes.length);}
  }else if(state.anchor){
    $('fitGround').disabled=!state.renderReady||(is4DGS()&&!actor?.metrics.ready);
    if(state.renderReady)setInstruction('已放置',true);
    else {renderStartupStatus(true);setInstruction(startupStatus.snapshot().title+' · 内容暂时隐藏',false);}
  }else updateHit(now);
  renderStartupStatus();
  if(now-lastDiagnostics>1000){lastDiagnostics=now;updateDiagnostics();}
}
async function startAR(){
  closeFloating();
  if(state.mode==='ar'){$('welcome').hidden=true;$('controls').hidden=false;state.menuOpen=false;$('uiToggle').hidden=false;if(objectMode)openObjects(objectMode);syncChrome();return;}
  if(starting||!contentCatalog)return;starting=true;$('start').disabled=true;$('errorPanel').hidden=true;
  beginStartupStatus();
  try{
    state.phase='loading';state.error=null;
    startupLoading.reset([['permissions','确认运动权限'],['engine','加载空间追踪引擎'],['camera','打开相机']]);$('startupLoad').open=true;
    startupLoading.update('permissions',{detail:'请确认浏览器的运动访问权限…'});
    if(!isSecureContext)throw new Error('需要可信 HTTPS 才能开启相机和空间追踪。');
    // iOS sensor permission must be requested directly in the click handler,
    // before awaiting runtime/network work.
    const requests=[];
    for(const type of [window.DeviceOrientationEvent,window.DeviceMotionEvent]){
      if(typeof type?.requestPermission==='function')requests.push(type.requestPermission());
    }
    cancelAnimationFrame(previewFrame);disposeActor();renderer?.dispose();renderer=null;
    document.body.classList.add('starting-ar');if(!objectMode)startAssetSource();
    const engineReady=warmEngine();engineReady.catch(()=>{});
    const permissions=await Promise.all(requests);
    if(permissions.some(p=>p!=='granted'))throw new Error('需要运动传感器权限才能进行空间追踪，请允许后重试。');
    startupLoading.update('permissions',{state:'done',detail:'运动权限已确认'});
    startupStatus.set('permissions','done',requests.length?'运动访问已允许':'当前浏览器无需单独运动授权弹窗');renderStartupStatus(true);
    $('environment').textContent='正在从本机加载空间追踪引擎…';
    startupLoading.update('engine',{detail:'正在加载引擎脚本…'});
    const XR8=await engineReady;
    startupLoading.update('engine',{state:'done',detail:'空间追踪引擎已就绪'});
    state.phase='requesting-camera';$('environment').textContent='正在打开后置相机，请允许网站和系统的相机访问。';
    startupLoading.update('camera',{detail:'正在打开后置相机，请确认相机权限…'});
    startupStatus.set('camera','active','等待浏览器相机状态回调');renderStartupStatus(true);
    startupTimer=setTimeout(()=>{
      if(state.mode!=='ar'){
        try{XR8.stop();}catch{}
        showError(new Error('相机启动超时。请检查 Chrome / Safari 的系统相机权限和网站相机权限，关闭占用相机的应用后重新加载。'));
      }
    },30000);
    XR8.clearCameraPipelineModules();
    XR8.XrController.configure({disableWorldTracking:false,enableWorldPoints:true,enableLighting:false,scale:'absolute'});
    XR8.addCameraPipelineModules([
      XR8.GlTextureRenderer.pipelineModule(),
      XR8.XrController.pipelineModule(),
      {
        name:'ground-4dgs-prototype',
        onStart:({GLctx})=>{
          clearTimeout(startupTimer);
          startupStatus.cameraStarted();
          startupLoading.update('camera',{state:'done',detail:'相机已开启'});$('startupLoad').open=false;
          state.mode='ar';state.menuOpen=false;resetPlacement();renderer=new CubeRenderer(GLctx);
          if(objectMode)openObjects(objectMode);else ensureActor();
          state.phase='scanning';state.startedAt=new Date().toISOString();state.sessionStarts++;
          state.error=null;latestReality=null;firstPose=null;
          state.frames=0;state.fps=0;fpsFrames=0;fpsTime=performance.now();normalSince=0;
          resetDisplayPose('started');
          XR8.XrController.updateCameraProjectionMatrix({origin:{x:0,y:1.5,z:0},facing:{x:0,y:0,z:0,w:1}});
          $('welcome').hidden=true;$('controls').hidden=false;$('modeBadge').textContent='AR · 真实相机与空间追踪';
          $('assetLoad').open=false;
          document.body.classList.remove('starting-ar');$('closeCamera').hidden=false;$('sessionHint').hidden=false;syncSurfaceUI();
          $('preview').hidden=true;
          $('credit').hidden=false;event('started');starting=false;
          $('uiToggle').hidden=false;
          renderStartupStatus(true);
        },
        onCameraStatusChange:({status})=>{state.cameraStatus=status;startupStatus.camera(status);renderStartupStatus(true);event('camera',{status});if(status==='failed')showError(new Error('无法开启相机，请检查相机权限或是否被其他应用占用。'));},
        onUpdate:({processCpuResult})=>onReality(processCpuResult?.reality),
        onRender:()=>{
          if(objectMode){
            if(objects&&!state.menuOpen){
              const now=performance.now(),ready=!!latestReality&&state.renderReady&&now-lastObjectPose<200&&!document.hidden;
              const view=ready?cameraView(latestReality.position,latestReality.rotation):null;
              const reset=objects.frame({now,ready,view,projection:ready?new Float32Array(latestReality.intrinsics):null,
                reality:latestReality,blocked:!!floatingPanel(),renderer,planes:discovery.planes});
              if(reset)discovery.reset();
            }
            return;
          }
          if(!renderer||!latestReality||!state.renderReady){actor?.suspend();return;}
          const view=cameraView(state.renderCamera.position,state.renderCamera.rotation);
          renderScene(new Float32Array(latestReality.intrinsics),view,{anchor:state.anchor,hit:candidate});
        },
        onException:error=>showError(error),
        onPaused:()=>{objects?.pause(performance.now());startupStatus.pause();resetDisplayPose('paused');renderStartupStatus(true);event('paused');},onResume:()=>{startupStatus.resume();resetDisplayPose('resumed');renderStartupStatus(true);event('resumed');},
        onDeviceOrientationChange:()=>{objects?.invalidateHand();resetDisplayPose('orientation-change');},
      }
    ]);
    resize();
    XR8.run({canvas,webgl2:true,ownRunLoop:true,allowedDevices:XR8.XrConfig.device().MOBILE,
      cameraConfig:{direction:XR8.XrConfig.camera().BACK},
      glContextConfig:{alpha:false,antialias:false,depth:true,stencil:false,preserveDrawingBuffer:false,powerPreference:'high-performance'}});
  }catch(error){showError(error);}
}
function place(){
  if(!canInteract()||!candidate||(is4DGS()&&!actor?.metrics.ready)||!placement.confirm())return;
  closeFloating();
  repositioning=false;
  placementCamera=state.camera?structuredClone(state.camera):null;
  state.phase='placed';candidate=null;previewLayout=null;syncSurfaceUI();event('placed',{position:state.anchor,type:state.placementType,size:state.size,surface:placement.snapshot()});
  updateDiagnostics();
}
function preview(){
  if(state.mode==='ar'){startAR();return;}
  if(startupStatus.running)stopStartupStatus();
  state.mode='preview';state.menuOpen=false;previewReality=null;resetPlacement();state.phase='preview';$('welcome').hidden=true;$('controls').hidden=false;
  closeFloating();$('recenter').disabled=true;$('controls').dataset.warning='false';
  $('modeBadge').textContent='桌面预览 · 没有相机、地面检测或空间追踪';$('credit').hidden=false;
  $('uiToggle').hidden=false;$('minimalStatus').textContent='预览';$('minimalStatus').dataset.ready='false';previewLayout=null;
  syncSurfaceUI();setInstruction('点击网格选面，在高亮平面上调整放置点，再确认放置。');
  const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:true,preserveDrawingBuffer:false});
  if(!gl){showError(new Error('无法创建 WebGL2，请启用硬件加速。'));return;}
  disposeActor();renderer?.dispose();renderer=new CubeRenderer(gl);ensureActor();
  const tick=()=>{
    if(state.mode!=='preview')return;
    const show4DGS=is4DGS(),baseHeight=state.baseHeight*(placement.kind==='floor'?1:.25),origin=placement.phase==='placed'?placement.plane.origin:{x:0,y:0,z:0};
    // Collapsing UI must not move the character or change the preview camera.
    if(!previewLayout||(!state.uiCollapsed&&(previewLayout.width!==innerWidth||previewLayout.height!==innerHeight))){
      previewLayout={top:$('topbar').getBoundingClientRect().bottom+16,bottom:$('controls').getBoundingClientRect().top-16,width:innerWidth,height:innerHeight};
    }
    const {top,bottom}=previewLayout;
    const available=Math.max(.2,(bottom-top)/innerHeight),distance=show4DGS?Math.max(baseHeight*2.6,baseHeight*1.15/(2*Math.tan(24*Math.PI/180)*available)):1.5;
    const eye=[origin.x+Math.sin(previewYaw)*distance,origin.y+(show4DGS?baseHeight*.7:.85),origin.z+Math.cos(previewYaw)*distance];
    const projection=perspective(canvas.width/canvas.height);if(show4DGS)projection[9]=2*((top+bottom)/2)/innerHeight-1;
    const view=lookAt(eye,[origin.x,origin.y+(show4DGS?baseHeight*.5:.15),origin.z]);
    previewReality={position:{x:eye[0],y:eye[1],z:eye[2]},intrinsics:projection,view};updateHit(performance.now());
    renderScene(projection,view,{preview:true});
    previewFrame=requestAnimationFrame(tick);
  };tick();event('preview');updateDiagnostics();
}
function disposeActor(clearSource=true){
  actor?.dispose();actor=null;actorContentId=null;state.actor=null;
  if(clearSource){pendingSource?.abort();pendingSource=null;unsubscribePending?.();unsubscribePending=null;}
  assetComplete=false;assetLoading.reset(currentAssetSteps());$('assetLoad').hidden=true;$('retryAsset').hidden=true;syncChrome();
}
function retryAsset(){
 if(!is4DGS()||actor?.metrics.loading)return;
 const playback=actor?{time:actor.time,playing:actor.playing}:null;
 closeFloating();disposeActor();
 startAssetSource({fresh:true});ensureActor();
 if(actor&&playback){actor.time=playback.time;actor.playing=playback.playing;}
 syncSurfaceUI();event('content-retry',{content:state.content});
}
function ensureActor(){
  const content=currentContent();
  if(content?.type!=='4dgs'||!renderer||state.mode==='ar'&&objectMode)return;
  if(actor&&actorContentId===content.id)return;
  const source=pendingSource?.content.id===content.id?pendingSource:null;
  if(pendingSource&&!source){pendingSource.abort();pendingSource=null;}
  disposeActor(false);actorContentId=content.id;
  $('assetLoad').hidden=false;$('assetLoad').open=false;
  unsubscribePending?.();unsubscribePending=null;pendingSource=null;
  actor=new ActorPlayer(renderer.gl,assetProgress,state.modelQuality);state.actor=actor.metrics;
  actor.load(content,source);
}
function renderScene(projection,view,{preview=false}={}){
  const anchor=placement.anchor;
  const show=state.mode!=='ar'||!state.menuOpen;
  renderer.draw(projection,view,{anchor:show?anchor:null,hit:show?candidate:null,size:state.size,yaw:state.yaw*Math.PI/180,preview,
   showCube:currentContent()?.type==='cube',groundGuide:state.calibrating,surface:placement.plane,alignment:placement.alignment,
   planes:show&&placement.phase!=='placed'?discovery.planes:[],surfaceGuide:show&&placement.phase==='preview'});
  if(show&&is4DGS()&&anchor)actor?.draw(projection,view,anchor,state.height,state.yaw*Math.PI/180,performance.now(),placement.plane,placement.alignment,1,{pitch:state.pitch,roll:state.roll});
  else if(show&&is4DGS()&&candidate?.position&&actor?.plySequence&&actor.metrics.ready){actor.suspend();actor.prewarmFrame(view,candidate.position,state.height,state.yaw*Math.PI/180,performance.now(),placement.plane,placement.alignment,{pitch:state.pitch,roll:state.roll});}
  else actor?.suspend();
}
function contentChanged(){
  repositioning=false;
  setModelDirection({pitch:0,roll:0,yaw:0});$('modelDirection').open=false;
  if(startupStatus.running)startupStatus.set('content',is4DGS()?'pending':'done',is4DGS()?'等待新内容准备':'测试立方体无需下载素材');
  closeGroundFit();
  if(!is4DGS()||actorContentId!==state.content)disposeActor();
  state.baseHeight=currentContent()?.defaultHeight||1.6;setActorScale(DEFAULT_ACTOR_SCALE);previewLayout=null;
  $('content').value=state.content;$('cubeOptions').hidden=currentContent()?.type!=='cube';$('humanOptions').hidden=!is4DGS();
  $('scaleControls').hidden=!is4DGS();
  $('modelDirection').hidden=!is4DGS();
  syncLocalSeqFps(currentContent()?.localSequence||null);
  $('modelQuality').disabled=!is4DGS();
  $('assetStatus').hidden=!is4DGS();playbackUI();
  if(!actor)$('assetStatus').textContent='开始后准备所选内容';
  ensureActor();actor?.suspend();lastHitCheck=0;event('content',{content:state.content});
  if(starting&&!renderer)startAssetSource();
  if(placement.phase==='placed'){placement.move();state.phase='previewing-placement';}syncSurfaceUI();
}
$('content').onchange=e=>{closeFloating();state.content=e.target.value;contentChanged();};
function setActorScale(value){
  if(!Number.isFinite(value))return;
  state.actorScale=Math.round(Math.max(.1,Math.min(5,value))*100)/100;
  state.height=+(state.baseHeight*state.actorScale).toFixed(3);
  $('actorScale').value=String(state.actorScale);
  $('scaleValue').textContent=`${state.actorScale.toFixed(2)}× · ${state.height.toFixed(2)} m`;
  $('actorScale').setAttribute('aria-valuetext',`${state.actorScale.toFixed(2)} 倍，${isLocalContent(currentContent())?'参考尺寸':'显示高度'} ${state.height.toFixed(2)} 米`);
}
$('actorScale').oninput=e=>setActorScale(Number(e.target.value));
$('actorScale').onchange=()=>{event('actor-scale',{scale:state.actorScale,displayHeightMeters:state.height});updateDiagnostics();};
$('scaleReset').onclick=()=>{setActorScale(DEFAULT_ACTOR_SCALE);event('actor-scale-reset');updateDiagnostics();};
setActorScale(DEFAULT_ACTOR_SCALE);
$('yaw').oninput=e=>{state.yaw=Number(e.target.value);$('yawValue').textContent=`${state.yaw}°`;};
function setModelDirection(values){
 for(const key of ['pitch','roll','yaw'])if(values[key]!==undefined){state[key]=wrapDegrees(values[key]);$(key).value=String(state[key]);$(key+'Value').textContent=`${state[key]}°`;}
 actor?.suspend();
}
for(const key of ['pitch','roll'])$(key).oninput=e=>setModelDirection({[key]:Number(e.target.value)});
$('pitchQuarter').onclick=()=>setModelDirection({pitch:state.pitch+90});
$('rollQuarter').onclick=()=>setModelDirection({roll:state.roll+90});
$('flipFacing').onclick=()=>setModelDirection({yaw:state.yaw+180});
$('resetDirection').onclick=()=>setModelDirection({pitch:0,roll:0,yaw:0});
$('modelDirection').addEventListener('toggle',()=>{$('appearance').querySelector('.popover').dataset.direction=String($('modelDirection').open);});
$('playback').onclick=()=>{if(!actor)return;actor.playing=!actor.playing;playbackUI();};
$('quality').onchange=e=>{state.quality=e.target.value;resize();event('quality',{quality:state.quality});};
$('modelQuality').onchange=e=>{
 state.modelQuality=e.target.value;
 if(actor){
  const {time,playing}=actor;
  disposeActor(false);ensureActor();
  if(actor){actor.time=time;actor.playing=playing;}
 }
 event('model-quality',{quality:state.modelQuality});
};
$('stabilization').onchange=e=>{stabilizer.setMode(e.target.value);state.renderCamera=null;state.renderReady=false;event('stabilization',{mode:e.target.value});};
$('uiToggle').onclick=()=>setUICollapsed(!state.uiCollapsed);
$('start').onclick=startAR;$('preview').onclick=preview;$('place').onclick=place;
$('retry').onclick=()=>location.reload();
$('retryAsset').onclick=retryAsset;
$('stop').onclick=()=>{
 closeFloating();setUICollapsed(false);state.menuOpen=true;$('welcome').hidden=false;$('controls').hidden=true;$('uiToggle').hidden=true;
 disposeObjects();
 $('sessionHint').hidden=state.mode!=='ar';$('closeCamera').hidden=state.mode!=='ar';environment();
 if(state.mode==='preview'){cancelAnimationFrame(previewFrame);state.mode='none';disposeActor();renderer?.dispose();renderer=null;$('minimalStatus').textContent='未开启';$('minimalStatus').dataset.ready='false';}
 syncChrome();
 event('return-to-menu',{trackingKept:state.mode==='ar'});
};
$('closeCamera').onclick=()=>{
 closeFloating();
 disposeObjects();
 stopStartupStatus();
 if(state.mode==='ar')window.XR8?.stop();state.mode='none';state.menuOpen=false;latestReality=null;state.camera=null;resetPlacement();
 disposeActor();renderer?.dispose();renderer=null;resetDisplayPose('camera-closed');
 $('welcome').hidden=false;$('controls').hidden=true;$('uiToggle').hidden=true;$('minimalStatus').textContent='未开启';$('minimalStatus').dataset.ready='false';
 $('closeCamera').hidden=true;$('sessionHint').hidden=true;$('preview').hidden=false;$('start').innerHTML='开始 AR <span>↗</span>';$('modeBadge').textContent='待开始 · 相机已关闭';environment();syncSurfaceUI();event('camera-closed');
};
function resetPlacement({preserveScale=false}={}){
 closeGroundFit();placement.reset('floor');discovery.reset();setGroundOffset(0);candidate=null;state.phase='choosing-surface';placementCamera=null;lastHitCheck=0;
 repositioning=preserveScale;
 if(is4DGS()&&!preserveScale)setActorScale(DEFAULT_ACTOR_SCALE);$('appearance').open=false;syncSurfaceUI();
}
$('reset').onclick=()=>{closeFloating();resetPlacement({preserveScale:true});previewLayout=null;event('adjust-position');};
$('objectAlignment').onchange=e=>{placement.alignment=e.target.value;syncSurfaceUI();event('surface-alignment',{alignment:placement.alignment});};
$('recenter').onclick=()=>{
  if(state.mode!=='ar')return;
  closeFloating();
  startupStatus.resetTracking('用户重新定位');renderStartupStatus(true);
  resetPlacement();setGroundOffset(0);resetDisplayPose('recenter');state.tracking='LIMITED';latestReality=null;firstPose=null;
  objects?.newWorld();
  window.XR8.XrController.recenter();state.recenters++;event('recenter');setInstruction('已重扫。对准局部纹理，原地小幅左右平移手机。');updateDiagnostics();
};
function setGroundOffset(value){
  state.groundOffset=Math.round(Math.max(-.75,Math.min(.75,value))*100)/100;
  $('groundOffset').value=String(state.groundOffset);$('groundOffsetValue').textContent=`${state.groundOffset>0?'+':''}${Math.round(state.groundOffset*100)} cm`;
  placement.setOffset(state.groundOffset);candidate=null;lastHitCheck=0;
}
$('groundOffset').oninput=e=>setGroundOffset(Number(e.target.value));
$('groundOffset').onchange=()=>{event('ground-height-adjusted',{meters:state.groundOffset});updateDiagnostics();};
function closeGroundFit(){
  if(!state.calibrating)return;
  state.calibrating=false;$('groundFit').hidden=true;$('actorControls').hidden=false;$('fitGround').setAttribute('aria-expanded','false');
  if(resumeAfterGroundFit&&actor)actor.playing=true;
  resumeAfterGroundFit=false;playbackUI();syncChrome();
  actor?.suspend();event('ground-fit-closed',{meters:state.groundOffset});updateDiagnostics();
}
$('fitGround').onclick=()=>{
  if(!state.anchor||!canInteract()||(is4DGS()&&!actor?.metrics.ready))return;
  if(state.calibrating){closeGroundFit();return;}
  closeFloating('appearance');popupReturnFocus=$('fitGround');
  state.calibrating=true;state.groundCalibrations++;resumeAfterGroundFit=!!actor?.playing;
  if(actor){actor.playing=false;if(is4DGS())actor.seek(actor.config?.groundingTime??1);}
  $('groundFit').hidden=false;$('actorControls').hidden=true;
  $('fitGround').setAttribute('aria-expanded','true');
  $('groundFitHint').textContent=is4DGS()?'已暂停，微调到贴合表面。':'微调到贴合表面。';
  playbackUI();syncChrome();
  $('groundFit').scrollIntoView({block:'nearest'});
  event('ground-fit-opened',{meters:state.groundOffset});updateDiagnostics();
};
$('groundFitDone').onclick=closeGroundFit;
for(const [id,delta] of [['groundDown',-.01],['groundUp',.01]])$(id).onclick=()=>{
  setGroundOffset(state.groundOffset+delta);event('ground-height-adjusted',{meters:state.groundOffset});updateDiagnostics();
};
$('groundZero').onclick=()=>{setGroundOffset(0);event('ground-height-reset');updateDiagnostics();};
$('size').onchange=e=>{state.size=Number(e.target.value);event('size',{meters:state.size});};
$('markReturn').onclick=()=>{
  if(!state.camera||!placementCamera)return;
  const a=placementCamera.position,b=state.camera.position;
  state.returns.push({time:new Date().toISOString(),camera:structuredClone(state.camera),
    estimatedCameraOffsetMeters:Math.hypot(b.x-a.x,b.y-a.y,b.z-a.z),note:'User-marked return pose; this is not an automatic anchor drift measurement.'});
  event('return-mark');$('markReturn').textContent=`已记录 ${state.returns.length} 次`;updateDiagnostics();
};
$('menuButton').onclick=()=>openSheet('menuPanel',$('menuButton'));
$('enterObjects').onclick=()=>openObjects('1');
$('exitObjects').onclick=()=>{
 closeFloating();disposeObjects();objectMode=null;syncChrome();
 if(is4DGS()){startupStatus.set('content','pending','等待内容准备');startAssetSource();ensureActor();}
 syncSurfaceUI();
};
$('objectAdd').onclick=()=>{objects?.invalidateHand();openSheet('objectPicker',$('objectAdd'));};
$('objectClosePicker').onclick=()=>closeFloating(null,true);
$('objectSelect').onclick=()=>{closeFloating(null,true);objects?.choose($('objectPreset').value);};
for(const [id,kind] of [['objectBall','ball'],['objectBox','box'],['objectCup','cup']])$(id).onclick=()=>{
 closeFloating(null,true);objects?.chooseDemo(kind);
};
$('objectConfirm').onclick=()=>{if(!floatingPanel())objects?.confirmPlacement(performance.now());};
$('objectCancel').onclick=()=>objects?.cancel();
$('objectCalibrate').onclick=()=>objects?.beginCalibration();
$('objectGrabMode').onchange=e=>objects?.setGrabMode(e.target.value);
$('objectSize').onclick=()=>objects?.toggleSize();
$('objectSizeRange').oninput=e=>objects?.previewSize(Number(e.target.value));
$('objectSizeRange').onchange=e=>objects?.changeSize(Number(e.target.value));
$('objectVirtualHand').onclick=()=>{
 const button=$('objectVirtualHand');button.setAttribute('aria-pressed',String(button.getAttribute('aria-pressed')!=='true'));
};
$('objectRescan').onclick=()=>{$('recenter').click();};
$('objectResetProbe').onclick=()=>objects?.resetProbe();
$('objectTrial').onchange=()=>{if(objects){objects.case=$('objectTrial').value;objects.invalidateHand();}};
$('objectRetryHand').onclick=()=>{closeFloating();objects?.restartHand();};
$('objectSaveProbe').onclick=()=>{
 if(!objects)return;
 const url=URL.createObjectURL(new Blob([JSON.stringify(objects.report(),null,2)],{type:'application/json'}));
 const link=document.createElement('a');link.href=url;link.download='mobile-ar-depth-check.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
};

function disposeObjects(){
 objectSerial++;objectPromise=null;objects?.dispose();objects=null;$('objectOverlay').hidden=true;
}

function openObjects(mode){
 if(state.mode!=='ar'||!renderer||objects||objectPromise)return;
 closeFloating();objectMode=mode;disposeActor();syncChrome();
 $('objectHint').textContent='正在准备物品场景';$('objectHandStatus').textContent='';$('objectAdd').disabled=true;
 for(const id of ['objectCancel','objectConfirm','objectSize','objectSizePanel'])$(id).hidden=true;
 $('objectCalibrate').disabled=true;
 $('objectProbeControls').hidden=mode!=='probe';$('objectTrial').value='air';
 const grabMode=mode==='probe'?'spatial':objectQuery.get('grab')==='attach'?'attach':'screen';
 $('objectGrabMode').value=grabMode;
 $('objectVirtualHand').setAttribute('aria-pressed',String(mode==='probe'));
 startupStatus.set('content','done','物品场景独立加载');
 const serial=++objectSerial;
 objectPromise=import('./objects/session.js').then(({ObjectSession})=>{
  if(serial!==objectSerial)return;
  objects=new ObjectSession(renderer.gl,mode==='probe',objectQuery.get('demo')==='cup'?'cup':null,grabMode);
 }).catch(error=>{if(serial===objectSerial)$('objectHint').textContent=`物品场景无法启动 · ${error.message}`;})
  .finally(()=>{if(serial===objectSerial)objectPromise=null;});
}
$('minimalStatus').onclick=()=>openSheet('startupDetails',$('minimalStatus'));
$('startupHistory').onclick=()=>openSheet('startupDetails',$('menuButton'));
$('closeStartupDetails').onclick=()=>closeFloating(null,true);
$('restartTracking').onclick=()=>{$('recenter').click();};
$('saveStartup').onclick=()=>{$('save').click();};
$('closeMenu').onclick=() =>closeFloating(null,true);
$('closeDetails').onclick=()=>closeFloating(null,true);
$('panelScrim').onclick=()=>closeFloating(null,true);
$('detailsButton').onclick=()=>{openSheet('details',$('menuButton'));updateDiagnostics();};
$('closeAppearance').onclick=()=>{closeFloating(null,true);};
$('appearance').addEventListener('toggle',()=>{
 if($('appearance').open){popupReturnFocus=$('appearance').querySelector('summary');closeFloating('appearance');}
 syncChrome();
});
$('loadHistory').onclick=()=>{closeFloating('assetLoad');$('assetLoad').hidden=false;$('assetLoad').open=true;popupReturnFocus=$('menuButton');syncChrome();};
document.addEventListener('keydown',e=>{
 const panel=floatingPanel();if(!panel)return;
 if(e.key==='Escape'){e.preventDefault();closeFloating(null,true);return;}
 if(e.key==='Tab'){
  const items=[...panel.querySelectorAll('button:not(:disabled),a[href],select,input,summary')].filter(node=>node.getClientRects().length);
  if(!items.length)return;
  const index=items.indexOf(document.activeElement);
  if(index<0||e.shiftKey&&index===0||!e.shiftKey&&index===items.length-1){e.preventDefault();(e.shiftKey?items.at(-1):items[0]).focus();}
 }
});
$('save').onclick=async()=>{
  const report={...updateDiagnostics(),sessionId:state.sessionId,startedAt:state.startedAt,events:state.events,returns:state.returns,createdAt:new Date().toISOString()};
  try{
    const response=await fetch(new URL('./report',import.meta.url),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(report)});
    if(!response.ok)throw new Error(`HTTP ${response.status}`);$('saveStatus').textContent='已保存到诊断服务。';$('startupSaveStatus').textContent='启动记录已保存。';
  }catch{
    const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'})),a=document.createElement('a');
    a.href=url;a.download='web-ar-test.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);$('saveStatus').textContent='已下载到当前设备。';$('startupSaveStatus').textContent='启动记录已下载。';
  }
};
let drag;
function pointSurface(e,moving=false){
 if(state.mode==='ar'&&objectMode){
  if(!moving&&!state.menuOpen&&!floatingPanel()){
   const rect=canvas.getBoundingClientRect();
   objects?.tap({x:(e.clientX-rect.left)/rect.width,y:(e.clientY-rect.top)/rect.height},performance.now());
  }
  return;
 }
 if(!canInteract()||placement.phase==='placed'||state.menuOpen)return;
 const rect=canvas.getBoundingClientRect(),screen={x:(e.clientX-rect.left)/rect.width,y:(e.clientY-rect.top)/rect.height};
 if(moving){
  if(placement.phase!=='preview')return;
  const result=placement.aim(activeReality(),screen);if(!result.hit)return;
  candidate={position:placement.previewPosition(),type:placement.plane.source};syncSurfaceUI();return;
 }
 const planes=[...discovery.planes];
 if(placement.plane){const index=planes.findIndex(p=>p.id===placement.plane.id);if(index>=0)planes.splice(index,1);planes.push(placement.plane);}
 const selection=pickSurface(activeReality(),planes,screen);
 if(!selectSurface(selection))setInstruction('这里还没有可选网格。请点击亮起的平面，或缓慢移动继续扫描。');
}
canvas.addEventListener('pointerdown',e=>{
 if(e.button!==0||e.isPrimary===false||drag)return;
 const rect=canvas.getBoundingClientRect(),screen={x:(e.clientX-rect.left)/rect.width,y:(e.clientY-rect.top)/rect.height};
 const onPlane=placement.phase==='preview'&&!!pickSurface(activeReality(),[placement.plane],screen);
 drag={id:e.pointerId,x:e.clientX,y:e.clientY,lastX:e.clientX,moved:false,planeId:onPlane?placement.plane.id:null};canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove',e=>{
 if(drag?.id!==e.pointerId)return;
 if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)>8)drag.moved=true;
 if(drag.moved){
  if(placement.phase==='preview'&&drag.planeId===placement.plane?.id)pointSurface(e,true);
  else if(state.mode==='preview'&&placement.phase==='placed')previewYaw+=(e.clientX-drag.lastX)*.01;
 }
 drag.lastX=e.clientX;
});
canvas.addEventListener('pointerup',e=>{
 if(drag?.id!==e.pointerId)return;
 if(!drag.moved||state.mode==='ar'&&objectMode)pointSurface(e);
 else if(placement.phase==='preview'&&drag.planeId===placement.plane?.id)pointSurface(e,true);
 drag=undefined;
});
canvas.addEventListener('pointercancel',e=>{if(drag?.id===e.pointerId)drag=undefined;});
canvas.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();const rect=canvas.getBoundingClientRect();pointSurface({clientX:rect.left+rect.width*.5,clientY:rect.top+rect.height*.65});}});
addEventListener('error',e=>{event('window-error',{message:e.message});});
addEventListener('unhandledrejection',e=>{event('unhandled-rejection',{message:String(e.reason)});});
canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();showError(new Error('GPU 上下文丢失，请重新加载。可先选择“流畅”画质再测试。'));});
addEventListener('pagehide',()=>{finishStartupBenchmark('left-page',true);disposeObjects();localPickSerial++;localCandidate?.abort();localEntry=null;clearInterval(loadTraceTimer);clearInterval(startupTicker);actor?.dispose();pendingSource?.abort();assetLoading.dispose();startupLoading.dispose();if(state.mode==='ar')window.XR8?.stop();});
$('assetLoad').addEventListener('toggle',()=>{
 if($('assetLoad').open){closeFloating('assetLoad');popupReturnFocus=$('menuButton');}
 else if(assetComplete)$('assetLoad').hidden=true;
 syncChrome();
});
document.addEventListener('visibilitychange',()=>{actor?.suspend();objects?.pause(performance.now());resetDisplayPose('visibility-change');if(state.mode!=='ar')return;if(document.hidden){startupStatus.pause();window.XR8?.pause();}else{startupStatus.resume();window.XR8?.resume();}renderStartupStatus(true);});
async function bootstrap(){
  window.arPrototype={state,startAR,preview,place,updateDiagnostics,get startup(){return startupStatus.snapshot();},get catalog(){return contentCatalog;},get candidate(){return candidate;},get actor(){return actor;},get placement(){return placement;},get surfaces(){return discovery.planes;},get previewReality(){return previewReality;},get previewYaw(){return previewYaw;},set previewYaw(v){previewYaw=v;},get objects(){return objects?.report();}};
  if(objectMode){
   $('welcome').querySelector('h1').textContent=objectMode==='probe'?'空间抓取对照':'桌上物品 AR';
   $('welcome').querySelector('.intro').textContent=objectMode==='probe'?'摆好对照球，在空间接触模式里验证两种抓取距离。':'点网格摆放物品，把食指准星移到物品上，再捏合抓取。';
  }
  startupLoading.update('catalog',{detail:'正在连接内容服务，等待内容列表…'});
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);let catalog;
  try{catalog=await loadContentCatalog((url,options)=>fetch(url,{...options,signal:controller.signal}));
   startupLoading.update('catalog',{state:'done',detail:`已读取 ${catalog.items.length} 项内容`});
  }catch(error){catalog=fallbackCatalog();state.catalogError=error.message;
   startupLoading.update('catalog',{state:'error',detail:'在线内容列表暂不可用，仍可打开本地 .gsseq 序列或 FTC。'});
  }finally{clearTimeout(timer);}
  const selectedLocal=localEntry&&state.content===localEntry.id;
  contentCatalog=catalog;if(localEntry)contentCatalog.items.push(localEntry);
  state.content=selectedLocal?localEntry.id:selectCatalogItem(contentCatalog,new URLSearchParams(location.search).get('content')).id;
  $('startupLoad').open=false;populateContentPicker();$('preview').disabled=false;
  if(!selectedLocal)contentChanged();environment();syncChrome();
  if(mobile&&isSecureContext)warmEngine().catch(()=>{});
  startLoadTrace();
  updateDiagnostics();
}
bootstrap().catch(showError);
