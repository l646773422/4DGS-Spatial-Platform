'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {run}=require('./show-browser.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');
const {install}=require('./test-theatre-browser.cjs');

run('premiere-diagnostics',async ctx=>{
 const {page,origin,frame}=ctx,show=await install(ctx);
 await page.addInitScript(mockXR);
 const sent=[],readOnlyPosts=[];
 page.on('request',r=>{
  if(r.method()==='POST'&&r.url()===origin+'/ar/report')sent.push(r.postDataJSON());
  if(r.method()==='POST'&&[ctx.wifi,ctx.static].includes(new URL(r.url()).origin))readOnlyPosts.push(r.url());
 });
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&show='+show.id+'&crashLog=1#token=sentinel-secret');
 async function enter(xr=true){
  await page.click(xr?'#enter':'#desktop');
  await page.waitForFunction(()=>premiere.scene?.snapshot?.clock&&premiere.scene.canPerform&&premiere.scene.standby,
   null,{timeout:60000});
  await page.evaluate(()=>premiere.scene.boot);
  await frame(6);
  return page.evaluate(()=>premiere.recorder.runId);
 }
 const ready=()=>page.waitForSelector('#enter:enabled');
 const exportReport=async()=>{
  const [download]=await Promise.all([page.waitForEvent('download'),page.click('#exportFault')]);
  const raw=await fs.readFile(await download.path(),'utf8');
  assert.doesNotMatch(raw,/sentinel-secret|[?&#]token=/);
  return JSON.parse(raw);
 };
 const first=await enter();
 await page.evaluate(()=>{
  const {host}=premiere,renderer=host.renderer,render=renderer.render;
  window.initialXR={gl:host.gl,canvas:host.canvas,layer:host.layer,device:renderer.motions.values().next().value.renderer.device};
  renderer.render=function(){
   this.render=render;
   throw Error('temporary frame');
  };
 });
 await page.waitForFunction(()=>premiere.diagnostics.current.errors.length===1&&premiere.host.consecutiveFrameErrors===0);
 const audioFailure=await page.evaluate(async()=>{
  const {audio}=premiere;
  const stream=audio.track.windows;
  stream.pause();stream.blocks.clear();
  stream.reader.render=async()=>{throw Error('PCM range dropped');};
  stream.request(3);await stream.pending;
  return audio.diagnosticsSnapshot().firstStreamError;
 });
 assert.equal(audioFailure.stage,'fill');assert.equal(audioFailure.context.windowIndex,3);
 assert.equal(audioFailure.message,'PCM range dropped');
 await page.evaluate(()=>{
  for(const action of ['snap','play','play','skip'])premiere.scene.command({action});
 });
 await page.evaluate(()=>premiere.host.stop('user-exit'));await ready();
 assert.equal(await page.isVisible('#notice'),false,'recovered frame must not show a crash');
 const clean=await page.evaluate(()=>premiere.diagnostics.current);
 assert.equal(clean.firstFatal,null);
 assert.equal(clean.stopReason,'user-exit');
 assert.ok(await page.evaluate(()=>{
  const {audio,recorder,host}=premiere,{gl,device}=initialXR;
  return !gl.isContextLost()&&gl.getError()===gl.NO_ERROR&&host.canvas===initialXR.canvas&&
   !audio.trackVoice&&!audio.track&&!audio.loaded&&!recorder.heartbeatTimer&&device.retired&&!device.references;
 }));
 const cues=await page.evaluate(id=>premiere.recorder.reportFor(id).breadcrumbs
  .filter(b=>b.tag==='playback-action').map(b=>b.data.action),first);
 assert.deepEqual(cues.slice(-4),['plaque-ignite','pause','resume','skip-intro']);
 assert.ok(first);

 const second=await enter();
 assert.notEqual(first,second);
 assert.ok(await page.evaluate(()=>{
  const {host}=premiere,{gl,layer,device}=initialXR;
  delete window.initialXR;
  return host.gl===gl&&host.layer!==layer&&host.renderer.motions.values().next().value.renderer.device!==device&&
   gl.getError()===gl.NO_ERROR;
 }));
 await page.evaluate(()=>{
  const d=premiere.scene.director;d.playing=false;d.seek(23.52);
 });
 await page.waitForFunction(()=>premiere.scene.snapshot.clock.time===23.52);
 await page.evaluate(()=>premiere.scene.director.seek(24.02));
 await page.waitForFunction(()=>premiere.scene.snapshot.clock.time===24.02);
 await frame(5);
 await page.evaluate(()=>{
  const renderer=premiere.host.renderer;
  let count=0;
  const original=renderer.renderContent,dispose=renderer.dispose;
  renderer.renderContent=function(view,...args){
   if(view.eye==='right'){
    if(!count++)throw Error('first bad eye',{cause:Error('driver fault')});
    throw Error('later bad eye '+count);
   }
   return original.call(this,view,...args);
  };
  renderer.dispose=function(){dispose.call(this);throw Error('late dispose');};
 });
 await ready();
 const failure=await page.evaluate(()=>premiere.diagnostics.current);
 assert.equal(failure.stopReason,'frame-errors');
 assert.equal(failure.errors.length,3);
 assert.match(await page.innerText('#noticeText'),/first bad eye/);
 assert.ok(await page.evaluate(runId=>Object.keys(localStorage).some(key=>key.includes(runId)),second));
 const fault=await exportReport();
 assert.equal(fault.runId,second);assert.equal(fault.app,'premiere');
 assert.equal(fault.stopReason,'frame-errors');
 assert.equal(fault.firstFatal.message,'first bad eye');assert.match(fault.firstFatal.cause.stack,/driver fault/);
 assert.ok(fault.secondary.some(e=>e.message==='late dispose'));
 assert.equal(fault.context.showId,show.id);assert.equal(fault.context.revision,show.revision);
 if(require('node:fs').existsSync('.git'))assert.match(fault.context.serverRevision,/^[a-f0-9]{40,64}$/);
 assert.equal(fault.context.source,'catalog');assert.ok(fault.context.mediaDigest);
 assert.deepEqual(fault.context.framebuffer,{width:1024,height:512});
 assert.deepEqual(fault.context.viewports.map(v=>v.width),[500,524]);
 assert.equal(fault.context.renderScale,.85);
 assert.ok(fault.context.started.wallMs>0&&fault.context.started.nowMs>=0);
 assert.ok(fault.snapshot.renderer.motions.length,'snapshot must precede renderer disposal');
 assert.equal(fault.snapshot.audio.firstStreamError,null);
 assert.ok(fault.snapshot.audio.pcm.total>0);
 assert.match(fault.firstFatal.stack,/webxr-host\.js:\d+:\d+/);
 const {columns,rows}=fault.frameRing;
 const decoded=rows.map(row=>Object.fromEntries(columns.map((name,i)=>[name,row[i]])));
 assert.ok(decoded.some(row=>row.eyeMask===3&&row.lastCompletedStep==='rAF'&&row.renderedViews===2));
 assert.deepEqual(decoded.slice(-3).map(r=>r.consecutiveFrameErrors),[1,2,3]);
 assert.ok(decoded.slice(-3).every(row=>row.eyeMask===1&&row.renderedViews===1&&row.clockOut===24.02));
 assert.equal(decoded.at(-3).frameId,fault.firstFatal.frameId);
 assert.ok(fault.checkpoints.some(c=>c.tag==='awaken'));
 assert.ok(fault.checkpoints.some(c=>c.tag==='awaken-0.5'));
 await page.waitForFunction(id=>premiere.recorder.reportFor(id)?.survival?.some(s=>s.delaySec===1),second);
 await page.evaluate(()=>sessionStorage.clear());
 await page.reload();await ready();
 assert.ok((await page.innerText('#noticeText')).includes(second));
 assert.match(await page.innerText('#noticeText'),/first bad eye/);
 const recovered=await exportReport();
 await page.waitForFunction(()=>document.querySelector('#faultDelivery')?.textContent==='已送达电脑');
 assert.equal(recovered.runId,second);assert.deepEqual(recovered.frameRing,fault.frameRing);
 assert.deepEqual(recovered.firstFatal,fault.firstFatal);
 await page.locator('#dismissNotice').focus();await page.keyboard.press('Enter');
 assert.equal(await page.isVisible('#notice'),false);
 assert.ok(sent.some(p=>p.runId===second&&p.firstFatal?.message==='first bad eye'));
 assert.doesNotMatch(JSON.stringify(sent),/sentinel-secret/);

 async function actorFailure(xr){
  const id=await enter(xr);
  await page.evaluate(()=>{
   const {scene,host,session}=premiere,renderer=session?.renderer??host.renderer;
   const actor=renderer.motions.values().next().value;
   const base=Object.getPrototypeOf(Object.getPrototypeOf(scene));
   const render=renderer.render,superFrame=base.frame;
   window.postFailure={scene:0,render:0};
   base.frame=function(...args){
    if(this===scene)postFailure.scene++;
    return superFrame.apply(this,args);
   };
   renderer.render=function(...args){postFailure.render++;return render.apply(this,args);};
   if(session){
    const dispose=session.rig.dispose.bind(session.rig);
    session.rig.dispose=()=>{dispose();throw Error('camera cleanup');};
    window.releasedScene=scene;
   }
   actor.fail(Error('sequence failed',{cause:Error('decode origin')}));
  });
  await ready();
  assert.deepEqual(await page.evaluate(()=>postFailure),{scene:0,render:0});
  const record=await exportReport();
  assert.equal(record.runId,id);assert.equal(record.stopReason,'actor-midshow');
  assert.equal(record.firstFatal.message,'sequence failed');assert.match(record.firstFatal.cause.stack,/decode origin/);
  assert.equal(record.snapshot.actorError,'sequence failed');
  assert.equal(record.firstFatal.frameId,record.stopIntent.frameId);
  if(!xr){
   assert.ok(await page.evaluate(()=>releasedScene.disposed));
   assert.ok(record.secondary.some(e=>e.message==='camera cleanup'));
  }
  return id;
 }
 const immersive=await actorFailure(true),desktop=await actorFailure(false);
 assert.equal(new Set([first,second,immersive,desktop]).size,4);
 for(const base of [ctx.wifi,ctx.static]){
  await page.goto(base+'/ar/xr/premiere.html?profile=v2&show=neon-arena&crashLog=1');
  await ready();
  const paints=await page.evaluate(async()=>{
   fakeXR.denyAll=true;
   const dust=document.querySelector('#dust').getContext('2d'),clear=dust.clearRect;
   let draws=0;
   dust.clearRect=function(...args){draws++;return clear.apply(this,args);};
   document.querySelector('#enter').click();
   await new Promise(requestAnimationFrame);
   draws=0;
   await new Promise(requestAnimationFrame);
   dust.clearRect=clear;
   return draws;
  });
  assert.equal(paints,1,'a denied XR prompt must leave one lobby animation loop');
  await page.waitForSelector('#exportFault:visible');
  const denied=await exportReport();
  assert.equal(await page.innerText('#faultDelivery'),'仅存本机');
  assert.equal(denied.stopReason,'startup-failure');
  assert.equal(denied.firstFatal.name,'NotAllowedError');
  await page.waitForLoadState('networkidle');
  await page.reload();await ready();
  assert.equal((await exportReport()).runId,denied.runId);
  assert.equal(await page.innerText('#faultDelivery'),'仅存本机');
 }
 assert.deepEqual(readOnlyPosts,[]);
 return {runs:6,transient:clean.errors.length,consecutive:failure.errors.length,rows:rows.length,
  postFailureDraws:0,recovered:true,readOnlyPosts:readOnlyPosts.length};
}).catch(error=>{console.error(error);process.exitCode=1;});
