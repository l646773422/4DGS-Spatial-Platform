const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {mockSurfaces,tapSurface,overflowAction}=require('./ar-test-helpers.cjs');
const origin=process.env.TEST_ORIGIN||'http://127.0.0.1:8765',root=path.resolve(__dirname, '../..'),out=path.join(root,'test-results/content-retry');
fs.mkdirSync(out,{recursive:true});
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE}),errors=[];
 const newPage=async()=>{
  const page=await browser.newPage({viewport:{width:402,height:684}});page.setDefaultTimeout(45000);
  page.on('pageerror',e=>errors.push(e.message));await page.addInitScript(mockSurfaces);
  await page.goto(origin+'/ar/?content=id01');await page.waitForFunction(()=>window.arPrototype?.catalog);
  assert.equal(await page.locator('#retryAsset').count(),1,'Check TEST_ORIGIN: the server must expose the current retry UI');return page;
 };
 const ready=async page=>{await page.waitForFunction(()=>arPrototype.actor?.metrics.ready||arPrototype.actor?.metrics.error);assert.equal(await page.evaluate(()=>arPrototype.actor.metrics.error),null);};
 const stable=async page=>assert.deepEqual(await page.evaluate(()=>[testStarts,testRecenters]),[1,0]);
 try{
  const transient=await newPage();let calls=0;
  await transient.route('**/model.ftc?*',r=>++calls<=2?r.fulfill({status:503,body:'temporarily unavailable'}):r.continue());
  await transient.click('#start');
  try{await transient.waitForFunction(()=>arPrototype.actor?.metrics.loadProgress.retrying,null,{timeout:7000});}
  catch(error){console.error('Initial retry state',calls,await transient.evaluate(()=>({phase:arPrototype.state.phase,error:arPrototype.state.error,actor:arPrototype.actor?.metrics,events:arPrototype.state.events.slice(-5)})),errors);throw error;}
  await transient.waitForFunction(()=>arPrototype.state.renderReady);
  await transient.click('#menuButton');await transient.click('#menuButton');await tapSurface(transient,'table');
  const target=await transient.evaluate(()=>structuredClone(arPrototype.placement.target));
  await transient.screenshot({path:path.join(out,'automatic-network-retry.png')});await ready(transient);
  assert.equal(calls,3);assert.equal(await transient.evaluate(()=>arPrototype.actor.metrics.recoveries),0);
  assert.deepEqual(await transient.evaluate(()=>arPrototype.placement.target),target);await stable(transient);await transient.close();

  const corrupt=await newPage();let downloads=0;
  const bytes=fs.readFileSync(path.join(root,'ar/content/id01/model.ftc')),bad=Buffer.from(bytes);
  const {inspectFtcSequence}=await import('../../ar/generated/ftc-core.js');
  const sequence=inspectFtcSequence(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
  const start=sequence.segments[0].byteStart,hsize=bad.readUInt32LE(start+4),header=JSON.parse(bad.subarray(start+8,start+8+hsize));
  bad[start+8+hsize+header.blocks[0].compressedBytes-8]^=1;
  await corrupt.route('**/model.ftc?*',r=>++downloads===1?r.fulfill({contentType:'application/octet-stream',body:bad}):r.continue());
  await corrupt.click('#start');await ready(corrupt);await stable(corrupt);
  assert.equal(downloads,2);assert.equal(await corrupt.evaluate(()=>arPrototype.actor.metrics.recoveries),1);await corrupt.close();

  const gpu=await newPage();await gpu.evaluate(()=>{
   const original=WebGL2RenderingContext.prototype.texSubImage2D;
   WebGL2RenderingContext.prototype.texSubImage2D=function(...args){
    if(!window.uploadFailed&&args[8] instanceof Float32Array){window.uploadFailed=true;window.failedRenderer=arPrototype.actor.renderer;throw new Error('simulated GPU upload failure');}
    return original.apply(this,args);
   };
  });await gpu.click('#start');await ready(gpu);await stable(gpu);
  assert.equal(await gpu.evaluate(()=>arPrototype.actor.metrics.recoveries),1);
  assert.equal(await gpu.evaluate(()=>failedRenderer.gpuBytes),0);await gpu.close();

  // Recover an already placed, paused model after a Worker failure and network
  // outage. Manual retry must keep the camera, anchor and appearance settings.
  const manual=await newPage();let unavailable=false,requests=0;
  await manual.route('**/model.ftc?*',r=>{requests++;return unavailable?r.fulfill({status:503,body:'offline'}):r.continue();});
  await manual.click('#start');await ready(manual);await manual.waitForFunction(()=>arPrototype.state.renderReady);await tapSurface(manual,'table');await manual.click('#place');
  await manual.click('#playback');
  await manual.evaluate(()=>{
   document.getElementById('actorScale').value='0.5';document.getElementById('actorScale').dispatchEvent(new Event('input'));
   document.getElementById('yaw').value='27';document.getElementById('yaw').dispatchEvent(new Event('input'));
   arPrototype.actor.seek(.7);
  });
  const before=await manual.evaluate(()=>({session:arPrototype.state.sessionId,anchor:structuredClone(arPrototype.state.anchor),scale:arPrototype.state.actorScale,yaw:arPrototype.state.yaw,time:arPrototype.actor.time,playing:arPrototype.actor.playing}));
  unavailable=true;
  await manual.evaluate(()=>{window.previousRenderer=arPrototype.actor.renderer;arPrototype.actor.resident.entries[0].worker.dispatchEvent(new ErrorEvent('error',{message:'simulated Worker crash'}));});
  await manual.locator('#retryAsset').waitFor({state:'visible'});assert.equal(requests,4);
  assert.equal(await manual.locator('#assetProgress [data-state=error]').count(),1,'Only the failing stage is marked as failed');
  assert.equal(await manual.evaluate(()=>previousRenderer.gpuBytes),0);
  const failedFrames=await manual.evaluate(()=>arPrototype.state.frames);await manual.waitForTimeout(150);
  assert.ok(await manual.evaluate(()=>arPrototype.state.frames)>failedFrames);await stable(manual);
  await manual.screenshot({path:path.join(out,'manual-retry-phone.png')});
  unavailable=false;await manual.click('#retryAsset');await ready(manual);assert.equal(requests,5);await stable(manual);
  const after=await manual.evaluate(()=>({session:arPrototype.state.sessionId,anchor:arPrototype.state.anchor,scale:arPrototype.state.actorScale,yaw:arPrototype.state.yaw,time:arPrototype.actor.time,playing:arPrototype.actor.playing}));
  assert.deepEqual(after,before);await manual.close();

  const broken=await newPage();let brokenCalls=0;
  await broken.route('**/model.ftc?*',r=>{brokenCalls++;return r.fulfill({contentType:'application/octet-stream',body:'invalid ftc'});});
  await broken.click('#start');await broken.locator('#retryAsset').waitFor({state:'visible'});
  await broken.waitForTimeout(1300);assert.equal(brokenCalls,2,'Invalid content has only one preparation recovery');await stable(broken);await broken.close();

  for(const action of ['switch','close']){
   const cancelled=await newPage();let cancelledCalls=0;
   await cancelled.route('**/model.ftc?*',r=>{cancelledCalls++;return r.fulfill({status:503,body:'retry later'});});
   await cancelled.click('#start');await cancelled.waitForFunction(()=>arPrototype.actor?.metrics.loadProgress.retrying);
   if(action==='switch')await cancelled.selectOption('#content','cube');else await overflowAction(cancelled,'closeCamera');
   const stopped=cancelledCalls;await cancelled.waitForTimeout(2300);assert.equal(cancelledCalls,stopped,'Cancelling content clears retry timers');await cancelled.close();
  }
  assert.deepEqual(errors,[]);
  const report={result:'PASS',networkRecovery:true,corruptCacheRecovery:true,gpuRecovery:true,runtimeWorkerRecovery:true,manualRetry:true,anchorAndSessionPreserved:true,boundedRetries:true,cancelBackoff:true,physicalARValidated:false,errors};
  fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
