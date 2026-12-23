'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');
const {monitorGL}=require('../stages/soak-driver.cjs');

run('pico-exact-mode',async({page,origin,frame})=>{
 await page.addInitScript(monitorGL);
 await page.goto(origin+'/ar/xr/premiere.html?show=snowfield-sunrise&renderMode=pico');
 const ready=async pico=>{
  await page.waitForFunction(pico=>window.premiere?.scene?.canPerform&&
   premiere.session?.renderer.stage?.primed&&premiere.session.rig.picoExact===pico&&
   !document.querySelector('#renderMode').disabled,pico,{timeout:90000});
  await page.evaluate(()=>premiere.scene.boot);
  await frame(4);
  const info=await page.evaluate(()=>{
   const {target,renderer,scene,gl}=premiere.session;
   const {hdr,picoExact,desktop,msaaSamples,pmremWidth,fov,accumulation,clockTime,stageId}=__premiereDiag();
   return {hdr,picoExact,desktop,msaaSamples,pmremWidth,fov,accumulation,clockTime,stageId,
    quality:renderer.modelQuality,stage:renderer.stage.stageTarget,exposure:renderer.desktopOptions.exposure,
    same:target.framebuffer===target.stageFramebuffer,ledger:target.ledger,glError:gl.getError(),
    playing:scene.director.playing,width:gl.drawingBufferWidth,max:gl.getParameter(gl.MAX_SAMPLES)};
  });
  assert.equal(info.stageId,'snowfield-sunrise');
  assert.equal(info.picoExact,pico);
  assert.equal(info.desktop,!pico);
  assert.equal(info.hdr,!pico);
  assert.equal(info.quality,pico?'medium':'high');
  assert.equal(info.accumulation,pico?'direct':'float');
  assert.equal(info.glError,0);
  assert.equal(info.width,1280);
  if(pico){
   assert.ok(info.pmremWidth>0&&info.pmremWidth<=1024);
   assert.ok(info.same&&info.fov>=88&&info.stage.multisampled);
   assert.equal(info.exposure,1);
   assert.equal(info.msaaSamples,Math.min(4,info.max));
   assert.equal(info.stage.samples,info.msaaSamples);
   assert.equal(info.ledger.totalAllocatedBytes,1280*720*8*(1+info.msaaSamples));
  }else assert.equal(info.msaaSamples,0);
  return info;
 };
 // Exercise both fallback paths with a real GL context and fault injection.
 const fallback=await page.evaluate(async()=>{
  const {DesktopTarget}=await import('/ar/xr/objects/stage/desktop-target.js');
  const gl=document.createElement('canvas').getContext('webgl2');
  const target=new DesktopTarget(gl);
  const get=gl.getParameter.bind(gl),check=gl.checkFramebufferStatus.bind(gl);
  const result=[];
  for(const limit of [1,4]){
   gl.getParameter=p=>p===gl.MAX_SAMPLES?limit:get(p);
   gl.checkFramebufferStatus=p=>target.msaaFb?gl.FRAMEBUFFER_INCOMPLETE_MULTISAMPLE:check(p);
   target.resize(32*limit,32,{hdr:false,samples:4});
   target.resolve({fxaa:false});
   result.push([target.samples,target.framebuffer===target.display.fb,gl.getError()]);
  }
  target.dispose();
  return {result,live:Object.values(__handles(gl)).reduce((s,row)=>s+row.created-row.deleted,0)};
 });
 assert.deepEqual(fallback,{result:[[0,true,0],[0,true,0]],live:0});
 await page.click('#enter');
 const first=await ready(true);
 await page.evaluate(()=>{
  __captureContext(premiere.session.gl);
  premiere.scene.director.playing=false;
  premiere.scene.director.seek(14);
 });
 await page.click('#renderFov');
 await frame();
 assert.equal(await page.evaluate(()=>__premiereDiag().fov),49);
 await page.click('#renderFov');
 await frame();
 assert.equal(await page.evaluate(()=>__premiereDiag().fov),92);
 await page.mouse.move(1200,320);
 await page.mouse.down();
 await page.mouse.move(80,320,{steps:6});
 await page.mouse.up();
 await frame();
 assert.ok(await page.evaluate(()=>premiere.session.rig.camera.matrixWorld.elements[10]<0));
 await page.click('#renderReset');
 await frame();
 assert.equal(await page.evaluate(()=>premiere.session.rig.camera.matrixWorld.elements[10]),1);
 await page.click('#renderMode');
 const hdr=await ready(false);
 await page.click('#renderMode');
 const restored=await ready(true);
 for(const state of [hdr,restored]){
  assert.equal(state.clockTime,14);
  assert.equal(state.playing,false);
 }
 const exit=async()=>{
  await page.evaluate(()=>premiere.scene.command({action:'exit'}));
  await page.waitForFunction(()=>!premiere.session);
  await frame(4);
  const {gl,glError}=await page.evaluate(()=>__released());
  assert.equal(glError,0);
  for(const [kind,row] of Object.entries(gl))assert.equal(row.created,row.deleted,kind+' '+JSON.stringify(gl));
  return gl;
 };
 await page.click('#renderMode');
 await ready(false);
 await exit();
 assert.equal(new URL(page.url()).searchParams.has('renderMode'),false);
 await page.click('#picoEntry');
 await ready(true);
 const resources=await exit();
 // The explicit Float override needs a same-size depth resolve. Check the
 // actor actually used Float, not just the requested director option.
 await page.waitForSelector('#picoEntry:enabled');
 await page.goto(origin+'/ar/xr/premiere.html?show=snowfield-sunrise&renderMode=pico&path=float');
 await page.click('#enter');
 await page.waitForFunction(()=>window.premiere?.scene?.canPerform&&premiere.session.renderer.stage?.primed);
 await page.evaluate(()=>premiere.scene.boot);
 await page.evaluate(()=>{
  __captureContext(premiere.session.gl);
  premiere.scene.standby=false;
  premiere.scene.director.playing=false;
  premiere.scene.director.seek(14);
 });
 await page.waitForFunction(()=>__premiereDiag().renderer.floatAccum===true);
 assert.equal(await page.evaluate(()=>__premiereDiag().msaaSamples),first.msaaSamples);
 await exit();
 return {first,hdr,restored,resources,floatOverride:true};
},{width:1280,height:720});
