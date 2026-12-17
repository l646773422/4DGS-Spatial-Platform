import {apiURL,diagnosticField} from './api.js';

const status=document.createElement('div');
status.id='offlineStatus';
status.setAttribute('role','alert');
status.hidden=true;
document.body.append(status);
const info=document.documentElement.dataset;
async function heartbeat(){
 try{
  const response=await fetch(apiURL('show-default'),{method:'HEAD',cache:'no-store',mode:'same-origin',
   redirect:'error',signal:AbortSignal.timeout(6000)});
  if(!response.ok)throw Error();
  status.hidden=true;
 }catch{
  status.textContent='离线服务已中断。请从任务栏返回星穹剧场，或从桌面图标重新打开。';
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

const save=document.getElementById('offlineSave');
if(save)save.onclick=()=>{
 const app=window.premiere;
 const recorder=app?.recorder;
 const result={release:info.offline,run:recorder?.sessionId,time:new Date().toISOString(),
  secure:isSecureContext,xr:!!navigator.xr,preflight:app?.preflight?.result,
  report:app?.report(),previous:recorder?.previous,errors:recorder?.errors,
  events:recorder?.breadcrumbs,gl:recorder?.glCaps};
 const link=document.createElement('a');
 link.href=URL.createObjectURL(new Blob([JSON.stringify(result,diagnosticField,2)],{type:'application/json'}));
 link.download='LUMINA-offline-'+Date.now()+'.json';
 link.click();
 setTimeout(()=>URL.revokeObjectURL(link.href),15000);
 save.textContent='诊断码 '+info.offline+' · '+(result.run||'').slice(-6);
};
