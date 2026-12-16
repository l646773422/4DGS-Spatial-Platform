const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {mockSurfaces,tapSurface,overflowAction}=require('./ar-test-helpers.cjs');
const origin=process.env.TEST_ORIGIN||'http://127.0.0.1:8765',out=path.resolve(__dirname, '../../test-results/decode');
fs.mkdirSync(out,{recursive:true});
function instrument(){
 window.uploadProbe={calls:0,maxSliceBytes:0,maxIndexSliceBytes:0,wholeTextureBytes:0,frameGaps:[]};
 const texSub=WebGL2RenderingContext.prototype.texSubImage2D,texImage=WebGL2RenderingContext.prototype.texImage2D,bufferSub=WebGL2RenderingContext.prototype.bufferSubData;
 WebGL2RenderingContext.prototype.texSubImage2D=function(...args){
  const data=args[8];if(ArrayBuffer.isView(data)){
   uploadProbe.calls++;uploadProbe.maxSliceBytes=Math.max(uploadProbe.maxSliceBytes,data.byteLength);
   // Make an unbounded batch of GPU calls show up as a reproducible long task.
   const start=performance.now();while(performance.now()-start<1){}
  }
  return texSub.apply(this,args);
 };
 WebGL2RenderingContext.prototype.texImage2D=function(...args){
  const data=args[8];if(ArrayBuffer.isView(data))uploadProbe.wholeTextureBytes=Math.max(uploadProbe.wholeTextureBytes,data.byteLength);
  return texImage.apply(this,args);
 };
 WebGL2RenderingContext.prototype.bufferSubData=function(...args){
  if(args[2] instanceof Uint32Array)uploadProbe.maxIndexSliceBytes=Math.max(uploadProbe.maxIndexSliceBytes,args[2].byteLength);
  return bufferSub.apply(this,args);
 };
 let previous=performance.now();
 const tick=now=>{if(uploadProbe.calls&&!window.arPrototype?.actor?.metrics.ready)uploadProbe.frameGaps.push(now-previous);previous=now;requestAnimationFrame(tick);};
 requestAnimationFrame(tick);
}
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE}),errors=[],traces=[];
 try{
  const newPage=async()=>{
   const page=await browser.newPage({viewport:{width:402,height:684}});page.setDefaultTimeout(60000);
   page.on('pageerror',e=>errors.push(e.message));await page.addInitScript(mockSurfaces);await page.addInitScript(instrument);
   const cdp=await page.context().newCDPSession(page);await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});
   await page.route('**/ar/report',async r=>{traces.push(r.request().postDataJSON());await r.fulfill({status:201,contentType:'application/json',body:'{"saved":true}'});});
   await page.goto(`${origin}/ar/?content=menggu-dance&trace=1`);await page.waitForFunction(()=>window.arPrototype?.catalog);
   await page.evaluate(()=>{testTracking='LIMITED';testReason='INITIALIZING';});return page;
  };
  const page=await newPage();await page.click('#start');await page.waitForFunction(()=>uploadProbe.calls>5);
  assert.equal(await page.evaluate(()=>arPrototype.state.tracking),'LIMITED','Decoding and upload run before tracking is ready');
  assert.equal(await page.evaluate(()=>arPrototype.actor.metrics.ready),false);
  await page.evaluate(()=>{testTracking='NORMAL';testReason='';});await page.waitForFunction(()=>arPrototype.state.renderReady);
  assert.equal(await page.evaluate(()=>arPrototype.actor.metrics.ready),false,'Upload continues after tracking becomes ready');
  const frames=await page.evaluate(()=>arPrototype.state.frames),began=Date.now();
  await page.click('#menuButton');await page.locator('#menuPanel').waitFor({state:'visible'});const clickLatencyMs=Date.now()-began;
  assert.ok(clickLatencyMs<500,`Menu input stalled for ${clickLatencyMs}ms`);
  await page.click('#menuButton');await tapSurface(page,'table');
  assert.equal(await page.locator('#place').isDisabled(),true,'Can select a surface while content is loading');
  assert.ok(await page.evaluate(()=>arPrototype.state.frames)>frames,'Tracking callbacks continue during uploads and input');
  await page.screenshot({path:path.join(out,'parallel-interactive.png')});
  await page.waitForFunction(()=>arPrototype.actor.metrics.ready||arPrototype.actor.metrics.error);
  const metrics=await page.evaluate(()=>structuredClone(arPrototype.actor.metrics));assert.equal(metrics.error,null);assert.equal(metrics.segments.length,4);
  for(const segment of metrics.segments){
   assert.equal(segment.codec,'pako-2.2.0');assert.equal(segment.directFields,true);
   assert.ok(segment.totalMs>0);assert.ok(segment.uploadMs>0);assert.ok(segment.firstSortMs>=0);
   assert.ok(segment.phases.some(p=>p.step==='times:inflate'));assert.ok(segment.phases.some(p=>p.step==='times:convert'));
  }
  assert.ok(metrics.segments[0].avoidedCopyBytes>42*1048576);
  assert.ok(traces.some(t=>t.kind==='ar-load-trace-v1'&&t.actor.decoder==='pako-2.2.0'));
  await page.click('#place');await page.waitForFunction(()=>arPrototype.actor.metrics.drawnFrames>2&&arPrototype.actor.metrics.points>0);
  assert.equal(await page.evaluate(()=>document.getElementById('camera').getContext('webgl2').getError()),0);
  const probe=await page.evaluate(()=>structuredClone(uploadProbe));
  assert.ok(probe.calls>100);assert.ok(probe.maxSliceBytes<=262144);assert.ok(probe.maxIndexSliceBytes<=262144);
  assert.equal(probe.wholeTextureBytes,0);assert.ok(probe.frameGaps.length>20);
  assert.ok(Math.max(...probe.frameGaps)<500,'An upload froze rendering for half a second');
  await page.screenshot({path:path.join(out,'ready.png')});await page.close();
  for(const action of ['switch','close']){
   const cancelled=await newPage();await cancelled.click('#start');await cancelled.waitForFunction(()=>uploadProbe.calls>5&&arPrototype.actor.renderer.pending.size>0);
   await cancelled.evaluate(()=>window.oldActor=arPrototype.actor);
   if(action==='switch')await cancelled.selectOption('#content','cube');else await overflowAction(cancelled,'closeCamera');
   await cancelled.waitForFunction(()=>oldActor.disposed&&oldActor.renderer.pending.size===0&&oldActor.renderer.gpuBytes===0);
   const calls=await cancelled.evaluate(()=>uploadProbe.calls);await cancelled.waitForTimeout(100);
   assert.equal(await cancelled.evaluate(()=>uploadProbe.calls),calls,'Disposed uploads must stop immediately');
   assert.equal(await cancelled.evaluate(()=>arPrototype.actor),null);await cancelled.close();
  }
  assert.deepEqual(errors,[]);
  const report={result:'PASS',physicalARValidated:false,environment:'Desktop Chrome, 4x CPU throttle and 1ms artificial upload cost',parallel:true,inputDuringUpload:true,cancelDuringUpload:true,clickLatencyMs,probe,metrics,errors};
  fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify({result:'PASS',parallel:true,inputDuringUpload:true,cancelDuringUpload:true,clickLatencyMs,maxTextureSlice:probe.maxSliceBytes,maxIndexSlice:probe.maxIndexSliceBytes,maxFrameGap:Math.max(...probe.frameGaps),errors},null,2));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
