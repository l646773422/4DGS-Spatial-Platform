import {ShowApi} from './api.js';
import {History,mergeShow,validated} from './history.js';
import {Timeline} from './timeline.js';
import {Inspector} from './inspector.js';
import {Viewport} from './viewport.js';
import {createObject,findItem,ground,isMovable,removeItem} from './gizmo.js';
import {prepareAudio} from './audio-prep.js';
import {builtInShow} from '../show-library.js';
import {STAGES} from '../show-blueprint.js';
import {sections,setTrack,tracks} from './authoring.js';

const $=id=>document.getElementById(id);
const selectedSection=id=>Object.hasOwn(sections,id);
const json=show=>JSON.stringify(show,null,2)+'\n';
function compareFields(old,local,remote,path=''){
 const same=JSON.stringify;
 if(same(old)===same(local)&&same(old)===same(remote))return [];
 if([old,local,remote].every(v=>v&&typeof v==='object')){
  const fields=new Set([old,local,remote].flatMap(v=>Object.keys(v)));
  return Array.from(fields,k=>compareFields(old[k],local[k],remote[k],path+'/'+k)).flat();
 }
 const format=v=>(same(v)??'已删除').slice(0,320);
 return [path+'\n  原稿  '+format(old)+'\n  本地  '+format(local)+'\n  磁盘  '+format(remote)];
}

