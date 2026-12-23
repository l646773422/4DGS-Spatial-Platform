'use strict';
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const base=process.env.LUMINA_BASE;
const shows=JSON.parse(process.env.LUMINA_SHOWS);
const full=process.env.LUMINA_FULL==='1';
const safe=text=>String(text).replaceAll(base,'[loopback]').replace(/\/s\/[\w-]+/g,'/session');
const errors=[],requests=[],ranges=[];
const fail=message=>{errors.push(safe(message));console.error(safe(message).slice(0,700));};

async function run(){
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE,
  args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
 const context=await browser.newContext({serviceWorkers:'block',viewport:{width:1280,height:800}});
 const page=await context.newPage();
 page.setDefaultTimeout(45000);
 await context.route('**/*',route=>{
  const req=route.request(),url=req.url();
  if(!url.startsWith(base+'/')||!['GET','HEAD'].includes(req.method())){
   fail('Unexpected request '+req.method()+' '+url);
   return route.abort();
  }
  requests.push(url.slice(base.length));
  return route.continue();
 });
 page.on('pageerror',error=>fail(error.stack));
 page.on('console',message=>{
  if(message.type()==='error'||/GL_INVALID|INVALID_(ENUM|VALUE|OPERATION)|THREE.WebGLProgram|WebGL: too many errors/.test(message.text()))
   fail(message.text());
 });
 page.on('response',response=>{
  if(response.status()>=400)fail(response.status()+' '+response.url());
  if(/\.(gsseq|pcm)$/.test(response.url())){
   if(response.status()!==206||!response.headers()['content-range'])fail('Invalid media response '+response.status());
   ranges.push(response.headers()['content-range']);
  }
 });
 page.on('requestfailed',req=>{
  if(req.failure()?.errorText==='net::ERR_ABORTED'&&/\.(gsseq|pcm)$/.test(req.url()))return;
  fail('Network error '+req.url()+' '+req.failure()?.errorText);
 });
 try{
  const started=Date.now();
  await page.goto(base+'/ar/home/');
  assert.equal(await page.locator('main a').count(),process.env.LUMINA_CLASSIC==='1'?2:1);
  await page.click('main a');
  await page.waitForFunction(()=>window.premiere?.preflight?.result);
  assert.equal(await page.evaluate(()=>isSecureContext&&!!crypto.subtle),true);
  assert.equal(await page.locator('#castBar').isVisible(),false);
  assert.equal(await page.locator('nav a.home-link').isVisible(),process.env.LUMINA_CLASSIC==='1');
  assert.equal(await page.locator('#venues button').count(),shows.length);
  assert.equal(await page.locator('#venues').isVisible(),shows.length>1);
  const venue=await page.evaluate(async()=>{
   const {rows}=await import('./premiere/dock.js');
   return rows.some(row=>row.ids.includes('venue'));
  });
  assert.equal(venue,shows.length>1);
  assert.equal(await page.locator('#foyer').getAttribute('data-show'),shows[0].id);
  for(const row of shows){
   if(row!==shows[0])await page.locator('#venues button[data-show="'+row.id+'"]').click();
   await page.waitForFunction(id=>window.premiere.preflight?.showId===id,row.id);
   const check=await page.evaluate(()=>premiere.preflight.result);
   assert.ok(['ok','warn'].includes(check.status),check.summary);
   const before=ranges.length;
   await page.click('#enter');
   await page.waitForFunction(()=>premiere.scene?.canPerform&&premiere.session?.renderer.stage?.primed||document.querySelector('#notice')?.dataset.level==='error');
   await page.evaluate(()=>premiere.scene?.boot);
   if(await page.evaluate(()=>premiere.scene?.standby)){
    await page.click('#controls [data-action="play"]');
    await page.waitForFunction(()=>!premiere.scene.standby&&premiere.scene.snapshot.clock.time>0);
   }
   const frames=await page.evaluate(async full=>{
    const {session,scene}=premiere;
    if(!scene?.canPerform)throw Error(document.querySelector('#notice')?.textContent||'No performer');
    const {gl}=session,frames=[],presented=new Set();
    const actor=session.renderer.motions.values().next().value;
    const {awakenAtSec,duration,continuous,clipPeriod}=scene.director.clock.line;
    const through=continuous?Math.max(duration+5,awakenAtSec+2*clipPeriod+1):duration;
    const deadline=performance.now()+(3*through+20)*1000;
    let lastFrame=-1,wraps=0;
    async function advance(){
     if(performance.now()>deadline||premiere.session!==session)throw Error('Renderer stopped at '+scene.snapshot.clock.time);
     await new Promise(requestAnimationFrame);
     if(actor?.metrics.error)throw Error(actor.metrics.error);
     if(actor?.metrics.points>0&&actor.metrics.drawnFrames&&Number.isInteger(actor.metrics.currentFrame)){
      const {currentFrame,frameCount}=actor.metrics;
      if(lastFrame-currentFrame>frameCount/2)wraps++;
      presented.add(currentFrame);lastFrame=currentFrame;
     }
    }
    for(const at of [1,awakenAtSec+1,duration-2]){
     if(full){
      while(scene.snapshot.clock.time<at)await advance();
     }else scene.director.seek(at);
     const start=session.frameId,limit=performance.now()+15000;
     while(session.frameId<start+6||at>awakenAtSec&&(!actor?.metrics.ready||actor.metrics.drawnFrames<2||!actor.metrics.points)){
      if(performance.now()>limit||premiere.session!==session)throw Error('Renderer stopped');
      await advance();
     }
     if(gl.isContextLost()||gl.getError()!==gl.NO_ERROR)throw Error('WebGL error');
     const image=new Uint8Array(gl.drawingBufferWidth*gl.drawingBufferHeight*4);
     gl.readPixels(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight,gl.RGBA,gl.UNSIGNED_BYTE,image);
     const colors=new Set();
     for(let i=0;i<image.length;i+=412)colors.add(image[i]*65536+image[i+1]*256+image[i+2]);
     frames.push(colors.size);
    }
    if(full)while(continuous?scene.snapshot.clock.time<through:!scene.snapshot.clock.ended)await advance();
    return {id:scene.blueprint.id,status:scene.stageStatus,colors:frames,gl:gl.getError(),errors:premiere.recorder.errors,
     presented:presented.size,ended:scene.snapshot.clock.ended,duration,continuous:!!continuous,wraps,
     clock:scene.snapshot.clock.time,playing:scene.snapshot.clock.playing,
     drawn:actor?.metrics.drawnFrames,points:actor?.metrics.points,recoveries:actor?.metrics.recoveries};
   },full);
   assert.equal(frames.id,row.id);
   assert.equal(frames.status,'ready');
   assert.equal(frames.gl,0);
   assert.ok(Math.max(...frames.colors)>20,'blank framebuffer');
   assert.equal(frames.errors.length,0,JSON.stringify(frames.errors));
   if(full){
    assert.equal(frames.ended,!frames.continuous);
    if(frames.continuous)assert.ok(frames.playing&&frames.clock>frames.duration);
   }
   if(check.metrics?.codec!=='ftc'){
    assert.ok(ranges.length>before&&frames.drawn>1&&frames.points>0);
    assert.equal(frames.recoveries,0);
    if(full)assert.ok(frames.presented>=Math.min(check.metrics.frames,2),'Actor sequence stalled');
    if(full&&frames.continuous&&check.metrics.frames>1)assert.ok(frames.wraps>0,'No actor loop observed');
   }
   console.log(JSON.stringify({show:row.id,preflight:check.status,colors:frames.colors,mediaRanges:ranges.length-before,
    drawn:frames.drawn,points:frames.points,uniqueFrames:frames.presented,ended:frames.ended,duration:frames.duration,
    continuous:frames.continuous,wraps:frames.wraps,clock:frames.clock}));
   await page.evaluate(()=>premiere.scene.command({action:'exit'}));
   await page.waitForFunction(()=>!premiere.scene);
   await page.waitForSelector('#enter:enabled');
  }
  assert.deepEqual(await page.evaluate(()=>caches.keys()),[]);
  assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes(location.pathname.split('/')[2])),false);
  await page.click('#offlineMenu');
  assert.equal(await page.locator('#offlineDrawer').isVisible(),true);
  const download=page.waitForEvent('download');
  await page.click('#offlineSave');
  const file=await download;
  const diagnostic=fs.readFileSync(await file.path(),'utf8');
  assert.ok(JSON.parse(diagnostic).release);
  assert.ok(!diagnostic.includes(new URL(base).pathname)&&!diagnostic.includes('http://127.0.0.1'));
  if(process.env.LUMINA_CLASSIC==='1'){
   await page.goto(base+'/ar/xr/');
   await page.waitForFunction(()=>window.xrObjects?.host);
   await page.waitForLoadState('networkidle');
   assert.ok(await page.locator('a.back-link').isVisible());
  }
  assert.ok(requests.includes('/api/show-default'));
  if(full&&shows.length===1&&Date.now()-started>17500)assert.ok(requests.filter(path=>path==='/api/show-default').length>=3);
  assert.ok(requests.includes('/api/shows'));
  assert.ok(requests.includes('/api/local-media'));
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({requests:requests.length,unique:new Set(requests).size,ranges:ranges.length,errors:0}));
 }catch(error){
  console.error(safe(await page.evaluate(()=>JSON.stringify({notice:document.querySelector('#notice')?.textContent,
   phase:window.premiere?.scene?.stageStatus,preflight:window.premiere?.preflight?.result?.status,
   errors:window.premiere?.recorder?.errors})).catch(()=>'')));
  throw error;
 }finally{await browser.close();}
}
run().catch(error=>{console.error(safe(error.stack));process.exitCode=1;});
