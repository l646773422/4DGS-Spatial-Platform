import {inverseRigid,multiply} from '../../spatial/math.js';
import {viewingZone} from './viewing-zone.js';
import {localToWorld} from '../objects/stage/stage-root.js';
import {apiURL,offline} from '../offline/api.js';

const $=id=>document.getElementById(id);
const round=x=>Math.round(x*10000)/10000;
const round3=x=>Math.round(x*1000)/1000;
const beats=['duration','introDuration','awakenAtSec','petalAtSec','freezeAtSec','releaseAtSec','dissolveAtSec'];

function toLocalPoint(inv,p){
 if(!inv||!p)return null;
 const [x,y,z]=p;
 return [0,1,2].map(i=>round3(inv[i]*x+inv[i+4]*y+inv[i+8]*z+inv[i+12]));
}
function toLocalDir(inv,d){
 if(!inv||!d)return null;
 const [x,y,z]=d;
 return [0,1,2].map(i=>round3(inv[i]*x+inv[i+4]*y+inv[i+8]*z));
}
function mat4ToQuat(m){
 const m00=m[0],m11=m[5],m22=m[10],tr=m00+m11+m22;
 let x,y,z,w;
 if(tr>0){
  const s=Math.sqrt(tr+1)*2;
  w=.25*s;x=(m[6]-m[9])/s;y=(m[8]-m[2])/s;z=(m[1]-m[4])/s;
 }else if(m00>m11&&m00>m22){
  const s=Math.sqrt(1+m00-m11-m22)*2;
  w=(m[6]-m[9])/s;x=.25*s;y=(m[4]+m[1])/s;z=(m[8]+m[2])/s;
 }else if(m11>m22){
  const s=Math.sqrt(1+m11-m00-m22)*2;
  w=(m[8]-m[2])/s;x=(m[4]+m[1])/s;y=.25*s;z=(m[9]+m[6])/s;
 }else{
  const s=Math.sqrt(1+m22-m00-m11)*2;
  w=(m[1]-m[4])/s;x=(m[8]+m[2])/s;y=(m[9]+m[6])/s;z=.25*s;
 }
 return [round3(x),round3(y),round3(z),round3(w)];
}
function packHands(inv,inputs){
 if(!inv||!Array.isArray(inputs)||!inputs.length)return null;
 const out=[];
 for(const inp of inputs){
  if(inp?.kind!=='hand'||(inp.handedness!=='left'&&inp.handedness!=='right'))continue;
  const jm=inp.jointMatrices;
  if(Array.isArray(jm)&&jm.length===25&&jm.every(Boolean)){
   const poses=[];
   for(let j=0;j<25;j++){
    const loc=multiply(inv,jm[j]);
    const q=mat4ToQuat(loc);
    poses.push(round3(loc[12]),round3(loc[13]),round3(loc[14]),q[0],q[1],q[2],q[3]);
   }
   out.push({side:inp.handedness,poses});
  }else if(Array.isArray(inp.joints)&&inp.joints[0]){
   // Fallback when full 25-joint mesh matrices are off (e.g. MR passthrough): key landmarks.
   const pts=[];
   for(const idx of [0,4,8,12,16,20]){
    const p=toLocalPoint(inv,inp.joints[idx]);
    if(p)pts.push(p[0],p[1],p[2]);
   }
   if(pts.length)out.push({side:inp.handedness,tips:pts});
  }
 }
 return out.length?out:null;
}
function packRays(inv,rays){
 if(!inv||!Array.isArray(rays)||!rays.length)return null;
 const out=[];
 for(const r of rays){
  if(!r?.origin||!r?.direction)continue;
  out.push({
   o:toLocalPoint(inv,r.origin),
   d:toLocalDir(inv,r.direction),
   e:r.end?toLocalPoint(inv,r.end):null,
   hit:!!r.hit,
   kind:r.kind||'controller'
  });
 }
 return out.length?out:null;
}

