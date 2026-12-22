'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');

run('upgrade-arena',async({page,static:offline,requests,frame,screenshot})=>{
 const classic=!process.argv.includes('--no-classic');
 const flag=!classic?'&classicOpt=0':process.argv.includes('--classic')?'&classicOpt=1':'';
 await page.goto(offline+'/ar/xr/premiere.html?profile=v2&show=neon-arena'+flag);
 await page.waitForSelector('#enter:enabled');
 const {STAGES}=await import('../../ar/xr/show-blueprint.js');
 assert.equal(await page.locator('#venues button').count(),Object.keys(STAGES).length);
 await page.waitForFunction(()=>[...document.images].every(img=>img.complete&&img.naturalWidth));
 await screenshot('foyer');
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.time>.08);
 const rows=[];
 async function capture(t,lite){
  await page.evaluate(({t,lite})=>{
   const {scene,session}=premiere;
   scene.picoPreview=session.renderer.picoPreview=lite;
   scene.director.quality=lite?'lite':'high';
   scene.director.playing=false;scene.director.seek(t);
  },{t,lite});
  await frame(7);
  // Switching from HDR to direct output compiles a separate shader set.
  await page.waitForFunction(()=>premiere.session.renderer.stage.warmed);
  const data=await page.evaluate(async()=>{
   const {session,scene,audio}=premiere,{box}=session.renderer.stage;
   const draws=[],a=box.A,board=a.getObjectByName('Widget scoreboard');
   const geometry=board.geometry;
   const panel=geometry.attributes.controls;
   a.traverse(o=>{
    if(!o.name.startsWith('Widget '))return;
    o.onBeforeRender=()=>{draws.push({name:o.name,count:o.geometry.instanceCount,
     triangles:o.geometry.index.count/3*o.geometry.instanceCount});};
   });
   await new Promise(requestAnimationFrame);
   a.traverse(o=>{if(o.name.startsWith('Widget '))o.onBeforeRender=()=>{};});
   const stats=box.widgets.stats,s=scene.snapshot;
   const {calls,triangles}=session.renderer.stage.diagnostics();
   const parts=['Bronze arcade','Velvet folds','Solar frame','Gold pendants','Stage mist','Gold motes',
    'Arena light shafts','Stage light pools'];
   const visible=parts.filter(name=>a.getObjectByName(name)?.visible);
   const enclosure=a.getObjectByName('Arena enclosure');
   return {motes:a.getObjectByName('Gold motes').geometry.instanceCount,
    enclosure:[enclosure.renderOrder,enclosure.material.transparent,enclosure.material.side,
     enclosure.material.depthFunc,enclosure.material.blending],
    t:s.clock.time,draws,stats,calls,triangles,visible,expected:s.evaluated.widgets[0].remaining,
    value:panel.getW(0),punch:a.getObjectByName('Arena spotlights').material.uniforms.punch.value,
    lamps:a.getObjectByName('Arena spotlights').geometry.instanceCount,
    brush:!!a.getObjectByName('Walnut dance floor').material.defines.CLASSIC_OPT,
    sides:['Arena spotlights','Arena light shafts','Stage light pools','Walnut dance floor'].map(n=>a.getObjectByName(n).material.side),
    pendants:a.getObjectByName('Gold pendants').geometry.instanceCount,
    lost:session.gl.isContextLost(),gl:session.gl.getError(),bloom:session.renderer.desktopOptions.bloom,
    pcm:audio.ledger.peak,bytes:box.ledger.totalAllocatedBytes};
  });
  await screenshot((lite?'direct-':'desktop-')+t);
  assert.ok(!data.lost&&data.gl===0&&data.pcm<=24*1024**2);
  assert.equal(data.lamps,16);assert.equal(data.bloom,!lite);
  assert.equal(data.brush,classic);assert.equal(data.motes,48);
  assert.deepEqual(data.sides,[classic?0:2,2,2,classic?0:2]);
  assert.deepEqual(data.enclosure,[4,false,1,3,0]);
  assert.equal(data.expected,Math.ceil(28-t));
  if(t>=6){
   assert.ok(data.calls<=32&&data.triangles<=48000);
   assert.deepEqual(data.visible.slice(0,4),['Bronze arcade','Velvet folds','Solar frame','Gold pendants']);
   assert.equal(data.visible.includes('Gold motes'),!lite);
   assert.equal(data.visible.includes('Stage mist'),!classic&&!lite);
   assert.equal(data.visible.includes('Arena light shafts'),!lite);
   assert.equal(data.visible.includes('Stage light pools'),!lite);
   assert.equal(data.pendants,lite?8:40);
   assert.equal(data.value,data.expected);
   assert.deepEqual(data.stats,{draws:6,instances:6,triangles:1756,splats:0});
   assert.equal(data.draws.length,6);
   assert.equal(data.draws.reduce((n,r)=>n+r.triangles,0),1756);
  }else assert.equal(data.draws.length,0);
  rows.push(data);
 }
 for(const t of [3.8,6.7,8.3,16.5,18,20.3,24.71,27.1])await capture(t,false);
 for(const t of [18,18.35,19.14,24.71,8.3])await capture(t,true);
 assert.equal(rows.at(-1).value,20);
 assert.ok(rows[8].punch>rows[9].punch);
 assert.ok(rows.at(-1).triangles<rows[2].triangles);
 await page.evaluate(()=>premiere.scene.replay());await frame(5);
 assert.equal(await page.evaluate(()=>premiere.scene.snapshot.evaluated.widgets[0].remaining),28);
 assert.ok(requests.some(path=>path.endsWith('/neon-arena/manifest.json')));
 assert.ok(requests.some(path=>path.endsWith('/prism-nova/audio/space.wav')));
 assert.ok(requests.every(path=>!path.startsWith('/api/')));
 // The prologue hides all widgets. Their materials must still participate in
 // the stage warm-up, without drawing or compiling on the first downbeat.
 await page.evaluate(async()=>{
  const {scene,session}=premiere;
  scene.picoPreview=session.renderer.picoPreview=false;
  scene.director.quality='high';
  await scene.applyBlueprint({...scene.blueprint,opening:{enabled:true},entryMode:'blackout-drop'},{restart:true});
  scene.director.playing=false;
  scene.director.seek(12);
 });
 await page.waitForFunction(()=>premiere.session.renderer.stage?.primed&&premiere.scene.snapshot?.clock.time===12);
 async function batches(){
  return page.evaluate(()=>{
   const {box,renderer}=premiere.session.renderer.stage;
   const programs={};
   box.A.traverse(mesh=>{
    if(mesh.name.startsWith('Widget '))programs[mesh.name]=renderer.properties.get(mesh.material).currentProgram?.id??null;
   });
   return {programs,draws:box.widgets.stats.draws,errors:premiere.session.gl.getError()};
  });
 }
 const hidden=await batches();
 assert.equal(hidden.errors,0);assert.equal(hidden.draws,0);
 assert.equal(Object.keys(hidden.programs).length,6);
 assert.ok(Object.values(hidden.programs).every(Number.isInteger));
 await page.evaluate(()=>premiere.scene.director.seek(premiere.scene.snapshot.line.awakenAtSec+.25));await frame(7);
 const live=await batches();
 assert.equal(live.errors,0);assert.equal(live.draws,6);
 assert.deepEqual(live.programs,hidden.programs);
 return {rows,hidden,live};
},{width:1440,height:810}).catch(error=>{console.error(error);process.exitCode=1;});
