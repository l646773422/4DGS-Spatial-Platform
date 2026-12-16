const {run}=require('../stages/studio-test.cjs');
const path=require('node:path'),assert=require('node:assert/strict');
const config=require('../../ar/xr/objects/stage/intro.json');
run('intro-recovery',async({page,frames,pixels,open,ready,save,file,requests})=>{
 await open('stage=prism-nova&intro=wormhole-full&mode=interactive');
 const read=()=>page.evaluate(()=>{
  const {scene,renderer}=studio.session,d=scene.director,o=d.opening;
  return {t:d.clock.time,holding:o.waiting,playing:d.playing,active:o.active,
   title:d.config.title,subtitle:d.config.subtitle,rate:scene.playbackRate,params:o.options,
   stage:scene.stageConfig.id,driver:renderer.renderScene.clock.source,voice:!!studio.audio.trackVoice,
   fonts:document.fonts.check('600 32px LuminaSC','星穹幻境'),stats:studio.diagnostics().stage.ledger};
 });
 const history=[];
 const record=async label=>{
  const r=await read();history.push({label,...r});save('report',history);return r;
 };
 const first=await record('boot');
 assert.ok(first.active&&first.fonts);assert.equal(first.params.mode,'interactive');
 await page.screenshot({path:file('desk.png')});
 await page.keyboard.press('h');await page.keyboard.press('i');
 await frames(20);
 const live=await record('live');
 assert.equal(live.driver,'audio');
 await page.keyboard.press('b');await frames(4);
 const frozen=await record('bullet');
 await frames(8);assert.equal((await read()).t,frozen.t);assert.equal(frozen.voice,false);
 await page.keyboard.press('b');await frames(8);
 assert.ok((await read()).t>frozen.t);
 await page.evaluate(()=>{
  const d=studio.session.scene.director;d.playing=false;d.seek(11.4);
 });
 await frames(6);await pixels('default');
 const upload=async c=>{
  await page.setInputFiles('#script',{name:'test.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(c))});
  await page.waitForFunction(()=>!document.querySelector('#script').value);await frames(4);
 };
 const next={...config,title:'星海之约',subtitle:'MIDNIGHT · 04',particles:.67,
  colors:['#ffedb1','#8fe9ff','#ffbb94'],interaction:{...config.interaction,timeout:1}};
 await upload(next);
 const change=await record('config');
 assert.equal(change.title,next.title);assert.ok(!change.playing);assert.equal(change.t,11.4);
 await pixels('updated');
 await upload({...next,title:''});
 assert.equal((await read()).title,next.title);
 await page.evaluate(()=>document.getElementById('motion').click());
 await frames(4);assert.equal((await read()).params.reducedMotion,true);
 await page.evaluate(()=>{const d=studio.session.scene.director;d.seek(6.6);d.playing=true;});
 await page.waitForFunction(()=>studio.session.scene.director.opening.waiting);
 const held=await record('hold');
 await page.waitForFunction(()=>!studio.session.scene.director.opening.waiting);
 const passed=await record('timeout');assert.ok(passed.t>=held.t);
 await page.evaluate(()=>{const d=studio.session.scene.director;d.playing=false;d.seek(10.35);});
 await frames(5);
 await page.evaluate(()=>{
  const e=studio.session.gl.getExtension('WEBGL_lose_context');e.loseContext();
  setTimeout(()=>e.restoreContext(),300);
 });
 await page.waitForFunction(()=>!studio.session);
 await page.waitForFunction(()=>studio.session?.scene?.motions.length&&studio.diagnostics().stage?.ready,null,{timeout:30000});
 await frames(12);
 const recovered=await record('restored');
 assert.equal(recovered.t,10.35);assert.equal(recovered.playing,false);assert.equal(recovered.title,next.title);
 assert.equal(recovered.active,true);await pixels('restored');
 await page.evaluate(()=>studio.select('studio'));await frames(8);
 assert.equal(await page.evaluate(()=>studio.session.scene.director.opening.active),false);
 assert.equal(await page.evaluate(()=>!!studio.audio.trackVoice),false);
 assert.equal(requests.filter(url=>url.endsWith('.woff2')).length,1,'font was downloaded twice');
 console.log('PASS config, pause and audio, reduced motion, hold timeout, restoration, cancel, WOFF2');
}).catch(e=>{console.error(e);process.exitCode=1;});
