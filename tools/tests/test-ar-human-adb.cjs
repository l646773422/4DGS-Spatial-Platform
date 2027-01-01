// Only touches this project's existing Android tab. Real SDK, no pose injection.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const { tryLoadPlaywright } = require('./resolve-playwright.cjs');
const pw = tryLoadPlaywright();
if (!pw.ok) { console.log(`SKIP: test-ar-human-adb.cjs (${pw.reason})`); process.exit(0); }
const { chromium } = pw;
const root=path.resolve(__dirname, '../..'),origin='https://192.168.0.100:8443';
(async()=>{
 const browser=await chromium.connectOverCDP('http://127.0.0.1:19223',{timeout:10000});
 try{
  const page=browser.contexts()[0].pages().find(p=>p.url().startsWith(origin+'/ar/'));if(!page)throw new Error('Task AR tab is not open');
  const errors=[],externalOrigins=new Set();page.on('pageerror',e=>errors.push(e.message.slice(0,500)));
  page.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().startsWith(origin))externalOrigins.add(new URL(r.url()).origin);});
  const response=await page.goto(origin+'/ar/');const security=await response.securityDetails();
  await page.click('#preview');await page.waitForFunction(()=>arPrototype.state.actor?.ready||arPrototype.state.actor?.error,{},{timeout:60000});
  assert.equal(await page.evaluate(()=>arPrototype.state.actor.error),null);await page.waitForTimeout(1200);
  const gpu=await page.evaluate(()=>{
   const gl=document.querySelector('#camera').getContext('webgl2'),ext=gl.getExtension('WEBGL_debug_renderer_info');
   return {error:gl.getError(),renderer:ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER),canvas:[gl.drawingBufferWidth,gl.drawingBufferHeight]};
  });assert.equal(gpu.error,0);
  const preview=[];
  for(const time of [1,3,5,7,9.95]){
   await page.evaluate(t=>{arPrototype.actor.time=t;arPrototype.previewYaw=t*.5;},time);await page.waitForTimeout(600);
   preview.push(await page.evaluate(()=>({...arPrototype.state.actor})));assert.equal(await page.evaluate(()=>document.querySelector('#camera').getContext('webgl2').getError()),0);
  }
  // Measure display cadence outside initial loading, without screenshot stalls.
  const cadence=await page.evaluate(()=>new Promise(resolve=>{
   const start=performance.now(),intervals=[];let last=start;
   function tick(now){intervals.push(now-last);last=now;if(now-start<4000)requestAnimationFrame(tick);else{intervals.sort((a,b)=>a-b);resolve({fps:+(intervals.length*1000/(now-start)).toFixed(1),medianFrameMs:intervals[Math.floor(intervals.length*.5)],p95FrameMs:intervals[Math.floor(intervals.length*.95)]});}}
   requestAnimationFrame(tick);
  }));
  try{await page.screenshot({path:path.join(root,'test-results/ar-human-android-preview.png'),timeout:4000});}catch{}
  await page.goto(origin+'/ar/');await page.click('#start');
  await page.waitForFunction(()=>arPrototype.state.actor?.ready||arPrototype.state.actor?.error||arPrototype.state.error,{},{timeout:60000});
  assert.equal(await page.evaluate(()=>arPrototype.state.error),null);assert.equal(await page.evaluate(()=>arPrototype.state.actor.error),null);
  for(let i=0;i<8;i++){
   await page.waitForTimeout(1000);
   const s=await page.evaluate(()=>({mode:arPrototype.state.mode,tracking:arPrototype.state.tracking,fps:arPrototype.state.fps,frames:arPrototype.state.frames,canPlace:!document.querySelector('#place').disabled}));
   console.log(JSON.stringify(s));if(s.canPlace){await page.click('#place');await page.waitForTimeout(1500);break;}
  }
  const state=await page.evaluate(()=>structuredClone(arPrototype.state));
  const report={device:'OPPO Find N5 PKH120',security,certificateErrorsIgnored:false,gpu,preview,cadence,state,errors,externalOrigins:[...externalOrigins],physicalWalkaroundValidated:false};
  fs.writeFileSync(path.join(root,'test-results/ar-human-android.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify({gpu,cadence,ar:{mode:state.mode,tracking:state.tracking,fps:state.fps,frames:state.frames,actor:state.actor,anchor:state.anchor},errors,externalOrigins:[...externalOrigins]},null,2));
  assert.deepEqual(errors,[]);assert.ok(state.frames>0);assert.ok(state.actor.ready);
  // Leave the real AR camera ready for the user's short movement test.
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
