const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium,webkit}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {mockSurfaces,tapSurface,overflowAction}=require('./ar-test-helpers.cjs');
const root=path.resolve(__dirname, '../..'),origin=process.env.TEST_ORIGIN||'https://192.168.0.100:8443',out=path.join(root,'test-results/local-ftc');
fs.mkdirSync(out,{recursive:true});
function inspectUsage(){
 window.localUsage={mainLargeReads:0,decoderLoads:0,inspections:0,storageWrites:0};
 const read=Blob.prototype.arrayBuffer,post=Worker.prototype.postMessage,set=Storage.prototype.setItem;
 Blob.prototype.arrayBuffer=function(...args){if(this.size>1048576)localUsage.mainLargeReads++;return read.apply(this,args);};
 Worker.prototype.postMessage=function(message,...args){if(message.type==='load')localUsage.decoderLoads++;if(message.type==='inspect-file')localUsage.inspections++;return post.call(this,message,...args);};
 Storage.prototype.setItem=function(...args){localUsage.storageWrites++;return set.apply(this,args);};
 const open=indexedDB.open.bind(indexedDB);indexedDB.open=(...args)=>{localUsage.storageWrites++;return open(...args);};
 if(window.caches){const cacheOpen=caches.open.bind(caches);caches.open=(...args)=>{localUsage.storageWrites++;return cacheOpen(...args);};}
}
(async()=>{
 const engine=process.env.TEST_BROWSER||'chromium';
 const browser=await(engine==='webkit'?webkit.launch({headless:true}):chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE})),errors=[],requests=[];
 const newPage=async options=>{
  const page=await browser.newPage({ignoreHTTPSErrors:engine==='webkit',...options});
  // Windows WebKit has no capture device API. The XR8 fixture provides the
  // camera frames; expose only the capability check, never fake native capture.
  if(engine==='webkit')await page.addInitScript(()=>{
   if(!navigator.mediaDevices?.getUserMedia)Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:()=>Promise.reject(new Error('Native capture is outside this simulated test'))}});
  });
  return page;
 };
 try{
  for(const id of ['menggu-dance','id01']){
   const page=await newPage({viewport:{width:402,height:684}});page.setDefaultTimeout(60000);
   page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>requests.push({url:r.url(),method:r.method()}));
   await page.addInitScript(mockSurfaces);await page.addInitScript(inspectUsage);
   await page.goto(origin+'/ar/?trace=1');await page.waitForFunction(()=>window.arPrototype?.catalog);
   await page.setInputFiles('#localFileInput',path.join(root,`ar/content/${id}/model.ftc`));
   await page.waitForFunction(()=>arPrototype.catalog.items.some(c=>c.id===arPrototype.state.content&&c.localFile));
   assert.equal(await page.locator('#start').isEnabled(),true,await page.locator('#environment').textContent());
   await page.click('#start');await page.waitForFunction(()=>arPrototype.actor?.metrics.ready||arPrototype.actor?.metrics.error);
   const metrics=await page.evaluate(()=>structuredClone(arPrototype.actor.metrics));assert.equal(metrics.error,null);
   const config=await page.evaluate(()=>arPrototype.actor.config);assert.ok(config.referenceHeight>0);assert.ok(config.pivot.every(Number.isFinite));
   assert.deepEqual(config.sourceUp,id==='id01'?[0,0,1]:[0,-1,0]);
   await page.waitForFunction(()=>arPrototype.state.renderReady);await tapSurface(page,'table');await page.click('#place');
   await page.waitForFunction(()=>arPrototype.actor.metrics.drawnFrames>3&&arPrototype.actor.metrics.points>0);await page.click('#playback');
   const before=await page.evaluate(()=>({anchor:structuredClone(arPrototype.state.anchor),usage:{...localUsage},gpu:arPrototype.actor.renderer.gpuBytes}));
   await page.click('#appearance summary');await page.click('#modelDirection summary');
   await page.click('#pitchQuarter');await page.click('#rollQuarter');await page.click('#flipFacing');
   assert.deepEqual(await page.evaluate(()=>[arPrototype.state.pitch,arPrototype.state.roll,arPrototype.state.yaw]),[90,90,-180]);
   assert.deepEqual(await page.evaluate(()=>arPrototype.state.anchor),before.anchor);
   assert.deepEqual(await page.evaluate(()=>localUsage),before.usage,'Manual correction does not re-read or decode the file');
   assert.equal(await page.evaluate(()=>arPrototype.actor.renderer.gpuBytes),before.gpu);
   await page.evaluate(()=>{document.getElementById('pitch').value='17';document.getElementById('pitch').dispatchEvent(new Event('input'));document.getElementById('roll').value='-23';document.getElementById('roll').dispatchEvent(new Event('input'));});
   assert.deepEqual(await page.evaluate(()=>[arPrototype.state.pitch,arPrototype.state.roll]),[17,-23]);
   const directionLayout=await page.evaluate(()=>{
    const panel=document.querySelector('#appearance .popover').getBoundingClientRect(),reset=document.getElementById('resetDirection').getBoundingClientRect();
    return {resetVisible:reset.top>=panel.top&&reset.bottom<=panel.bottom,scaleHidden:getComputedStyle(document.getElementById('scaleControls')).display==='none',overflow:document.documentElement.scrollWidth>innerWidth};
   });
   assert.deepEqual(directionLayout,{resetVisible:true,scaleHidden:true,overflow:false},'The phone direction editor shows all actions without unrelated controls');
   await page.screenshot({path:path.join(out,id+'-manual.png')});
   await page.click('#resetDirection');assert.deepEqual(await page.evaluate(()=>[arPrototype.state.pitch,arPrototype.state.roll,arPrototype.state.yaw]),[0,0,0]);
   await page.click('#modelDirection summary');
   await page.click('#closeAppearance');await page.click('#appearance summary');await page.click('#fitGround');
   await page.click('#groundUp');assert.equal(await page.evaluate(()=>arPrototype.state.groundOffset),.01);await page.click('#groundFitDone');await page.click('#closeAppearance');
   const recoveryAnchor=await page.evaluate(()=>structuredClone(arPrototype.state.anchor));
   await page.evaluate(()=>arPrototype.actor.resident.entries[0].worker.dispatchEvent(new ErrorEvent('error',{message:'local Worker interrupted'})));
   await page.waitForFunction(()=>arPrototype.actor.metrics.ready||arPrototype.actor.metrics.error);
   assert.equal(await page.evaluate(()=>arPrototype.actor.metrics.error),null);assert.equal(await page.evaluate(()=>arPrototype.actor.metrics.recoveries),1);
   assert.deepEqual(await page.evaluate(()=>arPrototype.state.anchor),recoveryAnchor,'Local retry keeps the selected placement');
   const selected=await page.evaluate(()=>arPrototype.state.content);
   await page.setInputFiles('#localFileInput',{name:'bad.ftc',mimeType:'application/octet-stream',buffer:Buffer.from('not an FTC file')});
   await page.waitForFunction(()=>document.getElementById('localFileStatus').textContent.includes('无法打开'));
   assert.equal(await page.evaluate(()=>arPrototype.state.content),selected);assert.equal(await page.evaluate(()=>arPrototype.actor.metrics.ready),true);
   await page.setInputFiles('#localFileInput',[]);assert.equal(await page.evaluate(()=>arPrototype.state.content),selected);
   const usage=await page.evaluate(()=>localUsage);assert.equal(usage.mainLargeReads,0);assert.equal(usage.storageWrites,0);
   assert.equal(await page.evaluate(()=>testStarts),1);assert.equal(await page.evaluate(()=>testRecenters),0);
   assert.equal(await page.evaluate(()=>document.getElementById('camera').getContext('webgl2').getError()),0);
   await page.reload();await page.waitForFunction(()=>window.arPrototype?.catalog);
   assert.equal(await page.evaluate(()=>arPrototype.catalog.items.some(c=>c.localFile)),false,'Reload forgets local files');await page.close();
  }
  // Deliberately remove Z-up metadata: the fallback loads it sideways, and
  // manual rotation must change the matrix actually sent to the renderer.
  const sideways=await newPage({viewport:{width:402,height:684}});await sideways.addInitScript(mockSurfaces);await sideways.addInitScript(inspectUsage);
  sideways.on('pageerror',e=>errors.push(e.message));sideways.on('request',r=>requests.push({url:r.url(),method:r.method()}));
  const wrongUp=Buffer.from(fs.readFileSync(path.join(root,'ar/content/id01/model.ftc'))),headerSize=wrongUp.readUInt32LE(4);
  const header=JSON.parse(wrongUp.subarray(8,8+headerSize));header.camera={};const json=Buffer.from(JSON.stringify(header));assert.ok(json.length<=headerSize);
  wrongUp.fill(32,8,8+headerSize);json.copy(wrongUp,8);
  await sideways.goto(origin+'/ar/?trace=1');await sideways.waitForFunction(()=>window.arPrototype?.catalog);
  await sideways.setInputFiles('#localFileInput',{name:'missing-direction.ftc',mimeType:'application/octet-stream',buffer:wrongUp});
  await sideways.waitForFunction(()=>arPrototype.state.content?.startsWith('local-'));await sideways.click('#start');
  await sideways.waitForFunction(()=>arPrototype.actor?.metrics.ready||arPrototype.actor?.metrics.error);
  assert.equal(await sideways.evaluate(()=>arPrototype.actor.metrics.error),null);assert.deepEqual(await sideways.evaluate(()=>arPrototype.actor.config.sourceUp),[0,1,0]);
  await sideways.waitForFunction(()=>arPrototype.state.renderReady);await tapSurface(sideways,'table');await sideways.click('#place');
  await sideways.evaluate(()=>{
   const draw=arPrototype.actor.renderer.draw;arPrototype.actor.renderer.draw=function(...args){window.orientationDraw=Array.from(args[2]);return draw.apply(this,args);};
  });
  await sideways.waitForFunction(()=>window.orientationDraw);const initialMatrix=await sideways.evaluate(()=>orientationDraw);assert.ok(Math.abs(initialMatrix[9])<1e-6);
  const sideAnchor=await sideways.evaluate(()=>structuredClone(arPrototype.state.anchor));
  await sideways.click('#appearance summary');await sideways.click('#modelDirection summary');
  for(let i=0;i<3;i++)await sideways.click('#pitchQuarter');
  await sideways.waitForFunction(()=>orientationDraw[9]/Math.hypot(orientationDraw[8],orientationDraw[9],orientationDraw[10])>.999);
  assert.deepEqual(await sideways.evaluate(()=>arPrototype.state.anchor),sideAnchor);
  assert.equal(await sideways.evaluate(()=>localUsage.decoderLoads),5,'Manual repair of unknown coordinates does not decode again');
  await sideways.close();
  // Local selection also works before a blocked online catalog completes.
  const offline=await newPage({viewport:{width:402,height:684}});await offline.addInitScript(mockSurfaces);
  await offline.route('**/content/catalog.json',r=>r.fulfill({status:503,body:'offline catalog'}));
  await offline.goto(origin+'/ar/');await offline.waitForFunction(()=>window.arPrototype);
  await offline.setInputFiles('#localFileInput',path.join(root,'ar/content/id01/model.ftc'));
  await offline.waitForFunction(()=>arPrototype.state.content?.startsWith('local-'));await offline.click('#preview');
  await offline.waitForFunction(()=>arPrototype.actor?.metrics.ready||arPrototype.actor?.metrics.error);assert.equal(await offline.evaluate(()=>arPrototype.actor.metrics.error),null);await offline.close();
  const delayed=await newPage();await delayed.addInitScript(mockSurfaces);
  let release;const gate=new Promise(r=>release=r);
  await delayed.route('**/content/catalog.json',async r=>{await gate;try{await r.continue();}catch{}});
  await delayed.goto(origin+'/ar/');await delayed.waitForFunction(()=>window.arPrototype);
  await delayed.setInputFiles('#localFileInput',path.join(root,'ar/content/id01/model.ftc'));await delayed.waitForFunction(()=>arPrototype.state.content?.startsWith('local-'));
  await delayed.click('#preview');await delayed.waitForFunction(()=>arPrototype.actor?.metrics.ready);
  await delayed.evaluate(()=>window.actorBeforeCatalog=arPrototype.actor);release();
  await delayed.waitForFunction(()=>arPrototype.catalog.items.some(c=>c.id==='id01'));
  assert.equal(await delayed.evaluate(()=>arPrototype.actor===actorBeforeCatalog),true,'Late online catalog cannot reset an active local model');await delayed.close();
  assert.ok(!requests.some(r=>r.url.includes('model.ftc')||r.method==='POST'),'Local use sends no model requests, uploads, or trace reports');
  assert.deepEqual(errors,[]);
  const report={result:'PASS',engine,bothRealFiles:true,noModelNetwork:true,noPersistence:true,noMainLargeReads:true,manualOrientation:true,missingDirectionRepaired:true,pivotAndResourcesPreserved:true,invalidFilePreservesScene:true,catalogIndependent:true,physicalARValidated:false,errors};
  fs.writeFileSync(path.join(out,engine==='chromium'?'report.json':`report-${engine}.json`),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
