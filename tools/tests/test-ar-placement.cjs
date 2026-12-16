// Synthetic-provider tests verify UI/placement contracts, not real-world SLAM.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {tapSurface,openDiagnostics,openCalibration}=require('./ar-test-helpers.cjs');
const root=path.resolve(__dirname, '../..');
const mock=`(()=>{
  let modules=[],timer;window.testTracking='NORMAL';window.testType='FEATURE_POINT';window.testX=0;window.testRotation={x:0,y:0,z:0,w:1};
  window.XR8={loadChunk:async()=>{},clearCameraPipelineModules:()=>{modules=[]},addCameraPipelineModules:m=>modules=m,
    XrConfig:{device:()=>({MOBILE:1}),camera:()=>({BACK:1})},GlTextureRenderer:{pipelineModule:()=>({name:'background'})},
    XrController:{configure:()=>{},updateCameraProjectionMatrix:()=>{},pipelineModule:()=>({name:'tracking'}),recenter:()=>{window.testRecenters=(window.testRecenters||0)+1;},
      hitTest:()=>[{type:window.testType,position:{x:.2,y:0,z:-1.5},rotation:window.testRotation,distance:2}]},
    run:({canvas})=>{
      const GLctx=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:true});
      modules.forEach(m=>m.onStart?.({canvas,GLctx}));
      timer=setInterval(()=>{
        const f=1/Math.tan(48*Math.PI/360),a=canvas.width/canvas.height;
        const reality={position:{x:window.testX,y:1.5,z:0},rotation:{x:-Math.sin(Math.PI/8),y:0,z:0,w:Math.cos(Math.PI/8)},trackingStatus:window.testTracking,
          trackingReason:'',intrinsics:[f/a,0,0,0,0,f,0,0,0,0,-1.0002,-1,0,0,-.020002,0]};
        window.testIntrinsics=reality.intrinsics;
        modules.forEach(m=>m.onUpdate?.({processCpuResult:{reality}}));modules.forEach(m=>m.onRender?.());
      },30);
    },stop:()=>clearInterval(timer),pause:()=>{},resume:()=>{}};
  dispatchEvent(new Event('xrloaded'));
})();`;
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/ar/vendor/xr/xr.js',r=>r.fulfill({contentType:'text/javascript',body:mock}));
  const human=process.argv.includes('--human');
  await page.goto((process.env.TEST_ORIGIN||'http://127.0.0.1:8765')+'/ar/?content='+ (human?'human':'cube'));await page.click('#start');
  await page.waitForFunction(()=>arPrototype.state.mode==='ar');
  await page.waitForFunction(()=>arPrototype.state.renderReady);await tapSurface(page,'floor');
  // Actual 8th Wall often returns FEATURE_POINT only. The estimated floor
  // must still be placeable, without relabeling that point as a detected plane.
  await page.waitForFunction(()=>!document.querySelector('#place').disabled);await page.click('#place');
  const anchor=await page.evaluate(()=>({...arPrototype.state.anchor}));assert.equal(anchor.y,0);assert.ok(anchor.z<0);
  assert.equal(await page.evaluate(()=>arPrototype.state.placementType),'ENGINE_ESTIMATED_GROUND');
  if(human){
   assert.equal(await page.evaluate(()=>arPrototype.state.actorScale),.1,'Ground placement also starts at 0.1x');
   await page.click('#appearance summary');
   await page.locator('#actorScale').fill('5');await page.locator('#actorScale').dispatchEvent('input');
   assert.equal(await page.evaluate(()=>arPrototype.state.height),8);
   assert.deepEqual(await page.evaluate(()=>({...arPrototype.state.anchor})),anchor,'Scale changes must preserve the placed world anchor');
   await page.click('#scaleReset');
  }
  await page.evaluate(()=>window.testX=.5);await page.waitForTimeout(150);
  assert.deepEqual(await page.evaluate(()=>({...arPrototype.state.anchor})),anchor,'Camera movement must not move the anchor');
  await openDiagnostics(page);await page.click('#markReturn');assert.equal(await page.evaluate(()=>arPrototype.state.returns.length),1);await page.click('#closeDetails');
  await page.click('#uiToggle');assert.equal(await page.locator('#controls').isVisible(),false);
  const hiddenAnchor=await page.evaluate(()=>({...arPrototype.state.anchor}));
  await page.waitForTimeout(120);assert.deepEqual(await page.evaluate(()=>({...arPrototype.state.anchor})),hiddenAnchor);
  await page.click('#uiToggle');
  await page.evaluate(()=>window.testTracking='LIMITED');await page.waitForTimeout(150);
  assert.ok((await page.locator('#instruction').innerText()).includes('暂时隐藏'));
  assert.equal(await page.evaluate(()=>arPrototype.state.renderReady),false);
  await page.evaluate(()=>window.testTracking='NORMAL');await page.waitForTimeout(180);
  assert.equal(await page.evaluate(()=>arPrototype.state.renderReady),false,'Recovery must wait for stable tracking');
  await page.waitForFunction(()=>arPrototype.state.renderReady);
  assert.deepEqual(await page.evaluate(()=>({...arPrototype.state.anchor})),hiddenAnchor,'Recovery must not rewrite the world anchor');
  await page.evaluate(()=>window.testTracking='LIMITED');await page.waitForTimeout(120);
  await page.click('#reset');assert.equal(await page.evaluate(()=>arPrototype.state.anchor),null);
  await page.waitForTimeout(150);assert.equal(await page.locator('#place').isDisabled(),true);
  await page.evaluate(()=>window.testTracking='NORMAL');await page.waitForFunction(()=>arPrototype.state.renderReady);await tapSurface(page,'floor');await page.waitForFunction(()=>!document.querySelector('#place').disabled);
  await page.click('#place');assert.equal(await page.evaluate(()=>arPrototype.state.placementType),'ENGINE_ESTIMATED_GROUND');
  const beforeFit=await page.evaluate(()=>({...arPrototype.state.anchor}));
  await openCalibration(page);
  assert.equal(await page.locator('#groundFit').isVisible(),true);
  if(human){
   assert.equal(await page.evaluate(()=>arPrototype.actor.playing),false);
   assert.equal(await page.evaluate(()=>arPrototype.actor.time),1,'Calibration selects a grounded reference pose');
   const time=await page.evaluate(()=>arPrototype.actor.time);await page.waitForTimeout(120);
   assert.equal(await page.evaluate(()=>arPrototype.actor.time),time,'Calibration holds the animation pose');
  }
  await page.click('#groundDown');assert.equal(await page.evaluate(()=>arPrototype.state.anchor.y),-.01);
  const lowered=await page.evaluate(()=>({...arPrototype.state.anchor}));assert.equal(lowered.x,beforeFit.x);assert.equal(lowered.z,beforeFit.z);
  await page.evaluate(()=>window.testX=1);await page.waitForTimeout(120);
  assert.deepEqual(await page.evaluate(()=>({...arPrototype.state.anchor})),lowered,'Calibrated anchor stays fixed when camera moves');
  await page.click('#groundUp');assert.equal(await page.evaluate(()=>arPrototype.state.anchor.y),0);
  await page.locator('#groundOffset').fill('0.1');await page.locator('#groundOffset').dispatchEvent('input');
  assert.equal(await page.evaluate(()=>arPrototype.state.anchor.y),.1);
  await page.screenshot({path:path.join(root,'test-results/ar-ground-fit'+(human?'-human':'')+'.png')});
  await page.click('#groundFitDone');assert.equal(await page.locator('#groundFit').isVisible(),false);
  if(human)assert.equal(await page.evaluate(()=>arPrototype.actor.playing),true);
  if(human){
   await page.click('#playback');await openCalibration(page);await page.click('#groundFitDone');
   assert.equal(await page.evaluate(()=>arPrototype.actor.playing),false,'Manual pause is preserved after calibration');
   await page.click('#playback');
  }
  await openDiagnostics(page);await page.locator('#recenter').click();
  assert.equal(await page.evaluate(()=>window.testRecenters),1);assert.equal(await page.evaluate(()=>arPrototype.state.anchor),null);
  assert.equal(await page.evaluate(()=>arPrototype.state.placementType),null);
  assert.equal(await page.evaluate(()=>arPrototype.state.groundOffset),0,'Recenter must discard the old origin height correction');
  assert.deepEqual(errors,[]);
  if(human){await page.waitForFunction(()=>arPrototype.actor.metrics.drawnFrames>0);assert.equal(await page.evaluate(()=>document.querySelector('#camera').getContext('webgl2').getError()),0);}
  const report={result:'PASS',content:human?'human':'cube',provider:'synthetic test double',physicalTrackingValidated:false,featureOnlyResultDoesNotBlockEstimatedFloor:true,
    estimatedFloorExplicitlyLabeled:true,fixedWorldAnchor:true,replacement:true,recenter:true,heightAdjustment:true,collapsibleUI:true,trackingRecoveryGate:true,groundCalibration:{oneCmSteps:true,animationHeld:human?true:null,worldAnchorFixed:true,recenterClearsOffset:true},trackingLoss:true,returnMark:true,errors};
  fs.writeFileSync(path.join(root,'test-results/ar-placement'+(human?'-human':'')+'.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
