import {openLibrary} from '../show-library.js';
import {stageCover} from '../show-blueprint.js';
import {Monitor} from './monitor.js';

const $=id=>document.getElementById(id);
const icons={
 lock:'M5 10h14v11H5z M8 10V7a4 4 0 018 0v3 M12 14v3',
 open:'M3 6h18v12H3z M8 20h8 M10 10l5 2-5 2z',
 play:'M6 3v18l14-9Z',pause:'M8 5v14M16 5v14',skip:'M4 5v14l11-7Z M19 5v14',
 replay:'M3 4v6h6 M3 10a9 9 0 119 11 9 9 0 01-8-5',
 standby:'M12 2v10 M6 6a9 9 0 1012 0',cinema:'M3 6.5A1.5 1.5 0 014.5 5h15A1.5 1.5 0 0121 6.5v9a1.5 1.5 0 01-1.5 1.5h-15A1.5 1.5 0 013 15.5Z M8 20h8 M12 17v3 M7 9h3v4H7Z M14 9h3v4h-3Z',exit:'M11 4H4v16h7M9 12h12m-5-5 5 5-5 5',
 wave:'M5 4a12 12 0 010 16 M10 2a15 15 0 010 20 M15 1a19 19 0 010 22',
 star:'M12 2Q13 11 22 12Q13 13 12 22Q11 13 2 12Q11 11 12 2Z M19 3v4M17 5h4',
 lotus:'M12 20Q2 19 2 8Q12 10 12 20Q22 19 22 8Q12 10 12 20 M8 10Q8 6 12 2Q16 6 16 10',
 eye:'M2 12Q12-2 22 12Q12 26 2 12Z M15 12a3 3 0 11-6 0a3 3 0 116 0',
 vr:'M5 5h14q2 0 2 3l1 8q0 4-5 2l-5-3-5 3q-5 2-5-2l1-8q0-3 2-3Z M6 11h2m8 0h2',
 hand:'M7 13V6a1.5 1.5 0 013 0v5-7a1.5 1.5 0 013 0v7-6a1.5 1.5 0 013 0v7-4a1.5 1.5 0 013 0v7a7 7 0 01-13 4l-4-7q1-3 5 1Z',
 mute:'M3 9h4l6-5v16l-6-5H3Z M17 10l5 5m-5 0 5-5',moon:'M20 15A9 9 0 119 3a9 9 0 0011 12Z',
 pencil:'M4 16L17 3l4 4-13 13-5 1Z M14 6l4 4'
};
function icon(name){
 const el=document.createElementNS('http://www.w3.org/2000/svg','svg');
 el.setAttribute('viewBox','0 0 24 24');el.setAttribute('aria-hidden','true');
 const path=document.createElementNS(el.namespaceURI,'path');
 path.setAttribute('d',icons[name]);el.append(path);return el;
}
for(const el of document.querySelectorAll('[data-icon]'))el.replaceWith(icon(el.dataset.icon));
const phases={foyer:'大厅',cinema:'星穹影院',loading:'加载中',standby:'准备阶段',intro:'序章',playing:'演出中',paused:'已暂停',ended:'已结束',error:'异常'};
const toggles={palm:'palmMode',lens:'lens',sandbox:'sandbox',comfort:'reducedMotion',mute:'muted',reality:'isInVr',kioskLock:'kioskLock'};
const marks=['序章','苏醒','飞花','定格','释放','消散'];
const pressed=(el,on)=>el.setAttribute('aria-pressed',String(!!on));
const set=(el,text)=>{if(el.textContent!==text)el.textContent=text;};
const time=t=>new Date(Math.max(0,t||0)*1000).toISOString().slice(14,21);
const online=()=>[...devices.values()].filter(d=>d.online);
const devices=new Map(),rows=new Map(),pending=new Map(),transientEvents=new Map();
let focus,all=false,connected=false,dragging=false,toastTimer,activityTimer,lastCasts,lastBeats,stream;

