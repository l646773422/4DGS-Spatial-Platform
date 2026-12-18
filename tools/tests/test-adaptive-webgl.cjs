// Use a real WebGL2 context and all five released sets. Only the overload
// phase uses synthetic frame intervals, fed to the production governor.
const assert=require('node:assert/strict');
const {run}=require('../stages/studio-test.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');
const {inspectFrame,stop,attachShowcase}=require('./test-stage-switch.cjs');

function inspect(){
 const {renderer:r,scene,gl}=studio.session;
 const {A,grounding}=r.stage.box;
 const diag=r.diagnosticsSnapshot();
 const stage=r.renderScene.stageState;
 const detail=new Set();
 A.traverse(mesh=>{
  const uniform=mesh.material?.uniforms?.stageDetail;
  if(uniform)detail.add(uniform);
 });
 const {uContactBody,uPoolL,uPoolR}=grounding.uniforms;
 const rows={};
 const names=['Prism shafts','Far stars and air motes','Amber haze','Gold petals',
  'Pavilion reflection bounds','Abyssal skylight','Suspended ice','Sunken fog',
  'Transit column','Lift energy and signals','Inner routes','Outer routes',
  'Arena spotlights','Arena light shafts'];
 for(const name of names){
  const mesh=A.getObjectByName(name);
  if(!mesh)continue;
  const {geometry,material}=mesh;
  const u=material.uniforms;
  rows[name]={instances:mesh.count??geometry.instanceCount,visible:mesh.visible,
   vertices:Math.min(geometry.drawRange.count,geometry.index?.count??geometry.attributes.position.count),
   hazeExtent:u.hazeExtent?.value,shaftScale:u.shaftScale?.value,air:u.air?.value.w};
 }
 return {id:stage.id,adaptive:diag.adaptive,tier:stage.quality,actor:diag.modelQuality,detail:[...detail].map(u=>u.value),
  path:stage.accumulation,points:diag.motions[0].points,contact:[...uContactBody.value],
  pool:[...uPoolL.value,...uPoolR.value],bloom:window.lastBloom,manualBloom:r.desktopOptions.bloom,
  ready:scene.stageStatus,draws:diag.stage.calls,triangles:diag.stage.triangles,rows,
  glError:gl.getError()};
}

function overload(level){
 const {scene}=studio.session;
 const governor=scene.director.adaptive;
 governor.configure({enabled:true});
 governor.pause('synthetic');
 // The paused director still applies the last decided stage settings. Drive
 // to each level independently of how fast this test machine can draw.
 for(let i=0;i<500&&governor.level<level;i++){
  governor.tick({time:i*40,desktop:true,bloom:true,hz:25});
 }
 governor.pause('synthetic-end');
 if(governor.level!==level)throw Error('Failed to reach stage tier '+level);
}

