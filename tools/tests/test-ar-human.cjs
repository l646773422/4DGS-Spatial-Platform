const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const { tryLoadPlaywright } = require('./resolve-playwright.cjs');
const pw = tryLoadPlaywright();
if (!pw.ok) { console.log(`SKIP: test-ar-human.cjs (${pw.reason})`); process.exit(0); }
const { chromium } = pw;
const {tapSurface}=require('./ar-test-helpers.cjs');
const root=path.resolve(__dirname, '../..'),origin='https://192.168.0.100:8443';
// Locator screenshots include DOM overlays above the canvas. Read the actual
// preview framebuffer after its draw instead, to compare only scene pixels.
const canvasDigest=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(async()=>{
 const gl=document.querySelector('#camera').getContext('webgl2'),pixels=new Uint8Array(gl.drawingBufferWidth*gl.drawingBufferHeight*4);
 gl.readPixels(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
 const digest=await crypto.subtle.digest('SHA-256',pixels);resolve(Array.from(new Uint8Array(digest)).join(','));
})));
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:900}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  await page.goto(origin+'/4dgs/?content=id01');await page.click('#preview');
  await page.waitForFunction(()=>arPrototype.state.actor?.ready||arPrototype.state.actor?.error,{},{timeout:60000});
  let metrics=await page.evaluate(()=>structuredClone(arPrototype.state.actor));assert.equal(metrics.error,null);assert.equal(metrics.ready,true);
  assert.equal(metrics.duration,10);assert.equal(await page.evaluate(()=>arPrototype.actor.resident.entries.length),5);
  assert.equal(metrics.drawnFrames,0,'Choose the screen plane before displaying the character');
  await tapSurface(page,'floor');await page.click('#place');await page.click('#appearance summary');
  const geometry=await page.evaluate(async()=>{
   const {actorTransform,localCamera}=await import('/4dgs/actor.js');const {lookAt,multiply}=await import('/4dgs/gl-renderer.js');
   const cfg=arPrototype.actor.config,anchor={x:2,y:.2,z:-3},m=actorTransform(cfg,anchor,1.6,.65),view=lookAt([1,1.5,3],[2,.8,-3]);
   const apply=(p,m)=>Array.from({length:3},(_,r)=>m[r]*p[0]+m[4+r]*p[1]+m[8+r]*p[2]+m[12+r]);
   const mv=multiply(view,m),camera=localCamera(m,view),pivot=apply(cfg.pivot,m),top=apply(cfg.pivot.map((x,k)=>x+cfg.sourceUp[k]*cfg.referenceHeight),m);
   const points=[[0,0,0],[.5,.2,1],[-.2,.5,.5]],depths=points.map(p=>({real:-apply(p,mv)[2],sort:-p.reduce((s,x,k)=>s+x*camera.back[k],0)}));
   const scalePivots=[.1,1,5].map(factor=>({factor,pivot:apply(cfg.pivot,actorTransform(cfg,anchor,1.6*factor,.65)),
    top:apply(cfg.pivot.map((x,k)=>x+cfg.sourceUp[k]*cfg.referenceHeight),actorTransform(cfg,anchor,1.6*factor,.65))}));
   return {pivot,top,depths,scale:1.6/cfg.referenceHeight,scalePivots};
  });
  for(let k=0;k<3;k++)assert.ok(Math.abs(geometry.pivot[k]-[2,.2,-3][k])<1e-6);
  assert.ok(Math.abs(geometry.top[1]-geometry.pivot[1]-1.6)<1e-5);
  for(const item of geometry.scalePivots){
   for(let k=0;k<3;k++)assert.ok(Math.abs(item.pivot[k]-[2,.2,-3][k])<1e-5,'Scaling must preserve the foot pivot');
   assert.ok(Math.abs(item.top[1]-item.pivot[1]-1.6*item.factor)<1e-5);
  }
  for(let i=1;i<3;i++)assert.ok(Math.abs((geometry.depths[i].real-geometry.depths[0].real)-(geometry.depths[i].sort-geometry.depths[0].sort)*geometry.scale)<1e-5,'Local sort must agree with model-view depth');
  // Independently check off-center projection and premultiplied camera blend
  // with a single known Gaussian, rather than comparing two copies of a shader.
  const projection=await page.evaluate(async()=>{
   const {ARGaussianRenderer}=await import('/4dgs/gaussian-renderer.js');const {identity,perspective}=await import('/4dgs/gl-renderer.js');
   const canvas=document.createElement('canvas');canvas.width=200;canvas.height=200;
   const gl=canvas.getContext('webgl2'),renderer=new ARGaussianRenderer(gl),f=v=>new Float32Array(v),p=perspective(1);p[8]=.3;p[9]=-.2;
   const r=await renderer.prepareResident({mode:'ftgs',count:1,shSize:0,posOpa:f([0,0,-2,.8]),velGate:f([0,0,0,1]),quat:f([1,0,0,0]),scaleSigma:f([.025,.025,.025,1]),colorCenter:f([1,0,0,0]),shData:null});
   await renderer.setResidentOrder(r,new Uint32Array([0]));renderer.useResident(r);gl.clearColor(0,.4,.6,1);gl.clear(gl.COLOR_BUFFER_BIT);
   renderer.draw(p,identity(),identity(),[0,0,0],0);
   const pixels=new Uint8Array(200*200*4);gl.readPixels(0,0,200,200,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
   let weight=0,x=0,y=0;for(let j=0;j<200;j++)for(let i=0;i<200;i++){const w=pixels[(j*200+i)*4];weight+=w;x+=(i+.5)*w;y+=(j+.5)*w;}
   const corner=Array.from(pixels.slice(0,4)),center=Array.from(pixels.slice((120*200+70)*4,(120*200+70)*4+4));
   const result={centroid:[x/weight,y/weight],corner,center,error:gl.getError()};renderer.releaseResidents([r]);renderer.dispose();return result;
  });
  assert.ok(Math.abs(projection.centroid[0]-70)<1);assert.ok(Math.abs(projection.centroid[1]-120)<1);
  assert.deepEqual(projection.corner,[0,102,153,255],'Gaussian draw must preserve the camera background');assert.ok(projection.center[0]>100&&projection.center[1]>0&&projection.center[2]>0);assert.equal(projection.error,0);
  await page.click('#playback');
  await page.evaluate(()=>arPrototype.actor.seek(1));await page.waitForTimeout(250);
  assert.equal(await page.locator('#actorScale').getAttribute('max'),'5');
  const beforeScale=await canvasDigest(page);
  await page.locator('#actorScale').fill('2');await page.locator('#actorScale').dispatchEvent('input');await page.waitForTimeout(200);
  assert.equal(await page.evaluate(()=>arPrototype.state.height),3.2);
  assert.notEqual(await canvasDigest(page),beforeScale,'Preview must visibly grow rather than automatically dolly away');
  await page.locator('#actorScale').fill('5');await page.locator('#actorScale').dispatchEvent('input');await page.waitForTimeout(150);
  assert.equal(await page.evaluate(()=>arPrototype.state.actorScale),5);assert.equal(await page.evaluate(()=>arPrototype.state.height),8);
  assert.equal(await page.evaluate(()=>document.querySelector('#camera').getContext('webgl2').getError()),0);
  await page.locator('#actorScale').fill('0.1');await page.locator('#actorScale').dispatchEvent('input');
  assert.equal(await page.evaluate(()=>arPrototype.state.height),.16);
  await page.click('#scaleReset');await page.waitForTimeout(200);assert.equal(await page.evaluate(()=>arPrototype.state.actorScale),.1);
  const beforeCollapse=await canvasDigest(page);
  const viewport=await page.evaluate(()=>[document.querySelector('#camera').width,document.querySelector('#camera').height]);
  await page.click('#uiToggle');assert.equal(await page.locator('#controls').isVisible(),false);
  assert.equal(await page.locator('#minimalStatus').isVisible(),true);assert.equal(await page.locator('#uiToggle').getAttribute('aria-expanded'),'false');
  await page.waitForTimeout(150);const afterCollapse=await canvasDigest(page);
  assert.equal(beforeCollapse,afterCollapse,'Hiding UI must not reframe or resize the paused character canvas');
  assert.deepEqual(await page.evaluate(()=>[document.querySelector('#camera').width,document.querySelector('#camera').height]),viewport);
  await page.screenshot({path:path.join(root,'test-results/ar-human-collapsed.png')});
  await page.click('#uiToggle');assert.equal(await page.locator('#controls').isVisible(),true);
  const shots=[];
  for(const [time,yaw] of [[1,0],[3,Math.PI/2],[5,Math.PI],[7,Math.PI*1.5],[9.8,.2],[.03,.2]]){
   await page.evaluate(({time,yaw})=>{arPrototype.actor.seek(time);arPrototype.previewYaw=yaw;}, {time,yaw});
   await page.waitForTimeout(350);assert.equal(await page.evaluate(()=>document.querySelector('#camera').getContext('webgl2').getError()),0);
   const name=`ar-human-${time}.png`;await page.screenshot({path:path.join(root,'test-results',name)});shots.push(name);
  }
  const paused=await page.evaluate(()=>arPrototype.state.actor.time);await page.waitForTimeout(200);assert.equal(await page.evaluate(()=>arPrototype.state.actor.time),paused);
  await page.evaluate(()=>arPrototype.actor.seek(9.95));await page.click('#playback');await page.waitForTimeout(400);
  assert.ok(await page.evaluate(()=>arPrototype.actor.time<1),'Ten-second loop wraps');
  await page.locator('#content').selectOption('cube');await page.waitForTimeout(150);
  assert.equal(await page.locator('#scaleControls').isVisible(),false);
  assert.equal(await page.evaluate(()=>arPrototype.state.actor),null,'Cube mode releases the previous 4DGS content');
  await page.locator('#content').selectOption('id01');await page.waitForFunction(()=>arPrototype.state.actor?.ready||arPrototype.state.actor?.error,{},{timeout:60000});
  assert.equal(await page.evaluate(()=>arPrototype.state.actor.error),null);await page.click('#place');
  if(await page.locator('#appearance').getAttribute('open')===null)await page.click('#appearance summary');
  await page.setViewportSize({width:390,height:844});
  await page.locator('#actorScale').fill('0.65');await page.locator('#actorScale').dispatchEvent('input');await page.screenshot({path:path.join(root,'test-results/ar-human-mobile.png')});
  metrics=await page.evaluate(()=>structuredClone(arPrototype.state.actor));assert.deepEqual(errors,[]);
  const report={result:'PASS',provider:'desktop WebGL2, real FTC asset',physicalTrackingValidated:false,scaleSlider:{minimum:.1,maximum:5,reset:true,feetPivotPreserved:true,previewVisiblyScales:true},collapsibleUI:true,collapsePreservesCamera:true,geometry,projection,metrics,shots,errors};
  fs.writeFileSync(path.join(root,'test-results/ar-human-pc.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
