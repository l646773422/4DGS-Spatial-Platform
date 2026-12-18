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