run('adaptive-webgl',async({page,origin,open,frames,ready,save,pixels,check,file})=>{
 await open('stage=prism-nova&content=id01&tier=high&adaptive=on');
 await page.waitForFunction(()=>studio.session.renderer.diagnosticsSnapshot().adaptive?.frames>0);
 const baseline=await page.evaluate(()=>studio.session.renderer.diagnosticsSnapshot().adaptive);
 save('baseline',baseline);
 assert.equal(baseline.targetHz,60);
 assert.ok(baseline.enabled&&baseline.callbackHz>0&&baseline.p99Ms>=baseline.p95Ms);
 assert.ok(baseline.timer.pending<=4);
 if(baseline.timer.supported)assert.ok(baseline.timer.completed>0||baseline.timer.disjoint>0);
 console.log('Real timer',baseline);
 await page.evaluate(()=>{
  const {target,scene}=studio.session;
  const finish=target.finishStage;
  target.finishStage=function(options){window.lastBloom=options?.bloom??this.bloom;return finish.call(this,options);};
  scene.director.playing=false;
  scene.director.seek(2.24);
 });
 const sets=['prism-nova','celestial-pavilion','abyssal-aurora','cyber-observatory','neon-arena'];
 for(const id of sets){
  if(id!==sets[0]){
   await page.evaluate(async id=>{
    const {renderer,scene}=studio.session,old=renderer.qualityTimer;
    scene.director.adaptive.configure({enabled:false});
    await studio.select(id);
    if(old.supported||old.pending.length||old.free.length)throw Error('Retired timer retained queries');
    scene.director.playing=false;
    scene.director.seek(2.24);
   },id);
   await ready();
  }
  await frames(12);
  const output=[];
  for(let level=0;level<=4;level++){
   await page.evaluate(overload,level);
   await frames(4);
   const row=await page.evaluate(inspect);
   output.push(row);
   save(id,output);
   if(level===0||level===4)await pixels(id+'-'+level);
   assert.equal(row.id,id);
   assert.equal(row.glError,0);
   assert.equal(row.adaptive.level,level);
   // The shared float changes independently of the four atmosphere switches.
   assert.deepEqual(row.detail,[[1,.5,0,0,0][level]]);
   assert.deepEqual(row.adaptive.effects,{bloom:level<1,beams:level<2,particles:level<3,pool:level<4});
   assert.equal(row.bloom,level===0);
   assert.equal(row.manualBloom,true);
   assert.equal(row.actor,'high');
   assert.equal(row.tier,level<3?'high':'lite');
   assert.equal(row.points,output[0].points);
   assert.ok(row.points>1000);
   assert.equal(row.path,output[0].path);
   assert.ok(row.contact[3]>.95);
   assert.equal(row.pool.some(Boolean),level<4);
  }
  const [full,trim,beam,stars,min]=output.map(x=>x.rows);
  assert.deepEqual(trim,full);
  if(id==='prism-nova'){
   assert.equal(full['Prism shafts'].instances,4);
   assert.equal(beam['Prism shafts'].instances,2);
   assert.ok(stars['Far stars and air motes'].vertices<beam['Far stars and air motes'].vertices);
  }else if(id==='celestial-pavilion'){
   assert.ok(beam['Amber haze'].hazeExtent<full['Amber haze'].hazeExtent);
   const work=rows=>rows['Pavilion reflection bounds'].instances*rows['Pavilion reflection bounds'].vertices;
   assert.ok(work(beam)>0&&work(beam)<work(full));
   assert.ok(stars['Gold petals'].instances<beam['Gold petals'].instances);
  }else if(id==='abyssal-aurora'){
   assert.ok(full['Sunken fog'].visible&&!beam['Sunken fog'].visible);
   assert.equal(beam['Abyssal skylight'].air,0);
   assert.ok(stars['Suspended ice'].vertices<beam['Suspended ice'].vertices);
  }else if(id==='neon-arena'){
   assert.equal(full['Arena spotlights'].instances,16);
   assert.ok(full['Arena light shafts'].visible);
   assert.ok(beam['Arena spotlights'].visible&&!beam['Arena light shafts'].visible);
   assert.deepEqual(min['Arena spotlights'],full['Arena spotlights']);
  }else{
   assert.ok(beam['Transit column'].shaftScale<full['Transit column'].shaftScale);
   for(const name of ['Lift energy and signals','Inner routes','Outer routes']){
    assert.ok(stars[name].vertices<beam[name].vertices);
   }
  }
  assert.deepEqual(min,stars);
  await check();
  console.log('PASS',id,output.map(r=>r.triangles));
 }
 await page.evaluate(()=>{
  const {renderer}=studio.session,timer=renderer.qualityTimer;
  studio.dispose();
  if(renderer.qualityTimer||timer.pending.length||timer.free.length||timer.active)throw Error('Timer disposal');
 });
 await page.addInitScript(mockXR);
 await page.goto(origin+'/ar/xr/?stage=prism-nova&showcase=1&preview=1&content=id01&tier=high&adaptiveMax=2');
 await page.waitForFunction(()=>window.xrAssets&&!document.querySelector('#start-ar').disabled);
 await page.evaluate(attachShowcase,{stageId:'prism-nova',mode:'direct'});
 await page.click('#start-ar');
 await page.waitForFunction(()=>window.xrAssets.host.renderer?.diagnosticsSnapshot().adaptive?.frames>0);
 const {png,...xr}=await page.evaluate(inspectFrame);
 require('node:fs').writeFileSync(file('mock-stereo.png'),Buffer.from(png,'base64'));
 save('mock-stereo',xr);
 const a=xr.renderer.adaptive;
 assert.ok(a.enabled&&a.targetHz===72&&a.maxLevel===2&&a.level<=2&&!a.effects.bloom);
 assert.equal(xr.glError,0);
 assert.deepEqual(xr.sessionErrors,[]);
 assert.equal(xr.borrowed,false);
 assert.ok(xr.eyes.length===2&&xr.eyes.every(x=>x.colored>500));
 await stop(page);
 console.log('PASS asymmetric stereo mock layer and timer release');
},{viewport:{width:1024,height:720}}).catch(error=>{console.error(error);process.exitCode=1;});

