import {apiURL,diagnosticField} from './api.js';

const status=document.createElement('div');
status.id='offlineStatus';
status.setAttribute('role','alert');
status.hidden=true;
document.body.append(status);
const info=document.documentElement.dataset;
const host=window.LuminaHost||null;

async function heartbeat(){
 try{
  const response=await fetch(apiURL('show-default'),{method:'HEAD',cache:'no-store',mode:'same-origin',
   redirect:'error',signal:AbortSignal.timeout(6000)});
  if(!response.ok)throw Error();
  status.hidden=true;
 }catch{
  status.textContent=host?'离线服务已中断，请重新打开应用。':'离线服务已中断。请从任务栏返回星穹剧场，或从桌面图标重新打开。';
  status.hidden=false;
 }
}
let timer;
addEventListener('pageshow',()=>{
 heartbeat();
 clearInterval(timer);
 timer=setInterval(heartbeat,15000);
});
addEventListener('pagehide',()=>clearInterval(timer));

let drawer,menuBtn;
function setDrawer(open){
 if(!drawer||!menuBtn)return;
 drawer.hidden=!open;
 menuBtn.setAttribute('aria-expanded',String(open));
}

function mountSettings(){
 const nav=document.querySelector('#foyer header nav');
 const save=document.getElementById('offlineSave');
 if(!nav&&!save)return;
 if(save){
  save.onclick=()=>{
   const app=window.premiere;
   const recorder=app?.recorder;
   const result={release:info.offline,run:recorder?.sessionId,time:new Date().toISOString(),
    secure:isSecureContext,xr:!!navigator.xr,preflight:app?.preflight?.result,
    report:app?.report?.(),previous:recorder?.recoverPreviousCrash?.()??null,errors:recorder?.errors,
    events:recorder?.breadcrumbs,gl:recorder?.glCaps};
   const link=document.createElement('a');
   link.href=URL.createObjectURL(new Blob([JSON.stringify(result,diagnosticField,2)],{type:'application/json'}));
   link.download='LUMINA-offline-'+Date.now()+'.json';
   link.click();
   setTimeout(()=>URL.revokeObjectURL(link.href),15000);
   save.textContent='诊断码 '+info.offline+' · '+(result.run||'').slice(-6);
  };
 }
 if(!nav)return;
 menuBtn=document.createElement('button');
 menuBtn.id='offlineMenu';
 menuBtn.type='button';
 menuBtn.textContent='管理';
 menuBtn.setAttribute('aria-expanded','false');
 menuBtn.onclick=e=>{e.stopPropagation();setDrawer(drawer.hidden);};
 nav.append(menuBtn);

 drawer=document.createElement('div');
 drawer.id='offlineDrawer';
 drawer.hidden=true;
 const head=document.createElement('div');
 head.className='od-head';
 head.textContent='星穹剧场 · 离线版本 '+(host?.releaseVersion?.()||info.offline||'');
 drawer.append(head);

 const addAction=(label,fn,cls)=>{
  const btn=document.createElement('button');
  btn.type='button';
  btn.textContent=label;
  if(cls)btn.className=cls;
  btn.onclick=()=>{setDrawer(false);fn();};
  drawer.append(btn);
  return btn;
 };

 if(save)drawer.append(save);

 // Optional LAN Director Console bridge (pure offline manual when unavailable).
 const dirBox=document.createElement('div');
 dirBox.className='od-director';
 dirBox.hidden=true;
 const dirTitle=document.createElement('div');
 dirTitle.className='od-sub';
 dirTitle.textContent='局域网导播台（可选）';
 const dirState=document.createElement('div');
 dirState.className='od-status';
 const dirScan=document.createElement('button');
 dirScan.type='button';dirScan.textContent='扫描局域网导播台';
 const dirRow=document.createElement('div');
 dirRow.className='od-row';
 const dirInput=document.createElement('input');
 dirInput.type='text';dirInput.placeholder='例如 192.168.0.100:8765';dirInput.className='od-input';
 const dirConnect=document.createElement('button');
 dirConnect.type='button';dirConnect.textContent='连接';dirConnect.className='od-small';
 dirRow.append(dirInput,dirConnect);
 const dirDisconnect=document.createElement('button');
 dirDisconnect.type='button';dirDisconnect.textContent='断开导播 · 仅本地手动';dirDisconnect.hidden=true;
 const dirHint=document.createElement('div');
 dirHint.className='od-hint';
 dirBox.append(dirTitle,dirState,dirScan,dirRow,dirDisconnect,dirHint);
 drawer.append(dirBox);

 function renderDirector(st,msg=''){
  dirBox.hidden=!st?.relay;
  if(!st?.relay)return;
  if(st.available&&st.target){
   dirState.textContent='已连接 · '+st.target.replace(/^http:\/\//,'');
   dirState.dataset.live='true';
   dirDisconnect.hidden=false;
   if(!dirInput.value)dirInput.value=st.target.replace(/^http:\/\//,'');
  }else{
   dirState.textContent=st.manualOnly?'当前：纯手动模式（已断开导播）':'当前：离线手动（未发现局域网导播台）';
   dirState.dataset.live='false';
   dirDisconnect.hidden=true;
   if(!dirInput.value&&st.discovered?.[0]?.url)dirInput.value=st.discovered[0].url.replace(/^http:\/\//,'');
  }
  dirHint.textContent=msg||(st.available?'已接入导播台：开场复用片源开场，可自由手势自启或由导播控场':'无网络时可完全离线手动播放');
 }
 async function directorApi(path,payload){
  const opts=payload
   ?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}
   :{method:'GET'};
  const r=await fetch(apiURL('director/'+path),{...opts,cache:'no-store',mode:'same-origin',redirect:'error',
   signal:AbortSignal.timeout(5000)});
  const data=await r.json().catch(()=>({}));
  if(!r.ok)throw Error(data.error||('HTTP '+r.status));
  return data;
 }
 async function refreshDirector(probe=false){
  try{
   const st=await directorApi('status'+(probe?'?probe=1':''));
   renderDirector(st);
   if(st.available&&!st.manualOnly)window.premiere?.director?.enable?.();
  }catch{dirBox.hidden=true;}
 }
 dirScan.onclick=async()=>{
  dirScan.disabled=true;dirHint.textContent='正在扫描局域网导播台…';
  try{
   const st=await directorApi('config',{action:'scan',autoConnect:true});
   renderDirector(st,st.available?'已自动连入局域网导播台':'未发现导播台，可手动输入电脑 IP:8765');
   if(st.available)await window.premiere?.director?.enable?.();
  }catch(e){dirHint.textContent=e.message;}
  finally{dirScan.disabled=false;}
 };
 dirConnect.onclick=async()=>{
  const value=dirInput.value.trim();
  if(!value){dirHint.textContent='请输入电脑局域网地址（如 192.168.0.100:8765）';return;}
  dirConnect.disabled=true;dirHint.textContent='正在连接…';
  try{
   const st=await directorApi('config',{action:'connect',target:value});
   renderDirector(st,'已连入导播台');
   await window.premiere?.director?.enable?.();
  }catch(e){dirHint.textContent=e.message;}
  finally{dirConnect.disabled=false;}
 };
 dirDisconnect.onclick=async()=>{
  dirDisconnect.disabled=true;
  try{
   const st=await directorApi('config',{action:'disconnect'});
   window.premiere?.director?.disable?.();
   renderDirector(st,'已切回纯离线手动模式');
  }catch(e){dirHint.textContent=e.message;}
  finally{dirDisconnect.disabled=false;}
 };
 refreshDirector(false);

 if(host){
  addAction(host.hasExternalMedia?.()?'片源导入与完整校验':'完整校验片源',()=>host.openSetup());
  addAction('导出宿主诊断',()=>host.saveHostDiagnostics());
  if(host.canOpenBrowser?.())addAction('兼容模式 · 系统浏览器打开',()=>host.openInBrowser());
  addAction('退出应用',()=>host.exitApp(),'od-danger');
 }
 document.body.append(drawer);
 document.addEventListener('click',e=>{
  if(!drawer.hidden&&!drawer.contains(e.target)&&e.target!==menuBtn)setDrawer(false);
 });
 addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!drawer.hidden)setDrawer(false);
 });
}
mountSettings();

window.__luminaOfflineBack=()=>{
 if(drawer&&!drawer.hidden){setDrawer(false);return 'handled';}
 const scene=window.premiere?.scene;
 if(scene){scene.command({action:'exit'});return 'handled';}
 return 'exit';
};