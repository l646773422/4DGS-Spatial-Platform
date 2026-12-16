const {run}=require('../stages/studio-test.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');

run('m1-studio',async({page,root,file,save,open,ready,frames,pixels,check,browser})=>{
 const press=key=>page.keyboard.press(key);
 const click=id=>page.click('#'+id);
 const stats=()=>page.evaluate(()=>studio.diagnostics());
 const time=()=>page.evaluate(()=>studio.session.scene.director.clock.time);
 const advance=async(t)=>{
  await page.locator('#timeline').evaluate((el,t)=>{el.value=t;el.dispatchEvent(new Event('input'));},String(t));
  await frames(5);
 };
 // r170's no-KHR fallback would poll an already disposed program on
 // fast replacement. Keep the same GPU and exercise the fallback explicitly.
 await page.addInitScript(()=>{
  const original=WebGL2RenderingContext.prototype.getExtension;
  WebGL2RenderingContext.prototype.getExtension=function(name){
   return name==='KHR_parallel_shader_compile'?null:original.call(this,name);
  };
 });
 await open('stage=studio');
 const gpu=await page.evaluate(()=>{
  const gl=studio.session.gl;return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL??gl.RENDERER);
 });
 const report={gpu,browser:browser.version(),shots:[],checks:[]};
 async function verified(label){
  await check();report.checks.push(label);save('results',report);console.log('PASS',label);
 }
 await page.waitForFunction(()=>studio.diagnostics().intervals===360,null,{timeout:60000});
 report.window=await stats();
 report.samples=await page.evaluate(()=>studio.session.intervals.slice());
 assert.equal(report.window.hdr,true);assert.ok(report.window.ledger.actorBytes>0);
 await page.screenshot({path:file('director.png')});
 await press('Space');await frames(2);
 const t=await time();await frames(6);assert.equal(await time(),t);
 await advance(1.2);assert.equal(await time(),1.2);
 await verified('360 active intervals, HDR, pause and seek');
 for(let i=0;i<5;i++){
  await click('cam'+i);await frames(6);await pixels('camera-'+i);
  const shot=await page.evaluate(()=>({pos:studio.rig.camera.position.toArray(),calls:studio.diagnostics().stage.calls}));
  assert.ok(shot.calls>0);report.shots.push(shot);
 }
 assert.equal(new Set(report.shots.map(s=>s.pos.join(','))).size,5);
 await click('home');
 await page.mouse.move(230,330);await page.mouse.down();await page.mouse.move(420,405,{steps:6});await page.mouse.up();
 await page.mouse.wheel(0,-300);await frames(3);
 assert.equal(await page.evaluate(()=>studio.rig.mode),'orbit');
 await pixels('orbit');
 await click('dolly');await press('Space');await frames(10);
 assert.equal(await page.evaluate(()=>studio.rig.mode),'dolly');assert.ok(await time()>1.2);
 await click('home');await verified('five cameras, orbit and dolly');
 await press('b');await frames(3);const frozen=await time();await frames(12);assert.equal(await time(),frozen);
 await press('b');await frames(3);assert.ok(await time()>frozen);
 await press('s');await frames(5);
 assert.ok(await page.evaluate(()=>!!studio.session.scene.snapImpact));await pixels('snap');
 await press('x');await frames(10);assert.ok(await page.evaluate(()=>!!studio.session.scene.activeLens));
 await pixels('lens');await press('x');await frames(3);
 assert.equal(await page.evaluate(()=>!!studio.session.scene.activeLens),false);
 await press('i');
 await page.waitForFunction(()=>studio.diagnostics().phase==='revealing');
 await frames(13);await pixels('entrance');
 await page.waitForFunction(()=>studio.diagnostics().phase==='visible');
 await verified('freeze, resume, snap, lens, entrance');
 await press('m');await page.waitForFunction(()=>studio.session.scene.director.reveal===0);
 await pixels('mr');await press('m');await page.waitForFunction(()=>studio.session.scene.director.reveal===1);
 await page.selectOption('#quality','lite');await page.selectOption('#path','direct');await frames(5);
 assert.equal((await stats()).hdr,false);
 assert.equal(await page.evaluate(()=>studio.session.renderer.diagnosticsSnapshot().motions[0].float),false);
 await page.selectOption('#quality','high');await page.selectOption('#path','float');await frames(6);
 assert.equal((await stats()).hdr,true);
 assert.equal(await page.evaluate(()=>studio.session.renderer.diagnosticsSnapshot().motions[0].float),true);
 await click('fxaa');await click('bloom');await frames(5);await click('fxaa');await click('bloom');
 await verified('VR to MR to VR, Direct and Float, HDR to SDR to HDR');
 await press('h');await frames(5);
 assert.equal(await page.isVisible('header'),false);
 const download=async(id,f)=>{
  const [asset]=await Promise.all([page.waitForEvent('download',{timeout:12000}),click(id)]);
  await asset.saveAs(file(f));assert.ok(fs.statSync(file(f)).size>2048);
 };
 await pixels('clean');await press('Escape');await frames(4);
 await download('shot','still.png');
 await click('record');await click('dolly');await frames(115);await download('record','record.webm');
 await click('home');await verified('clean screen, PNG and MediaRecorder');
 await page.setInputFiles('#file',path.join(root,'dist/I3DV_Anchor_690_v3.gsseq'));
 await ready('local-3dgs-sequence');await frames(35);
 report.v3=await page.evaluate(()=>studio.session.renderer.diagnosticsSnapshot());
 assert.ok(report.v3.motions[0].anchors>0);assert.ok(report.v3.motions[0].drawnFrames>0);
 await pixels('v3');await verified('real v3 GPU MLP and loop');
 await page.evaluate(async()=>{
  const issued=Array.from({length:5},(_,i)=>studio.select(i%2?'studio':'prism-nova'));
  await Promise.all(issued);
 });
 await ready('local-3dgs-sequence');await frames(4);
 assert.equal(await page.evaluate(()=>studio.session.renderer.motions.size),1);
 await page.evaluate(async()=>{
  const scene=studio.session.scene;
  const resident=studio.session.renderer.stage;
  await studio.select('prism-nova');
  if(studio.session.renderer.stage!==resident)throw Error('repeat selection reloaded resident host');
  const change=studio.select('celestial-pavilion');
  while(scene.venueChange?.phase==='closing')await new Promise(resolve=>requestAnimationFrame(resolve));
  await Promise.all([change,studio.select('studio')]);
 });
 await ready('local-3dgs-sequence');await frames(4);
 await verified('rapid switch, no-KHR preheat interruption and stale cancellation');
 await press('Space');await advance(.12);
 const seq=await page.evaluate(()=>{
  const s=studio.session;
  const ext=s.gl.getExtension('WEBGL_lose_context');
  window.retired=s;ext.loseContext();setTimeout(()=>ext.restoreContext(),550);
  return s.serial;
 });
 await page.waitForFunction(n=>window.studio.session?.serial>n,seq);
 await ready('local-3dgs-sequence');await frames(8);
 assert.equal(await page.evaluate(()=>retired.renderer.disposed&&retired.scene.disposed&&retired.target.disposed&&retired.renderer.motions.size===0),true);
 assert.equal(await time(),.12);await pixels('restored');
 await verified('context restoration, local asset reload, paused clock and disposal');
 await page.selectOption('#actor','id01');await ready();
 await page.setViewportSize({width:390,height:854});await frames(3);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await page.screenshot({path:file('compact.png'),fullPage:true});
 await page.evaluate(()=>studio.dispose());
 assert.equal(await page.evaluate(()=>studio.session),null);
 await verified('return to FTC, narrow layout and teardown');
}).catch(e=>{console.error(e);process.exitCode=1;});

