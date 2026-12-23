'use strict';
const {run}=require('../studio-test.cjs');
const {mockXR}=require('../../tests/test-xr-check-ui.cjs');
const assert=require('node:assert/strict');
const stage=process.argv[2]||'celestial-pavilion';
const shots={
 'celestial-pavilion':[[.28,.19,3.57],[0,-.112,2.43]],
 'prism-nova':[[.63,.18,4.18],[0,-.141,3.21]],
 'abyssal-aurora':[[.36,.14,3.56],[0,-.084,2.44]],
 'cyber-observatory':[[.41,.13,3.62],[0,-.154,2.54]]
};
async function checkProbe(page,origin,id,expectedHeight,query=''){
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&show='+id+'&adaptive=off&autoplay=1&reflection=1'+query);
 await page.click('#vrOnly');
 await page.waitForFunction(()=>premiere.host?.renderer?.stage?.primed&&premiere.scene.snapshot?.clock.time>.05,null,{timeout:60000});
 const data=await page.evaluate(()=>{
  const {renderer,gl}=premiere.host,{A,ledger}=renderer.stage.box,probes=[];
  A.traverse(({material})=>{
   if(material?.uniforms?.bumpMap&&material.uniforms.probe)probes.push(material.defines);
  });
  const {width,height}=A.environment?.image??{width:0,height:0};
  return {width,height,probes,ledger,gl:gl.getError()};
 });
 await page.evaluate(()=>premiere.host.stop('user-exit'));
 assert.equal(data.gl,0);
 assert.equal(data.height,expectedHeight);
 if(!shots[id])assert.ok(data.probes.length>0);
 if(!expectedHeight){
  assert.equal(data.ledger.environmentFallback,'half-float-unsupported');
  assert.equal(data.ledger.environmentBytes,0);
  for(const defines of data.probes)assert.ok(!('ENVMAP_TYPE_CUBE_UV' in defines));
  return data;
 }
 const maxMip=Math.log2(data.height)-2;
 assert.equal(data.width,3*Math.max(2**maxMip,112));
 assert.equal(data.ledger.decodedHdrBytes,16*1048576);
 assert.equal(data.ledger.uploadedHdrBytes,data.height**2*4);
 assert.equal(data.ledger.environmentBytes,data.width*data.height*8);
 assert.equal(data.ledger.peakPmremBytes,2*data.ledger.environmentBytes+data.ledger.uploadedHdrBytes);
 for(const defines of data.probes){
  assert.equal(Number(defines.CUBEUV_MAX_MIP),maxMip);
  assert.equal(defines.CUBEUV_TEXEL_WIDTH,1/data.width);
  assert.equal(defines.CUBEUV_TEXEL_HEIGHT,1/data.height);
 }
 return data;
}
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
 assert.equal(data.stage.uploadedHdrBytes,16*1048576);assert.equal(data.stage.environmentBytes,24*1048576);
 assert.ok(data.materials.length>=2&&data.delta>100&&data.drift<10);
 assert.deepEqual(data.before,data.again);assert.notDeepEqual(data.before,data.moved);
 assert.equal(data.time,data.paused);assert.equal(data.time,9);
 assert.ok(Math.abs(data.distance-1.2)<.05);
 await page.evaluate(()=>premiere.scene.command({action:'exit'}));
 await page.addInitScript(mockXR);
 const vr=await checkProbe(page,origin,stage,1024);
 assert.equal(vr.ledger.environmentBytes,6*1048576);
 assert.equal(vr.ledger.peakPmremBytes,16*1048576);
 save('vr',vr);
 if(stage==='celestial-pavilion'){
  save('ice',await checkProbe(page,origin,'snowfield-sunrise',1024));
  save('full',await checkProbe(page,origin,'dunhuang-grotto',2048,'&pmremWidth=2048'));
  save('small',await checkProbe(page,origin,'steppe-horizon',128,'&pmremWidth=128'));
  await page.addInitScript(()=>{
   const gl=WebGL2RenderingContext.prototype,get=gl.getExtension;
   gl.getExtension=function(name){return /^EXT_color_buffer_(half_)?float$/.test(name)?null:get.call(this,name);};
  });
  save('fallback',await checkProbe(page,origin,'snowfield-sunrise',0));
 }
},{viewport:{width:1920,height:1080}}).catch(e=>{console.error(e);process.exitCode=1});

