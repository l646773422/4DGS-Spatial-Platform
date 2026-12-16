'use strict';
const {run}=require('../studio-test.cjs');
const assert=require('node:assert/strict');
const {mockXR}=require('../../tests/test-xr-check-ui.cjs');
run('v2-relic',async({page,origin,pixels,save})=>{
 const goto=async()=>{
  await page.goto(origin+'/ar/xr/premiere.html?profile=v2');
  await page.click('#enter');
  await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.time>.12,null,{timeout:60000});
  await page.evaluate(()=>{const d=premiere.scene.director;d.playing=false;d.seek(10);});
 };
 await goto();
 await page.evaluate(()=>premiere.scene.command({action:'sandbox'}));
 await page.waitForFunction(()=>premiere.scene.relic?.state==='ready');
 await page.waitForTimeout(370);
 await pixels('lotus');
 const {x,y}=await page.evaluate(async()=>{
  const {Vector3}=await import('/ar/vendor/three/build/three.module.min.js');
  const p=new Vector3(...premiere.scene.relic.position).project(premiere.session.rig.camera);
  return {x:(1+p.x)*innerWidth/2,y:(1-p.y)*innerHeight/2};
 });
 await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(960,490,{steps:12});
 await page.waitForTimeout(250);await pixels('held');
 await page.mouse.up();await page.waitForTimeout(1500);
 const desktop=await page.evaluate(()=>({...premiere.scene.relic.stats,gl:premiere.session.gl.getError()}));
 save('desktop',desktop);console.log(desktop);
 assert.equal(desktop.grabs,1);assert.equal(desktop.throws,1);assert.equal(desktop.gl,0);
 assert.ok(desktop.impacts>=1);
 await page.addInitScript(mockXR);await goto();
 const xr=await page.evaluate(async()=>{
  const {keyCenter}=await import('/ar/xr/premiere/dock.js');
  const {scene,diagnostics,host}=premiere,{physics:p,director:d}=scene;
  const f=fakeXR,source=f.session.inputSources[0];
  source.gripSpace=undefined;
  const count=()=>[p.world.bodies.len(),p.world.colliders.len()];
  const step=async(n=2)=>{
   const target=diagnostics.current.frames+n;
   for(let i=0;i<500;i++){
    if(diagnostics.current.frames>=target)return;
    await new Promise(r=>setTimeout(r,8));
   }
   throw Error('No frames');
  };
  const press=async down=>{source.gamepad.buttons[0]={pressed:down,value:+down};await step(3);};
  const act=async key=>{
   f.aimAt(keyCenter(d.pill.pose,key));await step();await press(true);await press(false);
  };
  const grab=async()=>{
   f.aimAt(scene.relic.position);await step(3);await press(true);
   if(scene.relic.state!=='held')throw Error('Failed grab '+JSON.stringify(scene.snapshot.interaction.owners));
  };
  const base=count();
  await act('more');await act('sandbox');
  const active=count(),lamp=scene.relic;
  const sensor=lamp.shield.isSensor();
  const groups=[lamp.shield.collisionGroups(),lamp.hull.collisionGroups(),lamp.deck.collisionGroups()];
  let foleys=0;
  const foley=scene.audio.foley.bind(scene.audio);
  scene.audio.foley=(...args)=>{foleys++;return foley(...args);};
  const center=scene.snapshot.stageRoot.center;
  await grab();
  f.aimAt([center[0],center[1]+1.18,center[2]]);await step(18);await press(false);
  await new Promise(r=>setTimeout(r,1850));
  const stats={...lamp.stats};
  await act('sandbox');await act('sandbox');await grab();
  f.session.inputSources=[];await step();
  const dropped=scene.relic.stats.drops;
  f.session.inputSources=[source];await press(false);
  await act('sandbox');
  return {base,active,after:count(),dropped,stats,groups,sensor,foleys,center,errors:diagnostics.current.errors,
   gl:f.layer.gl.getError(),ledger:host.renderer.diagnosticsSnapshot().ledger};
 });
 console.log(xr);save('relic',xr);
 assert.ok(xr.stats.shield>0&&xr.sensor&&xr.foleys>0);
 assert.equal(xr.gl,0);assert.deepEqual(xr.errors,[]);assert.equal(xr.dropped,1);
 assert.deepEqual(xr.base,xr.after);assert.equal(xr.active[0]-xr.base[0],1);assert.equal(xr.active[1]-xr.base[1],3);
},{viewport:{width:1920,height:1080}}).catch(e=>{console.error(e);process.exitCode=1});
