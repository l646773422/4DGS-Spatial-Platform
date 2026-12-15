'use strict';

// Optional launcher for a USB-authorized device. For an existing project
// server and user-managed forward use test-stage-soak.cjs --pico directly.
const {spawn,execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const fs=require('node:fs'),path=require('node:path');
const {candidate,profile,chromium}=require('./soak-pico.cjs');
const query=profile(process.env);
const exec=promisify(execFile);
const root=path.resolve(__dirname,'../..');
const project='http://localhost:18768/ar/xr/?'+query;
const usbPort='tcp:18768';

async function command(...args){
 const {stdout}=await exec('adb',args,{windowsHide:true,timeout:10000,maxBuffer:4*1024*1024});
 return stdout.trim();
}

function authorized(lines,preferred){
 const devices=lines.split(/\r?\n/).map(s=>s.match(/^(\S+)\s+device\b/)?.[1]).filter(Boolean);
 if(preferred&&devices.includes(preferred))return preferred;
 if(!preferred&&devices.length===1)return devices[0];
 throw Error('Connect and authorize a single PICO via USB, or set XR_ADB_SERIAL to the authorized serial.');
}

function debugSocket(text,preferred){
 const sockets=[...new Set(Array.from(text.matchAll(/@(weblayer_devtools_remote_\d+|chrome_devtools_remote(?:_\d+)?)\s*$/gm),m=>m[1]))];
 if(preferred)return sockets.includes(preferred)?preferred:null;
 if(sockets.length>1)throw Error('Several browser debugging sockets. Choose the PICO browser with XR_DEVTOOLS_SOCKET.');
 return sockets[0];
}

async function withDevice({adb=command,serial,socket,open=false,signal,notify=console.log},fn){
 serial=authorized(await adb('devices'),serial);
 const shell=(...args)=>adb('-s',serial,...args);
 const brand=await shell('shell','getprop','ro.product.manufacturer');
 const model=await shell('shell','getprop','ro.product.model');
 if(!/pico/i.test(brand+' '+model)&&!/pico/i.test(await shell('shell','getprop','ro.product.brand')))throw Error('The authorized device is not identified as PICO.');
 const routes=(await shell('reverse','--list')).split(/\r?\n/).map(s=>s.trim().split(/\s+/).slice(-2));
 const route=routes.find(row=>row[0]===usbPort);
 if(route&&route[1]!==usbPort)throw Error('An existing reverse route uses device port 18768. It has been left in place.');
 let reverse=false,port;
 try{
  signal?.throwIfAborted();
  if(!route){
   await shell('reverse','--no-rebind',usbPort,usbPort);
   reverse=true;
  }
  if(open)await shell('shell',"am start -a android.intent.action.VIEW -d '"+project+"'");
  notify('请在头显打开以下专用页面，点击进入 AR 并授权。工具不会代替用户点击。\n'+project);
  let selected;
  for(let n=0;n<60;n++){
   signal?.throwIfAborted();
   selected=debugSocket(await shell('shell','cat','/proc/net/unix'),socket);
   if(selected)break;
   await delay(2000,null,{signal});
  }
  if(!selected)throw Error('Open the PICO browser and enable browser USB debugging.');
  const raw=await shell('forward','tcp:0','localabstract:'+selected);
  if(!/^\d{1,5}$/.test(raw)||!Number(raw)||Number(raw)>65535)throw Error('adb did not return a temporary port.');
  port=raw;
  await fn({serial,endpoint:'http://127.0.0.1:'+port});
 }finally{
  const clean=async(...args)=>{
   try{await shell(...args);}catch{console.warn('请手动检查本次映射',...args);process.exitCode=1;}
  };
  if(port)await clean('forward','--remove','tcp:'+port);
  if(reverse)await clean('reverse','--remove',usbPort);
 }
}

async function waitForSession(endpoint,signal){
 const browser=await chromium.connectOverCDP(endpoint,{timeout:12000,noDefaults:true});
 try{
  for(let i=0;i<180;i++){
   signal.throwIfAborted();
   const matches=browser.contexts().flatMap(c=>c.pages()).filter(p=>candidate(p.url(),query));
   if(matches.length>1)throw Error('Close duplicate soak tabs before running.');
   if(matches.length){
    const status=await Promise.race([matches[0].evaluate(()=>{
     const h=window.xrObjects?.host;
     return {errors:h?.state.current?.errors,ready:h?.phase==='running'&&h.state.current.lastRenderedViews===2&&
      h.renderer?.stage?.warmed&&h.renderer.motions?.values().next().value?.metrics.drawnFrames>=10};
    }).catch(()=>null),delay(7000,null,{signal,ref:false})]);
    if(status?.errors?.length)throw Error('PICO session error: '+JSON.stringify(status.errors));
    if(status?.ready)return;
   }
   await delay(1000,null,{signal});
  }
  throw Error('No eligible active immersive-ar session within 3 minutes.');
 }finally{await browser.close();}
}

async function main(){
 const args=process.argv.slice(2);
 if(args.filter(a=>['--smoke','--full'].includes(a)).length!==1||args.some(a=>!['--smoke','--full','--open'].includes(a))){
  throw Error('node tools/stages/pico-soak.cjs (--smoke|--full) [--open]');
 }
 fs.accessSync(path.join(root,'dist/I3DV_Anchor_690_v3.gsseq'));
 const ctrl=new AbortController(),{signal}=ctrl;
 const abort=()=>ctrl.abort();
 process.once('SIGINT',abort);process.once('SIGTERM',abort);
 const server=spawn(process.env.PYTHON||'python',['-u','tools/stages/serve-probe.py','--port','18768'],
  {cwd:root,windowsHide:true,stdio:['ignore','pipe','ignore']});
 try{
  const ready=await Promise.race([once(server.stdout,'data').then(([b])=>String(b).trim()),
   once(server,'exit').then(()=>''),delay(12000,'',{signal,ref:false})]);
  if(ready!=='18768')throw Error('Cannot open the temporary server on 18768. Existing servers may use the manual CDP workflow.');
  await withDevice({open:args.includes('--open'),serial:process.env.XR_ADB_SERIAL,socket:process.env.XR_DEVTOOLS_SOCKET,signal},
   async({serial,endpoint})=>{
    await waitForSession(endpoint,signal);
    signal.throwIfAborted();
    console.log('已确认双眼会话，进入记录。请保持佩戴，避免浏览器切出。');
    const runner=spawn(process.execPath,['tools/test-stage-soak.cjs','--pico',args.includes('--full')?'--full':'--smoke'],
     {cwd:root,stdio:'inherit',windowsHide:true,env:{...process.env,XR_ADB_SERIAL:serial,XR_CDP:endpoint}});
    const stop=()=>runner.kill();
    signal.addEventListener('abort',stop,{once:true});
    try{
     const [code]=await once(runner,'exit');
     if(code!==0)throw Error('PICO soak failed, inspect the trace.');
    }finally{signal.removeEventListener('abort',stop);}
   });
 }finally{
  if(server.exitCode==null)server.kill();
  process.off('SIGINT',abort);process.off('SIGTERM',abort);
 }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={withDevice,authorized,debugSocket,project,waitForSession};
