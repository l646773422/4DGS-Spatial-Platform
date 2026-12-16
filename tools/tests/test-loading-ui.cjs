const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {overflowAction}=require('./ar-test-helpers.cjs');
const origin=process.env.TEST_ORIGIN||'http://127.0.0.1:8765';
const content=process.env.TEST_CONTENT||'ftc-abc0a8b52927cf7a867906d97286e595';
const output=path.resolve(__dirname, '../../test-results/loading');fs.mkdirSync(output,{recursive:true});
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE});
 const errors=[];
 try{
  const page=await browser.newPage({viewport:{width:1280,height:1000}});page.setDefaultTimeout(180000);
  page.on('pageerror',error=>errors.push(error.message));
  let releaseCatalog,releaseModel;
  const catalogGate=new Promise(resolve=>releaseCatalog=resolve),modelGate=new Promise(resolve=>releaseModel=resolve);
  await page.route('**/content/catalog.json',async route=>{await catalogGate;await route.continue();});
  await page.route('**/model.ftc?*',async route=>{await modelGate;await route.continue();});
  await page.goto(`${origin}/ar/?content=${content}`);
  await page.waitForSelector('#startupProgress [data-stage=catalog][data-state=active]');
  assert.equal(await page.locator('#startupProgress progress').getAttribute('value'),null);
  releaseCatalog();await page.waitForFunction(()=>window.arPrototype?.catalog);
  await page.evaluate(()=>{
   window.loadStates=[];
   new MutationObserver(()=>{
    for(const row of document.querySelectorAll('#assetProgress .loadStep'))loadStates.push({stage:row.dataset.stage,state:row.dataset.state,value:row.querySelector('progress').getAttribute('value')});
   }).observe(document.querySelector('#assetProgress'),{subtree:true,attributes:true,attributeFilter:['data-state','value']});
  });
  await page.click('#preview');
  await page.locator('#assetLoad summary').click();
  await page.waitForSelector('#assetProgress [data-stage=download][data-state=active]');
  await page.waitForFunction(()=>document.querySelector('#assetProgress [data-stage=download] small').textContent.includes('未收到新进度'),null,{timeout:15000});
  assert.equal(await page.locator('#assetProgress [data-stage=download] progress').getAttribute('value'),null);
  await page.screenshot({path:path.join(output,'waiting-for-material.png')});
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:4*1048576,uploadThroughput:-1});
  releaseModel();
  await page.waitForFunction(()=>{const bar=document.querySelector('#assetProgress [data-stage=download] progress');return bar.hasAttribute('value')&&bar.value>0&&bar.value<1;});
  assert.match(await page.locator('#assetProgress [data-stage=download] p').textContent(),/已下载 .*MiB/);
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:path.join(output,'downloading-mobile.png')});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.waitForFunction(()=>arPrototype.state.actor?.ready||arPrototype.state.actor?.error);
  assert.equal(await page.evaluate(()=>arPrototype.state.actor.error),null);
  for(const stage of ['config','download','decode','render'])assert.equal(await page.locator(`#assetProgress [data-stage=${stage}]`).getAttribute('data-state'),'done');
  assert.equal(await page.locator('#assetLoad').getAttribute('open'),null);
  const states=await page.evaluate(()=>loadStates);
  assert.ok(states.some(s=>s.stage==='download'&&Number(s.value)>0&&Number(s.value)<1));
  assert.ok(states.some(s=>s.stage==='decode'&&s.state==='active'&&Number(s.value)>0&&Number(s.value)<1));
  assert.ok(states.some(s=>s.stage==='render'&&s.state==='active'));
  await page.setViewportSize({width:1280,height:1000});
  await overflowAction(page,'loadHistory');
  await page.screenshot({path:path.join(output,'all-stages-complete.png')});
  await page.selectOption('#content','cube');
  assert.equal(await page.locator('#assetLoad').isVisible(),false);

  const failed=await browser.newPage();failed.on('pageerror',error=>errors.push(error.message));
  await failed.route('**/model.ftc?*',route=>route.fulfill({status:503,body:'unavailable'}));
  await failed.goto(`${origin}/ar/?content=${content}`);await failed.waitForFunction(()=>window.arPrototype?.catalog);
  await failed.click('#preview');
  await failed.waitForSelector('#assetProgress [data-stage=download][data-state=error]');
  assert.equal(await failed.locator('#assetProgress [data-state=active]').count(),0);
  await failed.close();

  const engine=await browser.newPage();engine.on('pageerror',error=>errors.push(error.message));
  await engine.goto(origin+'/ar/');await engine.waitForFunction(()=>window.arPrototype?.catalog);
  await engine.evaluate(()=>{
   window.XR8={loadChunk:()=>new Promise(resolve=>window.finishEngine=resolve),stop(){},clearCameraPipelineModules(){},
    XrController:{configure(){}},addCameraPipelineModules(modules){window.cameraModule=modules.at(-1);},run(){},
    GlTextureRenderer:{pipelineModule(){return{};}},XrConfig:{device:()=>({MOBILE:'mobile'}),camera:()=>({BACK:'back'})}};
   XR8.XrController.pipelineModule=()=>({});arPrototype.startAR();
  });
  await engine.waitForSelector('#startupProgress [data-stage=engine][data-state=active]');
  await engine.evaluate(()=>finishEngine());
  await engine.waitForSelector('#startupProgress [data-stage=camera][data-state=active]');
  await engine.evaluate(()=>cameraModule.onCameraStatusChange({status:'failed'}));
  await engine.waitForSelector('#startupProgress [data-stage=camera][data-state=error]');
  await engine.close();
  assert.deepEqual(errors,[]);
  const report={result:'PASS',stalledWait:true,downloadBytes:true,decodedSegments:true,gpuPreparation:true,contentChangeResets:true,networkError:true,simulatedEngineAndCamera:true,physicalARValidated:false};
  fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