class Editor{
 constructor(){
  this.api=new ShowApi();
  this.selection='@stage';
  this.viewport=new Viewport(this);
 }
 get show(){return this.history.value;}
 get row(){return this.api.library.items.find(s=>s.id===this.show.id);}
 get loading(){return !!this.transaction||!this.viewport.ready;}
 notice(message,error=false){
  const el=$('toast');
  el.textContent=message;
  el.className='toast show'+(error?' error':'');
  clearTimeout(this.toast);
  this.toast=setTimeout(()=>el.classList.remove('show'),error?5000:2400);
 }
 async start(){
  const query=new URLSearchParams(location.search);
  const [api,...shows]=await Promise.all([this.api.open(),...Object.keys(STAGES).map(builtInShow)]);
  this.presets=Object.fromEntries(shows.map(show=>[show.id,show]));
  const id=api.library.items.some(row=>row.id===query.get('show'))?query.get('show'):api.library.defaultShowId;
  this.timeline=new Timeline(this);
  this.inspector=new Inspector(this);
  let warning;
  try{
   const {show,etag}=await api.library.get(id);
   this.load(show,etag);
  }catch(error){
   warning='无法打开所选剧目 · '+error.message;
   const fallback=api.library.items.find(row=>row.builtin&&!row.overridden&&row.id!==id);
   if(fallback){
    const {show,etag}=await api.library.get(fallback.id);
    this.load(show,etag);
   }else this.duplicate(shows[0]);
  }
  this.bind();
  await this.viewport.mount();
  $('workbench').setAttribute('aria-busy','false');
  if(api.library.dynamic)this.pollTimer=setInterval(()=>this.poll(),2000);
  if(warning)this.notice(warning+'，已打开「'+this.show.title+'」',true);
  else if(!api.writable)this.notice('只读会话 · 可在本机编辑及导出 JSON');
 }
 load(show,etag,fresh=false){
  this.history=new History(show,{catalog:this.api.catalog,fresh});
  this.etag=etag;this.selection='@stage';
  this.timeline.setView('scene');
  this.conflict(false);
  const url=new URL(location.href);
  if(!fresh)url.searchParams.set('show',show.id);
  else url.searchParams.delete('show');
  history.replaceState(null,'',url);
  this.picker();
  this.render();
 }
 picker(){
  const {items,defaultShowId}=this.api.library;
  const options=items.map(row=>new Option((row.id===defaultShowId?'★ ':'')+
   (row.id===this.show.id?this.show.title:row.title),row.id));
  if(!this.row)options.unshift(new Option(this.show.title,this.show.id));
  $('showSelect').replaceChildren(...options);$('showSelect').value=this.show.id;
 }
 buttons(){
  if(!this.history)return;
  const {api,viewport,history:h}=this;
  const {dirty}=h,readonly=!api.writable,locked=this.loading;
  const isDefault=api.library.defaultShowId===this.show.id;
  const blocked=viewport.budget?.picoVerdict==='block'||!!viewport.fault;
  const access=$('access');
  access.textContent=readonly?'只读':isDefault?'默认首映':'可编辑';
  access.title=readonly?'使用 serve.py 启动时打印的含令牌链接开启保存功能':'草稿保存在本机 local-shows';
  access.classList.toggle('readonly',readonly);
  $('dirtyDot').classList.toggle('show',dirty);
  $('btnUndo').disabled=locked||!h.canUndo;
  $('btnRedo').disabled=locked||!h.canRedo;
  $('btnDuplicate').disabled=locked;
  $('btnReset').disabled=locked||!this.row?.builtin||!(dirty||this.row.overridden&&!readonly);
  $('btnSave').disabled=locked||readonly||!dirty||isDefault&&blocked||!!viewport.fault;
  $('btnSave').title=readonly?access.title:isDefault&&blocked?'默认首映必须符合 PICO 预算，请先复制剧目':'保存到本机 · Ctrl+S';
  $('btnPushPico').disabled=readonly||locked||blocked||dirty||!this.etag||!!this.hasConflict;
  if(readonly)$('btnPushPico').title=access.title;
  else if(!blocked)$('btnPushPico').title=dirty?'请先保存草稿':this.hasConflict?'请先比较版本':'推送当前版本至 PICO 剧场大厅';
  $('btnPlay').disabled=$('btnRewind').disabled=!viewport.ready;
  $('showSelect').disabled=locked;
  $('revLabel').textContent='rev.'+this.show.revision;
  $('theatre').href='../premiere.html?profile=v2'+(this.row?'&show='+this.show.id:'');
  $('theatre').title=dirty?'在剧场查看已保存的版本':'在剧场打开演出';
 }
 render(source){
  const {show}=this;
  if(!selectedSection(this.selection)&&!findItem(show,this.selection))this.selection='@stage';
  this.viewport.updateBudget();
  this.buttons();
  if(source!=='notes')$('notesInput').value=show.notes??'';
  if(!['notes','gizmo'].includes(source))this.inspector.outline(source==='selection');
  if(source==='entry')this.inspector.refreshEntries();
  else if(!['field','notes'].includes(source))this.inspector.render();
  if(!['notes','gizmo'].includes(source))this.timeline.render();
  if(!source||source==='entry')this.picker();
  if(!['selection','notes'].includes(source))this.viewport.request(show,source==='history');
 }
 select(id){
  this.timeline.setView(id==='@curves'?'curves':['@opening','@music'].includes(id)?'score':'scene');
  if(id===this.selection){this.timeline.render();return;}
  this.history.end();this.selection=id;this.render('selection');
 }
 edit(fn,key=null,source=null){
  if(this.transaction)return false;
  try{
   if(this.history.edit(fn,key))this.render(source);
   return true;
  }catch(error){this.notice(error.message,true);return false;}
 }
 end(){
  this.history.end();this.inspector.outline();
 }
 undo(redo=false){
  if(this.loading)return;
  if(redo?this.history.redo():this.history.undo()){
   this.render('history');this.picker();
  }
 }
 add(id,name){
  let next;
  if(this.edit(s=>{next=createObject(s,id,name).id;}))this.select(next);
 }
 addEffect(type){
  let id;
  if(this.edit(s=>{
   const item=structuredClone(this.presets[s.stage.id].effects.find(row=>row.type===type));
   item.by='human';item.enabled=true;
   while(findItem(s,item.id))item.id+='-1';
   if(type==='star-core'&&s.timeline.awakenAtSec<=2.55)item.end='awaken';
   s.effects.push(item);id=item.id;
  }))this.select(id);
 }
 remove(id){
  this.edit(s=>removeItem(s,id));
 }
 ground(){
  if(!isMovable(findItem(this.show,this.selection)))return this.notice('请先选中演员、展示桌、道具或舞美组件');
  if(this.edit(s=>ground(s,findItem(s,this.selection)))){
   this.notice(findItem(this.show,this.selection).tableId?'已吸附到桌面槽位':'已贴合舞台地面');
  }
 }
 duplicate(source=this.show){
  const next=structuredClone(source);
  next.id='show-'+[...crypto.getRandomValues(new Uint8Array(5))].map(n=>n.toString(16).padStart(2,'0')).join('');
  next.revision=0;
  next.title=[...source.title.replace(/ · 副本$/,'')].slice(0,112).join('')+' · 副本';
  next.meta={...next.meta,author:'human'};
  this.load(next,null,true);
  this.notice('已复制到本地草稿 · 可在舞台属性中修改剧名');
 }
 discard(){
  return !this.history.dirty||confirm('当前剧目尚未保存，确定放弃这次修改？');
 }
 async run(task){
  if(this.transaction)return;
  this.transaction=true;this.buttons();
  try{await task();}
  catch(error){
   if(error.status===412){
    this.conflict(true);
    await this.compare().catch(e=>this.notice(e.message,true));
   }else this.notice(error.message,true);
  }finally{this.transaction=false;this.buttons();}
 }
 async changeShow(id){
  if(!this.discard()){this.picker();return;}
  await this.run(async()=>{
   await this.api.media();
   const {show,etag}=await this.api.library.get(id);
   this.load(show,etag);
  });
  this.picker();
 }
 async reset(){
  if(!this.row?.builtin)return;
  if(!confirm('恢复内置剧目会丢弃当前修改'+(this.row.overridden&&this.api.writable?'，并删除本机覆盖草稿':'')+'。确定恢复？'))return;
  await this.run(async()=>{
   const id=this.show.id;
   if(this.api.writable&&this.row.overridden)await this.api.restore(id,this.etag);
   await this.api.refresh();
   const {show,etag}=await this.api.library.get(id);
   this.load(show,etag);
   this.notice('已恢复内置剧目');
  });
 }
 save(){
  if($('btnSave').disabled)return;
  return this.run(async()=>{
   const show=this.show;
   const {data,etag}=await this.api.save(show,this.etag);
   this.etag=etag;
   this.history.saved(data,show);
   this.conflict(false);
   const url=new URL(location.href);url.searchParams.set('show',show.id);history.replaceState(null,'',url);
   await this.api.refresh();this.picker();
   this.notice('已保存 · '+data.title+' · rev.'+data.revision);
  });
 }
 publish(){
  if($('btnPushPico').disabled)return;
  return this.run(async()=>{
   await this.api.setDefault(this.show.id,this.etag);
   await this.api.refresh();this.picker();
   this.notice('默认首映已更新 · 在头显刷新星穹剧场即可查看');
  });
 }
 conflict(value){
  this.hasConflict=value;
  $('conflictBanner').hidden=!value;
  if(!value)$('conflictModal').close();
 }
 async poll(){
  if(this.polling||this.transaction||document.hidden)return;
  this.polling=true;
  const {etag,history:h}=this;
  try{
   const before=JSON.stringify(this.api.library.items),previousDefault=this.api.library.defaultShowId;
   const after=await this.api.refresh();
   if(this.transaction||this.etag!==etag||this.history!==h)return;
   if(before!==JSON.stringify(after.items)||previousDefault!==after.defaultShowId)this.picker();
   if(etag&&this.row?.etag!==etag)this.conflict(true);
   this.buttons();this.pollFailed=false;
  }catch{
   if(!this.pollFailed)this.notice('暂时无法检查磁盘版本，草稿仍在本机',true);
   this.pollFailed=true;
  }finally{this.polling=false;}
 }
 async compare(){
  const {history:h,show}=this;
  await Promise.all([this.api.refresh(),this.api.media()]);
  if(h!==this.history)return;
  const remote=this.row?await this.api.library.get(show.id):null;
  if(h!==this.history||show!==this.show)return;
  const merged=remote&&h.base?mergeShow(h.base,show,remote.show):null;
  const conflicts=merged?.conflicts;
  const dialog=$('conflictModal');
  $('comparison').textContent=!remote?'磁盘上的剧目已删除。可将本地修改另存为一份新剧目。':
   !merged?'剧目编号已被占用。可将本地修改另存为副本。':
   conflicts.length?'双方修改了同一字段或锁定项。请比较后加载磁盘版本，或保留本地副本。':
   '改动没有冲突，可合并本地与磁盘修改。合并后请检查并保存。';
  $('differences').textContent=remote&&merged?compareFields(h.base,show,remote.show).join('\n\n'):show.title;
  $('reloadRemote').disabled=!remote;
  $('mergeRemote').disabled=!merged||!!conflicts.length;
  $('later').onclick=()=>dialog.close();
  $('keepLocal').onclick=()=>this.duplicate();
  $('reloadRemote').onclick=()=>{
   if(!h.dirty||confirm('加载磁盘版本将放弃本机未保存的修改，确定继续？'))this.load(remote.show,remote.etag);
  };
  $('mergeRemote').onclick=()=>{
   try{
    h.rebase(remote.show,merged.show);this.etag=remote.etag;
    this.conflict(false);this.render();this.notice('已合并，请检查并保存');
   }catch(error){$('comparison').textContent=error.message;}
  };
  if(!dialog.open)dialog.showModal();
 }
 async refreshMedia(){
  try{await this.api.media();this.render('selection');this.notice('已刷新本地素材');}
  catch(e){this.notice(e.message,true);}
 }
 openAudio(slot='mainTrack'){
  if(!this.api.writable)return;
  this.audioSlot=slot;
  $('audioTitle').textContent='上传'+tracks[slot];
  $('audioProcBox').hidden=true;
  $('musicFile').value='';
  $('audioModal').showModal();
 }
 alignTrack(track){
  this.edit(s=>{
   s.timeline.bpm=track.bpm;
   const bar=240/track.bpm,anchor=s.timeline.awakenAtSec;
   const bars=Math.max(0,Math.min(Math.round((anchor-track.firstDownbeatSec)/bar),
    Math.floor((track.durationSec-track.firstDownbeatSec)/bar)));
   s.audio.offsetSec=Number((track.firstDownbeatSec+bar*bars-anchor).toFixed(4));
  });
 }
 async upload(file){
  if(!file||this.uploading||!this.api.writable)return;
  this.uploading=true;
  const slot=this.audioSlot;
  const current=this.history;
  const progress=(percentage,title)=>{
   $('audioProcStep').textContent=title;$('audioProcPct').textContent=percentage+'%';
   $('audioProcBar').style.width=percentage+'%';
  };
  $('audioDrop').disabled=$('btnCloseAudio').disabled=true;
  $('audioProcBox').hidden=false;
  try{
   const converted=await prepareAudio(file,progress);
   progress(85,'保存到本机素材库');
   const {data:track}=await this.api.upload(converted);
   await this.api.media();
   progress(100,'完成');
   if(current!==this.history)return;
   this.edit(s=>{
    setTrack(s,slot,{kind:'local-media',mediaId:track.id});
    if(slot==='mainTrack'&&converted.detected)s.timeline.bpm=track.bpm;
   });
   $('audioModal').close();
   this.notice(tracks[slot]+'已就绪 · '+(slot!=='mainTrack'?track.originalName:converted.detected?track.bpm+' BPM，可对齐苏醒拍':'节拍不明确，可用 Tap Tempo 测拍'));
  }catch(error){progress(0,error.message);}
  finally{this.uploading=false;$('audioDrop').disabled=$('btnCloseAudio').disabled=false;}
 }
 async importJson(file){
  if(!file)return;
  try{
   if(file.size>262144)throw Error('蓝图不能超过 256 KiB');
   await this.api.media();
   const show=validated(JSON.parse((await file.text()).replace(/^\uFEFF/,'')),this.api.catalog);
   if(!this.discard())return;
   if(this.api.writable&&this.api.library.items.some(row=>row.id===show.id))this.duplicate(show);
   else{
    if(this.api.writable)show.revision=0;
    this.load(show,null,true);
   }
   $('jsonModal').close();this.notice('已导入蓝图 · '+this.show.title);
  }catch(error){
   $('jsonPre').textContent='导入失败 · '+error.message+'\n\n'+json(this.show);
   $('jsonPre').scrollTop=0;
  }
 }
 download(){
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([json(this.show)],{type:'application/json'}));
  a.download=this.show.id+'.json';a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
 }
 bind(){
  $('showSelect').onchange=e=>this.changeShow(e.target.value);
  $('notesInput').maxLength=8000;
  $('notesInput').oninput=e=>this.edit(s=>{s.notes=e.target.value;},'notes','notes');
  $('notesInput').onblur=()=>this.history.end();
  $('btnSave').onclick=()=>this.save();
  $('btnPushPico').onclick=()=>this.publish();
  $('btnDuplicate').onclick=()=>this.duplicate();
  $('btnReset').onclick=()=>this.reset();
  $('btnUndo').onclick=()=>this.undo();
  $('btnRedo').onclick=()=>this.undo(true);
  $('editTimeline').onclick=()=>this.select('@timeline');
  $('conflictBanner').onclick=()=>this.compare().catch(e=>this.notice(e.message,true));
  $('btnExportJson').onclick=()=>{
   $('jsonTitle').textContent='演出蓝图 · ShowBlueprint v'+this.show.schemaVersion;
   $('jsonPre').textContent=json(this.show);$('jsonModal').showModal();
  };
  $('btnCloseJson').onclick=()=>$('jsonModal').close();
  $('btnDownload').onclick=()=>this.download();
  $('btnImport').onclick=()=>{$('jsonFile').value='';$('jsonFile').click();};
  $('jsonFile').onchange=e=>this.importJson(e.target.files[0]);
  $('btnCopyJson').onclick=async()=>{
   try{
    await navigator.clipboard.writeText(json(this.show));
    $('btnCopyJson').textContent='已复制';
   }catch{
    const range=document.createRange();range.selectNodeContents($('jsonPre'));
    const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
    $('btnCopyJson').textContent='按 Ctrl+C 复制';
   }
   setTimeout(()=>{$('btnCopyJson').textContent='复制';},1800);
  };
  $('btnCloseAudio').onclick=()=>$('audioModal').close();
  $('audioModal').oncancel=e=>{if(this.uploading)e.preventDefault();};
  $('musicFile').onchange=e=>this.upload(e.target.files[0]);
  $('audioDrop').onclick=()=>$('musicFile').click();
  $('audioDrop').ondragover=e=>e.preventDefault();
  $('audioDrop').ondrop=e=>{e.preventDefault();this.upload(e.dataTransfer.files[0]);};
  document.addEventListener('keydown',e=>{
   if(e.isComposing||document.querySelector('dialog[open]'))return;
   const key=e.key.toLowerCase(),modifier=e.ctrlKey||e.metaKey;
   if(modifier&&key==='s'){
    e.preventDefault();e.target.blur?.();this.save();return;
   }
   if(e.target.matches('input, textarea, select, [contenteditable]')||e.altKey||this.loading)return;
   if(modifier){
    if(['z','y'].includes(key)){e.preventDefault();this.undo(key==='y'||e.shiftKey);}
    return;
   }
   if(key===' '&&!e.defaultPrevented){e.preventDefault();if(!e.repeat)this.viewport.play();}
   if(['w','e','r'].includes(key))this.viewport.tool({w:'move',e:'rotate',r:'scale'}[key]);
   if(key==='g')this.ground();
   if(key==='delete'&&[...this.show.tables,...this.show.props,...(this.show.widgets??[])].some(i=>i.id===this.selection))this.remove(this.selection);
  });
  addEventListener('resize',()=>this.timeline.render());
  addEventListener('beforeunload',e=>{
   if(this.history.dirty){e.preventDefault();e.returnValue='';}
  });
  addEventListener('pagehide',e=>{
   if(!e.persisted){clearInterval(this.pollTimer);this.viewport.dispose();}
  });
  document.addEventListener('visibilitychange',()=>{
   if(document.hidden)this.viewport.scene?.suspend();
   else if(this.api.library.dynamic)this.poll();
  });
 }
}

const editor=new Editor();
window.showEditor={
 get show(){return editor.history?.value;},
 get selection(){return editor.selection;},
 get session(){return editor.viewport.session;},
 get ready(){return !editor.loading&&!editor.viewport.busy&&!editor.viewport.fault;},
 get budget(){return editor.viewport.budget;},
 get controls(){return editor.viewport.gizmo?.controls;}
};
editor.start().catch(error=>editor.viewport.fail(error));