function trackTransient(deviceId,t){
 if(!deviceId||!t)return;
 let rec=transientEvents.get(deviceId);
 if(!rec){rec={snapSeq:0,cueAt:null,label:'',until:0};transientEvents.set(deviceId,rec);}
 const now=performance.now();
 if(t.snapEvent?.seq&&t.snapEvent.seq!==rec.snapSeq){
  rec.snapSeq=t.snapEvent.seq;
  rec.label=t.snapEvent.kind==='exit'?'响指退场':t.snapEvent.kind==='summon'?'响指启幕':'触发响指';
  rec.until=now+2400;
 }else if(t.cue?.at!=null&&t.cue.at!==rec.cueAt){
  rec.cueAt=t.cue.at;
  const side=t.cue.side==='left'?'左手':t.cue.side==='right'?'右手':'';
  rec.label=t.cue.kind==='wave'?`${side}挥手光波`:`${side}手势互动`;
  rec.until=now+2000;
 }
}

function describeActivity(d,t){
 if(!d?.online||!t)return null;
 const now=performance.now();
 if(t.snapFeedback?.phase==='ready')return {text:'响指就绪 · 即将触发',kind:'hot'};
 if(t.snapFeedback?.phase==='charging'){
  const pct=Math.min(100,Math.max(0,Math.round((t.snapFeedback.progress||0)*100)));
  return {text:`响指蓄力 ${pct}%`,kind:'hot'};
 }
 const rec=transientEvents.get(d.deviceId);
 if(rec&&rec.until>now)return {text:rec.label,kind:'hot'};
 if(t.telekinesis?.phase==='locked'||t.telekinesis?.phase==='priming'){
  return {text:t.telekinesis.phase==='locked'?'隔空控舞 · 移动旋转中':'隔空控舞 · 对准锁定中',kind:'hot'};
 }
 if(t.palmAnchor||t.flags?.palmMode)return {text:'掌上舞者模式',kind:'hot'};
 if(t.lens?.center)return {text:'双手透视手环',kind:'hot'};
 if(t.phase==='cinema'||t.stageId==='cinema-lobby'){
  const c=t.cinema;
  if(c?.settingsOpen)return {text:'影院 · 调整画面配置',kind:'hot'};
  if(typeof c?.focus==='string'&&c.focus.startsWith('show:')){
   const sid=c.focus.slice(5);
   const title=library.items.find(r=>r.id===sid)?.title??d.availableShows?.find?.(r=>r.id===sid)?.title??sid;
   return {text:`影院 · 瞄准《${title}》`,kind:'active'};
  }
  if(c?.focus==='exit')return {text:'影院 · 瞄准退出按钮',kind:'active'};
  if(c?.focus)return {text:'影院 · 瞄准工具栏',kind:'active'};
 }
 if(t.dock?.focus)return {text:`瞄准控制栏 · ${t.dock.focus}`,kind:'active'};
 if(Array.isArray(t.rays)&&t.rays.some(r=>r.hit))return {text:'射线对准目标',kind:'active'};
 if(Array.isArray(t.hands)&&t.hands.length){
  const label=t.hands.length>=2?'追踪双手':(t.hands[0].side==='left'?'追踪左手':'追踪右手');
  return {text:label,kind:'idle'};
 }
 if(Array.isArray(t.rays)&&t.rays.length)return {text:'射线指向中',kind:'idle'};
 return null;
}
const library=await openLibrary(null,AbortSignal.timeout(10000)).catch(()=>({items:[]}));
export const monitor=new Monitor(library);
const current=()=>devices.get(focus);
const log=(text,error=false)=>{
 const toast=$('toast');toast.hidden=false;toast.dataset.error=error;
 set(toast,text);clearTimeout(toastTimer);toastTimer=setTimeout(()=>toast.hidden=true,error?5200:2400);
};
async function post(path,data){
 const r=await fetch('/api/director/'+path,{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify(data),signal:AbortSignal.timeout(5000)});
 if(!r.ok)throw Error('请求失败 · HTTP '+r.status);
 return r.json();
}
async function send(action,payload={}){
 const targets=all?'all':[focus];
 if(action==='exitXr'&&!confirm('确定让'+(all?'所有在线设备':current()?.name)+'退出演出并返回大厅？'))return;
 try{
  const {cmdId,delivered}=await post('command',{targets,action,payload});
  if(!delivered.length)throw Error('没有可控制的在线头显');
  const entry=pending.get(cmdId)??{acks:new Map()};
  entry.count=delivered.length;
  entry.timer=setTimeout(()=>{
   if(pending.delete(cmdId))log('指令 #'+cmdId+' · '+entry.acks.size+'/'+entry.count+' 已确认，其余设备未响应',true);
  },20000);
  pending.set(cmdId,entry);receipt(cmdId);
 }catch(e){log(e.message,true);}
}
function receipt(id){
 const entry=pending.get(id);
 if(!entry?.count)return;
 const {acks,count}=entry;
 const list=[...acks.values()];
 const errors=list.filter(a=>!a.ok);
 const notes=list.filter(a=>a.ok&&a.message&&a.message!=='已执行');
 const text=errors.length
  ?errors.map(a=>(devices.get(a.deviceId)?.name||'设备')+' · '+a.message).join(' / ')
  :acks.size===count?(notes.length?notes.map(a=>a.message).join(' / '):'已执行'):'等待回执';
 log('#'+id+' · '+acks.size+'/'+count+' '+text,!!errors.length);
 if(acks.size===count){clearTimeout(entry.timer);pending.delete(id);}
}
function addDevice(d){
 const row=document.createElement('div'),select=document.createElement('button'),edit=document.createElement('button');
 row.className='device';row.dataset.id=d.deviceId;
 select.innerHTML='<b></b><span></span><small></small>';
 select.onclick=()=>{focus=d.deviceId;render();};
 edit.className='rename';edit.title='修改设备名称';edit.append(icon('pencil'));
 edit.onclick=async()=>{
  const name=prompt('修改设备名称',devices.get(d.deviceId).name)?.trim();
  if(name)try{await post('devices/'+d.deviceId+'/rename',{name});}catch(e){log(e.message,true);}
 };
 row.append(select,edit);$('devices').append(row);rows.set(d.deviceId,row);
}
function renderDevice(d){
 const row=rows.get(d.deviceId),t=d.telemetry;
 row.classList.toggle('offline',!d.online);
 pressed(row.firstChild,d.deviceId===focus);
 set(row.querySelector('b'),d.name);
 const tag=d.capabilities?.offline?' · 离线包':'';
 set(row.querySelector('span'),(d.online?phases[t?.phase]||'连接中':'离线')+tag);
 set(row.querySelector('small'),(t?.fps||'–')+' FPS');
}
function renderCasts(d,t,disabled){
 const casts=new Map([['cat:id01',{name:'ID01',castValue:'cat:id01',ready:true}]]);
 for(const c of (Array.isArray(d?.localCasts)?d.localCasts:[]))if(c?.castValue)casts.set(c.castValue,c);
 if(!casts.has('file'))casts.set('file',{name:'本机文件',castValue:'file',ready:false});
 const activeCast=t?.castValue||(t?.actorSource?.kind==='local-media'&&t.actorSource.mediaId?'seq:'+t.actorSource.mediaId:
  t?.actorId?.startsWith?.('local-')?'seq:'+t.actorId.slice(6):t?.actorId?'cat:'+t.actorId:'');
 const key=JSON.stringify([[...casts.values()],disabled,activeCast]);
 if(key===lastCasts)return;
 lastCasts=key;$('casts').replaceChildren();
 for(const c of casts.values()){
  const b=document.createElement('button');
  b.dataset.cast=c.castValue;
  b.textContent=(c.castValue==='cat:id01'?'默认 ID01':c.name)+' · '+(c.ready?'就绪':'不可用');
  b.disabled=disabled||!c.ready;
  pressed(b,activeCast===c.castValue);
  b.onclick=()=>send('selectActor',{castValue:c.castValue,name:c.name});$('casts').append(b);
 }
}
function timeline(c,disabled){
 const seek=$('seek'),duration=c?.duration||0;
 seek.disabled=disabled||!duration;
 if(!dragging){seek.max=duration||28;seek.value=c?.time||0;}
 set($('elapsed'),time(+seek.value));set($('duration'),'/ '+time(duration));
 seek.style.setProperty('--progress',100*seek.value/seek.max+'%');
 const beats=c?[0,c.awakenAtSec,c.petalAtSec,c.freezeAtSec,c.releaseAtSec,c.dissolveAtSec]:[];
 const key=duration+'-'+beats+'-'+disabled;
 if(key===lastBeats)return;
 lastBeats=key;$('beats').replaceChildren();
 beats.forEach((at,i)=>{
  const el=document.createElement('button');
  el.textContent=marks[i];el.title=time(at);el.style.left=at/duration*100+'%';
  el.disabled=disabled;el.onclick=()=>send('seek',{time:at});$('beats').append(el);
 });
}
function render(){
 const d=current(),t=d?.telemetry,count=online().length;
 const disabled=!connected||!(all?count:d?.online);
 for(const item of devices.values())renderDevice(item);
 document.body.classList.toggle('broadcast',all);
 pressed($('single'),!all);pressed($('all'),all);
 set($('network'),connected?count+' 台在线':library.directorEnabled?'重连中':'导播服务不可用');
 $('network').classList.toggle('live',connected);
 set($('focus'),d?.name||'实时监看');set($('target'),all?'群控 · '+count+' 台设备':d?.name||'未选择头显');
 set($('title'),library.items.find(r=>r.id===t?.showId)?.title??
  d?.availableShows?.find?.(r=>r.id===t?.showId)?.title??'');
 set($('phase'),!d?'待机':!d.online?'离线':phases[t?.phase]||'连接中');
 set($('zone'),!t?.viewer?'':t.viewer.inZone?'观影区内':'偏离观影区');
 $('zone').classList.toggle('away',t?.viewer?.inZone===false);
 const act=describeActivity(d,t),actEl=$('activity');
 if(actEl){
  actEl.hidden=!act;
  if(act){set(actEl,act.text);actEl.dataset.kind=act.kind;}
 }
 clearTimeout(activityTimer);
 const rec=d&&transientEvents.get(d.deviceId);
 if(rec&&rec.until>performance.now()){
  activityTimer=setTimeout(()=>render(),Math.max(80,rec.until-performance.now()+40));
 }
 set($('notice'),!library.directorEnabled?'请使用局域网主服务打开本页（8765 或 8443）':
  !d?'在同一服务上打开星穹剧场，设备将自动接入':t?.lastError||
  (monitor.actorMismatch?'头显舞者（'+monitor.actorMismatch+'）未在电脑 local-media 索引，监看暂用默认舞者':
   t?.castValue==='file'?'本机文件仅在头显播放，如电脑未索引同片源，监看将使用默认舞者':''));
 const inFoyer=!t||t.phase==='foyer',inStandby=t?.phase==='standby';
 set($('playLabel'),t?.clock?.playing?'暂停':t?.phase==='paused'?'续播':t?.phase==='ended'?'重新开始':'开始演出');
 $('openBtn')?.classList.toggle('go',inFoyer);
 $('playBtn')?.classList.toggle('go',inStandby||t?.phase==='paused'||t?.phase==='ended');
 set($('actor'),t?.actorName||'');
 for(const b of document.querySelectorAll('[data-action]')){
  b.disabled=disabled;
  const flag=toggles[b.dataset.action];
  if(flag)pressed(b,t?.flags?.[flag]);
 }
 const bundled=!all&&Array.isArray(d?.availableShows)?new Set(d.availableShows.map(s=>s.id)):null;
 for(const b of $('shows').children){
  const missing=bundled&&!bundled.has(b.dataset.show);
  pressed(b,b.dataset.show===t?.showId);
  b.disabled=disabled||!!missing;
  const base=library.items.find(r=>r.id===b.dataset.show)?.title||b.dataset.show;
  b.title=missing?base+'（该离线包未内置）':base;
 }
 renderCasts(d,t,disabled);timeline(t?.clock,disabled);
 const p=t?.loadProgress;
 $('progress').hidden=!p;if(p){$('progress').max=p.total||1;$('progress').value=p.completed||0;}
 monitor.update(d);
}
for(const show of library.items){
 const b=document.createElement('button');b.dataset.show=show.id;
 b.style.backgroundImage='linear-gradient(0deg,#050812ef,transparent 110%),url('+stageCover(show.stageId)+')';
 b.title=b.textContent=show.title;
 b.onclick=()=>send('selectShow',{showId:show.id,autoStart:$('auto').checked});
 $('shows').append(b);
}
for(const b of document.querySelectorAll('[data-action]'))b.onclick=()=>{
 const {action,side}=b.dataset,flag=toggles[action],payload=side?{side}:{};
 if(flag)payload[action==='mute'?'muted':action==='reality'?'vr':'enabled']=!current()?.telemetry?.flags?.[flag];
 send(action,payload);
};
$('all').onclick=()=>{all=true;render();};
$('single').onclick=()=>{all=false;render();};
$('mode').onchange=e=>monitor.setMode(e.target.value);
$('auto').onchange=e=>set($('autoText'),e.target.checked?'切换后自动开始演出':'切换后进入准备阶段');
$('seek').oninput=()=>{dragging=true;timeline(current()?.telemetry?.clock,false);};
$('seek').onchange=e=>{dragging=false;send('seek',{time:+e.target.value});};
$('seek').onpointercancel=()=>dragging=false;
function connect(){
 if(!library.directorEnabled)return;
 stream=new EventSource('/api/director/stream');
 stream.onopen=()=>{connected=true;render();};
 stream.onerror=()=>{connected=false;render();};
 stream.addEventListener('devices',e=>{
  devices.clear();
  for(const d of JSON.parse(e.data).devices){
   devices.set(d.deviceId,d);if(!rows.has(d.deviceId))addDevice(d);
  }
  for(const [key,row] of rows)if(!devices.has(key)){row.remove();rows.delete(key);}
  if(!devices.has(focus))focus=online()[0]?.deviceId??devices.keys().next().value;
  render();
 });
 stream.addEventListener('telemetry',e=>{
  const {deviceId,telemetry}=JSON.parse(e.data),d=devices.get(deviceId);
  if(!d)return;
  d.telemetry=telemetry;
  trackTransient(deviceId,telemetry);
  if(deviceId===focus)render();else renderDevice(d);
 });
 stream.addEventListener('ack',e=>{
  const ack=JSON.parse(e.data),id=ack.cmdId;
  // A local device can acknowledge before the command POST resolves.
  if(!pending.has(id)){
   const entry={acks:new Map()};pending.set(id,entry);
   setTimeout(()=>{if(!entry.count)pending.delete(id);},5000);
  }
  pending.get(id).acks.set(ack.deviceId,ack);receipt(id);
 });
}
render();connect();
addEventListener('beforeunload',()=>{stream?.close();stream=null;});
addEventListener('pagehide',()=>{stream?.close();stream=null;monitor.dispose();});
addEventListener('pageshow',e=>{if(e.persisted)connect();});