function casts(app){
 const {catalog,selection,selected}=app.state();
 const file=app.castState(selection?.showId??selected.id).fileActor;
 const items=[
  ...catalog.actors.map(({id,name})=>({kind:'catalog',id,name:name||id,castValue:'cat:'+id})),
  ...(catalog.sequences??[]).map(({id})=>({kind:'local-media',id,name:id,castValue:'seq:'+id})),
 ];
 if(file)items.push({kind:'file',id:file.id,name:file.name,castValue:'file'});
 return items.map(item=>({...item,ready:true}));
}

function actorSource(selection,scene){
 const actor=selection?.actor,src=scene?.blueprint?.cast?.[0]?.source;
 const sha=typeof actor?.sha256==='string'?actor.sha256:
  typeof selection?.mediaDigest==='string'&&selection.mediaDigest.startsWith('sha256:')?selection.mediaDigest.slice(7):null;
 if(selection?.source==='file'||actor?.id==='local-file-sequence'){
  return {kind:'file',name:actor?.name||null,sha256:sha};
 }
 if(selection?.source==='local-media'||actor?.id?.startsWith?.('local-')||src?.kind==='local-media'){
  const mediaId=src?.kind==='local-media'?src.mediaId:(actor?.id?.startsWith?.('local-')?actor.id.slice(6):actor?.name)||null;
  return {kind:'local-media',mediaId,name:actor?.name||mediaId,sha256:sha};
 }
 const assetId=actor?.id||(src?.kind==='catalog'?src.assetId:null);
 return assetId?{kind:'catalog',assetId,name:actor?.name||assetId}:null;
}

