'use strict';
const {run}=require('../studio-test.cjs');
const assert=require('node:assert/strict');
const stage=process.argv[2]||'celestial-pavilion';
const shots={
 'celestial-pavilion':[[.28,.19,3.57],[0,-.112,2.43]],
 'prism-nova':[[.63,.18,4.18],[0,-.141,3.21]],
 'abyssal-aurora':[[.36,.14,3.56],[0,-.084,2.44]],
 'cyber-observatory':[[.41,.13,3.62],[0,-.154,2.54]]
};
run('v2-finishes-'+stage,async({page,origin,pixels,save})=>{
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&detailPbr=1&adaptive=off&stage='+stage);
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.time>.05,null,{timeout:50000});
 const data=await page.evaluate(async([eye,aim])=>{
  const {session,scene}=premiere,{rig,gl,renderer}=session,d=scene.director;
  const set=renderer.stage.box,mixer=set.mixer;
  if(!mixer)throw Error('GLB has no animation');
  const spindle=mixer.getRoot().getObjectByName('ShowSpindle');
  const options=d.adaptive.opticalOptions;
  const tick=async(n=5)=>{for(let i=0;i<n;i++)await new Promise(r=>requestAnimationFrame(r));};
  const read=()=>{
   const w=gl.drawingBufferWidth,h=gl.drawingBufferHeight,bytes=new Uint8Array(w*h*4);
   gl.bindFramebuffer(gl.READ_FRAMEBUFFER,null);
   gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
   return bytes;
  };
  d.playing=false;d.seek(9);rig.free();
  rig.focus.fromArray(aim);rig.camera.position.fromArray(eye);rig.camera.fov=24;
  await tick(10);
  const before=spindle.quaternion.toArray(),time=mixer.time;
  d.seek(11);await tick();
  const moved=spindle.quaternion.toArray();
  d.seek(9);await tick();
  const again=spindle.quaternion.toArray();
  const enabled=read();
  options.detailPbr=false;await tick();
  const disabled=read();
  options.detailPbr=true;await tick();
  const control=read();
  let delta=0,drift=0;
  for(let i=0;i<enabled.length;i+=4){
   if(Math.max(...[0,1,2].map(k=>Math.abs(enabled[i+k]-disabled[i+k])))>2)delta++;
   if(Math.max(...[0,1,2].map(k=>Math.abs(enabled[i+k]-control[i+k])))>2)drift++;
  }
  const names=new Set();
  mixer.getRoot().traverse(m=>{
   const v=m.material;
   if(v?.normalMap&&v.map&&v.roughnessMap&&v.metalnessMap&&v.aoMap?.channel===1)names.add(v.name);
  });
  window.prevMixer=mixer;
  return {distance:rig.camera.position.distanceTo(rig.focus),before,moved,again,time,paused:mixer.time,
   delta,drift,materials:[...names],gl:gl.getError(),stage:set.ledger,ledger:renderer.diagnosticsSnapshot().ledger};
 },shots[stage]);
 await pixels('close');
 await page.evaluate(()=>premiere.scene.director.adaptive.opticalOptions.detailPbr=false);
 await page.waitForTimeout(320);await pixels('flat');
 await page.evaluate(async()=>{await premiere.scene.switchStage(premiere.scene.stageConfig.id==='prism-nova'?'celestial-pavilion':'prism-nova');});
 await page.waitForFunction(()=>!premiere.scene.venueChange&&premiere.scene.snapshot.clock.time>.05);
 data.released=await page.evaluate(()=>[prevMixer.stats.actions.total,prevMixer.stats.bindings.total]);
 save('pbr',data);
 console.log(stage,JSON.stringify(data));
 assert.deepEqual(data.released,[0,0]);assert.equal(data.gl,0);
 assert.equal(data.stage.decodedHdrBytes,16*1048576);assert.equal(data.stage.peakPmremBytes,64*1048576);
 assert.ok(data.materials.length>=2&&data.delta>100&&data.drift<10);
 assert.deepEqual(data.before,data.again);assert.notDeepEqual(data.before,data.moved);
 assert.equal(data.time,data.paused);assert.equal(data.time,9);
 assert.ok(Math.abs(data.distance-1.2)<.05);
},{viewport:{width:1920,height:1080}}).catch(e=>{console.error(e);process.exitCode=1});

