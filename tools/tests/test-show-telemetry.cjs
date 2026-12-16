'use strict';
// Exercise a complete show and the actual download. This checks accounting
// through Chrome's WebGL context, never a headset cadence or GPU target.
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');

run('upgrade-telemetry',async({page,origin,file})=>{
 await page.addInitScript(mockXR);
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&show=neon-arena');
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.ended,null,{timeout:75000});
 const gl=await page.evaluate(()=>({
  lost:fakeXR.layer.gl.isContextLost(),error:fakeXR.layer.gl.getError()
 }));
 await page.evaluate(()=>fakeXR.session.end());
 const next=page.waitForEvent('download');
 await page.click('#receipt');
 const download=await next;
 assert.match(download.suggestedFilename(),/^LUMINA-immersive-.*\.json$/);
 await download.saveAs(file('simulated-xr.json'));
 const report=JSON.parse(fs.readFileSync(file('simulated-xr.json'),'utf8'));
 assert.deepEqual(gl,{lost:false,error:0});
 assert.deepEqual(report.errors,[]);
 assert.equal(report.layerScale,.85);
 assert.equal(report.refreshHz,90);
 assert.equal(report.segments.intro.frames,0);
 assert.ok(report.steady.count>10&&report.full.count>report.steady.count);
 assert.equal(report.picoBudget.maxWidgetDrawsPerEye,6);
 assert.equal(report.picoBudget.maxWidgetTrianglesPerEye,1756);
 assert.ok(report.peakPcm>0&&report.peakPcm<=24*1024**2);
 for(const key of ['prepare','opening','awaken','release','finale']){
  const s=report.segments[key];
  assert.ok(s.count>1&&s.frames>s.count,key+' missing');
  assert.equal(s.frames,s.stereo+s.incompleteEyes);
  assert.ok(s.p95>0&&s.p99>=s.p95&&s.max+.005>=s.p99);
  assert.equal(s.errors,0);
  if(s.gpu.samples)assert.ok(s.gpu.p99Ms>=s.gpu.p95Ms&&s.gpu.maxMs+.005>=s.gpu.p99Ms);
  else assert.equal(s.gpu.p95Ms,null);
  if(key!=='prepare'){
   assert.equal(s.incompleteEyes,0);
   assert.ok(s.actorDraws>0);
  }
 }
 return {device:'Chrome simulated XR',gl,segments:report.segments,stereo:report.stereo,
  peakGpu:report.peakGpu,peakPcm:report.peakPcm,gpuTime:report.gpuTime};
}).catch(error=>{console.error(error);process.exitCode=1;});
