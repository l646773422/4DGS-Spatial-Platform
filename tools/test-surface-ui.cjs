// Synthetic poses test placement behavior; they do not measure physical SLAM.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin=process.env.TEST_ORIGIN||'http://127.0.0.1:8765';
const out=path.resolve(__dirname,'../test-results/surfaces');fs.mkdirSync(out,{recursive:true});
const mock=()=>{
 let modules=[],timer;
 window.testTracking='NORMAL';window.testX=0;window.testStarts=0;window.testRecenters=0;window.testHoldEngine=false;
 window.XR8={loadChunk:async()=>{if(window.testHoldEngine)await new Promise(resolve=>window.finishEngine=resolve);},
  clearCameraPipelineModules(){modules=[];},addCameraPipelineModules(value){modules=value;},
  XrConfig:{device:()=>({MOBILE:1}),camera:()=>({BACK:1})},GlTextureRenderer:{pipelineModule:()=>({})},
  XrController:{configure(){},updateCameraProjectionMatrix(){},pipelineModule:()=>({}),recenter(){window.testRecenters++;}},
  run({canvas}){
   window.testStarts++;const GLctx=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:true});
   for(const m of modules)m.onStart?.({GLctx});
   timer=setInterval(()=>{
    const f=1/Math.tan(48*Math.PI/360),aspect=canvas.width/canvas.height;
    const reality={position:{x:window.testX,y:1.5,z:0},rotation:{x:-Math.sin(Math.PI/8),y:0,z:0,w:Math.cos(Math.PI/8)},trackingStatus:window.testTracking,
     intrinsics:[f/aspect,0,0,0,0,f,0,0,0,0,-1.0002,-1,0,0,-.020002,0]};
    for(const m of modules)m.onUpdate?.({processCpuResult:{reality}});
    for(const m of modules)m.onRender?.();
   },30);
  },stop(){clearInterval(timer);},pause(){},resume(){}};
};
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE});
 const errors=[];
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(90000);
  page.on('pageerror',e=>errors.push(e.message));await page.addInitScript(mock);
  await page.goto(origin+'/ar/?content=cube');await page.click('#start');
  await page.waitForFunction(()=>arPrototype.state.renderReady);
  assert.equal(await page.evaluate(()=>testX),0,'No walking or circling is required by the application gate');
  for(const kind of ['table','slope','wall','floor']){
   await page.selectOption('#surface',kind);
   await page.waitForFunction(()=>!document.getElementById('selectSurface').disabled);
   if(kind!=='floor')assert.match(await page.locator('#surfaceSource').textContent(),/手动对齐/);
   if(kind==='table'){
    await page.locator('#camera').click({position:{x:270,y:250}});
    const point=await page.evaluate(()=>({...arPrototype.placement.target}));
    await page.evaluate(()=>window.testX=.05);await page.waitForTimeout(150);
    assert.deepEqual(await page.evaluate(()=>({...arPrototype.placement.target})),point,'Tapped plane selection must not snap back to screen center');
   }
   await page.click('#selectSurface');await page.waitForFunction(()=>!document.getElementById('place').disabled);
   await page.click('#place');
   const anchor=await page.evaluate(()=>({...arPrototype.state.anchor}));
   assert.equal(await page.evaluate(()=>arPrototype.placement.phase),'placed');
   if(kind==='table')assert.ok(anchor.y>.1,'Table position must not be forced back to ground Y=0');
   if(kind==='wall')assert.ok(Math.abs((await page.evaluate(()=>arPrototype.placement.plane.normal))[1])<1e-6);
   await page.evaluate(()=>window.testX+=.2);
   await page.waitForFunction(()=>arPrototype.state.camera.position.x===testX);
   await page.waitForFunction(()=>arPrototype.state.renderReady);
   assert.deepEqual(await page.evaluate(()=>({...arPrototype.state.anchor})),anchor);
   await page.click('#fitGround');await page.waitForSelector('#groundFit',{state:'visible'});await page.click('#groundUp');
   const normal=await page.evaluate(()=>arPrototype.placement.plane.normal),moved=await page.evaluate(()=>({...arPrototype.state.anchor}));
   for(const [k,key] of ['x','y','z'].entries())assert.ok(Math.abs(moved[key]-anchor[key]-normal[k]*.01)<1e-5);
   await page.click('#groundFitDone');
   await page.screenshot({path:path.join(out,kind+'-placed.png')});
   await page.click('#reset');assert.equal(await page.evaluate(()=>arPrototype.placement.phase),'preview');
   await page.click('#place');
  }
  await page.click('#stop');await page.click('#start');
  assert.equal(await page.evaluate(()=>testStarts),1);assert.equal(await page.evaluate(()=>testRecenters),0);
  assert.equal(await page.evaluate(()=>arPrototype.state.sessionStarts),1);
  await page.evaluate(()=>window.testTracking='LIMITED');await page.waitForFunction(()=>!arPrototype.state.renderReady);
  const fixed=await page.evaluate(()=>({...arPrototype.state.anchor}));
  await page.evaluate(()=>window.testTracking='NORMAL');await page.waitForFunction(()=>arPrototype.state.renderReady);
  assert.deepEqual(await page.evaluate(()=>({...arPrototype.state.anchor})),fixed);
  await page.click('#stop');await page.click('#closeCamera');
  assert.equal(await page.evaluate(()=>arPrototype.state.mode),'none');

  // Hold the engine before creating any GL context. Model requests must already run.
  const human=await browser.newPage({viewport:{width:1280,height:1000}});human.setDefaultTimeout(180000);
  human.on('pageerror',e=>errors.push(e.message));await human.addInitScript(mock);
  await human.goto(origin+'/ar/?content=ftc-abc0a8b52927cf7a867906d97286e595');
  await human.waitForFunction(()=>window.arPrototype?.catalog);await human.evaluate(()=>window.testHoldEngine=true);
  const download=human.waitForRequest(request=>request.url().includes('/model.ftc'));
  await human.click('#start');await download;
  assert.equal(await human.evaluate(()=>testStarts),0,'Download must overlap engine preparation');
  await human.waitForFunction(()=>typeof finishEngine==='function');await human.evaluate(()=>finishEngine());
  await human.waitForFunction(()=>arPrototype.actor?.metrics.ready||arPrototype.actor?.metrics.error);
  assert.equal(await human.evaluate(()=>arPrototype.actor.metrics.error),null);
  await human.selectOption('#surface','wall');await human.waitForFunction(()=>!document.getElementById('selectSurface').disabled);
  await human.click('#selectSurface');await human.click('#place');
  const rendered=await human.evaluate(()=>arPrototype.actor.metrics.drawnFrames);
  await human.waitForFunction(before=>arPrototype.actor.metrics.drawnFrames>before+3,rendered);
  assert.equal(await human.evaluate(()=>document.querySelector('canvas').getContext('webgl2').getError()),0);
  await human.screenshot({path:path.join(out,'human-wall.png')});
  const actorSame=await human.evaluate(()=>{window.savedActor=arPrototype.actor;return true;});assert.ok(actorSame);
  await human.selectOption('#surface','table');await human.waitForFunction(()=>!document.getElementById('selectSurface').disabled);
  await human.click('#selectSurface');await human.click('#place');
  assert.equal(await human.evaluate(()=>savedActor===arPrototype.actor),true,'Switching surfaces must reuse decoded model and GPU data');
  await human.setViewportSize({width:390,height:844});await human.waitForTimeout(150);await human.screenshot({path:path.join(out,'human-table-mobile.png')});
  assert.deepEqual(errors,[]);
  const report={result:'PASS',manualSurfaces:['floor','table','slope','wall'],fullActorTransform:true,normalCalibration:true,fixedAnchor:true,
   trackingRecovery:true,sessionReused:true,noWalkingGate:true,parallelDownload:true,gpuDataReused:true,physicalTrackingValidated:false};
  fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
