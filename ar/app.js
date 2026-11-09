import {CubeRenderer,cameraView,lookAt,perspective} from './gl-renderer.js';
import {SurfacePlacement,surfaceKinds} from './surfaces.js';
import {AssetSource} from './asset-source.js';
import {ActorPlayer} from './actor.js';
import {PoseStabilizer} from './pose-stabilizer.js';
import {loadContentCatalog,selectCatalogItem} from './content.js';
import {LoadProgress} from './load-progress.js';
const $=id=>document.getElementById(id),canvas=$('camera');
const assetSteps=[['config','读取配置'],['download','下载素材'],['decode','解码素材'],['render','准备画面']];
const assetLoading=new LoadProgress($('assetProgress'),assetSteps);
const startupLoading=new LoadProgress($('startupProgress'),[['catalog','读取内容列表']]);
const mobile=/Android|iPhone|iPad/i.test(navigator.userAgent)||matchMedia('(pointer:coarse)').matches;
const state={phase:'idle',mode:'none',tracking:'NOT_STARTED',reason:'',cameraStatus:'',
  size:.3,anchor:null,placementType:null,hitType:null,camera:null,fps:0,frames:0,
  engine:'@8thwall/engine-binary@1.0.0',secure:isSecureContext,sessionId:globalThis.crypto?.randomUUID?.()||String(Date.now()),
  startedAt:null,error:null,returns:[],events:[],poseDistance:0,build:'2026-11-09-surface-placement-v1',
  groundOffset:0,groundReason:null,rawHitTypes:[],rawHitCount:0,recenters:0,normalForMs:0,
  content:null,baseHeight:1.6,height:1.6,actorScale:1,yaw:0,quality:'mobile',actor:null,
  calibrating:false,groundCalibrations:0,uiCollapsed:false,renderCamera:null,renderReady:false};
