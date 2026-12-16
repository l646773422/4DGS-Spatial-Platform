const {run}=require('../stages/studio-test.cjs');
const assert=require('node:assert/strict');
const stage=process.argv.find(s=>s.startsWith('--stage='))?.slice(8)??'prism-nova';
run('reconstruction/'+stage,async({open,page,frames,save,pixels,check})=>{
 await open('stage='+stage);
 await page.keyboard.press('h');
 await page.keyboard.press('Space');
 await frames(4);
 const diagnostics=await page.evaluate(()=>studio.diagnostics());
 assert.equal(diagnostics.stage.id,stage);
 const report={diagnostics,steps:[]};
 const snapshot=async()=>page.evaluate(()=>{
  const s=studio.session,d=s.scene.director,host=s.renderer.stage;
  const active=[],progress=[],stable=[],zones=new Set();
  host.box.A.traverseVisible(o=>{
   if(!o.isMesh||!o.material||o.userData.zone===undefined)return;
   active.push(o.name);
   zones.add(o.userData.zone);
   const program=host.renderer.properties.get(o.material).currentProgram;
   if(!program)return;
   const source=s.gl.getShaderSource(program.fragmentShader);
   if(source.includes('scanDistance'))progress.push(o.name);
   else stable.push(o.name);
  });
  return {reveal:d.reveal,clock:d.clock.time,active,progress,stable,zones:[...zones],
   calls:host.diagnostics().calls,programs:host.renderer.info.programs.length};
 });
 const first=await snapshot();
 assert.equal(first.zones.length,6);assert.equal(first.progress.length,0);
 const time=first.clock;
 for(const level of [1,.86,.67,.49,.28,.12,0]){
  await page.evaluate(level=>{
   const d=studio.session.scene.director;
   d.target=level;d.reveal=level;
  },level);
  await frames(4);
  const step=await snapshot();report.steps.push(step);
  await pixels('wave-'+Math.round(100*level));
  assert.equal(step.clock,time);
  if(level>0&&level<1)assert.ok(step.progress.length>0);
  if(level===0)assert.equal(step.calls,0);
  assert.equal(step.programs,first.programs,'Unexpected cold program during wave');
  await check();
 }
 await page.keyboard.press('m');
 await page.waitForFunction(()=>studio.session.scene.director.reveal>.25);
 await page.keyboard.press('m');
 await page.waitForFunction(()=>studio.session.scene.director.reveal===0);
 await page.keyboard.press('m');
 await page.waitForFunction(()=>studio.session.scene.director.reveal===1);
 const after=await snapshot();
 assert.equal(after.progress.length,0);assert.deepEqual(after.active,first.active);
 assert.equal(after.clock,time);assert.equal(after.programs,first.programs);
 const identical=await page.evaluate(()=>{
  const s=studio.session,canvas=s.gl.canvas;
  const pixels=()=>canvas.toDataURL();
  const sample=()=>({frame:s.frameId,url:pixels(),clock:s.renderer.renderScene.clock,actor:s.renderer.diagnosticsSnapshot().motions[0]});
  const reference=sample();
  return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
   const next=sample();
   if(reference.url!==next.url)window.pausedDifference={reference,next};
   resolve(reference.url===next.url);
  })));
 });
 if(!identical){
  const failure=await page.evaluate(()=>window.pausedDifference);
  save('pixels-changed',failure);
 }
 assert.ok(identical,'Paused image changed');
 report.after=after;report.identical=identical;
 save('wave',report);
 console.log('PASS',stage,'prewarmed wave, six zones, reversal, steady material and paused pixels');
},{viewport:{width:1280,height:720}}).catch(e=>{console.error(e);process.exitCode=1;});

