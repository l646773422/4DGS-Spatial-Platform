const {run}=require('../stages/studio-test.cjs');
const assert=require('node:assert/strict');

run('m1-fallback',async({page,origin,save})=>{
 await page.route('**/probe.html',r=>r.fulfill({contentType:'text/html',body:'<link rel="icon" href="data:,"><canvas width="80" height="60"></canvas>'}));
 await page.goto(origin+'/probe.html');
 const report=await page.evaluate(async()=>{
  const {ThreeStageHost}=await import('/ar/xr/objects/stage/three-stage-host.js');
  const {ARGaussianRenderer}=await import('/ar/gaussian-renderer.js');
  const gl=document.querySelector('canvas').getContext('webgl2',{antialias:false});
  const buffer=gl.createBuffer();
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER,buffer);
  gl.bufferData(gl.PIXEL_UNPACK_BUFFER,32,gl.STATIC_DRAW);
  gl.pixelStorei(gl.UNPACK_SKIP_ROWS,10);
  gl.pixelStorei(gl.UNPACK_ROW_LENGTH,39);
  const host=new ThreeStageHost(gl,{production:true});
  const cold={error:gl.getError(),row:gl.getParameter(gl.UNPACK_ROW_LENGTH),skip:gl.getParameter(gl.UNPACK_SKIP_ROWS),
   pbo:!!gl.getParameter(gl.PIXEL_UNPACK_BUFFER_BINDING)};
  host.dispose();
  gl.deleteBuffer(buffer);
  // A valid colour-only borrowed framebuffer cannot supply a depth blit.
  const fb=gl.createFramebuffer(),color=gl.createRenderbuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
  gl.bindRenderbuffer(gl.RENDERBUFFER,color);
  gl.renderbufferStorage(gl.RENDERBUFFER,gl.RGBA8,80,60);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.RENDERBUFFER,color);
  const v={x:0,y:0,width:80,height:60},actor=new ARGaussianRenderer(gl);
  const target={framebuffer:fb,depthTest:true,accumulation:'float'};
  const trials=Array.from({length:7},()=>actor._beginFloatAccum(target,v));
  const rejected={trials,depth:actor.depthProbe,count:actor.accumAllocations,bytes:actor.getMemoryLedger().totalAllocatedBytes};
  target.depthTest=false;
  const colorOnly=actor._beginFloatAccum(target,v);
  const before=actor.getMemoryLedger().totalAllocatedBytes;
  const direct=actor._beginFloatAccum({...target,accumulation:'direct'},v);
  const released=actor.getMemoryLedger().totalAllocatedBytes;
  actor.dispose();
  const valid=gl.isFramebuffer(fb);
  gl.deleteFramebuffer(fb);gl.deleteRenderbuffer(color);
  return {cold,rejected,colorOnly,before,direct,released,valid,error:gl.getError()};
 });
 save('results',report);
 assert.deepEqual(report.cold,{error:0,row:0,skip:0,pbo:false});
 assert.equal(report.rejected.depth.depth,0);assert.equal(report.rejected.depth.attempts,1);
 assert.equal(report.rejected.count,1);assert.equal(report.rejected.bytes,0);
 assert.ok(report.rejected.trials.every(x=>x===false));
 assert.equal(report.colorOnly,true);assert.equal(report.before,80*60*8);
 assert.equal(report.direct,false);assert.equal(report.released,0);
 assert.equal(report.valid,true);assert.equal(report.error,0);
 console.log('PASS cold PBO, depth rejection once, Direct release, colour without depth and borrowed FBO');
}).catch(e=>{console.error(e);process.exitCode=1;});