const stabilizer=new PoseStabilizer('standard');state.stabilization=stabilizer.metrics;
const placement=new SurfacePlacement();
Object.defineProperties(state,{anchor:{get:()=>placement.anchor,enumerable:true},placementType:{get:()=>placement.anchor?placement.plane?.source:null,enumerable:true}});
let contentCatalog=null,renderer,actor,actorContentId=null,latestReality,candidate,firstPose,placementCamera,starting=false,previewFrame=0,previewYaw=.2;
let previousFrame=performance.now(),fpsTime=previousFrame,fpsFrames=0,lastHitCheck=0,lastDiagnostics=0;
let pendingEngine=null,startupTimer,normalSince=0,resumeAfterGroundFit=false,previewLayout=null;
let pendingSource=null,unsubscribePending=null,engineWarmup=null;
state.sessionStarts=0;state.surface=placement.snapshot();
const currentContent=()=>contentCatalog?.items.find(item=>item.id===state.content);
const is4DGS=()=>currentContent()?.type==='4dgs';
const event=(type,detail={})=>{
  state.events.push({time:new Date().toISOString(),type,...detail});if(state.events.length>100)state.events.shift();
};
const setInstruction=(text,ready=false)=>{
  if($('instruction').textContent!==text)$('instruction').textContent=text;
  if(setInstruction.ready!==ready){$('trackingDot').style.background=ready?'#c3ed9c':'#d6ad64';setInstruction.ready=ready;}
};
function setUICollapsed(collapsed){
  state.uiCollapsed=!!collapsed;document.body.classList.toggle('ui-collapsed',state.uiCollapsed);
  $('uiToggle').textContent=state.uiCollapsed?'展开控制':'收起界面';$('uiToggle').setAttribute('aria-expanded',String(!state.uiCollapsed));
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
  if(state.mode==='ar'){try{window.XR8?.stop();}catch{}state.mode='none';}
  const message=error?.message||String(error);state.error=message;state.phase='error';event('error',{message});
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
  const summary={phase:state.phase,mode:state.mode,secureContext:isSecureContext,engine:state.engine,
    build:state.build,surface:placement.snapshot(),sessionStarts:state.sessionStarts,groundSource:'地面为引擎估计，其他表面为手动对齐',groundOffsetMeters:state.groundOffset,
    manualGroundCalibrations:state.groundCalibrations,calibrating:state.calibrating,
    uiCollapsed:state.uiCollapsed,renderReady:state.renderReady,stabilization:state.stabilization,renderCamera:state.renderCamera,
    groundReason:state.groundReason,rawHitTypes:state.rawHitTypes,rawHitCount:state.rawHitCount,normalForMs:state.normalForMs,recenters:state.recenters,
    tracking:state.tracking,trackingReason:state.reason,cameraStatus:state.cameraStatus,
    fps:state.fps,frames:state.frames,hitType:state.hitType,placementType:state.placementType,
    content:state.content,contentType:currentContent()?.type,cubeSizeMeters:state.size,actorScale:state.actorScale,baseHeightMeters:state.baseHeight,displayHeightMeters:state.height,yawDegrees:state.yaw,quality:state.quality,actor:state.actor,anchor:state.anchor,camera:state.camera,
    estimatedCameraTravelMeters:+state.poseDistance.toFixed(3),returnMarks:state.returns.length,
    canvas:[canvas.width,canvas.height],userAgent:navigator.userAgent,error:state.error};
  $('diagnostics').textContent=JSON.stringify(summary,null,2);return summary;
}
function loadEngine(){
  if(pendingEngine)return pendingEngine;
  pendingEngine=new Promise((resolve,reject)=>{
    if(window.XR8){resolve(window.XR8);return;}
    const script=document.createElement('script'),timer=setTimeout(()=>reject(new Error('AR 引擎加载超时，请检查连接后重试。')),60000);
    const done=()=>{if(window.XR8){clearTimeout(timer);resolve(window.XR8);}};
    window.addEventListener('xrloaded',done,{once:true});
    script.src=new URL('./vendor/xr/xr.js',import.meta.url).href;script.async=true;script.dataset.preloadChunks='slam';
    script.onload=done;script.onerror=()=>{clearTimeout(timer);reject(new Error('无法加载本机的 8th Wall 引擎。'));};
    document.head.append(script);
  });return pendingEngine;
}
function warmEngine(){
 if(!engineWarmup)engineWarmup=loadEngine().then(async XR8=>{await XR8.loadChunk('slam');return XR8;}).catch(error=>{engineWarmup=null;pendingEngine=null;throw error;});
 return engineWarmup;
}
function assetProgress(progress){
 $('assetStatus').textContent=progress.detail;
 if(progress.stage==='error')assetLoading.fail(progress.detail);
 else if(progress.stage==='ready'){$('assetLoad').open=false;previewLayout=null;}
 else assetLoading.update(progress.stage,progress);
}
function startAssetSource(){
 const content=currentContent();if(content?.type!=='4dgs')return null;
 if(pendingSource?.content.id===content.id)return pendingSource;
 pendingSource?.abort();unsubscribePending?.();assetLoading.reset(assetSteps);
 pendingSource=new AssetSource(content);$('assetLoad').hidden=false;$('assetLoad').open=false;
 unsubscribePending=pendingSource.subscribe(assetProgress);return pendingSource;
}
const canInteract=()=>state.mode==='preview'||state.renderReady;
const activeReality=()=>state.mode==='preview'?{position:{x:0,y:1,z:1},rotation:{x:-Math.sin(Math.PI/8),y:0,z:0,w:Math.cos(Math.PI/8)},intrinsics:perspective(1)}:
 latestReality&&{...latestReality,...(state.renderCamera||{})};
