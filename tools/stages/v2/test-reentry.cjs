'use strict';
const assert=require('node:assert/strict');
const {run}=require('../studio-test.cjs');
const {mockXR}=require('../../tests/test-xr-check-ui.cjs');

run('premiere-reentry',async({page,origin,save})=>{
 await page.addInitScript(mockXR);
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2');
 await page.waitForSelector('#vrOnly:visible');
 await page.evaluate(()=>{
  const request=window.fetch;
  window.fetch=(url,options)=>{
   if(!String(url).endsWith('/premiere/stage.glb'))return request(url,options);
   window.fetch=request;
   window.pendingStage=options.signal;
   return new Promise((_,reject)=>pendingStage.addEventListener('abort',()=>reject(pendingStage.reason),{once:true}));
  };
 });
 await page.click('#enter');
 await page.waitForFunction(()=>window.pendingStage&&premiere.scene?.snapshot?.state.arrival?.step===1);
 const first=await page.evaluate(async()=>{
  const {host,scene}=premiere,renderer=host.renderer;
  const {gl,framebuffer,framebufferWidth:w,framebufferHeight:h}=fakeXR.layer;
  gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
  const data=new Uint8Array(w*h*4);
  gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,data);
  const pixels=[0,0];
  for(let i=0;i<w*h;i++){
   if(data[4*i]>150&&data[4*i+1]>125&&data[4*i+3]>180)pixels[+(i%w>=500)]++;
  }
  const dispose=renderer.dispose.bind(renderer);
  let aborted=false;
  renderer.dispose=()=>{aborted=pendingStage.aborted&&scene.disposed;dispose();};
  await fakeXR.session.end();
  return {pixels,aborted,released:!renderer.prefetch&&!host.renderer&&!host.gl&&host.phase==='idle'};
 });
 assert.ok(first.pixels.every(n=>n>40),JSON.stringify(first));
 assert.ok(first.aborted&&first.released);
 await page.click('#vrOnly');
 await page.waitForFunction(()=>premiere.host.phase==='running');
 await page.evaluate(()=>{
  const previous=fakeXR.sessions[0];
  previous.visibilityState='hidden';
  previous.dispatchEvent(new Event('visibilitychange'));
  // Immersive frames keep coming even though the browser's flat surface is hidden.
  Object.defineProperty(document,'hidden',{value:true,configurable:true});
  document.dispatchEvent(new Event('visibilitychange'));
  fakeXR.beforeFrame=()=>{fakeXR.beforeFrame=null;return -219742882;};
 });
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock?.time>.4,null,{timeout:45000});
 const result=await page.evaluate(async()=>{
  const {scene,diagnostics}=premiere;
  const data={mode:diagnostics.current.sessionMode,visibility:diagnostics.current.visibility,
   clocks:diagnostics.current.invalidTimestamps,errors:diagnostics.current.errors,
   playing:scene.snapshot.clock.playing,arriving:!!scene.snapshot.state.arrival,gl:fakeXR.layer.gl.getError()};
  delete document.hidden;
  await premiere.host.stop();
  return data;
 });
 assert.deepEqual(result,{mode:'immersive-vr',visibility:'visible',clocks:1,errors:[],playing:true,arriving:false,gl:0});
 save('reentry',{first,result});
 console.log('PASS',first,result);
}).catch(e=>{console.error(e);process.exitCode=1;});