function telemetry(app,fps,lastError){
 const {scene:s,busy,selection,selected,xr,kioskLock,reduced}=app.state();
 const d=s?.director,c=d?.clock,snap=s?.snapshot,root=snap?.stageRoot,m=snap?.interaction?.viewer;
 const actor=selection?.actor,loading=busy&&(!s?.canPerform||s.switching||s.venueChange||!c||
  s.media.stageWarmed?.()===false);
 const playing=!!(d?.playing&&!c.ended&&!s.standby&&c.playing&&c.running);
 const phase=lastError?'error':!busy?'foyer':s?.inCinemaLobby?(s.cinemaLoadingId?'loading':'cinema'):loading?'loading':s.standby?'standby':c.ended?'ended':
  !playing?'paused':c.time<c.line.introDuration?'intro':'playing';
 const clock=c?{time:round(c.previewSeekTime??c.time),playing,ended:c.ended}:null;
 if(clock)for(const key of beats)clock[key]=c.line[key]??0;
 const invRoot=root?inverseRigid(root.matrix):null;
 const viewer=root&&m?{matrix:Array.from(multiply(invRoot,m),round),
  inZone:!viewingZone(root,m,s?.stageConfig?.id).outside}:null;
 const p=s?.loadProgress,cue=snap?.interaction?.lastCue;
 const palmAnchor=s?.palmAnchor&&invRoot?toLocalPoint(invRoot,s.palmAnchor):null;
 const hands=packHands(invRoot,snap?.handInputs);
 const rays=packRays(invRoot,snap?.rays);
 const sf=snap?.snapFeedback;
 const snapFeedback=sf&&invRoot&&sf.position?{phase:sf.phase,progress:round3(sf.progress??0),pos:toLocalPoint(invRoot,sf.position)}:null;
 const se=s?.lastSnapEvent;
 const snapEvent=se&&invRoot?{seq:se.seq,kind:se.kind,origin:toLocalPoint(invRoot,se.origin),target:toLocalPoint(invRoot,se.target),floorY:round3((se.floorY??0)-(root.center?.[1]??0))}:null;
 const tk=snap?.telekinesis;
 const telekinesis=tk&&invRoot?{
  phase:tk.phase,strength:round3(tk.strength??0),
  anchor:tk.anchor?toLocalPoint(invRoot,[tk.anchor.x,tk.anchor.y,tk.anchor.z]):null,
  palm:tk.palm?toLocalPoint(invRoot,tk.palm):null,
  yaw:round3((tk.yaw??0)-(root.yaw??0)),height:round3(tk.height??1.6)
 }:null;
 const off=s?.actorPlacementOffset;
 let actorOffset=null;
 if(off&&(off.dx||off.dz||off.dyaw)&&root){
  const c0=Math.cos(root.yaw),s0=Math.sin(root.yaw);
  actorOffset={dx:round3(c0*off.dx-s0*off.dz),dz:round3(s0*off.dx+c0*off.dz),dyaw:round3(off.dyaw)};
 }
 const ln=snap?.lens;
 const lens=ln&&invRoot&&ln.center?{center:toLocalPoint(invRoot,ln.center),normal:toLocalDir(invRoot,ln.normal),radius:round3(ln.radius??.14)}:null;
 const cs=s?.inCinemaLobby?s.cinemaState:null;
 const cinema=cs?{focus:cs.focus||null,settingsOpen:!!cs.settingsOpen,graphics:cs.graphics||null,
  loadingId:cs.loadingId||null,loadingTitle:cs.loadingTitle||''}:null;
 const dock=snap?.pill?{focus:snap.pill.focus||null,expanded:!!snap.pill.expanded}:null;
 return {phase,deviceMode:xr?'xr':'desktop',showId:selection?.showId??selected.id,
  stageId:s?.inCinemaLobby?'cinema-lobby':(selection?.stageId??selected.stageId),actorId:actor?.id,actorName:actor?.name,
  actorSource:actorSource(selection,s),
  castValue:app.castState(selection?.showId??selected.id).value,clock,
  flags:{standby:!!s?.standby,isInVr:!!s?.isInVr,palmMode:!!s?.palmMode,lens:!!d?.viewerLens,
   sandbox:!!s?.sandbox,muted:app.audio.muted,reducedMotion:s?.intro.reducedMotion??reduced,kioskLock},
  viewer,palmAnchor,actorPosition:s?.blueprint?.cast[0]?.position,actorOffset,
  hands,rays,snapFeedback,snapEvent,telekinesis,lens,cinema,dock,
  ignitedAt:s?.ignitedAt??null,cue:cue?{side:cue.side,at:cue.at,kind:cue.kind}:null,
  loadProgress:loading?(p?{stage:p.stage,completed:p.completed,total:p.total}:
   {stage:s?.stageStatus??'prepare',completed:s?.director?1:0,total:3}):null,
  fps:busy?Math.round(fps):0,lastError};
}

