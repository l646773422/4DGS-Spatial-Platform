// Attach only to a loopback probe or an explicitly selected, idle project landing page.
const {validateProbe}=require('./assert-probe.cjs');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const fs=require('node:fs'),path=require('node:path');
const endpoint=process.env.XR_CDP||'http://127.0.0.1:19644';
const origin='http://localhost:18768/probe.html';
const output=path.resolve(__dirname,'../..',process.env.STAGE_PROBE_OUT||'test-results/stage-upgrade');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// Browser sleeps can also prevent CDP evaluation from resolving at all.
async function evaluate(page,fn){
 let timer;
 try{
  return await Promise.race([page.evaluate(fn),new Promise((_,reject)=>{
   timer=setTimeout(()=>reject(Error('Probe did not respond within 15s')),15000);
  })]);
 }finally{clearTimeout(timer);}
}

async function selectProbe(browser){
 const context=browser.contexts()[0];
 let page=context.pages().find(p=>p.url().split('?')[0]===origin);
 if(!page&&process.env.XR_LANDING){
  page=context.pages().find(p=>p.url().split('?')[0]===process.env.XR_LANDING);
  if(page&&!await evaluate(page,()=>window.xrAssets?.host.phase==='idle'&&!document.querySelector('input[type=file]')?.files.length))throw Error('Project page in use');
 }
 if(!page)throw Error('Open '+origin+' in the headset first');
 if(page.url().startsWith(origin)&&await evaluate(page,()=>window.probe?.host?.session!=null))throw Error('XR probe session already active');
 return page;
}

async function startXR(page){
 await page.waitForFunction(()=>!document.querySelector('#start').disabled||window.probe?.stats.errors.length,null,{polling:200,timeout:60000});
 const ready=await evaluate(page,()=>({xr:!!navigator.xr,visibility:document.visibilityState,errors:probe.stats.errors}));
 console.log(ready);
 if(ready.errors.length||!ready.xr)throw Error('WebXR unavailable');
 const b=await page.locator('#start').boundingBox();
 await page.mouse.click(b.x+b.width/2,b.y+b.height/2);
 for(let n=0;n<60;n++){
  await wait(1000);
  const result=await evaluate(page,()=>probe.report(false));
  if(n%5===0)console.log(result.phase,result.visibility,result.sessionFrames,result.samples);
  if(result.done||result.errors.length||result.sessionErrors?.length||result.phase==='idle')break;
 }
}

// The synthetic browser test uses the same query, pixel checks and trace on
// both machines. Write partial runs on timeout. Never replace an earlier run.
async function captureProbe(page,query,{url=origin,out=output,local=false}={}){
 const desktop=query.has('desktop'),stencil=query.get('stencil')==='1';
 const provider=desktop?(local?'Desktop':'PICO browser')+' WebGL2, simulated stereo FBO, no XR session':'PICO WebXR probe';
 const mode=query.get('path')==='direct'?'direct':'float',stage=query.get('stage')==='probe';
 const name=[desktop?(local?'desktop':'pico-browser'):'pico',stage?'stage':'baseline',mode,
  ...(desktop?[]:[query.has('vr')?'vr':'ar']),stencil?'stencil':'default',Date.now()].join('-');
 const target=url+'?'+query;
 fs.mkdirSync(out,{recursive:true});
 const errors=[];
 const pageError=e=>errors.push(e.message);
 const consoleError=m=>{if(m.type()==='error'||m.text().includes('GL_INVALID'))errors.push(m.text().slice(0,350));};
 page.on('pageerror',pageError);
 page.on('console',consoleError);
 page.setDefaultTimeout(15000);
 let run,png,failure;
 const report=()=>evaluate(page,()=>window.probe?{...probe.report(),ua:navigator.userAgent,...(probe.host?{
  glError:probe.host.gl?.getError(),stencil:probe.host.layer?.stencil,antialias:probe.host.layer?.antialias}:{})}:null);
 try{
  await page.goto(target,{waitUntil:'domcontentloaded'});
  if(desktop)await page.waitForFunction(()=>window.probe?.png||window.probe?.stats.errors.length,null,{polling:200,timeout:60000});
  else await startXR(page);
  run=await report();
  if(desktop)png=await evaluate(page,()=>probe.png);
  if(errors.length)throw Error(errors.join(' / '));
  validateProbe(run,{headset:!desktop,stencil,quick:query.has('quick')});
 }catch(error){
  failure=String(error.stack||error);
  if(!run&&page.url()===target)run=await report().catch(()=>null);
 }finally{
  page.off('pageerror',pageError);
  page.off('console',consoleError);
  if(page.url()===target)await evaluate(page,()=>window.probe?.host?probe.stop():window.probe?.dispose?.())
   .catch(e=>{failure??=String(e);});
  run={mode,stage,samples:0,...run,provider,query:String(query),browserErrors:errors,failure};
  fs.writeFileSync(path.join(out,name+'.json'),JSON.stringify(run,null,2),{flag:'wx'});
  if(png)fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(png,'base64'),{flag:'wx'});
  console.log(name,run.samples,run.meanHz,run.p95,failure?'FAIL':'PASS');
 }
 return {name,run};
}

if(require.main===module)(async()=>{
 const query=new URLSearchParams(process.argv[2]||'');
 const browser=await chromium.connectOverCDP(endpoint,{timeout:8000});
 try{
  const {run}=await captureProbe(await selectProbe(browser),query);
  if(run.failure)throw Error(run.failure);
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
module.exports={captureProbe,selectProbe,output,endpoint,origin};
