const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright'),{mockXR}=require('./test-xr-check-ui.cjs');
const origin=process.env.TEST_ORIGIN||'http://localhost:18765',out=path.resolve(__dirname, '../../test-results/xr-player');fs.mkdirSync(out,{recursive:true});
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE,args:['--use-angle=swiftshader','--enable-webgl']}),errors=[],requests=[];
 try{
  const page=await browser.newPage({viewport:{width:1280,height:950},ignoreHTTPSErrors:true});page.setDefaultTimeout(30000);page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>requests.push(r.url()));await page.addInitScript(mockXR);
  await page.goto(origin+'/ar/xr/player.html');await page.waitForFunction(()=>xrPlayer.state.content&&document.getElementById('start').disabled===false);await page.screenshot({path:path.join(out,'01-landing.png'),fullPage:true});
  await page.click('#start');await page.waitForFunction(()=>xrPlayer.state.asset.ready||xrPlayer.state.asset.error,null,{timeout:90000});assert.equal(await page.evaluate(()=>xrPlayer.state.asset.error),null);
  assert.equal(await page.evaluate(()=>xrPlayer.state.asset.eyeDraws),0,'No person before placement confirmation');
  fs.writeFileSync(path.join(out,'03-spatial-controls.png'),Buffer.from(await page.evaluate(()=>xrPlayer.host.renderer.hudCanvas.toDataURL().split(',')[1]),'base64'));
  await page.evaluate(()=>{
   // Trace the original direct submission contract, then restore the player's
   // Float path and inspect its actual resolve draw into both XR viewports.
   const actorRenderer=xrPlayer.host.renderer.actor.renderer;
   window.defaultAccum=actorRenderer.floatAccum;
   actorRenderer.floatAccum=false;
   window.gaussianTrace=[];const gl=xrPlayer.host.gl,draw=gl.drawArraysInstanced.bind(gl);gl.drawArraysInstanced=(...args)=>{if(gaussianTrace.length<8){const p=gl.getParameter(gl.CURRENT_PROGRAM),u=k=>Array.from(gl.getUniform(p,gl.getUniformLocation(p,k))??[]);gaussianTrace.push({xrTarget:gl.getParameter(gl.FRAMEBUFFER_BINDING)===fakeXR.layer.framebuffer,viewport:Array.from(gl.getParameter(gl.VIEWPORT)),size:u('uSize'),eye:u('uEye'),time:gl.getUniform(p,gl.getUniformLocation(p,'uTime')),instances:args[3]});}return draw(...args);};
   fakeXR.pointPlayerButton=async id=>{const {getButtons}=await import('./controls.js'),b=getButtons(xrPlayer.state).find(b=>b.id===id),u=b.x+b.w/2,v=b.y+b.h/2;fakeXR.aimAt([fakeXR.viewerX+.5+(u-.5)*.82,1.62+(.5-v)*.82,-1.6]);};
   fakeXR.playerButton=async id=>{if(xrPlayer.state.menuCollapsed&&id!=='menu')await fakeXR.playerButton('menu');await fakeXR.pointPlayerButton(id);fakeXR.session.select();};
   fakeXR.aimAt([-.4,0,-2.5]);fakeXR.session.press();
  });assert.equal(await page.evaluate(()=>xrPlayer.placement.phase),'preview');assert.equal(await page.evaluate(()=>xrPlayer.state.asset.eyeDraws),0);
  assert.equal(await page.evaluate(()=>xrPlayer.placement.snapshot().dragging),true);await page.evaluate(()=>fakeXR.aimAt([-.65,0,-2.7]));await page.waitForTimeout(100);const draggedPoint=await page.evaluate(()=>xrPlayer.placement.pending.position);assert.ok(Math.abs(draggedPoint[0]+.65)<1e-5&&Math.abs(draggedPoint[2]+2.7)<1e-5,'Held trigger moves the point on its selected plane');
  await page.evaluate(()=>fakeXR.session.release());assert.equal(await page.evaluate(()=>xrPlayer.placement.snapshot().dragging),false);
  const lockedPoint=await page.evaluate(()=>xrPlayer.placement.pending.position);await page.evaluate(()=>fakeXR.aimAt([1,0,-1.5]));await page.waitForTimeout(100);assert.deepEqual(await page.evaluate(()=>xrPlayer.placement.pending.position),lockedPoint,'Released ray cannot move the selected point');
  await page.evaluate(async()=>{fakeXR.aimAt(xrPlayer.placement.pending.position);fakeXR.session.press();await fakeXR.pointPlayerButton('confirm');fakeXR.session.release(true);});assert.equal(await page.evaluate(()=>xrPlayer.placement.phase),'preview','A captured drag released over a button must not click it');assert.equal(await page.evaluate(()=>xrPlayer.placement.snapshot().dragging),false);
  await page.evaluate(async()=>{await fakeXR.pointPlayerButton('grid');fakeXR.session.press();fakeXR.aimAt([1,0,-1.5]);fakeXR.session.release();});assert.deepEqual(await page.evaluate(()=>xrPlayer.placement.pending.position),lockedPoint,'A panel press released over a plane must not select the plane');assert.equal(await page.evaluate(()=>xrPlayer.state.showGrid),false);
  await page.evaluate(()=>fakeXR.playerButton('confirm'));await page.waitForFunction(()=>gaussianTrace.length>=4);
  const trace=await page.evaluate(()=>gaussianTrace);assert.ok(trace.every(x=>x.xrTarget&&x.instances>0));assert.deepEqual(trace[0].viewport,[0,0,500,512]);assert.deepEqual(trace[1].viewport,[500,0,524,512]);assert.deepEqual(trace[0].size,[500,512]);assert.deepEqual(trace[1].size,[524,512]);assert.equal(trace[0].time,trace[1].time,'Both eyes use one temporal sample');assert.notDeepEqual(trace[0].eye,trace[1].eye,'SH uses per-eye model-space positions');
  assert.equal(await page.evaluate(()=>defaultAccum),true);
  await page.evaluate(()=>{
   const gl=xrPlayer.host.gl,r=xrPlayer.host.renderer.actor.renderer;
   const draw=gl.drawArrays.bind(gl);
   window.resolves=[];
   gl.drawArrays=(...args)=>{
    if(resolves.length<4&&r.compositeProgram&&gl.getParameter(gl.CURRENT_PROGRAM)===r.compositeProgram){
     resolves.push({target:gl.getParameter(gl.FRAMEBUFFER_BINDING)===fakeXR.layer.framebuffer,
      viewport:Array.from(gl.getParameter(gl.VIEWPORT)),source:gl.getParameter(gl.TEXTURE_BINDING_2D)===r.accumTex});
    }
    return draw(...args);
   };
   r.floatAccum=defaultAccum;
  });
  await page.waitForFunction(()=>resolves.length===4);
  const resolves=await page.evaluate(()=>window.resolves);
  assert.ok(resolves.every(r=>r.target&&r.source));
  assert.deepEqual(resolves.map(r=>r.viewport),[trace[0].viewport,trace[1].viewport,trace[0].viewport,trace[1].viewport]);
  const png=await page.evaluate(()=>{const gl=fakeXR.layer.gl,data=new Uint8Array(1024*512*4);gl.bindFramebuffer(gl.FRAMEBUFFER,fakeXR.layer.framebuffer);gl.readPixels(0,0,1024,512,gl.RGBA,gl.UNSIGNED_BYTE,data);const c=document.createElement('canvas');c.width=1024;c.height=512;const ctx=c.getContext('2d'),im=ctx.createImageData(1024,512);for(let y=0;y<512;y++)im.data.set(data.subarray(y*4096,(y+1)*4096),(511-y)*4096);ctx.putImageData(im,0,0);return c.toDataURL().split(',')[1];});fs.writeFileSync(path.join(out,'02-stereo-id01.png'),Buffer.from(png,'base64'));
  const ipd=await page.evaluate(()=>{const a=xrPlayer.host.renderer.actor;return .064/(1.6/a.config.referenceHeight);});assert.ok(Math.abs(Math.hypot(...trace[0].eye.map((v,k)=>v-trace[1].eye[k]))-ipd)<1e-5);
  const anchor=await page.evaluate(()=>xrPlayer.placement.placed.position);await page.evaluate(()=>fakeXR.playerButton('play'));assert.equal(await page.evaluate(()=>xrPlayer.state.playing),false);const paused=await page.evaluate(()=>xrPlayer.host.renderer.actor.time);await page.waitForTimeout(180);assert.equal(await page.evaluate(()=>xrPlayer.host.renderer.actor.time),paused);
  await page.evaluate(async()=>{await fakeXR.playerButton('smaller');await fakeXR.playerButton('right');fakeXR.viewerX=.4;});await page.waitForTimeout(80);assert.deepEqual(await page.evaluate(()=>xrPlayer.placement.placed.position),anchor);
  const pivot=await page.evaluate(()=>{const a=xrPlayer.host.renderer.actor,m=xrPlayer.host.renderer.actorFrame.model,p=a.config.pivot;return[0,1,2].map(r=>m[r]*p[0]+m[4+r]*p[1]+m[8+r]*p[2]+m[12+r]);});pivot.forEach((v,k)=>assert.ok(Math.abs(v-anchor[k])<1e-5));
  await page.evaluate(async()=>{await fakeXR.playerButton('play');xrPlayer.host.renderer.actor.seek(9.95);});assert.equal(await page.evaluate(()=>xrPlayer.state.playing),true);await page.waitForFunction(()=>xrPlayer.host.renderer.actor.time<1).catch(async error=>{console.error('Loop diagnostic:',await page.evaluate(()=>({phase:xrPlayer.host.phase,actor:xrPlayer.state.asset,playing:xrPlayer.state.playing,events:xrPlayer.report().events.slice(-12)})));throw error;});assert.equal(await page.evaluate(()=>xrPlayer.host.renderer.actor.resident.active),0,'Loop returns to first resident segment');
  // Switching real FTC assets retains the world placement and user transform.
  await page.selectOption('#content','menggu-dance');await page.waitForFunction(()=>xrPlayer.state.asset.contentId==='menggu-dance'&&(xrPlayer.state.asset.ready||xrPlayer.state.asset.error),null,{timeout:90000});assert.equal(await page.evaluate(()=>xrPlayer.state.asset.error),null);assert.deepEqual(await page.evaluate(()=>xrPlayer.placement.placed.position),anchor);assert.equal(await page.evaluate(()=>xrPlayer.host.renderer.actor.resident.entries.length),4);
  // High quality now stores SH as RGBA16F on browsers with Float16Array.
  // Check real allocation and retain the original full-precision content-size invariant.
  const memory=await page.evaluate(()=>{
   const {actor}=xrPlayer.host.renderer;
   const textures=actor.resident.entries.map(entry=>entry.live.textures);
   const bytes=t=>actor.renderer.textureBytes.get(t);
   const total=textures.flat().reduce((sum,t)=>sum+bytes(t),0);
   const half=typeof Float16Array!=='undefined';
   const sh=textures.reduce((sum,t)=>sum+bytes(t[5]),0);
   return {half,total,reported:xrPlayer.state.asset.gpuTextureMiB,fp32:total+(half?sh:0)};
  });
  assert.equal(memory.reported,+(memory.total/1048576).toFixed(1));
  if(memory.half)assert.equal(memory.total,96468992,'High-quality menggu-dance FP16 texture ledger');
  assert.ok(memory.fp32/1048576>110);
  await page.waitForFunction(()=>xrPlayer.state.asset.eyeDraws>4);assert.equal(await page.evaluate(()=>xrPlayer.host.gl.getError()),0);
  // Isolate the animation layer and sweep both eye views through its edge.
  await page.evaluate(async()=>{
   if(xrPlayer.state.playing)await fakeXR.playerButton('play');
   const renderer=xrPlayer.host.renderer;
   window.overlayDraws=[renderer.drawLines,renderer.drawTexture];renderer.drawLines=renderer.drawTexture=()=>{};
  });
  const dancerPixels=async angle=>{
   const frames=await page.evaluate(angle=>{fakeXR.viewerYaw=angle;return xrPlayer.report().current.frames;},angle);
   await page.waitForFunction(frames=>xrPlayer.report().current.frames>=frames+3,frames);
   return page.evaluate(()=>{
    const {gl,framebuffer}=fakeXR.layer,pixels=new Uint8Array(1024*512*4),count=[0,0];
    gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);gl.readPixels(0,0,1024,512,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    for(let i=0;i<1024*512;i++)if(pixels[i*4+3])count[i%1024<500?0:1]++;
    return count;
   });
  };
  const visible=await dancerPixels(0);assert.ok(visible.every(n=>n>500),JSON.stringify(visible));
  for(const angle of [-1.15,-1.4,-1.57,-2.8])assert.deepEqual(await dancerPixels(angle),[0,0],`Out of view at ${angle} radians`);
  const returned=await dancerPixels(0);assert.ok(returned.every(n=>n>500),JSON.stringify(returned));
  await page.evaluate(()=>{const renderer=xrPlayer.host.renderer;[renderer.drawLines,renderer.drawTexture]=overlayDraws;});
  // The visible spatial control requests once, suspends content and invalidates
  // placement on return, while retaining the prepared actor and GPU resources.
  await page.evaluate(async()=>{window.captureActor=xrPlayer.host.renderer.actor;window.captureSpace=xrPlayer.placement.spaceId;await fakeXR.playerButton('scan-room');});
  assert.equal(await page.evaluate(()=>fakeXR.captureCalls),1);assert.equal(await page.evaluate(()=>xrPlayer.report().current.roomCapture.busy),true);
  await page.waitForTimeout(100);const captureFrames=await page.evaluate(()=>xrPlayer.host.renderer.frameUpdates);await page.waitForTimeout(100);assert.equal(await page.evaluate(()=>xrPlayer.host.renderer.frameUpdates),captureFrames,'No content time advances while system capture is pending');
  await page.evaluate(()=>xrPlayer.action('scan-room'));assert.equal(await page.evaluate(()=>fakeXR.captureCalls),1,'A duplicate click cannot issue a second native request');
  await page.evaluate(()=>fakeXR.captureResolve());await page.waitForFunction(()=>xrPlayer.report().current.roomCapture.status==='returned');
  assert.equal(await page.evaluate(()=>xrPlayer.placement.transform),null);assert.notEqual(await page.evaluate(()=>xrPlayer.placement.spaceId),await page.evaluate(()=>captureSpace));assert.equal(await page.evaluate(()=>xrPlayer.host.renderer.actor===captureActor&&xrPlayer.state.asset.ready),true,'Room capture retains the prepared content');
  assert.equal(await page.locator('#scan-room').isDisabled(),true);assert.ok((await page.locator('#roomCaptureStatus').textContent()).includes('若未弹出'),'A resolved request is not labelled as a successful scan');
  await page.evaluate(()=>{fakeXR.aimAt([-.4,0,-2.5]);fakeXR.session.select();});await page.evaluate(()=>fakeXR.playerButton('confirm'));await page.waitForFunction(()=>xrPlayer.state.asset.eyeDraws>4);
  await page.evaluate(async()=>{await fakeXR.playerButton('position');fakeXR.aimAt([-.2,0,-2]);fakeXR.session.press();});await page.waitForTimeout(50);assert.equal(await page.evaluate(()=>xrPlayer.placement.snapshot().dragging),true);
  await page.evaluate(()=>{fakeXR.session.ref.dispatchEvent(new Event('reset'));fakeXR.session.release(true);});assert.equal(await page.evaluate(()=>xrPlayer.placement.transform),null);assert.equal(await page.evaluate(()=>xrPlayer.placement.pending),null,'A release from the old space cannot recreate placement');assert.equal(await page.evaluate(()=>xrPlayer.state.asset.ready),true,'Space reset keeps prepared asset');
  await page.evaluate(()=>{window.oldActor=xrPlayer.host.renderer.actor;window.oldTexture=oldActor.resident.entries[0].live.textures[0];});await page.click('#stop');await page.waitForFunction(()=>xrPlayer.host.phase==='idle');assert.equal(await page.evaluate(()=>oldActor.disposed),true);assert.equal(await page.evaluate(()=>fakeXR.layer.gl.isTexture(oldTexture)),false,'Stop releases resident GPU textures');
  assert.deepEqual(errors,[]);assert.ok(requests.some(u=>u.includes('/model.ftc')));assert.ok(requests.every(u=>!u.includes('/vendor/xr/')&&!u.includes('xr-slam')));
  fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({result:'PASS',runtime:'mock WebXR + real WebGL2',assets:['id01','menggu-dance'],trace,resolves,errors},null,2));
  console.log('PASS: real ID01/Menggu FTC stereo and dancer view exit/reentry, XR framebuffer/viewport, per-eye SH, placement, room capture, pause/loop and GPU cleanup');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
