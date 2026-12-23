'use strict';
const assert=require('node:assert/strict');
const {run}=require('../studio-test.cjs');
const {mockXR,checkFrameClears}=require('../../tests/test-xr-check-ui.cjs');

run('premiere-opaque',async({page,origin,save})=>{
 await page.addInitScript(mockXR);
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&trace=1&xrMsaa=1&foveation=.5');
 await page.waitForSelector('#vrOnly:visible');
 await page.evaluate(()=>{
  const f=fakeXR,xr=navigator.xr,request=xr.requestSession.bind(xr);
  xr.requestSession=async(mode,options)=>{
   const session=await request(mode,options);
   session.environmentBlendMode=mode==='immersive-ar'?'alpha-blend':'opaque';
   f.writes=0;
   return session;
  };
  // Our mock uses a texture FBO. Model Blink 138 DrawBuffersIfNecessary:
  // the opaque XR layer has no entries in WebGLFramebuffer::attachments_.
  const proto=WebGL2RenderingContext.prototype,draw=proto.drawBuffers;
  const bindSampler=proto.bindSampler;
  f.highSamplerBinds=0;
  proto.bindSampler=function(unit,sampler){
   if(unit>=16)f.highSamplerBinds++;
   return bindSampler.call(this,unit,sampler);
  };
  proto.drawBuffers=function(buffers){
   if(f.layer?.gl===this&&this.getParameter(this.DRAW_FRAMEBUFFER_BINDING)===f.layer.framebuffer){
    f.writes++;
    return draw.call(this,buffers.map(()=>this.NONE));
   }
   return draw.call(this,buffers);
  };
 });
 const samples=[];
 for(const button of ['#enter','#vrOnly']){
  await page.click(button);
  await page.waitForFunction(()=>premiere.scene?.snapshot?.clock?.time>.12,null,{timeout:45000});
  await page.evaluate(()=>premiere.scene.director.clock.seek(8));
  await page.waitForFunction(()=>premiere.host.renderer.motionFrames[0]?.actor.metrics.time>2.1);
  await page.waitForFunction(()=>premiere.trace.entries.some(e=>e.event==='eye-output'&&e.task==='dance'));
  await checkFrameClears(page,[
   ['full stage',{},1],
   ['start closing',{stageState:{target:0}},0],
   ['MR',{isInVr:false,stageState:{target:0,reveal:0,house:0}},0],
   ['entering VR',{stageState:{reveal:.998}},0],
   ['near stage ready before distant scenery',{stageState:{house:.7}},0],
   ['active lens',{lens:{opacity:1}},0],
   ['fading lens',{lens:{opacity:.001}},0],
   ['closed lens',{lens:{opacity:0}},1],
  ]);
  samples.push(await page.evaluate(()=>{
   const {gl,framebuffer}=fakeXR.layer,record=premiere.diagnostics.current;
   gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
   const eyes=record.views.map(({viewport:v})=>{
    const pixels=new Uint8Array(v.width*v.height*4);
    gl.readPixels(v.x,v.y,v.width,v.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    let lit=0;
    for(let i=0;i<pixels.length;i+=4)
     if(pixels[i]+pixels[i+1]+pixels[i+2]>90&&pixels[i+3]>100)lit++;
    return lit;
   });
   const clock=premiere.scene.snapshot.clock;
   const diagnostic=premiere.trace.entries.find(e=>e.event==='eye-output'&&e.task==='dance');
   const {leftLit,rightLit,leftAlpha,rightAlpha}=diagnostic;
   const {layerAntialias,fixedFoveation,floatAccum}=premiere.report();
   return {mode:record.sessionMode,blend:record.environmentBlendMode,eyes,writes:fakeXR.writes,
    layerAntialias,fixedFoveation,floatAccum,contextAA:gl.getContextAttributes().antialias,
    highSamplerBinds:fakeXR.highSamplerBinds,
    center:{leftLit,rightLit,leftAlpha,rightAlpha},
    playing:clock.playing,score:clock.time,actorDraws:premiere.report().playback.actorDraws,gl:gl.getError()};
  }));
  await page.evaluate(()=>premiere.host.stop());
  await page.waitForFunction(()=>premiere.host.phase==='idle');
 }
 save('eyes',samples);
 console.log(JSON.stringify(samples));
 assert.deepEqual(samples.map(s=>s.blend),['alpha-blend','opaque']);
 for(const s of samples){
  assert.ok(s.playing&&s.score>8&&s.actorDraws>0&&!s.gl);
  assert.equal(s.layerAntialias,true);
  assert.equal(s.contextAA,false);
  assert.equal(s.floatAccum,false);
  assert.deepEqual(s.fixedFoveation,{supported:true,actual:.5});
  assert.ok(s.eyes.length===2&&s.eyes.every(n=>n>500),'Empty XR color output');
  assert.equal(s.writes,0,'Do not configure draw buffers on an opaque XR layer');
  assert.equal(s.highSamplerBinds,0,'Production passes must not sweep every sampler unit');
  assert.ok(Object.values(s.center).every(n=>n>0&&n<=256));
 }
}).catch(e=>{console.error(e);process.exitCode=1;});
