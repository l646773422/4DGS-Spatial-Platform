'use strict';
// Real device only. The browser FBO probe and XR session receive different labels.
const {withDevice}=require('../pico-soak.cjs');
const {chromium}=require('../soak-pico.cjs');
const {captureProbe,origin}=require('../pico.cjs');
const {execFileSync,spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:sleep}=require('node:timers/promises');
const path=require('node:path'),fs=require('node:fs');
const cwd=path.resolve(__dirname,'../../..');
async function pico(url,run,{base=cwd,portable=false}={}){
 const output=path.resolve(cwd,'test-results/lumina-v2/pico',String(Date.now()));
 fs.mkdirSync(output,{recursive:true});
 const launcher=portable?['-u','review.py','--premiere','--no-browser','--port','18768']:['-u','tools/stages/serve-probe.py'];
 const server=spawn(process.env.PYTHON||'python',launcher,{cwd:base,windowsHide:true,stdio:['ignore','pipe','pipe']});
 const err=fs.createWriteStream(path.join(output,'requests.log'));
 server.stderr.pipe(err);
 try{
  const [start]=await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('Check port 18768')})]);
  if(portable&&!start.toString().startsWith('http://127.0.0.1:18768/'))throw Error('Portable test port in use');
  console.log(output);
  await withDevice({notify:()=>{}},async({serial,endpoint})=>{
   const shell=(...args)=>execFileSync('adb',['-s',serial,'shell',...args],{encoding:'utf8',windowsHide:true,timeout:10000}).trim();
   const wake=()=>shell('input','keyevent','KEYCODE_WAKEUP');
   const state=()=>({model:shell('getprop','ro.product.model'),power:shell('dumpsys','power').match(/mWakefulness=([^\s]+)/)?.[1],battery:shell('dumpsys','battery').split('\n').filter(x=>/level:|temperature:/.test(x))});
   const meta={start:state()};
   wake();
   if(!/^http:\/\/localhost:18768\/[a-z0-9./_?=&-]+$/i.test(url))throw Error('Invalid loopback project URL');
   url+=(url.includes('?')?'&':'?')+'probeRun='+Date.now();
   shell("am start -a android.intent.action.VIEW -d '"+url+"'");
   await sleep(2800);
   const browser=await chromium.connectOverCDP(endpoint,{timeout:10000});
   // Keep the panel awake only while a measurement is in flight. Do not change
   // device settings, grant permissions or emulate the wear sensor.
   const timer=setInterval(()=>{try{wake();}catch{}},7000);
   try{
    for(let n=0;n<25;n++){
     const page=browser.contexts().flatMap(c=>c.pages()).find(p=>p.url()===url);
     if(page){
      meta.page=await page.evaluate(()=>({ua:navigator.userAgent,visible:document.visibilityState,xr:!!navigator.xr}));
      console.log(meta);
      try{return await run({page,output,wake,state,meta});}
      finally{
       if(!page.isClosed()&&page.url().split('?')[0]===url.split('?')[0])await page.close().catch(()=>{});
      }
     }
     await sleep(500);
    }
    throw Error('No new project tab');
   }finally{clearInterval(timer);meta.end=state();fs.writeFileSync(path.join(output,'device.json'),JSON.stringify(meta,null,2));await browser.close();}
  });
 }finally{server.kill();err.end();}
}
module.exports={pico};
if(require.main===module)pico(origin+'?n0=1',async({page,output,wake,state})=>{
 const failures=[];
 for(const args of process.argv.slice(2)){
  wake();console.log(args,state());
  const {run}=await captureProbe(page,new URLSearchParams(args),{out:output});
  if(run.failure)failures.push(args);
 }
 if(failures.length)throw Error('Failed runs '+failures);
},{base:process.env.LUMINA_BASE||cwd}).catch(e=>{console.error(e);process.exitCode=1});

