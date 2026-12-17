'use strict';
const {run}=require('../studio-test.cjs');
const {mockXR}=require('../../tests/test-xr-check-ui.cjs');
const assert=require('node:assert/strict');

run('premiere-focus',async({page,origin,requests,save})=>{
 const modelMethods=[];
 page.on('request',request=>{
  if(/model\.ftc/.test(request.url()))modelMethods.push(request.method());
 });
 await page.addInitScript(mockXR);
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&trace=1');
 await page.waitForSelector('#vrOnly:visible');
 await page.evaluate(()=>{
  const f=fakeXR;
  f.scaleFramebuffer=true;
  f.planeReads=0;
  Object.defineProperty(f,'planes',{get(){f.planeReads++;return [];}});
  f.focus=value=>{
   f.session.visibilityState=value;
   f.session.dispatchEvent(new Event('visibilitychange'));
  };
  // The system warning yielded occasional single visible frames on B3110.
  let frames=0;
  f.beforeFrame=()=>{f.session.visibilityState=++frames%30?'visible-blurred':'visible';};
 });
 const sampleEyes=()=>page.evaluate(()=>{
  const {gl,framebuffer,framebufferWidth:w,framebufferHeight:h}=fakeXR.layer;
  const rgba=new Uint8Array(w*h*4),eyes=[0,0];
  gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
  gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
  for(let i=0;i<w*h;i++)if(rgba[4*i]>120&&rgba[4*i+3]>100)eyes[+(i%w>=Math.round(w*500/1024))]++;
  return {eyes,w,h,gl:gl.getError()};
 });
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.host.renderer?.waitingPanel==='等待返回剧场');
 assert.equal(await page.evaluate(()=>premiere.host.captureRoom()),false);
 const blocked=await sampleEyes();
 assert.ok(blocked.eyes.every(n=>n>50)&&!blocked.gl);
 assert.ok(await page.evaluate(()=>!premiere.scene&&!premiere.host.renderer.stage));
 await page.waitForSelector('#retryLight:visible',{timeout:18000});
 assert.ok(!requests.some(url=>/stage\.glb|house\.hdr|main\.ogg/.test(url)));
 assert.deepEqual([...new Set(modelMethods)],['HEAD'],'FTC preflight may check metadata but cannot download the model');
 assert.equal(await page.evaluate(()=>premiere.recorder.reportFor(premiere.recorder.runId).stopReason),'focus-timeout');
 assert.match(await page.locator('#notice').innerText(),/系统窗口/);
 const startup=await page.evaluate(()=>{
  const {host,trace}=premiere;
  fakeXR.beforeFrame=null;
  const playback=premiere.report().playback;
  return {released:host.phase==='idle'&&!host.gl&&!host.renderer,expired:trace.entries.filter(e=>e.event==='focus-timeout').length,
   waiting:playback.waitingForFocus>0,playing:playback.stereo};
 });
 assert.deepEqual(startup,{released:true,expired:1,waiting:true,playing:0});
 await page.click('#retryLight');
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.time>.3,null,{timeout:40000});
 await page.evaluate(()=>{
  fakeXR.sessions[0].visibilityState='visible-blurred';
  fakeXR.sessions[0].dispatchEvent(new Event('visibilitychange'));
  premiere.scene.director.clock.seek(8);
 });
 await page.waitForFunction(()=>premiere.host.renderer.motionFrames[0]?.actor.metrics.time>1);
 const lit=await sampleEyes();
 assert.ok(lit.w*lit.h<blocked.w*blocked.h*.52&&lit.eyes.every(n=>n>500)&&!lit.gl);
 const before=await page.evaluate(()=>{
  const {scene,host}=premiere,r=host.renderer;
  const draw=r.stage.draw.bind(r.stage),prepare=r.beforeRender.bind(r);
  fakeXR.draws=fakeXR.preparations=0;
  r.stage.draw=(...a)=>{fakeXR.draws++;return draw(...a);};
  r.beforeRender=(...a)=>{fakeXR.preparations++;return prepare(...a);};
  fakeXR.focus('visible-blurred');
  return scene.snapshot.clock.time;
 });
 await page.waitForFunction(()=>premiere.host.renderer.waitingPanel==='等待返回剧场');
 const suspended=await page.evaluate(()=>({
  draws:fakeXR.draws,preparations:fakeXR.preparations,time:premiere.scene.snapshot.clock.time,
  running:premiere.scene.director.clock.running,playing:premiere.scene.snapshot.clock.playing
 }));
 assert.deepEqual(suspended,{draws:0,preparations:0,time:before,running:false,playing:false});
 await page.evaluate(()=>fakeXR.focus('visible'));
 await page.waitForFunction(t=>premiere.scene.snapshot.clock.time>t+.15,before);
 const resumed=await page.evaluate(()=>{
  const {scene,host}=premiere;
  const result={time:scene.snapshot.clock.time,actor:host.renderer.motionFrames[0].actor.metrics.time,
   draws:fakeXR.draws,gl:host.gl.getError(),playing:scene.snapshot.clock.playing};
  scene.command({action:'play'});
  fakeXR.focus('hidden');
  return result;
 });
 assert.ok(resumed.playing&&resumed.draws>0&&!resumed.gl&&resumed.time-before<1&&resumed.actor>1);
 await page.waitForTimeout(100);
 await page.evaluate(()=>fakeXR.focus('visible'));
 await page.waitForTimeout(500);
 assert.equal(await page.evaluate(()=>premiere.scene.snapshot.clock.playing),false);
 const playback=await page.evaluate(()=>premiere.report().playback);
 assert.ok(playback.actorDraws>0&&playback.stereo>0&&playback.peakScoreSeconds>8&&playback.firstMs>0);
 await page.evaluate(()=>premiere.host.stop());
 await page.evaluate(()=>{
  // The first getViewport locks both views. Emulate a runtime requesting
  // lower fill cost on one eye and then restoring its normal resolution.
  const f=fakeXR,xr=navigator.xr,request=xr.requestSession.bind(xr);
  f.scales=[];f.ratio=1;f.hint=.75;
  xr.requestSession=async(...args)=>{
   const session=await request(...args),raf=session.requestAnimationFrame.bind(session);
   session.requestAnimationFrame=cb=>raf((time,frame)=>{
    const pose=frame.getViewerPose.bind(frame);
    f.locked=false;
    frame.getViewerPose=ref=>{
     const result=pose(ref);
     for(const view of result.views){
      view.recommendedViewportScale=view.eye==='left'?f.hint:1;
      view.requestViewportScale=value=>{f.scales.push([view.eye,value,f.locked]);f.ratio=value;};
     }
     return result;
    };
    cb(time,frame);
   });
   return session;
  };
  const get=XRWebGLLayer.prototype.getViewport;
  XRWebGLLayer.prototype.getViewport=function(view){
   f.locked=true;
   const v=get.call(this,view);
   return {...v,width:Math.round(v.width*f.ratio),height:Math.round(v.height*f.ratio)};
  };
 });
 await page.click('#vrOnly');
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.time>.2,null,{timeout:40000});
 assert.equal(await page.evaluate(()=>premiere.report().requestedViewportScale),.75);
 await page.evaluate(()=>{fakeXR.hint=1;});
 await page.waitForFunction(()=>premiere.report().requestedViewportScale===1);
 assert.deepEqual(await page.evaluate(()=>fakeXR.scales),[
  ['left',.75,false],['right',.75,false],['left',1,false],['right',1,false]]);
 const sessions=await page.evaluate(async()=>{
  await premiere.host.stop();
  return {requests:fakeXR.requests,planeReads:fakeXR.planeReads,capture:fakeXR.captureCalls,
   stops:premiere.diagnostics.history.map(s=>s.stopReason),
   errors:premiere.diagnostics.history.map(s=>s.errors.map(e=>e.stage))};
 });
 assert.deepEqual(sessions.requests.map(r=>r.mode),['immersive-ar','immersive-ar','immersive-vr']);
 for(const request of sessions.requests){
  assert.deepEqual(request.required,['local-floor']);
  assert.deepEqual(request.optional,['hand-tracking']);
  assert.ok(request.activated);
 }
 assert.equal(sessions.planeReads+sessions.capture,0);
 assert.deepEqual(sessions.stops,['focus-timeout','user-exit','user-exit']);
 assert.deepEqual(sessions.errors,[['focus-timeout'],[],[]]);
 save('focus',{blocked,startup,lit,suspended,resumed,sessions,playback});
 console.log('PASS',JSON.stringify({blocked,startup,lit,suspended,resumed,sessions}));
}).catch(error=>{console.error(error);process.exitCode=1;});