async function execute(app,{action,payload:p}){
 const {scene:s,busy}=app.state();
 if(action==='kioskLock'){
  app.lock(!!p.enabled);
  if(s){
   s.kioskLock=!!p.enabled;
   if(s.kioskLock){s.input.reset();s.dropHeld();s.director?.pill.reset();}
  }
  return;
 }
 if(action==='exitXr'){
  if(app.state().xr&&busy)await app.host.stop('director-exit');
  else app.stopDesktop('director-exit');
  return;
 }
 if(!busy){
  if(action==='mute'){app.audio.muted=!!p.muted;app.preferences();return;}
  if(action==='comfort'){app.comfort(!!p.enabled);return;}
 }
 if(action==='returnToCinema'){
  if(!busy){
   if(!app.openCinema)throw Error('当前设备不支持星穹影院');
   return app.openCinema();
  }
  if(!s?.canPerform||!s.director||s.switching||s.venueChange)throw Error('舞台加载中，请稍后重试');
  if(s.inCinemaLobby){
   s.cinemaSettingsOpen=false;
   return {message:'已在星穹影院大厅'};
  }
  s.cinemaMode=true;
  if(!s.cinemaCatalog?.length)s.cinemaCatalog=app.shows??app.library?.items??[];
  if(!await s.enterCinemaLobby())throw Error('退回星穹影院失败');
  return {message:'已退回星穹影院大厅'};
 }
 if(busy&&(!s?.canPerform||!s.director||s.switching||s.venueChange))throw Error('舞台加载中，请稍后重试');
 if(busy&&s.inCinemaLobby){
  if(action==='openShow'||action==='selectShow'||action==='startShow'||action==='play'||action==='togglePlay'){
   const targetId=p?.showId??app.state().selected?.id;
   if(!targetId)throw Error('未指定剧目');
   const autoStart=action==='startShow'||action==='play'||action==='togglePlay'||(action==='selectShow'&&p?.autoStart===true);
   if(!await s.selectCinemaShow(targetId,{autoStart}))throw Error('换场预检失败，请检查本机素材');
   return {message:autoStart?'已从影院启动演出':'已从影院打开片源，进入准备阶段'};
  }
  if(action==='mute'){s.activateCinemaItem('mute');return;}
  if(action==='comfort'){s.activateCinemaItem('comfort');return;}
  throw Error('当前位于星穹影院大厅，请先选择或下发剧目');
 }
 if(action==='openShow'){
  if(!busy)return app.openShow({showId:p?.showId,autoStart:false});
  if(p?.showId&&p.showId!==s.blueprint?.id){
   const row=app.library.items.find(item=>item.id===p.showId);
   if(!row)throw Error(offline?'该离线包未内置此剧目':'找不到该剧目');
   const previousWait=s.waitForCue;
   s.blackStandby=false;s.autoStartOnce=false;s.waitForCue=true;
   try{
    if(!await s.changeShow(row.id))throw Error('换场预检失败，请检查本机素材');
   }catch(error){s.waitForCue=previousWait;throw error;}
   return {message:'已打开片源，进入准备阶段'};
  }
  s.blackStandby=false;s.autoStartOnce=false;s.waitForCue=true;
  if(!s.standby)s.replay();
  return {message:'已进入准备阶段，点击「开始演出」正式开始'};
 }
 if(action==='selectShow'){
  const row=app.library.items.find(item=>item.id===p.showId);
  if(!row)throw Error(offline?'该离线包未内置此剧目':'找不到该剧目');
  if(!busy){
   await app.select(row);
   if(p.autoStart===true)return app.openShow({showId:row.id,autoStart:true});
   return;
  }
  const previousWait=s.waitForCue;
  s.blackStandby=false;
  s.autoStartOnce=p.autoStart===true;
  s.waitForCue=p.autoStart!==true;
  try{
   if(!await s.changeShow(row.id))throw Error('换场预检失败，请检查本机素材');
  }catch(error){s.waitForCue=previousWait;s.autoStartOnce=false;throw error;}
  if(p.autoStart===true)s.startFromPlaque();
  return;
 }
 if(action==='selectActor'){
  const value=p.castValue??casts(app).find(item=>item.kind===p.kind&&item.id===p.id)?.castValue;
  const item=casts(app).find(item=>item.castValue===value);
  if(value!==''&&(!item||(item.kind==='file'&&p.name&&item.name!==p.name)))
   throw Error('此设备没有该舞者，请先在大厅打开对应的本机文件');
  return app.changeCast(value);
 }
 if(!busy&&(action==='startShow'||action==='play'||action==='togglePlay')){
  return app.openShow({showId:p?.showId,autoStart:true});
 }
 if(!busy||!s)throw Error('请先点击「一键启幕」或「开始演出」打开片源');
 const d=s.director,c=d.clock;
 const command=(action,extra)=>s.command({action,source:'director',...extra});
 const play=()=>{
  if(c.ended)s.replay();
  if(s.standby)s.startFromPlaque();
  d.playing=true;c.resume();
 };
 switch(action){
  case 'returnToStandby':s.blackStandby=false;s.autoStartOnce=false;s.waitForCue=true;s.replay();return;
  case 'startShow':case 'play':play();return;
  case 'replay':s.replay();play();return;
  case 'togglePlay':if(!d.playing||c.ended||s.standby){play();return;}
  // fall through
  case 'pause':d.playing=false;c.suspend();return;
  case 'seek':
   if(!Number.isFinite(p.time))throw Error('时间无效');
   s.standby=s.blackStandby=s.waitForCue=s.autoStartOnce=false;
   d.seek(p.time);if(d.playing)c.resume();return;
  case 'skipIntro':
   if(c.time<c.line.awakenAtSec){play();d.seek(c.line.awakenAtSec);}
   return;
  case 'wave':{
   const side=p.side==='left'?'left':'right',root=s.snapshot?.stageRoot;
   const before=s.lastCue;
   command('wave',{input:{handedness:side},position:root&&localToWorld(root,[side==='left'?-1:1,1,1])});
   if(s.lastCue===before)throw Error('请在苏醒后播放时触发光波，间隔至少 0.35 秒');
   return;
  }
  case 'ignite':
   if(s.standby){play();return;}
   if(s.ignitedAt!=null)return;
   command('ignite');
   if(s.ignitedAt==null)throw Error('当前没有可点燃的星核');
   return;
 }
 const switches={palm:()=>s.palmMode,lens:()=>d.viewerLens,sandbox:()=>s.sandbox,
  reality:()=>s.isInVr,comfort:()=>s.intro.reducedMotion,mute:()=>app.audio.muted};
 if(!Object.hasOwn(switches,action))throw Error('未知指令');
 const expected=!!(action==='mute'?p.muted:action==='reality'?p.vr:p.enabled);
 if(!!switches[action]()!==expected)command(action);
 if(!!switches[action]()!==expected)throw Error('当前剧目或会话不支持该操作');
}

