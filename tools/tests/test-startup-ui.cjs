const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {mockSurfaces,tapSurface}=require('./ar-test-helpers.cjs');
const origin=process.env.TEST_ORIGIN||'http://127.0.0.1:8765',out=path.resolve(__dirname, '../../test-results/startup');fs.mkdirSync(out,{recursive:true});
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE}),errors=[];
 const newPage=async(content='cube')=>{
  const page=await browser.newPage({viewport:{width:402,height:684}});page.setDefaultTimeout(30000);page.on('pageerror',e=>errors.push(e.message));await page.addInitScript(mockSurfaces);
  await page.goto(`${origin}/ar/?content=${content}`);await page.waitForFunction(()=>window.arPrototype?.catalog);return page;
 };
 try{
  const sensor=await newPage();
  await sensor.evaluate(()=>{window.DeviceOrientationEvent=class{static requestPermission(){return new Promise(resolve=>window.finishPermission=resolve);}};});
  await sensor.click('#start');await sensor.waitForFunction(()=>arPrototype.startup.blocker==='permissions');
  await sensor.click('#minimalStatus');assert.match(await sensor.locator('#startupBlocker').textContent(),/运动授权/);
  await sensor.evaluate(()=>finishPermission('granted'));await sensor.waitForFunction(()=>arPrototype.state.renderReady);await sensor.close();

  const engine=await newPage();await engine.evaluate(()=>window.testHoldEngine=true);await engine.click('#start');
  await engine.waitForFunction(()=>arPrototype.startup.blocker==='slam');await engine.click('#minimalStatus');
  assert.equal(await engine.locator('#startupStages [data-stage=runtime]').getAttribute('data-state'),'done');
  assert.match(await engine.locator('#startupAdvice').textContent(),/移动手机不能加快/);await engine.screenshot({path:path.join(out,'01-engine-module.png')});
  await engine.evaluate(()=>finishEngine());await engine.waitForFunction(()=>arPrototype.state.renderReady);await engine.close();

  const camera=await newPage();await camera.evaluate(()=>XR8.run=()=>{});await camera.click('#start');
  await camera.waitForFunction(()=>!!window.testCameraModule);await camera.evaluate(()=>testCameraModule.onCameraStatusChange({status:'hasStream'}));
  await camera.click('#minimalStatus');assert.match(await camera.locator('#startupObservation').textContent(),/等待视频画面/);
  assert.equal(await camera.locator('#startupStages [data-stage=pose]').getAttribute('data-state'),'pending');
  await camera.evaluate(()=>testCameraModule.onCameraStatusChange({status:'failed'}));
  await camera.waitForFunction(()=>!arPrototype.startup.running);assert.equal(await camera.evaluate(()=>arPrototype.startup.blocker),'camera');await camera.close();

  const page=await newPage();await page.evaluate(()=>{testNoPose=true;testTracking='LIMITED';testReason='INITIALIZING';});await page.click('#start');
  await page.waitForFunction(()=>arPrototype.startup.blocker==='pose');await page.click('#minimalStatus');
  await page.evaluate(()=>testCameraModule.onUpdate({processCpuResult:{reality:{position:{},rotation:{},intrinsics:new Array(16).fill(0)}}}));
  assert.equal(await page.evaluate(()=>arPrototype.startup.blocker),'pose','Malformed data is not counted as a valid first pose');
  assert.match(await page.locator('#startupBlocker').textContent(),/首份位姿/);assert.equal(await page.locator('#startupDetails progress').count(),0,'No invented percentage for tracking');
  await page.screenshot({path:path.join(out,'02-first-pose.png')});
  await page.evaluate(()=>testNoPose=false);await page.waitForFunction(()=>arPrototype.startup.blocker==='tracking');
  await page.waitForFunction(()=>arPrototype.startup.waitSeconds>=8);
  assert.match(await page.locator('#startupTracking').textContent(),/LIMITED \/ INITIALIZING/);
  await page.waitForFunction(()=>document.getElementById('controls').dataset.slow==='true');
  await page.screenshot({path:path.join(out,'03-tracking-detail.png')});
  await page.click('#closeStartupDetails');await page.screenshot({path:path.join(out,'04-tracking-compact.png')});
  assert.equal(await page.evaluate(()=>testRecenters),0,'A long wait never automatically recenters');
  await page.waitForFunction(()=>arPrototype.startup.waitSeconds>=15);await page.click('#minimalStatus');
  await page.locator('#restartTracking').waitFor({state:'visible'});await page.click('#restartTracking');
  assert.equal(await page.evaluate(()=>testRecenters),1);assert.ok(await page.evaluate(()=>arPrototype.startup.waitSeconds<2));
  await page.evaluate(()=>testTracking='NORMAL');await page.waitForFunction(()=>arPrototype.startup.blocker==='stability');
  assert.equal(await page.evaluate(()=>arPrototype.startup.steps.find(s=>s.id==='tracking').state),'done');
  await page.waitForFunction(()=>arPrototype.startup.blocker==='ready');await page.waitForFunction(()=>document.getElementById('minimalStatus').textContent==='已定位');
  assert.equal(await page.locator('#startupElapsed').isVisible(),false);
  await page.evaluate(()=>XR8.pause());const elapsed=await page.evaluate(()=>arPrototype.startup.elapsedMs);
  await page.waitForTimeout(200);assert.equal(await page.evaluate(()=>arPrototype.startup.elapsedMs),elapsed);
  await page.evaluate(()=>XR8.resume());await page.waitForFunction(()=>arPrototype.startup.blocker==='ready');
  await page.evaluate(()=>testNoPose=true);await page.waitForFunction(()=>arPrototype.startup.observations.lastPoseAgeMs>=2300);
  await page.click('#minimalStatus');await page.waitForFunction(()=>document.getElementById('startupBlocker').textContent.includes('等待位姿更新'));
  await page.evaluate(()=>testNoPose=false);await page.waitForFunction(()=>arPrototype.startup.blocker==='ready');
  let saved;
  await page.route('**/ar/report',async route=>{saved=route.request().postDataJSON();await route.fulfill({status:201,contentType:'application/json',body:'{"saved":true}'});});
  await page.click('#saveStartup');await page.locator('#startupSaveStatus').filter({hasText:'已保存'}).waitFor();
  assert.ok(saved.startup.firstTrackingReadyMs>=15000);assert.ok(saved.startup.observations.frames>0);assert.equal(saved.startup.steps.length,9);await page.close();

  const human=await newPage('id01');let release;
  const gate=new Promise(resolve=>release=resolve);await human.route('**/model.ftc?*',async route=>{await gate;await route.continue();});
  await human.click('#start');await human.waitForFunction(()=>arPrototype.state.renderReady&&arPrototype.surfaces.length>0);
  await tapSurface(human,'table');await human.waitForFunction(()=>document.getElementById('instruction').textContent.includes('内容准备'));
  assert.equal(await human.locator('#place').isDisabled(),true);await human.click('#minimalStatus');
  assert.match(await human.locator('#startupBlocker').textContent(),/内容准备/);assert.match(await human.locator('#startupTracking').textContent(),/NORMAL/);
  await human.screenshot({path:path.join(out,'05-content-independent.png')});
  release();await human.waitForFunction(()=>arPrototype.actor?.metrics.ready);await human.waitForFunction(()=>!document.getElementById('place').disabled);
  assert.equal(await human.evaluate(()=>testStarts),1,'Content completion does not restart tracking');await human.close();
  assert.deepEqual(errors,[]);
  const report={result:'PASS',permissions:true,scriptVsModule:true,cameraStreamVsVideo:true,firstPose:true,initializingWait:true,stableGate:true,stalledCallbacks:true,backgroundExcluded:true,contentIndependent:true,manualRestart:true,savedTimingReport:true,physicalARValidated:false};
  fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
