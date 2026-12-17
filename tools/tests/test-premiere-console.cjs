'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {run}=require('./show-browser.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');

run('premiere-console',async({origin,token,page,frame,file})=>{
 const picture=name=>process.env.MR_CONSOLE_SHOTS?path.join(process.env.MR_CONSOLE_SHOTS,name+'.png'):file(name+'.png');
 const shot=name=>page.screenshot({path:picture(name)});
 const show=await (await fetch(origin+'/api/shows/celestial-pavilion')).json();
 show.id='opening-antigravity';
 show.opening={enabled:true,variant:'antigravity',startMode:'interactive'};
 show.stage.transition='instant';
 const saved=await fetch(origin+'/api/shows/'+show.id,{method:'PUT',body:JSON.stringify(show),
  headers:{Authorization:'Bearer '+token,'If-None-Match':'*'}});
 assert.ok(saved.ok,await saved.text());
 const start=async id=>{
  await page.goto(origin+'/ar/xr/premiere.html?profile=v2&show='+id);
  await page.click('#enter');
  await page.waitForFunction(()=>premiere.scene?.canPerform&&premiere.session?.renderer.stage?.primed);
  await page.evaluate(()=>premiere.scene.boot);
  await frame(3);
 };
 const bar=async visible=>{
  await frame();
  assert.equal(await page.evaluate(()=>premiere.session.gl.getError()),0);
  assert.equal(await page.isVisible('#controls'),visible);
  assert.equal(await page.isVisible('#controls [data-action=exit]'),visible);
  assert.equal(await page.isVisible('#extras'),false);
  assert.equal(await page.getAttribute('#controls [data-action=more]','aria-expanded'),'false');
  if(visible)assert.equal(await page.$eval('#controls',el=>getComputedStyle(el).opacity),'1');
 };
 const seek=async t=>{
  await page.evaluate(t=>premiere.scene.director.seek(t),t);
  await frame(6);
  await bar(false);
 };
 const empty=async()=>assert.equal(await page.evaluate(()=>premiere.scene.snapshot.consoles.length),0);
 await start(show.id);
 await page.waitForTimeout(3200);
 await bar(true);
 await empty();
 await shot('01-standby-bar-visible');
 await page.click('#controls [data-action=more]');
 assert.ok(await page.isVisible('#extras'));
 await page.click('#controls [data-action=play]');
 await page.waitForFunction(()=>premiere.scene.snapshot.clock.playing&&premiere.scene.snapshot.opening?.plaqueAlpha===0);
 await bar(false);
 await page.mouse.move(740,850);
 await page.mouse.click(300,400);
 await page.keyboard.press('Space');
 await bar(false);
 assert.equal(await page.evaluate(()=>premiere.scene.director.playing),false);
 await seek(6);
 await empty();
 await shot('02-opening-clean-no-bar');
 const state=()=>page.evaluate(()=>[premiere.scene.isInVr,premiere.audio.muted]);
 await page.keyboard.press('m');
 await page.keyboard.press('v');
 assert.deepEqual(await state(),[false,true]);
 await page.keyboard.press('m');
 await page.keyboard.press('v');
 assert.deepEqual(await state(),[true,false]);
 await seek(26);
 const projection=()=>page.evaluate(async()=>{
  const {consoleButtonWorld}=await import('/ar/xr/objects/console.js');
  const {scene,session}=premiere,c=session.rig.camera;
  const [item]=scene.snapshot.consoles;
  const p=c.position.clone().fromArray(consoleButtonWorld(item).center).project(c);
  const r=session.gl.canvas.getBoundingClientRect();
  return {x:r.left+(1+p.x)*r.width/2,y:r.top+(1-p.y)*r.height/2,hdr:session.target.hdr};
 });
 const cap=await projection();
 assert.ok(cap.hdr&&cap.x>900&&cap.x<1410&&cap.y>450&&cap.y<860,JSON.stringify(cap));
 await shot('03-stage-console-vr');
 await page.mouse.move(cap.x,cap.y);
 await page.waitForFunction(()=>premiere.scene.snapshot.consoles[0].hover>.55);
 assert.equal(await page.$eval('#output',el=>getComputedStyle(el).cursor),'pointer');
 await page.evaluate(()=>{
  window.canvasEvents=[];
  for(const name of ['pointerdown','click'])document.querySelector('#output').addEventListener(name,()=>canvasEvents.push(name));
 });
 const press=async(vr,name)=>{
  // Measure at release. Shader compilation on the next frame can outlast the press.
  await page.evaluate(()=>{
   window.pressFeedback=null;
   addEventListener('pointerup',()=>{
    const {scene}=premiere,[item]=scene.snapshot.consoles;
    window.pressFeedback={pressed:item.press,pulse:item.pulseAt,vr:scene.isInVr};
   },{once:true,capture:true});
  });
  await page.mouse.click(cap.x,cap.y);
  await page.waitForFunction(vr=>premiere.scene.snapshot.stageState.house===+vr,vr);
  const feedback=await page.evaluate(()=>window.pressFeedback);
  assert.ok(feedback.pressed>.65&&Number.isFinite(feedback.pulse),JSON.stringify(feedback));
  assert.equal(feedback.vr,vr);
  assert.deepEqual(await page.evaluate(()=>window.canvasEvents),[]);
  await frame(1);
  await shot(name);
  await bar(false);
  await page.waitForFunction(()=>premiere.scene.snapshot.consoles[0].press<.01);
  assert.deepEqual(await state(),[vr,false]);
 };
 await press(false,'04-stage-console-pressed-mr');
 await page.waitForFunction(()=>performance.now()>premiere.scene.snapshot.consoles[0].cooldownUntil);
 await press(true,'05-stage-console-pressed-back-vr');
 for(const [lens,time] of [[0,34],[1,26],[2,24],[2,30]]){
  await page.evaluate(k=>premiere.session.rig.cut(k),lens);
  await seek(time);
  const pos=await projection();
  assert.ok(pos.x>960&&pos.x<1370&&pos.y>100&&pos.y<865,JSON.stringify({lens,time,pos}));
  await page.mouse.move(pos.x,pos.y);
  assert.equal(await page.$eval('#output',el=>el.style.cursor),'pointer','lens '+lens);
 }
 const pose=()=>page.evaluate(()=>Array.from(premiere.scene.snapshot.consoles[0].fixedPose));
 const fixed=await pose();
 await page.evaluate(()=>{const {rig}=premiere.session;rig.free();rig.camera.position.x+=.2;});
 await frame(3);
 assert.deepEqual(await pose(),fixed);
 await page.evaluate(()=>premiere.session.rig.cut(0));
 await seek(26);
 assert.ok(await page.evaluate(()=>{
  const {renderer,gl,scene}=premiere.session,c=renderer.consoles;
  const {signal}=scene.realityConsole.events;
  const {vao,vbo,ibo,program,ringProgram}=c,labels=[...c.labels.values()];
  window.consoleReleased=()=>signal.aborted&&!gl.isVertexArray(vao)&&!gl.isBuffer(vbo)&&!gl.isBuffer(ibo)&&
   !gl.isProgram(program)&&!gl.isProgram(ringProgram)&&labels.every(t=>!gl.isTexture(t))&&gl.getError()===0;
  return gl.isVertexArray(vao)&&gl.isBuffer(vbo)&&gl.isBuffer(ibo)&&gl.isProgram(program)&&gl.isProgram(ringProgram)&&
   labels.length===2&&labels.every(t=>gl.isTexture(t));
 }));
 await page.keyboard.press('Space');
 await page.waitForFunction(()=>premiere.scene.snapshot.clock.playing);
 await page.keyboard.press('r');
 await bar(true);
 assert.equal(await page.evaluate(()=>premiere.scene.standby),true);
 await empty();
 await shot('06-return-standby-bar-back');
 assert.equal(await page.$eval('#output',el=>el.style.cursor),'');
 await page.keyboard.press('Escape');
 await page.waitForSelector('#foyer:visible');
 await page.waitForSelector('#enter:enabled');
 assert.ok(await page.evaluate(()=>consoleReleased()));

 await start('prism-nova');
 await bar(false);
 await page.evaluate(()=>{
  const d=premiere.scene.director;
  d.seek(d.clock.line.duration-.15);
 });
 await page.waitForSelector('#credits:visible');
 await bar(false);
 await page.click('#credits [data-action=replay]');
 await page.waitForFunction(()=>premiere.scene.snapshot.clock.time<1);
 await bar(false);
 await page.evaluate(()=>{const d=premiere.scene.director;d.seek(d.clock.line.duration);});
 await page.click('#credits [data-action=exit]');
 await page.waitForSelector('#foyer:visible');
 await page.waitForSelector('#enter:enabled');

 await page.addInitScript(mockXR);
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&show='+show.id);
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.snapshot?.pill?.opacity===1);
 await page.waitForTimeout(3200);
 assert.equal(await page.evaluate(()=>premiere.scene.snapshot.pill.opacity),1);
 await page.evaluate(async()=>{
  const {keyCenter}=await import('/ar/xr/premiere/dock.js');
  const {scene}=premiere;
  fakeXR.aimAt(keyCenter(scene.director.pill.pose,'mute'));
 });
 await page.waitForFunction(()=>premiere.scene.snapshot.pill.focus==='mute');
 const trigger=async down=>{
  await page.evaluate(down=>{fakeXR.session.inputSources[0].gamepad.buttons[0]={pressed:down,value:+down};},down);
  await page.waitForFunction(n=>premiere.diagnostics.current.frames>=n,await page.evaluate(()=>premiere.diagnostics.current.frames+2));
 };
 await trigger(true);
 assert.equal(await page.evaluate(()=>premiere.audio.muted),true);
 await trigger(false);
 await page.evaluate(()=>premiere.scene.startFromPlaque());
 await page.waitForFunction(()=>premiere.scene.snapshot.clock.playing);
 await trigger(true);
 await trigger(false);
 assert.deepEqual(await page.evaluate(()=>[premiere.scene.snapshot.pill,premiere.audio.muted]),[null,true]);
 await page.evaluate(()=>{
  const d=premiere.scene.director;d.playing=false;d.seek(26);
 });
 await page.waitForFunction(()=>premiere.scene.snapshot.consoles.length===1);
 // Step back to see the entire pedestal and sample its cap in both eye viewports.
 const stereo=async(vr,name)=>{
  const {png,eyes,alpha}=await page.evaluate(async()=>{
   const {consoleButtonWorld}=await import('/ar/xr/objects/console.js');
   const {multiply,point}=await import('/ar/spatial/math.js');
   const {center}=consoleButtonWorld(premiere.scene.snapshot.consoles[0]);
   const {session,layer}=fakeXR;
   const views=await new Promise(resolve=>session.requestAnimationFrame((_,frame)=>resolve(frame.getViewerPose(session.ref).views)));
   const {gl,framebuffer,framebufferWidth:w,framebufferHeight:h}=layer;
   const bytes=new Uint8Array(w*h*4);
   gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
   gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
   const eyes=views.map(view=>{
    const vp=multiply(view.projectionMatrix,view.transform.inverse.matrix);
    const [x,y]=point(vp,center),d=vp[3]*center[0]+vp[7]*center[1]+vp[11]*center[2]+vp[15];
    const v=layer.getViewport(view);
    const i=Math.floor(v.x+(1+x/d)*v.width/2),j=Math.floor(v.y+(1+y/d)*v.height/2);
    return Array.from(bytes.slice((j*w+i)*4,(j*w+i+1)*4));
   });
   const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
   const ctx=canvas.getContext('2d'),image=ctx.createImageData(w,h);
   for(let y=0;y<h;y++)image.data.set(bytes.subarray(y*w*4,(y+1)*w*4),(h-1-y)*w*4);
   ctx.putImageData(image,0,0);
   return {png:canvas.toDataURL().split(',')[1],eyes,alpha:bytes[3]};
  });
  fs.writeFileSync(picture(name),Buffer.from(png,'base64'));
  assert.equal(eyes.length,2);
  if(!vr)assert.equal(alpha,0,'passthrough keeps the background transparent');
  for(const [r,g,b,a] of eyes)assert.ok(a>240&&g>90&&(vr?r>b+60:b>r+60),JSON.stringify(eyes));
  return eyes;
 };
 await page.evaluate(()=>{fakeXR.viewerX=-.14;fakeXR.session.ref.origin=[0,0,-2.1];});
 await trigger(false);
 const xrVr=await stereo(true,'07-xr-stereo-vr');
 await page.evaluate(async()=>{
  const {consoleButtonWorld}=await import('/ar/xr/objects/console.js');
  const {center}=consoleButtonWorld(premiere.scene.snapshot.consoles[0]);
  fakeXR.aimAt(center.map((v,i)=>v+fakeXR.session.ref.origin[i]));
  fakeXR.haptics=[];
  fakeXR.session.inputSources[0].gamepad.hapticActuators=[{pulse:(a,ms)=>fakeXR.haptics.push([a,ms])}];
 });
 await page.waitForFunction(()=>premiere.scene.snapshot.consoles[0].hover>.5);
 await trigger(true);
 assert.deepEqual(await page.evaluate(()=>[premiere.scene.isInVr,fakeXR.haptics.length]),[false,1]);
 await trigger(false);
 await page.waitForFunction(()=>performance.now()>premiere.scene.snapshot.consoles[0].cooldownUntil);
 const xrMr=await stereo(false,'08-xr-stereo-mr');
 await trigger(true);
 assert.deepEqual(await page.evaluate(()=>[premiere.scene.isInVr,fakeXR.haptics.length]),[true,2]);
 await trigger(false);
 await page.evaluate(()=>premiere.scene.command({action:'replay'}));
 await page.waitForFunction(()=>premiere.scene.snapshot.pill?.opacity===1);
 assert.deepEqual(await page.evaluate(()=>[fakeXR.layer.gl.getError(),premiere.diagnostics.current.errors]),[0,[]]);
 await page.evaluate(()=>fakeXR.session.end());
 await page.waitForFunction(()=>!premiere.scene);
 return {cap,standby:true,shortcuts:true,credits:true,xrVr,xrMr};
}).catch(e=>{console.error(e);process.exitCode=1;});
