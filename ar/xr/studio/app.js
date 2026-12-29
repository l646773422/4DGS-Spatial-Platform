import R from '../../vendor/objects/rapier.js';
import {loadContentCatalog} from '../../content.js';
import {inspectLocalPlySequence} from '../../ply-sequence-source.js';
import {XRObjectRenderer} from '../objects/renderer.js';
import {XRObjectScene} from '../objects/scene.js';
import {ShowAudio} from '../objects/show-audio.js';
import {DesktopTarget,fitDesktopSize} from '../objects/stage/desktop-target.js';
import * as optics from '../objects/stage/optics-v2.js';
import {validateIntro} from '../objects/stage/opening.js';
import {introFragment,readIntroLink} from '../objects/stage/intro-link.js';
import {Vector3} from '../../vendor/three/build/three.module.min.js';
import {CameraRig,shots} from './camera.js';
import {Capture} from './capture.js';
import {headsetLink} from '../review/links.js';

const $=id=>document.getElementById(id);
const param=new URLSearchParams(location.search);
const requestLocal=param.get('content')==='local-3dgs-sequence';
const canvas=$('output'),audio=new ShowAudio();
const pressed=(id,value)=>$(id).setAttribute('aria-pressed',String(value));
const text=(id,s)=>{if($(id).textContent!==s)$(id).textContent=s;};
const pad=n=>String(n).padStart(2,'0');
const ms=s=>pad(Math.floor(s/60))+':'+pad(Math.floor(s)%60)+'.'+pad(Math.floor(s*100)%100);
const progress=el=>el.style.setProperty('--progress',(el.value-el.min)/(el.max-el.min)*100+'%');
let serial=0,session,sets,actors,rig,noticeTimeout,checkpoint,loadingId=0;
function notice(message='',duration=0){
 clearTimeout(noticeTimeout);text('notice',message);
 if(duration)noticeTimeout=setTimeout(()=>notice(),duration);
}
function error(e){
 if(e?.name==='AbortError')return;
 console.error(e);notice(e?.message||String(e),5000);
}
function fatal(e){
 if(e?.name==='AbortError')return;
 console.error(e);
 notice(e.message);$('restore').hidden=false;text('live','已停止');
}
const capture=new Capture(canvas,audio,(recording,draining)=>{
 pressed('record',recording);
 $('record').lastChild.nodeValue=draining?'保存中':recording?'停止':'录制';
},error);
const director=()=>session?.scene.director;
const actor=()=>session?.renderer.motions.get(session.scene.motions[0]?.token);
function diagnostics(){
 if(!session)return null;
 const {target,renderer,scene,intervals}=session;
 const detail=renderer.diagnosticsSnapshot();
 const {stage,ledger}=detail;
 const samples=intervals.slice().sort((a,b)=>a-b);
 const p=f=>samples[Math.ceil(f*samples.length)-1]??0;
 const op=scene.director?.opening;
 return {stage,ledger,adaptive:detail.adaptive,opening:op?.state,phase:op?.active?'revealing':scene.display.phase,status:scene.stageStatus,
  frame:session.frameId,reusedFrames:session.reusedFrames??0,model:scene.motions[0]?.entry.id,hdr:target.hdr,
  width:canvas.width,height:canvas.height,intervals:samples.length,
  fps:samples.length*1000/(samples.reduce((a,b)=>a+b,0)||1),p50:p(.5),p95:p(.95),p99:p(.99)};
}
function hud(s,now){
 const {scene}=s,d=scene.director,m=actor()?.metrics;
 if(!d)return;
 const op=d.opening.state;
 const duration=op?.duration??(m?.duration||0),time=op?.time??(duration?(m.time??0)%duration:0);
 $('cueBar').hidden=!op;
 if(op){
  $('cueNext').hidden=op.mode==='auto';
  text('act',op.waiting?'等待触发 · '+Math.ceil(op.remaining)+' s':op.chapter);
 }
 if(!s.drag){
  $('timeline').max=duration||1;$('timeline').value=time;
  progress($('timeline'));text('time',ms(time));
 }
 text('duration',ms(duration));
 const running=d.playing&&scene.playbackRate!==0;
 text('live',!m?'加载中':!running?'已暂停':op||scene.display.phase==='revealing'?'入场中':'播放中');
 pressed('freeze',scene.performance.time==='freeze');pressed('lens',!!d.viewerLens);
 pressed('vr',d.target===1);pressed('mr',d.target===0);
 if(s.uiPlaying!==d.playing){
  s.uiPlaying=d.playing;
  $('symbol').setAttribute('d',d.playing?'M6 5h4v14H6zm8 0h4v14h-4z':'M6 4v16l14-8Z');
 }
 if(now-s.lastHud<400)return;
 s.lastHud=now;
 const r=diagnostics(),stage=r.stage;
 text('renderer',r.hdr?'WEBGL 2 · HDR':'WEBGL 2 · SDR');
 $('bloom').disabled=!r.hdr;
 pressed('bloom',r.hdr&&s.renderer.desktopOptions.bloom);
 text('pixels',r.width+' × '+r.height+'   '+(r.hdr?'HDR':'SDR'));
 const adaptive=r.adaptive;
 text('adaptive',!adaptive?'—':(adaptive.gpuMs>0?adaptive.gpuMs.toFixed(2)+' ms':'未采样')+
    ' / '+(adaptive.enabled?'L'+adaptive.level:'手动'));
 text('calls',(stage?.calls??0)+' / '+(stage?.triangles??0).toLocaleString('en-US'));
 text('fps',r.fps.toFixed(1));text('p95',r.p95.toFixed(1));
 text('sort',(m?.sortMs??0).toFixed(1)+' / '+((m?.mlpAppearanceMs??0)+(m?.mlpExpandMs??0)).toFixed(1)+' ms');
 text('points',(m?.points??0).toLocaleString('en-US'));
 text('vram',(r.ledger.trackedBytes/1048576).toFixed(1)+' MiB');
}
// The desktop canvas preserves its drawing buffer. A settled, paused FTC
// pose can remain exactly as displayed instead of resampling subpixel HDR
// highlights. Streamed actors keep drawing so decodes and uploads progress.
// XR never takes this path: every new eye pose needs a fresh submission.
function reusePausedFrame(s,state,view){
 const prior=s.still;
 s.still=null;
 const stage=state.stageState;
 if(state.clock.timeScale!==0||state.opening||state.display.phase!=='visible'||
    stage.reveal!==1||stage.target!==1||state.lens||state.snapImpact||state.snapFeedback||
    state.motions.length!==1||s.scene.venueChange||s.renderer.loadingMotions||
    !s.renderer.stage?.warmed||capture.recorder)return false;
 const motion=state.motions[0],a=s.renderer.motions.get(motion.token);
 const resident=a?.resident,entry=resident?.entries[resident.active];
 if(!entry?.latest||entry.busy||entry.latest.time!==entry.targetTime||
    resident.depthKey(entry.latest.camera)!==resident.depthKey(a.camera))return false;
 const {anchor,height,yaw}=motion.transform;
 const key=[canvas.width,canvas.height,s.target.hdr,s.fxaa,s.renderer.desktopOptions.bloom,
  stage.quality,stage.light,stage.accumulation,stage.adaptive.level,stage.pulse,
  stage.opticsV2?.reflection,stage.opticsV2?.actorFusion,
  state.clock.time,state.actorTime,state.intro.reducedMotion,
  anchor.x,anchor.y,anchor.z,height,yaw,motion.scanProgress,
  ...view.matrix,...view.projection];
 s.still={key,host:s.renderer.stage,sorted:entry.latest};
 return prior?.host===s.still.host&&prior.sorted===entry.latest&&key.every((v,i)=>v===prior.key[i]);
}
function render(s,time){
 if(session!==s||s.gl.isContextLost())return;
 const {renderer,scene,target}=s;
 if(scene.stageStatus==='ready'&&!document.hidden){
  const high=$('quality').value==='high';
  const {width,height}=fitDesktopSize(canvas.clientWidth,canvas.clientHeight,high?window.devicePixelRatio:Math.min(1,window.devicePixelRatio));
  if(canvas.width!==width||canvas.height!==height){
   canvas.width=width;canvas.height=height;
  }
  target.resize(width,height,{hdr:high});
  const view=rig.view(width,height,scene.director.clock.time);
  const frame={time,spaceId:'desktop',frameId:++s.frameId,displayTimeSeconds:time/1000,
   environmentBlendMode:'alpha-blend',framebufferWidth:width,framebufferHeight:height,
   viewerMatrix:view.matrix,views:[view],inputs:[],planes:[]};
  const state=scene.frame(frame);
  if(reusePausedFrame(s,state,view)){
   s.reusedFrames=(s.reusedFrames??0)+1;
  }else{
   renderer.render(frame,state,target.framebuffer);
   const room=state.stageState.reveal<1||state.lens?
    {matrix:view.matrix,inverseProjection:rig.camera.projectionMatrixInverse.elements}:null;
   target.resolve({fxaa:s.fxaa,room});
  }
  if(s.lastTime&&time>s.lastTime){
   s.intervals.push(time-s.lastTime);
   if(s.intervals.length>360)s.intervals.shift();
  }
  s.lastTime=time;
  hud(s,time);
 }else{s.lastTime=0;s.still=null;}
 s.raf=requestAnimationFrame(t=>{
  try{render(s,t);}catch(e){if(session===s&&!s.gl.isContextLost())fatal(e);}
 });
}
function dispose(){
 const old=session;
 session=null;serial++;loadingId++;capture.stop(true);
 if(!old)return;
 old.scriptLoad?.abort();old.still=null;
 cancelAnimationFrame(old.raf);
 old.scene.dispose();old.renderer.dispose();old.target.dispose();
}
let imported=readIntroLink();
const introSettings=()=>({preset:$('intro').value,mode:$('mode').value,reducedMotion:$('motion').getAttribute('aria-pressed')==='true'});
function refreshIntro(){
 const s=session,d=s?.scene.director;
 if(!d)return;
 s.scene.intro=introSettings();
 if(imported&&d.config)d.config=imported;
 for(const e of $('intro').options)if(d.config){
  e.textContent=e.textContent.split(' · ')[0]+' · '+d.config.presets[e.value].duration+' s';
 }
 for(const id of ['intro','mode','motion','config'])$(id).disabled=!d.config;
 if(d.opening.active)d.opening.options.reducedMotion=s.scene.intro.reducedMotion;
 link();
}
function link(){
 const q=new URLSearchParams({stage:$('stage').value,showcase:'1',path:$('path').value,tier:$('quality').value});
 q.set('content',$('actor').value||'local-3dgs-sequence');
 for(const key of ['adaptive','adaptiveMax','gpuTimer'])if(param.has(key))q.set(key,param.get(key));
 const dOpt=director()?.adaptive?.opticalOptions;
 if(dOpt?.reflection!==undefined)q.set('reflection',dOpt.reflection?'1':'0');
 if(dOpt?.actorFusion!==undefined)q.set('actorFusion',dOpt.actorFusion?'1':'0');
 const op=introSettings();
 if(q.get('stage')!=='studio'){q.set('intro',op.preset);q.set('mode',op.mode);q.set('motion',op.reducedMotion?'reduced':'normal');}
 const target=session?.scene.venueChange?.target??director()?.target;
 if(target===0)q.set('room','mr');
 const fragment=introFragment(imported);
 $('xr').href=headsetLink(q,fragment);
 $('xr').title=$('xr').pathname.endsWith('/premiere.html')?'按已保存的剧目进入星穹剧场':'进入房间交互示例';
 $('review').href='./review.html?'+q+fragment;
}
function settings(){
 const d=director();
 if(!d)return;
 d.accumulation=$('path').value;d.quality=$('quality').value;
 d.light=Number($('light').value);
 if(d.adaptive){
  const opt=d.adaptive.opticalOptions;
  opt.reflection=$('waterRefl').getAttribute('aria-pressed')==='true';
  opt.actorFusion=$('actorFusion').getAttribute('aria-pressed')==='true';
 }
 text('level',Math.round(d.light*100)+'%');progress($('light'));link();
}
async function select(id){
 const s=session;
 if(!s)return;
 const entry=sets.find(set=>set.id===id);
 if(!entry)throw Error('未安装舞台 '+id);
 $('stage').value=id;
 notice('正在搭建 '+entry.name+'…');
 try{
  const change=s.scene.changeVenue(id);
  link();
  await change;
 }catch(e){
  if(s!==session||e.name==='AbortError')return;
  if(id==='studio')throw e;
  await select('studio');
  error(e);return;
 }
 if(s!==session||s.scene.stageConfig.id!==id)return;
 rig.setStage(id);
 text('setName',entry.name);text('setId',id.replaceAll('-',' ').toUpperCase());
 refreshIntro();settings();notice();s.intervals.length=0;
}
async function cast(entry,initial=false){
 const s=session,n=++loadingId;
 if(!s)return;
 // An explicit actor selection supersedes even the file header check. The
 // initial fallback cast may overlap a selection made while the set loads.
 if(!initial)s.fileCheck=null;
 $('actor').value=entry.id;
 notice('正在加载 '+entry.name+'…');
 try{
  await s.scene.previewPerformer(entry,event=>{
   if(n===loadingId&&event?.detail)notice(event.detail);
  });
  if(n!==loadingId)return;
  s.intervals.length=0;
  $('pickPerformer').hidden=true;
  s.lastTime=0;link();notice();
 }catch(e){
  if(n!==loadingId)return;
  $('actor').value=s.scene.motions[0]?.entry.id??entry.id;
  throw e;
 }
}
async function init(){
 dispose();
 const saved=checkpoint;
 $('restore').hidden=true;
 const gl=canvas.getContext('webgl2',{antialias:false,alpha:true,premultipliedAlpha:true,
  depth:true,preserveDrawingBuffer:true,powerPreference:'high-performance'});
 if(!gl||gl.isContextLost())throw Error('需要可用的 WebGL 2 硬件加速');
 const target=new DesktopTarget(gl);
 const renderer=new XRObjectRenderer(gl,'high');
 renderer.desktopTarget=target;renderer.desktopOptions={bloom:saved?.bloom??true};
 renderer.enableReflection(optics);
 const scene=new XRObjectScene(R,actors,{media:renderer.api,preferred:actors[0].id,exit(){},
  preview:true,virtual:false,environment:{id:'mr'},audio});
 scene.enableOptics=true;
 scene.reset('desktop');
 const reqRefl=param.get('reflection');
 const reqFusion=param.get('actorFusion');
 pressed('waterRefl',reqRefl==='1'||reqRefl==='on');
 pressed('actorFusion',!(reqFusion==='0'||reqFusion==='off'));
 scene.introConfig=imported;
 const autoIntro=param.has('intro')&&param.get('preview')!=='1';
 scene.autoIntro=autoIntro&&!saved?.actor;
 const s=session={serial,gl,target,renderer,scene,frameId:0,fxaa:saved?.fxaa??true,intervals:[],lastHud:-Infinity};
 pressed('fxaa',s.fxaa);
 // Boot must survive a user superseding the first load, including after
 // context restoration. Let the renderer run as soon as any selection wins.
 render(s,performance.now());
 await select($('stage').value);
 if(s!==session)return;
 if(saved&&scene.director){
  const d=scene.director;
  d.playing=saved.playing;d.reveal=d.target=saved.target;
  d.viewerLens=saved.viewerLens;d.lensX=saved.lensX;d.lensY=saved.lensY;
  // Carry over policy only. All GL queries, frame windows and warm-up
  // samples must belong exclusively to the new context.
  Object.assign(d.adaptive,saved.adaptive);
  d.adaptive.pause('restored');
 }else if(param.get('room')==='mr'&&scene.director)scene.director.reveal=scene.director.target=0;
 if(requestLocal&&!$('actor').value&&!scene.performerLoad){
  checkpoint=null;
  $('pickPerformer').hidden=false;notice();link();return;
 }
 if(!scene.performerLoad)await cast(actors.find(a=>a.id===$('actor').value)??actors[0],true);
 if(s!==session||!scene.director)return;
 if(saved?.actor&&saved.actor===scene.motions[0]?.entry){
  const d=scene.director;
  d.visibleLast=true;
  if(saved.op&&d.config){
   scene.intro=saved.op.options;
   scene.startOpening();
   d.opening.passed=saved.op.passed;d.opening.turnAt=saved.op.turnAt;
   d.opening.elapsed=saved.op.elapsed;
   d.playing=saved.playing;
   d.clock.seek(saved.time);
  }else d.seek(saved.time);
  scene.setPerformance(saved.speed);
 }
 checkpoint=null;
 scene.autoIntro=autoIntro;
 link();
}