function syncSurfaceUI(){
 const choosing=placement.phase==='choose',placed=placement.phase==='placed',manual=placement.kind!=='floor';
 state.surface=placement.snapshot();$('surface').value=placement.kind;
 $('selectSurface').hidden=!choosing;$('selectSurface').disabled=!canInteract()||!placement.plane||!candidate;
 $('changeSurface').hidden=choosing;$('surfaceAlignment').hidden=!choosing||!manual;
 $('objectAlignmentRow').hidden=!manual;$('objectAlignment').value=placement.alignment;
 $('place').hidden=placement.phase!=='preview';$('place').disabled=placement.phase!=='preview'||!candidate||!canInteract()||(is4DGS()&&!actor?.metrics.ready);
 $('fitGround').hidden=!placed;$('fitGround').disabled=!canInteract();$('reset').disabled=!placed;$('markReturn').disabled=!placed||state.mode!=='ar';
 $('surfaceSource').textContent=(manual?(placement.plane?.reference==='FEATURE_POINT'?'特征点参考 · 手动对齐平面':'手动对齐 · 不是自动表面识别'):'引擎估计地面')+' · '+(choosing?'选好位置后锁定':placed?'已固定世界位置':'表面已锁定，点画面调整落点');
 for(const [field,id,format] of [['distance','surfaceDistance',v=>v.toFixed(2)+' m'],['lift','surfaceLift',v=>Math.round(v*100)+' cm'],['tilt','surfaceTilt',v=>Math.round(v)+'°'],['heading','surfaceHeading',v=>Math.round(v)+'°']]){
  $(id).value=String(placement.settings[field]);$(id+'Value').textContent=format(placement.settings[field]);
 }
}
function chooseSurface(kind){
 closeGroundFit();placement.reset(kind);setGroundOffset(0);candidate=null;placementCamera=null;
 state.phase=state.mode==='preview'?'preview':'choosing-surface';
 if(canInteract())placement.seed(activeReality());previewLayout=null;lastHitCheck=0;
 if(is4DGS())setActorScale(kind==='floor'?1:.2);
 $('surfaceAlignment').open=kind!=='floor';syncSurfaceUI();event('select-surface',{kind});
}
function updateHit(now){
 if(placement.phase==='placed'||now-lastHitCheck<100)return;lastHitCheck=now;
 if(!canInteract()){candidate=null;syncSurfaceUI();setInstruction('对准一块有纹理的区域，原地小幅左右平移即可，无需绕行。');return;}
 const result=placement.phase==='preview'&&placement.target?{hit:{position:placement.previewPosition(),type:placement.plane.source},reason:null}:placement.aim(activeReality());
 candidate=result.hit;state.groundReason=result.reason;state.hitType=candidate?.type||null;
 $('trackingSummary').textContent=state.mode==='preview'?'交互预览 · 不含真实空间追踪':'定位已就绪 · '+surfaceKinds[placement.kind].name;
 if(candidate)setInstruction(placement.phase==='choose'?(placement.kind==='floor'?'对准落点，点“锁定这个表面”。':'点击画面选位置，调节参考网格贴合表面，再锁定。'):'点击或拖动画面调整落点，确认预览后点“放在这里”。',true);
 else setInstruction(placement.kind==='floor'?'请略向下对准近处有纹理的区域。':'尚未对齐表面，点击画面重新选择位置，或调整前后距离。');
 syncSurfaceUI();
}
function onReality(reality){
  if(!reality?.position||!reality?.rotation||reality.intrinsics?.length!==16)return;
  latestReality=reality;const now=performance.now();
  const next=reality.trackingStatus||'LIMITED',reason=reality.trackingReason||'';
  const previousTracking=state.tracking;
  if(next!==state.tracking||reason!==state.reason){state.tracking=next;state.reason=reason;event('tracking',{status:next,reason});}
  if(next==='NORMAL'){normalSince||=now;state.normalForMs=Math.round(now-normalSince);}else{normalSince=0;state.normalForMs=0;}
  state.camera={position:{...reality.position},rotation:{...reality.rotation}};
  if(next!=='NORMAL'&&previousTracking==='NORMAL')stabilizer.reset('tracking-lost');
  state.renderCamera=next==='NORMAL'?stabilizer.update(state.camera,now):null;
  state.renderReady=next==='NORMAL'&&state.normalForMs>=500&&!!state.renderCamera;
  if(!state.renderReady){candidate=null;$('place').disabled=true;}
  const minimal=next!=='NORMAL'?'追踪受限':!state.renderReady?'定位恢复中':'追踪正常';
  if($('minimalStatus').textContent!==minimal)$('minimalStatus').textContent=minimal;
  $('minimalStatus').dataset.ready=String(state.renderReady);
  firstPose||={...reality.position};state.poseDistance=Math.hypot(reality.position.x-firstPose.x,reality.position.y-firstPose.y,reality.position.z-firstPose.z);
  state.frames++;fpsFrames++;
  if(now-fpsTime>1000){state.fps=+(fpsFrames*1000/(now-fpsTime)).toFixed(1);fpsFrames=0;fpsTime=now;$('fps').textContent=`${Math.round(state.fps)} FPS`;}
  if(state.anchor){
    $('fitGround').disabled=!state.renderReady||(is4DGS()&&!actor?.metrics.ready);
    $('trackingSummary').textContent=state.renderReady?'定位正常 · 已固定在'+surfaceKinds[placement.kind].name:'空间定位恢复中 · 内容暂时隐藏';
    setInstruction(state.renderReady?(state.calibrating?'调节贴面距离，让参考点贴合实际表面。':'内容已固定。可调整位置、重新选面，或收起界面观看。'):'追踪恢复中，内容暂时隐藏。请转回刚才的纹理区域，无需重新绕行。',state.renderReady);
  }else updateHit(now);
  if(now-lastDiagnostics>1000){lastDiagnostics=now;updateDiagnostics();}
}
async function startAR(){
  if(state.mode==='ar'){$('welcome').hidden=true;$('controls').hidden=false;state.menuOpen=false;$('uiToggle').hidden=false;return;}
  if(starting||!contentCatalog)return;starting=true;$('start').disabled=true;$('errorPanel').hidden=true;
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
    document.body.classList.add('starting-ar');startAssetSource();
    const engineReady=warmEngine();engineReady.catch(()=>{});
    const permissions=await Promise.all(requests);
    if(permissions.some(p=>p!=='granted'))throw new Error('需要运动传感器权限才能进行空间追踪，请允许后重试。');
    startupLoading.update('permissions',{state:'done',detail:'运动权限已确认'});
    $('environment').textContent='正在从本机加载空间追踪引擎…';
    startupLoading.update('engine',{detail:'正在加载引擎脚本…'});
    const XR8=await engineReady;
    startupLoading.update('engine',{state:'done',detail:'空间追踪引擎已就绪'});
    state.phase='requesting-camera';$('environment').textContent='正在打开后置相机，请允许网站和系统的相机访问。';
    startupLoading.update('camera',{detail:'正在打开后置相机，请确认相机权限…'});
    startupTimer=setTimeout(()=>{
      if(state.mode!=='ar'){
        try{XR8.stop();}catch{}
        showError(new Error('相机启动超时。请检查 Chrome / Safari 的系统相机权限和网站相机权限，关闭占用相机的应用后重新加载。'));
      }
    },30000);
    XR8.clearCameraPipelineModules();
    XR8.XrController.configure({disableWorldTracking:false,enableWorldPoints:false,enableLighting:false,scale:'absolute'});
    XR8.addCameraPipelineModules([
      XR8.GlTextureRenderer.pipelineModule(),
      XR8.XrController.pipelineModule(),
      {
        name:'ground-4dgs-prototype',
        onStart:({GLctx})=>{
          clearTimeout(startupTimer);
          startupLoading.update('camera',{state:'done',detail:'相机已开启'});$('startupLoad').open=false;
          state.mode='ar';state.menuOpen=false;placement.reset();renderer=new CubeRenderer(GLctx);ensureActor();state.phase='scanning';state.startedAt=new Date().toISOString();state.sessionStarts++;
          state.error=null;latestReality=null;firstPose=null;
          state.frames=0;state.fps=0;fpsFrames=0;fpsTime=performance.now();normalSince=0;
          resetDisplayPose('started');
          XR8.XrController.updateCameraProjectionMatrix({origin:{x:0,y:1.5,z:0},facing:{x:0,y:0,z:0,w:1}});
          $('welcome').hidden=true;$('controls').hidden=false;$('modeBadge').textContent='AR · 真实相机与空间追踪';
          $('assetLoad').open=!!actor&&!actor.metrics.ready;
          document.body.classList.remove('starting-ar');$('closeCamera').hidden=false;$('sessionHint').hidden=false;syncSurfaceUI();
          $('preview').hidden=true;
          $('credit').hidden=false;event('started');starting=false;
          $('uiToggle').hidden=false;
        },
        onCameraStatusChange:({status})=>{state.cameraStatus=status;event('camera',{status});if(status==='failed')showError(new Error('无法开启相机，请检查相机权限或是否被其他应用占用。'));},
        onUpdate:({processCpuResult})=>onReality(processCpuResult?.reality),
        onRender:()=>{
          if(!renderer||!latestReality||!state.renderReady){actor?.suspend();return;}
          const view=cameraView(state.renderCamera.position,state.renderCamera.rotation);
          renderScene(new Float32Array(latestReality.intrinsics),view,{anchor:state.anchor,hit:candidate});
        },
        onException:error=>showError(error),
        onPaused:()=>{resetDisplayPose('paused');event('paused');},onResume:()=>{resetDisplayPose('resumed');event('resumed');},
        onDeviceOrientationChange:()=>resetDisplayPose('orientation-change'),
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
  placementCamera=state.camera?structuredClone(state.camera):null;
  state.phase='placed';candidate=null;syncSurfaceUI();event('placed',{position:state.anchor,type:state.placementType,size:state.size,surface:placement.snapshot()});
  updateDiagnostics();
}
function preview(){
  if(state.mode==='ar'){startAR();return;}
  state.mode='preview';state.phase='preview';$('welcome').hidden=true;$('controls').hidden=false;
  $('trackingSummary').textContent='桌面预览 · 不含真实空间追踪';$('recenter').disabled=true;
  $('modeBadge').textContent='桌面预览 · 没有相机、地面检测或空间追踪';$('credit').hidden=false;
  $('uiToggle').hidden=false;$('minimalStatus').textContent='桌面预览 · 无空间追踪';$('minimalStatus').dataset.ready='false';previewLayout=null;
  placement.reset();placement.seed(activeReality());syncSurfaceUI();
  setInstruction('拖动检查当前内容的各个方向。真实落地与绕行请用手机 AR。');
  const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:true,preserveDrawingBuffer:false});
  if(!gl){showError(new Error('无法创建 WebGL2，请启用硬件加速。'));return;}
  disposeActor();renderer?.dispose();renderer=new CubeRenderer(gl);ensureActor();
  const tick=()=>{
    if(state.mode!=='preview')return;
    updateHit(performance.now());
    const show4DGS=is4DGS(),baseHeight=state.baseHeight*(placement.kind==='floor'?1:.25),origin=placement.plane?.origin||{x:0,y:0,z:0};
    // Collapsing UI must not move the character or change the preview camera.
    if(!previewLayout||(!state.uiCollapsed&&(previewLayout.width!==innerWidth||previewLayout.height!==innerHeight))){
      previewLayout={top:($('assetLoad').hidden?$('assetStatus'):$('assetLoad')).getBoundingClientRect().bottom+20,bottom:$('controls').getBoundingClientRect().top-20,width:innerWidth,height:innerHeight};
    }
    const {top,bottom}=previewLayout;
    const available=Math.max(.2,(bottom-top)/innerHeight),distance=show4DGS?Math.max(baseHeight*2.6,baseHeight*1.15/(2*Math.tan(24*Math.PI/180)*available)):1.5;
    const eye=[origin.x+Math.sin(previewYaw)*distance,origin.y+(show4DGS?baseHeight*.7:.85),origin.z+Math.cos(previewYaw)*distance];
    const projection=perspective(canvas.width/canvas.height);if(show4DGS)projection[9]=2*((top+bottom)/2)/innerHeight-1;
    renderScene(projection,lookAt(eye,[origin.x,origin.y+(show4DGS?baseHeight*.5:.15),origin.z]),{preview:true});
    previewFrame=requestAnimationFrame(tick);
  };tick();event('preview');updateDiagnostics();
}
function disposeActor(clearSource=true){
  actor?.dispose();actor=null;actorContentId=null;state.actor=null;
  if(clearSource){pendingSource?.abort();pendingSource=null;unsubscribePending?.();unsubscribePending=null;}
  assetLoading.reset(assetSteps);$('assetLoad').hidden=true;
}
function ensureActor(){
  const content=currentContent();
  if(content?.type!=='4dgs'||!renderer)return;
  if(actor&&actorContentId===content.id)return;
  const source=pendingSource?.content.id===content.id?pendingSource:null;
  if(pendingSource&&!source){pendingSource.abort();pendingSource=null;}
  disposeActor(false);actorContentId=content.id;
  $('assetLoad').hidden=false;$('assetLoad').open=$('welcome').hidden;
  unsubscribePending?.();unsubscribePending=null;pendingSource=null;
  actor=new ActorPlayer(renderer.gl,assetProgress);state.actor=actor.metrics;
  actor.renderer.sortHz=state.quality==='fast'?24:state.quality==='high'?60:30;actor.load(content,source);
}
function renderScene(projection,view,{preview=false}={}){
  const anchor=placement.anchor||placement.previewPosition(),ghost=!placement.anchor;
  const show=state.mode!=='ar'||!state.menuOpen;
  renderer.draw(projection,view,{anchor:show?anchor:null,hit:show?candidate:null,size:state.size,yaw:state.yaw*Math.PI/180,preview,
   showCube:currentContent()?.type==='cube',groundGuide:state.calibrating,surface:placement.plane,alignment:placement.alignment,surfaceGuide:show&&placement.phase!=='placed',ghost});
  if(show&&is4DGS()&&anchor)actor?.draw(projection,view,anchor,state.height,state.yaw*Math.PI/180,performance.now(),placement.plane,placement.alignment,ghost?.55:1);
  else actor?.suspend();
}
function contentChanged(){
  closeGroundFit();
  if(!is4DGS()||actorContentId!==state.content)disposeActor();
  state.baseHeight=currentContent()?.defaultHeight||1.6;setActorScale(1);previewLayout=null;
  $('content').value=state.content;$('cubeOptions').hidden=currentContent()?.type!=='cube';$('humanOptions').hidden=!is4DGS();
  $('scaleControls').hidden=!is4DGS();
  $('assetStatus').hidden=!is4DGS();$('playback').hidden=!is4DGS();$('playback').textContent='暂停内容';
  if(!actor)$('assetStatus').textContent='开始后准备所选内容';
  ensureActor();actor?.suspend();lastHitCheck=0;event('content',{content:state.content});
  if(starting&&!renderer)startAssetSource();
  if(placement.phase==='placed'){placement.move();state.phase='previewing-placement';}syncSurfaceUI();
}
$('content').onchange=e=>{state.content=e.target.value;contentChanged();};
function setActorScale(value){
  if(!Number.isFinite(value))return;
  state.actorScale=Math.round(Math.max(.1,Math.min(5,value))*100)/100;
  state.height=+(state.baseHeight*state.actorScale).toFixed(3);
  $('actorScale').value=String(state.actorScale);
  $('scaleValue').textContent=`${state.actorScale.toFixed(2)}× · ${state.height.toFixed(2)} m`;
  $('actorScale').setAttribute('aria-valuetext',`${state.actorScale.toFixed(2)} 倍，显示高度 ${state.height.toFixed(2)} 米`);
}
$('actorScale').oninput=e=>setActorScale(Number(e.target.value));
$('actorScale').onchange=()=>{event('actor-scale',{scale:state.actorScale,displayHeightMeters:state.height});updateDiagnostics();};
$('scaleReset').onclick=()=>{setActorScale(1);event('actor-scale-reset');updateDiagnostics();};
setActorScale(1);
$('yaw').oninput=e=>{state.yaw=Number(e.target.value);$('yawValue').textContent=`${state.yaw}°`;};
$('playback').onclick=()=>{if(!actor)return;actor.playing=!actor.playing;$('playback').textContent=actor.playing?'暂停内容':'播放内容';};
$('quality').onchange=e=>{state.quality=e.target.value;if(actor)actor.renderer.sortHz=state.quality==='fast'?24:state.quality==='high'?60:30;resize();event('quality',{quality:state.quality});};
$('stabilization').onchange=e=>{stabilizer.setMode(e.target.value);state.renderCamera=null;state.renderReady=false;event('stabilization',{mode:e.target.value});};
$('uiToggle').onclick=()=>setUICollapsed(!state.uiCollapsed);
$('start').onclick=startAR;$('preview').onclick=preview;$('place').onclick=place;
$('retry').onclick=()=>location.reload();
$('stop').onclick=()=>{
 closeGroundFit();setUICollapsed(false);state.menuOpen=true;$('welcome').hidden=false;$('controls').hidden=true;$('uiToggle').hidden=true;
 $('sessionHint').hidden=state.mode!=='ar';$('closeCamera').hidden=state.mode!=='ar';environment();
 if(state.mode==='preview'){cancelAnimationFrame(previewFrame);state.mode='none';disposeActor();renderer?.dispose();renderer=null;}
 event('return-to-menu',{trackingKept:state.mode==='ar'});
};
$('closeCamera').onclick=()=>{
 if(state.mode==='ar')window.XR8?.stop();state.mode='none';state.menuOpen=false;latestReality=null;state.camera=null;placement.reset();candidate=null;
 disposeActor();renderer?.dispose();renderer=null;resetDisplayPose('camera-closed');
 $('closeCamera').hidden=true;$('sessionHint').hidden=true;$('preview').hidden=false;$('start').innerHTML='开始 AR <span>↗</span>';$('modeBadge').textContent='待开始 · 相机已关闭';environment();syncSurfaceUI();event('camera-closed');
};
function resetPlacement(){closeGroundFit();placement.reset();candidate=null;state.phase='scanning';placementCamera=null;syncSurfaceUI();}
$('reset').onclick=()=>{closeGroundFit();placement.move();state.phase='previewing-placement';candidate=placement.target?{position:placement.previewPosition(),type:placement.plane.source}:null;syncSurfaceUI();event('move-on-surface');};
$('surface').onchange=e=>chooseSurface(e.target.value);
$('changeSurface').onclick=()=>chooseSurface(placement.kind);
$('selectSurface').onclick=()=>{if(!canInteract()||!candidate||!placement.lock())return;state.phase='previewing-placement';syncSurfaceUI();lastHitCheck=0;event('surface-locked',{surface:placement.snapshot()});};
$('objectAlignment').onchange=e=>{placement.alignment=e.target.value;syncSurfaceUI();event('surface-alignment',{alignment:placement.alignment});};
for(const [id,field] of [['surfaceDistance','distance'],['surfaceLift','lift'],['surfaceTilt','tilt'],['surfaceHeading','heading']])$(id).oninput=e=>{
 placement.configure({[field]:Number(e.target.value)});lastHitCheck=0;candidate=null;syncSurfaceUI();
};
$('recenter').onclick=()=>{
  if(state.mode!=='ar')return;
  resetPlacement();setGroundOffset(0);resetDisplayPose('recenter');state.tracking='LIMITED';latestReality=null;firstPose=null;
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
  resumeAfterGroundFit=false;if(actor)$('playback').textContent=actor.playing?'暂停内容':'播放内容';
  actor?.suspend();event('ground-fit-closed',{meters:state.groundOffset});updateDiagnostics();
}
$('fitGround').onclick=()=>{
  if(!state.anchor||!canInteract()||(is4DGS()&&!actor?.metrics.ready))return;
  if(state.calibrating){closeGroundFit();return;}
  state.calibrating=true;state.groundCalibrations++;resumeAfterGroundFit=!!actor?.playing;
  if(actor){actor.playing=false;if(is4DGS())actor.seek(actor.config?.groundingTime??1);}
  $('groundFit').hidden=false;$('actorControls').hidden=true;
  $('fitGround').setAttribute('aria-expanded','true');
  $('groundFitHint').textContent=(is4DGS()?'已暂停在参考动作。':'')+'向内或向外微调接触点，使它贴合表面；朝向保持不变。';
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
$('detailsButton').onclick=()=>{$('details').hidden=!$('details').hidden;$('detailsButton').setAttribute('aria-expanded',String(!$('details').hidden));updateDiagnostics();};
$('save').onclick=async()=>{
  const report={...updateDiagnostics(),sessionId:state.sessionId,startedAt:state.startedAt,events:state.events,returns:state.returns,createdAt:new Date().toISOString()};
  try{
    const response=await fetch(new URL('./report',import.meta.url),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(report)});
    if(!response.ok)throw new Error(`HTTP ${response.status}`);$('saveStatus').textContent='已保存到诊断服务。';
  }catch{
    const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'})),a=document.createElement('a');
    a.href=url;a.download='web-ar-test.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);$('saveStatus').textContent='已下载到当前设备。';
  }
};
let drag;
function pointSurface(e){
 if(state.mode!=='ar'||!canInteract()||placement.phase==='placed'||state.menuOpen)return;
 const rect=canvas.getBoundingClientRect(),screen={x:(e.clientX-rect.left)/rect.width,y:(e.clientY-rect.top)/rect.height};
 if(placement.phase==='choose'&&placement.kind!=='floor'){
  try{screen.referencePoint=window.XR8?.XrController.hitTest?.(screen.x,screen.y,['FEATURE_POINT'])?.[0]?.position||null;}
  catch(error){event('surface-reference-unavailable',{message:error.message});}
 }
 if(placement.phase==='choose')placement.selectPoint(activeReality(),screen);
 else placement.aim(activeReality(),screen);
 candidate=placement.target?{position:placement.previewPosition(),type:placement.plane.source}:null;lastHitCheck=performance.now();syncSurfaceUI();
}
canvas.addEventListener('pointerdown',e=>{if(state.mode==='preview'){drag=e.clientX;canvas.setPointerCapture(e.pointerId);}else if(state.mode==='ar'){drag=e.pointerId;canvas.setPointerCapture(e.pointerId);pointSurface(e);}});
canvas.addEventListener('pointermove',e=>{if(drag!==undefined&&state.mode==='preview'){previewYaw+=(e.clientX-drag)*.01;drag=e.clientX;}else if(state.mode==='ar'&&drag===e.pointerId&&placement.phase==='preview')pointSurface(e);});
canvas.addEventListener('pointerup',()=>{drag=undefined;});canvas.addEventListener('pointercancel',()=>{drag=undefined;});
addEventListener('error',e=>{event('window-error',{message:e.message});});
addEventListener('unhandledrejection',e=>{event('unhandled-rejection',{message:String(e.reason)});});
canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();showError(new Error('GPU 上下文丢失，请重新加载。可先选择“流畅”画质再测试。'));});
addEventListener('pagehide',()=>{actor?.dispose();pendingSource?.abort();assetLoading.dispose();startupLoading.dispose();if(state.mode==='ar')window.XR8?.stop();});
$('assetLoad').addEventListener('toggle',()=>{previewLayout=null;});
document.addEventListener('visibilitychange',()=>{actor?.suspend();resetDisplayPose('visibility-change');if(state.mode!=='ar')return;if(document.hidden)window.XR8?.pause();else window.XR8?.resume();});
async function bootstrap(){
  startupLoading.update('catalog',{detail:'正在连接内容服务，等待内容列表…'});
  contentCatalog=await loadContentCatalog();
  startupLoading.update('catalog',{state:'done',detail:`已读取 ${contentCatalog.items.length} 项内容`});$('startupLoad').open=false;
  state.content=selectCatalogItem(contentCatalog,new URLSearchParams(location.search).get('content')).id;
  const select=$('content');select.replaceChildren();
  for(const item of contentCatalog.items){
    const option=document.createElement('option');option.value=item.id;option.textContent=item.name;select.append(option);
  }
  select.disabled=false;$('preview').disabled=false;
  contentChanged();environment();
  window.arPrototype={state,startAR,preview,place,updateDiagnostics,get catalog(){return contentCatalog;},get candidate(){return candidate;},get actor(){return actor;},get placement(){return placement;},get previewYaw(){return previewYaw;},set previewYaw(v){previewYaw=v;}};
  if(mobile&&isSecureContext)warmEngine().catch(()=>{});
  updateDiagnostics();
}
bootstrap().catch(showError);
