const assert=require('node:assert/strict'),path=require('node:path'),{spawn}=require('node:child_process');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {mockSurfaces,tapSurface}=require('./ar-test-helpers.cjs');
const root=path.resolve(__dirname, '../..');
function capability(scenario){
 window.entryCalls=[];window.entrySessions=0;
 const api={isSessionSupported(mode){entryCalls.push(mode);if(scenario==='throw')throw new Error('Probe failed');if(scenario==='deny')return Promise.reject(new DOMException('Denied','SecurityError'));if(scenario==='timeout')return new Promise(resolve=>setTimeout(()=>resolve(true),3000));return Promise.resolve(scenario==='supported'&&mode==='immersive-ar');},requestSession(){entrySessions++;throw new Error('Entry must not request a session');}};
 if(scenario==='blocked')Object.defineProperty(api,'isSessionSupported',{get(){throw new Error('API access blocked');}});
 Object.defineProperty(navigator,'xr',{configurable:true,value:scenario==='missing'?undefined:scenario==='missing-method'?{}:api});
 if(scenario==='insecure')Object.defineProperty(window,'isSecureContext',{value:false});
}
(async()=>{
 let server,browser,origin=process.env.TEST_ORIGIN;const errors=[];
 try{
  if(!origin){server=spawn(process.env.PYTHON||'python',['-u','-c',"import serve; s=serve.ThreadingHTTPServer(('127.0.0.1',0),serve.Handler); print(s.server_address[1],flush=True); s.serve_forever()"],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});const port=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Server startup timeout')),10000);server.once('error',reject);server.stdout.once('data',data=>{clearTimeout(timer);resolve(Number(data.toString().trim()));});server.once('exit',code=>reject(new Error('Server exited '+code)));});origin=`http://127.0.0.1:${port}`;}
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE});
  const open=async(scenario,url,userAgent,initialize)=>{
   const page=await browser.newPage({viewport:{width:430,height:850},ignoreHTTPSErrors:true,...(userAgent?{userAgent}:{})}),requests=[];page.on('request',request=>requests.push(request.url()));page.on('pageerror',error=>errors.push(error.message));await page.addInitScript(capability,scenario);if(initialize)await page.addInitScript(initialize);await page.goto(origin+url);return{page,requests};
  };
  for(const prefix of ['/ar/','/4dgs/']){
   const query='?content=menggu-dance&tag=a%2Bb&tag=two#placement';
   const {page,requests}=await open('supported',prefix+query);
   await page.waitForURL(origin+prefix+'xr/'+query);await page.waitForFunction(()=>window.xrAssets?.report().catalog.some(item=>item.id==='menggu-dance'));
   assert.equal(await page.evaluate(()=>xrAssets.report().preferred),'menggu-dance');
   assert.equal(await page.evaluate(()=>typeof arPrototype),'undefined');assert.ok(requests.every(url=>!url.includes('/vendor/xr/')&&!url.endsWith(prefix+'app.js')&&!url.includes('model.ftc')),'Supported XR must not start the ordinary AR engine or download content before session entry');assert.equal(await page.evaluate(()=>entrySessions),0);
   const fallback=new URL(await page.locator('#ordinaryAr').getAttribute('href'));assert.equal(fallback.pathname,prefix);assert.equal(fallback.searchParams.get('content'),'menggu-dance');assert.equal(fallback.hash,'#placement');assert.equal(fallback.searchParams.get('experience'),'ar');
   await page.click('#ordinaryAr');await page.waitForFunction(()=>window.arPrototype?.catalog);assert.equal(await page.evaluate(()=>document.body.dataset.experienceReason),'manual');assert.equal(await page.evaluate(()=>arPrototype.state.content),'menggu-dance');assert.equal(await page.evaluate(()=>typeof xrPlayer),'undefined');assert.deepEqual(await page.evaluate(()=>entryCalls),[]);await page.close();
  }
  for(const scenario of ['missing','missing-method','vr-only','blocked','throw','deny','insecure','timeout']){
   const {page}=await open(scenario,'/ar/?content=cube');await page.waitForFunction(()=>window.arPrototype?.catalog);
   assert.equal(new URL(page.url()).pathname,'/ar/');assert.equal(await page.evaluate(()=>document.body.dataset.experience),'ar');assert.equal(await page.evaluate(()=>arPrototype.state.content),'cube');assert.equal(await page.evaluate(()=>entrySessions),0);
   if(scenario==='vr-only')assert.deepEqual(await page.evaluate(()=>entryCalls),['immersive-ar']);
   if(scenario==='timeout'){assert.equal(await page.evaluate(()=>document.body.dataset.experienceReason),'check-timeout');await page.waitForTimeout(1200);assert.equal(new URL(page.url()).pathname,'/ar/','A late probe result must not redirect an initialized AR page');}
   await page.close();
  }
  const phone=await open('supported','/ar/index.html?content=id01','Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)');await phone.page.waitForURL(origin+'/ar/xr/?content=id01');await phone.page.waitForFunction(()=>window.xrAssets);await phone.page.close();
  const headset=await open('vr-only','/4dgs/?content=cube','Mozilla/5.0 (X11; Linux x86_64; PICO 4 Ultra)');await headset.page.waitForFunction(()=>window.arPrototype?.catalog);assert.equal(new URL(headset.page.url()).pathname,'/4dgs/','A headset user-agent cannot replace capability detection');await headset.page.close();
  const explicit=await open('missing','/ar/xr/');await explicit.page.waitForFunction(()=>window.xrAssets);assert.equal(new URL(explicit.page.url()).pathname,'/ar/xr/','An explicit XR URL must not redirect back');await explicit.page.close();
  const oldObjects=await open('supported','/4dgs/xr/objects/?content=id01#scene');await oldObjects.page.waitForURL(origin+'/4dgs/xr/?content=id01#scene');await oldObjects.page.close();
  const ordinary=await open('vr-only','/ar/?content=cube',undefined,mockSurfaces);await ordinary.page.evaluate(()=>{testSurfaceKind='floor';});await ordinary.page.click('#start');await ordinary.page.waitForFunction(()=>arPrototype.state.mode==='ar'&&arPrototype.state.renderReady);await tapSurface(ordinary.page,'floor');await ordinary.page.click('#place');await ordinary.page.waitForFunction(()=>arPrototype.placement.phase==='placed');assert.equal(await ordinary.page.evaluate(()=>entrySessions),0);assert.equal(await ordinary.page.evaluate(()=>arPrototype.state.anchor.y),0);await ordinary.page.close();
  assert.deepEqual(errors,[]);console.log('PASS: unified entry on both aliases, real-page redirects/fallback, preserved content/query/hash, no automatic XR session, failed/late probes, explicit AR fallback, capability-over-UA routing and ordinary AR placement');
 }finally{await browser?.close();server?.kill();}
})().catch(error=>{console.error(error);process.exitCode=1;});
