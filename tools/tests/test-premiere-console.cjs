'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');

run('premiere-console',async({origin,token,page,frame})=>{
 const show=await (await fetch(origin+'/api/shows/celestial-pavilion')).json();
 show.id='opening-antigravity';
 show.opening={enabled:true,variant:'antigravity',startMode:'interactive'};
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
  assert.equal(await page.isVisible('#controls'),visible);
  assert.equal(await page.isVisible('#controls [data-action=exit]'),visible);
  assert.equal(await page.isVisible('#extras'),false);
  assert.equal(await page.getAttribute('#controls [data-action=more]','aria-expanded'),'false');
  if(visible)assert.equal(await page.$eval('#controls',el=>getComputedStyle(el).opacity),'1');
 };
 await start(show.id);
 await page.waitForTimeout(3200);
 await bar(true);
 await page.click('#controls [data-action=more]');
 assert.ok(await page.isVisible('#extras'));
 await page.click('#controls [data-action=play]');
 await page.waitForFunction(()=>premiere.scene.snapshot.clock.playing);
 await bar(false);
 await page.mouse.move(740,850);
 await page.mouse.click(300,400);
 await page.keyboard.press('Space');
 await bar(false);
 assert.equal(await page.evaluate(()=>premiere.scene.director.playing),false);
 const state=()=>page.evaluate(()=>[premiere.scene.isInVr,premiere.audio.muted]);
 await page.keyboard.press('m');
 await page.keyboard.press('v');
 assert.deepEqual(await state(),[false,true]);
 await page.keyboard.press('m');
 await page.keyboard.press('v');
 assert.deepEqual(await state(),[true,false]);
 await page.keyboard.press('Space');
 await page.waitForFunction(()=>premiere.scene.snapshot.clock.playing);
 await page.keyboard.press('r');
 await bar(true);
 assert.equal(await page.evaluate(()=>premiere.scene.standby),true);
 await page.keyboard.press('Escape');
 await page.waitForSelector('#foyer:visible');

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
 await page.evaluate(()=>premiere.scene.command({action:'replay'}));
 await page.waitForFunction(()=>premiere.scene.snapshot.pill?.opacity===1);
 assert.deepEqual(await page.evaluate(()=>[fakeXR.layer.gl.getError(),premiere.diagnostics.current.errors]),[0,[]]);
 await page.evaluate(()=>fakeXR.session.end());
 await page.waitForFunction(()=>!premiere.scene);
 return {standby:true,shortcuts:true,credits:true,xr:true};
}).catch(e=>{console.error(e);process.exitCode=1;});