export function connectDirector(app){
 const deviceId=sessionStorage.directorId??=crypto.randomUUID?.()??
  Array.from(crypto.getRandomValues(new Uint32Array(4)),x=>x.toString(16)).join('-');
 const base=apiURL('director/devices/'),url=base+deviceId+'/';
 let name=app.params.get('deviceName')||localStorage.directorName||'';
 let source,timer,retry,sseWatch,cursor,closed=false,userClosed=false,live=false,chain=Promise.resolve(),lastError=null;
 let lastFrame=0,lastSent=-Infinity,keyframe=-Infinity,previous,fps=0,sending=false;
 const pill=$('directorName');
 const availableShows=()=>app.library.items.map(({id,title,stageId})=>({id,title,stageId}));
 function status(online){
  live=!!online;
  if(live&&sseWatch){clearTimeout(sseWatch);sseWatch=null;}
  pill.dataset.live=String(live);
  pill.textContent=name+' · '+(live?(offline?'导播在线 · 离线片源':'导播在线'):'重连中');
 }
 async function post(path,data){
  const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify(data),signal:AbortSignal.timeout(5000)});
  if(!response.ok)throw Error('HTTP '+response.status);
  return response.json();
 }
 pill.onclick=async()=>{
  const next=prompt('设备名称',name)?.trim();
  if(!next)return;
  try{localStorage.directorName=(await post(url+'rename',{name:next})).name;}
  catch{status(false);}
 };
 function reconnect(){
  if(sseWatch){clearTimeout(sseWatch);sseWatch=null;}
  source?.close();source=null;
  status(false);
  if(!closed&&!retry)retry=setTimeout(register,2000);
 }
 async function tick(){
  const now=performance.now(),active=app.state().busy;
  if(closed||!source||sending||now-lastSent<(active?50:1000))return;
  sending=true;lastSent=now;
  try{
   const state=telemetry(app,fps,lastError);
   let data=state;
   if(!previous||now-keyframe>=1000||previous.showId!==state.showId||previous.phase!==state.phase){
    keyframe=now;
    data={...state,localCasts:casts(app)};
   }else{
    data={delta:true,viewer:state.viewer,fps:state.fps};
    if(state.clock)data.clock={time:state.clock.time,playing:state.clock.playing,ended:state.clock.ended};
    for(const k of ['flags','loadProgress','actorName','actorId','actorSource','castValue','palmAnchor','actorOffset','hands','rays','snapFeedback','snapEvent','telekinesis','lens','cinema','dock','lastError','ignitedAt','cue','stageId'])
     if(JSON.stringify(state[k])!==JSON.stringify(previous[k]))data[k]=state[k];
   }
   await post(url+'telemetry',data);
   previous=state;
  }catch{reconnect();}
  finally{sending=false;}
 }
 async function register(){
  retry=null;
  if(closed)return;
  try{
   const info=await post(base+'register',{deviceId,name,userAgent:navigator.userAgent,
    capabilities:{xr:app.state().xr,offline},localCasts:casts(app),availableShows:availableShows()});
   if(closed)return;
   name=info.name;
   $('directorLink').hidden=false;status(false);
   previous=null;lastSent=-Infinity;
   // Native SSE resumes via Last-Event-ID. Keep the same cursor when a failed
   // heartbeat forces a new EventSource, unless the hub itself restarted.
   cursor=Math.min(cursor??info.cursor,info.cursor);
   source=new EventSource(url+'commands?since='+cursor);
   source.onopen=()=>status(true);
   source.onerror=()=>{
    status(false);
    if(source?.readyState===EventSource.CLOSED)reconnect();
    else if(!sseWatch&&!closed)sseWatch=setTimeout(()=>{sseWatch=null;if(!live&&!closed)reconnect();},6000);
   };
   source.addEventListener('device',event=>{
    const next=JSON.parse(event.data).name;
    if(next!==name)localStorage.directorName=next;
    name=next;status(true);
   });
   source.addEventListener('command',event=>{
    const cmd=JSON.parse(event.data);
    cursor=cmd.seq;
    chain=chain.then(async()=>{
     let ack={cmdId:cmd.cmdId,ok:true,status:'done',message:'已执行'};
     try{
      const res=await execute(app,cmd);
      if(res&&typeof res==='object'){
       if(res.status)ack.status=res.status;
       if(res.message)ack.message=res.message;
      }
     }
     catch(error){ack={cmdId:cmd.cmdId,ok:false,status:'error',message:error.message};}
     keyframe=-Infinity;
     await post(url+'ack',ack);
    }).catch(reconnect);
   });
   tick();
  }catch{reconnect();}
 }
 function stop(explicit=false){
  if(explicit)userClosed=true;
  closed=true;live=false;
  source?.close();source=null;
  clearInterval(timer);timer=null;
  clearTimeout(retry);retry=null;
  clearTimeout(sseWatch);sseWatch=null;
 }
 function start(){
  if(timer)return;
  userClosed=false;closed=false;register();timer=setInterval(tick,50);
 }
 addEventListener('pagehide',()=>stop(false));
 addEventListener('pageshow',e=>{if(e.persisted&&!userClosed)start();});
 document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState!=='visible'||userClosed)return;
  if(closed){start();return;}
  if(!source||source.readyState===EventSource.CLOSED||!live){
   if(retry){clearTimeout(retry);retry=null;}
   reconnect();
  }else{
   lastSent=-Infinity;
   tick();
  }
 });
 start();
 return {
  fault(message){lastError=message;},
  isConnected(){return !closed&&(live||!!source);},
  disconnect(){stop(true);$('directorLink').hidden=true;},
  reconnect(){stop(false);start();},
  frame(){
   if(closed)return;
   const now=performance.now(),dt=now-lastFrame;
   if(dt>0&&lastFrame)fps=fps ? .9*fps+100/dt : 1000/dt;
   lastFrame=now;
   // XR callbacks continue when the flat browser tab's timers are throttled.
   if(now-lastSent>=50)tick();
  }
 };
}
