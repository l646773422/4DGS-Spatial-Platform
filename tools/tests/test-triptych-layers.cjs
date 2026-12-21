'use strict';
// Fixed-pose WebGL diagnostic. mockXR schedules callbacks with setTimeout(20),
// so neither its wall clock nor its GPU timings qualify a headset refresh rate.
const {locate}=require('./triptych-tools.cjs');
const {run}=require('./show-browser.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');
const {inspectFrame}=require('./test-stage-switch.cjs');
const assert=require('node:assert/strict');
const {writeFileSync}=require('node:fs');

function isolate(){
 const r=premiere.host.renderer,{stage}=r,render=r.render;
 const deck=stage.box.A.getObjectByName('Deck');
 deck.layers.enable(7);
 const stats=window.isolation={mode:'full',frames:0,samples:[]};
 r.traceWarmGpu=true;
 r.render=function(frame,scene,fb){
  const groundOnly=stats.mode==='actor';
  const snapshot=stats.mode==='stage'?{...scene,motions:[]}:
   groundOnly?{...scene,stageState:{...scene.stageState,opticsV2:{...scene.stageState.opticsV2,sunShadow:false}}}:scene;
  stage.camera.layers.set(groundOnly?7:0);
  const views=render.call(this,frame,snapshot,fb);
  this.renderScene=scene;
  const sample=this.qualityTimer.sample;
  if(sample&&sample!==stats.last&&stats.frames>16)stats.samples.push(sample.ms);
  stats.last=sample;
  stats.frames++;
  return views;
 };
}

process.env.SHOW_TEST_GROUP='triptych';
run('layers',async({page,origin,file,save})=>{
 const latin=process.env.LATIN_GSSEQ||locate('LatinSolo_Cropped_v2.gsseq');
 assert.ok(latin,'LATIN_GSSEQ or dist/LatinSolo_Cropped_v2.gsseq required');
 await page.addInitScript(mockXR);
 const results=[];
 for(const id of ['snowfield-sunrise','steppe-horizon','dunhuang-grotto']){
  const solo=id==='snowfield-sunrise';
  await page.goto(origin+'/ar/xr/premiere.html?profile=v2&xrQuality=clear&adaptive=off&show='+id);
  await page.waitForSelector('#vrOnly:visible');
  if(solo){
   await page.waitForFunction(()=>window.premiere?.preflight&&!document.querySelector('#localSeqInput').disabled);
   await page.setInputFiles('#localSeqInput',latin);
   await page.waitForFunction(()=>premiere.preflight?.castValue==='file');
  }
  await page.evaluate(()=>fakeXR.scaleFramebuffer=true);
  await page.click('#enter');
  await page.waitForFunction(()=>premiere.scene?.standby&&premiere.host.renderer?.stage?.primed,null,{timeout:90000});
  await page.evaluate(()=>premiere.scene.command({action:'snap'}));
  await page.waitForFunction(()=>premiere.scene.snapshot.clock.time>.2);
  await page.evaluate(t=>{
   const d=premiere.scene.director;
   d.playing=false;d.seek(t);
  },solo?16+9.125/25:12.5);
  if(solo)await page.waitForFunction(()=>premiere.host.renderer.motionFrames[0]?.actor.metrics.currentFrame===9);
  await page.evaluate(isolate);
  for(const mode of ['actor','stage','full']){
   await page.evaluate(mode=>{
    premiere.host.renderer.qualityTimer.clear();
    Object.assign(isolation,{mode,frames:0,samples:[],last:null});
   },mode);
   await page.waitForFunction(()=>isolation.frames>=96);
   const {png,glError,sessionErrors,eyes,borrowed,renderer,center}=await page.evaluate(inspectFrame);
   const data=await page.evaluate(()=>{
    const {host,scene}=premiere,r=host.renderer,primary=r.motionFrames[0];
    const gl=host.gl,ext=gl.getExtension('WEBGL_debug_renderer_info');
    return {samples:isolation.samples,actorCount:r.motionFrames.length,frame:primary?.actor.metrics.currentFrame,
     points:primary?.actor.metrics.points,shadow:primary?.shadow?.count??0,layer:premiere.report().layerScale,
     scale:r.actorScale,level:scene.director.adaptive.level,path:scene.snapshot.stageState.accumulation,
     gpu:ext&&gl.getParameter(ext.UNMASKED_RENDERER_WEBGL),timer:r.qualityTimer.snapshot()};
   });
   const row={id,mode,eyes,glError,sessionErrors,center,borrowed,stage:renderer.stage,ledger:renderer.ledger,...data};
   results.push(row);save('samples',results);
   writeFileSync(file(id+'-'+mode+'.png'),Buffer.from(png,'base64'));
   assert.equal(glError,0);assert.deepEqual(sessionErrors,[]);assert.equal(borrowed,false);
   assert.deepEqual(eyes.map(e=>[e.eye,e.width,e.pixels]),[['left',500,500*512],['right',524,524*512]]);
   assert.deepEqual([data.layer,data.scale,data.level,data.path],[1,1,0,'direct']);
   assert.equal(data.actorCount,mode==='stage'?0:1);
   if(solo&&data.actorCount)assert.equal(data.frame,9);
   if(mode==='actor')assert.equal(row.stage.calls,2,'only the Deck in each eye');
   else assert.ok(row.stage.calls>2&&eyes.every(e=>!e.clear));
   assert.equal(data.shadow,mode==='full'?6144:0);
   if(mode!=='actor')assert.deepEqual(center,results.at(-2).center);
  }
  const generation=await page.evaluate(()=>premiere.preflight.generation);
  await page.evaluate(()=>fakeXR.session.end());
  await page.waitForSelector('#foyer:visible');
  // Navigating during the new foyer preflight cancels the actor request.
  await page.waitForFunction(g=>premiere.preflight?.generation>g,generation);
  assert.notEqual(await page.evaluate(()=>premiere.preflight.result.status),'error');
 }
 return {hardware:false,views:results.length};
}).catch(e=>{console.error(e);process.exitCode=1;});
