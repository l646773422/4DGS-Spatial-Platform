'use strict';
const {run}=require('../studio-test.cjs'),assert=require('node:assert/strict');
run('premiere',async({page,origin,requests,save,file,pixels})=>{
 await page.addInitScript(()=>{
  window.contexts=0;
  const native=HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext=function(t,...args){
   if(t.includes('webgl'))window.contexts++;
   return native.call(this,t,...args);
  };
 });
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2');
 await page.waitForSelector('#enter:enabled');await page.waitForTimeout(1050);
 const gl=await page.evaluate(()=>contexts);
 assert.equal(gl,0);
 assert.ok(!requests.some(u=>/\.glb|\/three\/|\.wasm/.test(u)));
 await page.screenshot({path:file('foyer.png')});
 await page.setViewportSize({width:390,height:844});await page.screenshot({path:file('mobile.png')});
 await page.setViewportSize({width:1440,height:810});
 await page.click('#enter');
 await page.waitForFunction(()=>{
  const p=premiere.scene;
  if(!document.querySelector('#notice').hidden&&!document.querySelector('#foyer').hidden&&!document.querySelector('#enter').disabled)
   throw Error(document.querySelector('#notice').textContent);
  return p?.snapshot?.clock.time>.3;
 },null,{timeout:60000});
 const click=id=>page.evaluate(action=>document.querySelector('[data-action='+action+']').click(),id);
 await click('play');
 await page.evaluate(()=>{
  const seek=document.querySelector('#seek');seek.value=16.5;
  seek.dispatchEvent(new Event('input'));
 });
 await page.waitForFunction(()=>premiere.scene.snapshot.clock.previewSeekTime===16.5);
 const first=await page.evaluate(()=>premiere.scene.snapshot.clock);
 assert.ok(first.hold&&first.scoreTime!==16.5);
 await page.evaluate(()=>document.querySelector('#seek').dispatchEvent(new Event('change')));
 await page.waitForTimeout(450);
 await pixels('hold');
 await click('replay');
 await page.waitForFunction(()=>premiere.scene.snapshot.clock.time<.5);
 for(const id of ['lens','palm','comfort','mute','reality']){
  await click(id);await page.waitForTimeout(65);await click(id);
 }
 await click('venue');
 await page.waitForFunction(()=>!premiere.scene.venueChange&&premiere.scene.stageConfig.id==='prism-nova'&&premiere.scene.snapshot.clock.time>.1,null,{timeout:60000});
 const stats=await page.evaluate(()=>{
  const {scene,session}=premiere;
  return {stage:scene.stageConfig.id,clock:scene.snapshot.clock,frame:session.frameId,renderer:session.renderer.diagnosticsSnapshot().ledger,
   errors:session.gl.getError(),contexts};
 });
 assert.equal(stats.errors,0);save('desktop',{gl,first,stats});console.log(stats);
 await click('exit');await page.waitForSelector('#foyer');
 assert.equal(await page.evaluate(()=>premiere.scene==null&&!premiere.audio.track),true);
}).catch(e=>{console.error(e);process.exitCode=1});