function bind(){
 for(const [i,[name]] of shots.entries()){
  const b=document.createElement('button');
  b.id='cam'+i;
  const n=document.createElement('span');n.textContent='0'+(i+1);
  b.append(n,name);
  b.onclick=()=>rig.cut(i);$('cameras').append(b);
 }
 rig=new CameraRig(canvas,(mode,label)=>{
  shots.forEach((_,i)=>pressed('cam'+i,mode===i));
  pressed('orbit',mode==='orbit');pressed('dolly',mode==='dolly');
  text('viewLabel',label);
 });
 $('orbit').onclick=()=>rig.free();$('dolly').onclick=()=>rig.dolly();$('home').onclick=()=>rig.cut(0);
 $('motion').onclick=()=>{pressed('motion',!introSettings().reducedMotion);refreshIntro();};
 $('intro').onchange=$('mode').onchange=()=>{refreshIntro();if(director()?.opening.active)$('replay').click();};
 $('config').onclick=()=>$('script').click();
 $('script').onchange=async()=>{
  const s=session,input=$('script'),file=input.files[0];input.value='';
  if(!file||!s)return;
  s.scriptLoad?.abort();
  const job=s.scriptLoad=new AbortController();
  const {signal}=job;
  try{
   if(file.size>128*1024)throw Error('开场配置过大');
   const source=await file.text();
   signal.throwIfAborted();
   const config=validateIntro(JSON.parse(source));
   const {prepareFont}=await import('../objects/stage/intro-title.js');
   await prepareFont(signal,config);
   signal.throwIfAborted();
   const d=s.scene.director;
   if(!d?.config)return;
   const t=d.opening.active?d.clock.time:null,playing=d.playing;
   imported=s.scene.introConfig=config;refreshIntro();
   if(t!==null){s.scene.startOpening();d.seek(t);d.playing=playing;}
   notice('已载入 · '+config.title,2000);
  }catch(e){if(!signal.aborted)notice('未更新 · '+e.message,5000);}
  finally{if(s.scriptLoad===job)s.scriptLoad=null;}
 };
 $('skip').onclick=()=>director()?.opening.advance('skip');
 $('cueNext').onclick=()=>director()?.opening.advance();
 $('resetFx').onclick=()=>{
  const s=session?.scene;
  if(!s)return;
  s.director?.opening.finish('reset');s.setPerformance('normal');
  $('speed').value='normal';s.director?.seek(0);
 };
 let startPoint;
 canvas.addEventListener('pointerdown',e=>{startPoint=[e.clientX,e.clientY];});
 canvas.addEventListener('click',e=>{
  const s=session?.scene;
  if(!s?.director?.opening.active||!startPoint||Math.hypot(e.clientX-startPoint[0],e.clientY-startPoint[1])>5)return;
  const rect=canvas.getBoundingClientRect(),camera=rig.camera;
  const through=new Vector3((e.clientX-rect.left)*2/rect.width-1,1-(e.clientY-rect.top)*2/rect.height,.3);
  const ray={origin:camera.position.toArray(),direction:through.unproject(camera).sub(camera.position).normalize().toArray()};
  const op=s.director.opening;
  op.held=false;
  s.cardInput?.(op,{inputs:[{kind:'controller',pressed:true,ray}],viewerMatrix:camera.matrixWorld.elements},s.director.root.pose);
 });
 $('stage').onchange=()=>select($('stage').value).catch(fatal);
 $('actor').onchange=()=>cast(actors.find(a=>a.id===$('actor').value)).catch(error);
 $('pickPerformer').onclick=$('open').onclick=()=>$('file').click();
 $('file').onchange=async()=>{
  const s=session,files=Array.from($('file').files);$('file').value='';
  if(!files.length||!s)return;
  const request=s.fileCheck={};
  let localSequence;
  try{
   localSequence=await inspectLocalPlySequence(files,{fps:25});
  }catch(e){
   if(s===session&&s.fileCheck===request)error(e);
   return;
  }
  if(s!==session||s.fileCheck!==request)return;
  const entry={id:'local-3dgs-sequence',kind:'motion',type:'4dgs',name:localSequence.name,localSequence,defaultHeight:localSequence.actorCalibration?.referenceHeight??1.6};
  const old=actors.findIndex(a=>a.id===entry.id);
  if(old!==-1){actors.splice(old,1);$('actor').remove(old);}
  actors.push(entry);$('actor').add(new Option(entry.name,entry.id));
  await cast(entry).catch(error);
 };
 $('audio').onclick=()=>$('music').click();
 $('music').onchange=async()=>{
  const file=$('music').files[0];$('music').value='';
  if(!file)return;
  try{
   await audio.loadTrack(file);
   $('audio').title=file.name;text('audio','更换音乐');
   notice('已载入 '+file.name,1900);
  }catch(e){error(e);}
 };
 $('mute').onclick=()=>{audio.muted=!audio.muted;pressed('mute',audio.muted);if(!audio.muted)audio.unlock();};
 document.addEventListener('pointerdown',()=>{if(!audio.ready)audio.unlock();},true);
 $('play').onclick=()=>{const d=director();if(d)d.playing=!d.playing;};
 $('start').onclick=()=>director()?.seek(0);
 $('timeline').oninput=()=>{
  const t=Number($('timeline').value);
  director()?.seek(t);text('time',ms(t));progress($('timeline'));
 };
 $('timeline').onpointerdown=()=>{if(session)session.drag=true;};
 for(const type of ['pointerup','pointercancel'])window.addEventListener(type,()=>{if(session)session.drag=false;});
 $('speed').onchange=()=>session?.scene.setPerformance($('speed').value);
 $('freeze').onclick=()=>{
  const scene=session?.scene;
  scene?.setPerformance(scene.performance.time==='freeze'?$('speed').value:'freeze');
 };
 $('vr').onclick=()=>{if(director()?.target===0)session.scene.toggleReality();link();};
 $('mr').onclick=()=>{if(director()?.target===1)session.scene.toggleReality();link();};
 $('lens').onclick=()=>{const d=director();if(d){d.toggleLens();audio.playLensToggle(d.viewerLens);}};
 $('snap').onclick=()=>{
  const scene=session?.scene;
  if(!scene?.canPerform)return;
  if(scene.director?.opening.active){scene.director.opening.advance('snap');return;}
  const m=rig.camera.matrixWorld.elements;
  scene.lastSnapTime=performance.now();
  scene.triggerSnapImpact('summon',[0,1,2].map(i=>m[12+i]-m[8+i]*1.4+m[i]*.36-m[i+4]*.2),scene.lastSnapTime,m.slice(12,15));
 };
 $('replay').onclick=()=>{
  const scene=session?.scene;
  if(!scene?.revealable||!scene.director)return;
  $('speed').value='normal';
  if(scene.director.config)scene.startOpening();
  else scene.stageCommand('replay',rig.camera.position.toArray(),performance.now());
 };
 $('light').oninput=settings;$('quality').onchange=settings;$('path').onchange=settings;
 $('bloom').onclick=()=>{
  if(!session)return;
  const options=session.renderer.desktopOptions;
  options.bloom=!options.bloom;pressed('bloom',options.bloom);
 };
 $('fxaa').onclick=()=>{if(session){session.fxaa=!session.fxaa;pressed('fxaa',session.fxaa);}};
 $('waterRefl').onclick=()=>{
  const next=$('waterRefl').getAttribute('aria-pressed')!=='true';
  pressed('waterRefl',next);
  const opt=director()?.adaptive?.opticalOptions;
  if(opt)opt.reflection=next;
  if(session)session.still=null;
  link();
 };
 $('actorFusion').onclick=()=>{
  const next=$('actorFusion').getAttribute('aria-pressed')!=='true';
  pressed('actorFusion',next);
  const opt=director()?.adaptive?.opticalOptions;
  if(opt)opt.actorFusion=next;
  if(session)session.still=null;
  link();
 };
 $('shot').onclick=()=>capture.shot($('stage').value);
 $('record').disabled=!canvas.captureStream||!window.MediaRecorder;
 $('record').onclick=()=>{try{capture.toggle($('stage').value);}catch(e){error(e);}};
 $('clean').onclick=()=>{
  const clean=document.body.classList.toggle('clean');
  if(clean)canvas.focus();
 };
 document.onkeydown=e=>{
  if(e.repeat||e.metaKey||e.ctrlKey||e.altKey||e.isComposing||!director())return;
  if(e.target.matches('input[type=text],textarea,[contenteditable=true]'))return;
  if(!audio.ready)audio.unlock();
  const key=e.key.toLowerCase();
  if(key==='escape'){document.body.classList.remove('clean');return;}
  const action={h:'clean',i:'replay',k:'skip',enter:'cueNext',m:director().target?'mr':'vr',' ':'play',b:'freeze',x:'lens',s:'snap'}[key];
  if(action){e.preventDefault();$(action).click();}
  else if(/^[1-9]$/.test(key)){
   const entry=sets.filter(s=>s.id!=='studio')[Number(key)-1];
   if(entry)select(entry.id).catch(fatal);
  }
 };
 $('restore').onclick=()=>init().catch(fatal);
 canvas.addEventListener('webglcontextlost',e=>{
  e.preventDefault();
  const d=director();
  if(d&&!checkpoint){
   const {scene,renderer,fxaa}=session;
   const {override,maxLevel,allowTimer,level,thermalSource,holdMs,reason,changes}=d.adaptive;
   checkpoint={time:d.clock.time,playing:d.playing,target:scene.venueChange?.target??d.target,
    actor:scene.motions[0]?.entry,speed:scene.performance.time,fxaa,bloom:renderer.desktopOptions.bloom,
    viewerLens:d.viewerLens,lensX:d.lensX,lensY:d.lensY,
    adaptive:{override,maxLevel,allowTimer,level,thermalSource,holdMs,reason,changes},
    op:d.opening.active?{options:d.opening.options,passed:d.opening.passed,elapsed:d.opening.elapsed,turnAt:d.opening.turnAt}:null};
  }
  dispose();text('live','已中断');notice('图形设备已断开，正在等待恢复…');$('restore').hidden=false;
 });
 canvas.addEventListener('webglcontextrestored',()=>init().catch(fatal));
 document.onvisibilitychange=()=>{
  if(!session)return;
  session.lastTime=0;
  if(document.hidden){session.scene.suspend();capture.stop(true);}
 };
 window.addEventListener('pagehide',e=>{if(!e.persisted){dispose();audio.dispose();}});
 window.studio={get session(){return session;},rig,select,cast,diagnostics,dispose,init,actors,sets,audio};
}
async function start(){
 const [catalog,stages]=await Promise.all([loadContentCatalog(),
  fetch(new URL('../../content/stages/catalog.json',import.meta.url)).then(r=>r.json()),R.init()]);
 actors=catalog.items.filter(a=>a.type==='4dgs').map(a=>({...a,kind:'motion'}));
 sets=[...stages.items,{id:'studio',name:'环形排练厅'}];
 for(const [id,options] of [['stage',sets],['actor',actors]]){
  for(const item of options)$(id).add(new Option(item.name,item.id));
 }
 for(const [id,key] of [['actor','content'],['stage','stage'],['path','path'],['quality','tier'],['intro','intro'],['mode','mode']]){
  const requested=param.get(key);
  if(Array.from($(id).options).some(o=>o.value===requested))$(id).value=requested;
 }
 if(requestLocal)$('actor').selectedIndex=-1;
 pressed('motion',param.get('motion')==='reduced'||!param.has('motion')&&matchMedia('(prefers-reduced-motion: reduce)').matches);
 bind();
 await init();
}
start().catch(fatal);

