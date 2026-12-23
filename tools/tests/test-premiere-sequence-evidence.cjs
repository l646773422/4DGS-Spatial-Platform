'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');
const {install}=require('./test-theatre-browser.cjs');
const {packFrameToSog2}=require('../converters/pack-gs4d-gsseq-v2.cjs');

function clip(length=160){
 const floats=(n,f)=>Float32Array.from({length:n},(_,i)=>f(i));
 const frame=count=>packFrameToSog2({count,srcIdx:Uint32Array.from({length:count},(_,i)=>i),
  pos:floats(count*3,i=>Math.sin(i*.157)*(i%3===1?.8:.32)),
  logScale:floats(count*3,()=>-4),quat:floats(count*4,i=>+(i%4===0)),
  rgb:floats(count*3,i=>i%3===0?.91:.53),alpha:floats(count,()=>.85)},null);
 const header=Buffer.alloc(32768,32),small=frame(768),large=frame(2304),parts=[header];
 let offset=header.length;
 const frames=Array.from({length},(_,i)=>{
  const bytes=i===2?large:small;
  const row={offset,byteLength:bytes.length,points:i===2?2304:768,sourceFrame:i};
  parts.push(bytes);offset+=bytes.length;
  return row;
 });
 header.write('GSEQ');header.writeUInt32LE(header.length-8,4);
 header.write(JSON.stringify({version:2,codec:'sog-quantized',maxSlots:1,name:'sensitive artist',fps:25,frames}),8);
 return Buffer.concat(parts);
}

module.exports={clip};
if(require.main===module)run('premiere-sequence-evidence',async ctx=>{
 const {page,origin}=ctx,show=await install(ctx);
 await page.addInitScript(mockXR);
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&glTrace=1&show='+show.id);
 await page.waitForSelector('#enter:enabled');
 const failures=await page.evaluate(async()=>{
  const {PlySequenceController}=await import('/ar/ply-sequence-player.js');
  const {AnchorSequenceController}=await import('/ar/anchor-sequence-player.js');
  const result=[];
  for(const Player of [PlySequenceController,AnchorSequenceController]){
   const codec=Player===PlySequenceController?'chunk-4dv':'i3dv-anchor';
   const bytes=new Uint8Array(64);
   bytes.set(new TextEncoder().encode(codec==='chunk-4dv'?'4DV1':'I3V1'));
   const file=new File([bytes],'test.gsseq');
   const player=new Player({metrics:{ready:false}},{codec,frames:[{file,offset:0,byteLength:64}]});
   player.spawnWorkers();
   try{await player.decodeFrame(0,[0,0,1]);}
   catch(error){result.push({stack:error.stack,context:error.context});}
   finally{player.dispose();}
  }
  return result;
 });
 assert.equal(failures.length,2);
 for(const {stack,context} of failures){
  assert.match(stack,/sequence-format\.js/);
  assert.match(stack,/sequence-worker\.js/);
  assert.equal(context.workerId,'decode-0');assert.equal(context.requestId,1);
  assert.equal(context.byteLength,64);assert.equal(context.frameIndex,0);
 }
 await page.setInputFiles('#localSeqInput',{name:'sensitive name.gsseq',mimeType:'application/octet-stream',buffer:clip()});
 await page.waitForFunction(()=>premiere.preflight?.selection?.source==='file');
 assert.equal(await page.evaluate(()=>premiere.preflight.result.metrics.estimatedPoolSlots),2);
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock&&premiere.scene.canPerform&&premiere.scene.standby,
  null,{timeout:60000});
 await page.evaluate(()=>{
  const d=premiere.scene.director;d.playing=false;
  window.dancer=premiere.host.renderer.motions.values().next().value;
 });
 const seek=async index=>{
  await page.evaluate(i=>premiere.scene.director.seek(24+(i+.1)/25),index);
  await page.waitForFunction(i=>{
   const m=dancer.metrics;
   if(m.error)throw Error(m.error);
   return m.clockTargetFrame===i&&m.currentFrame===i;
  },index,{timeout:12000});
 };
 await seek(1);await seek(2);await seek(17);
 const growth=await page.evaluate(()=>{
  const {recorder}=premiere;
  return {slots:dancer.renderer.sequenceAllocations(),events:recorder.checkpoints.map(p=>p.tag),
   growth:recorder.checkpoints.find(p=>p.tag==='first-growth'),gl:premiere.host.gl.getError()};
 });
 assert.equal(growth.gl,0);assert.equal(growth.slots.length,2);
 assert.equal(growth.growth?.frameIndex,2,JSON.stringify(growth));
 assert.ok(growth.growth.slotId!=null&&growth.growth.newRows.base>growth.growth.oldRows.base);
 assert.ok(growth.growth.ms>=0&&growth.growth.reallocations===1);
 assert.ok(growth.events.includes('first-frame-change'));
 await page.evaluate(()=>{
  // Hold just the actor clock. The performance and its real stereo submissions continue.
  const original=dancer.setExternalClock.bind(dancer);
  dancer.setExternalClock=()=>original(17.1/25);
  const d=premiere.scene.director;
  d.seek(24+48/25);d.playing=true;d.clock.resume();
 });
 await page.waitForFunction(()=>premiere.recorder.checkpoints.some(p=>p.tag==='actor-stall'),null,{timeout:12000});
 const report=await page.evaluate(()=>{
  const {host,recorder}=premiere;
  host.canvas.dispatchEvent(new WebGLContextEvent('webglcontextlost',{statusMessage:'injected graphics reset',cancelable:true}));
  return recorder.reportFor(recorder.runId);
 });
 assert.equal(report.stopReason,'contextlost');
 assert.equal(report.firstFatal.context.statusMessage,'injected graphics reset');
 assert.ok(report.firstFatal.context.lastAllocation?.slotId!=null);
 assert.equal(report.firstFatal.context.lastCompletedStep,'rAF');
 const sampled=report.checkpoints.filter(p=>p.gl?.length);
 assert.ok(sampled.length>0&&sampled.flatMap(p=>p.gl).every(s=>s.code===0));
 assert.ok(sampled.some(p=>p.gl.some(s=>s.after==='actor')));
 const motion=report.snapshot.renderer.motions[0];
 assert.equal(motion.frame,17);assert.equal(motion.clockTarget,17);
 assert.equal(motion.queue.active,17);assert.ok(motion.queue.lastDecode.frameIndex>=0);
 assert.ok(motion.slots.some(slot=>slot.reallocations>0));
 const stall=report.checkpoints.find(p=>p.tag==='actor-stall');
 assert.equal(stall.drawnFrame,17);assert.ok(stall.targetFrame>=60&&stall.lagFrames>10&&stall.durationMs>=1000);
 assert.equal(stall.actorEyeMask,3);assert.equal(stall.eyeMask,3);
 assert.doesNotMatch(JSON.stringify(report),/sensitive name|sensitive artist/);
 assert.match(report.context.mediaDigest,/^sample:/);
 return {workerOrigins:failures.length,growth:growth.growth,events:report.checkpoints.map(p=>p.tag),stall,rows:report.frameRing.rows.length};
}).catch(error=>{console.error(error);process.exitCode=1;});
