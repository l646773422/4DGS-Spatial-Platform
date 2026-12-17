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
 assert.equal(await page.isVisible('#controls'),false);
 await page.evaluate(()=>premiere.scene.command({action:'sandbox'}));
 assert.equal(await page.locator('#extras').isVisible(),false);
 await page.waitForFunction(()=>premiere.scene.relic?.state==='ready');
 await page.waitForTimeout(370);
 const location=()=>page.evaluate(()=>premiere.scene.snapshot.interaction.relic.position);
 const home=await location();
 assert.ok(Math.abs(home[1]-.061)<1e-5&&home[0]>0&&home[2]>0);
 await page.evaluate(()=>{premiere.session.rig.free();premiere.session.rig.camera.position.set(1.2,1.7,3.9);});await page.waitForTimeout(350);
 assert.deepEqual(await location(),home);
 await page.evaluate(()=>premiere.session.rig.cut(0));await page.waitForTimeout(250);
 await pixels('lotus');
 const {x,y,target}=await page.evaluate(async()=>{
  const {Vector3}=await import('/ar/vendor/three/build/three.module.min.js');
  const p=new Vector3(...premiere.scene.relic.position).project(premiere.session.rig.camera);
  const x=(1+p.x)*innerWidth/2,y=(1-p.y)*innerHeight/2;
  return {x,y,target:document.elementFromPoint(x,y)?.id};
 });
 assert.equal(target,'output');
 await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(640,323,{steps:12});
 await page.waitForTimeout(250);await pixels('held');
 assert.ok((await location())[1]>.3);
 await page.mouse.up();await page.waitForTimeout(1500);
 const desktop=await page.evaluate(()=>({...premiere.scene.relic.stats,gl:premiere.session.gl.getError()}));
 save('desktop',desktop);console.log(desktop);
 assert.equal(desktop.grabs,1);assert.equal(desktop.throws,1);assert.equal(desktop.gl,0);
 assert.ok(desktop.impacts>=1);
 await page.waitForFunction(()=>premiere.scene.relic.state==='returning',null,{timeout:5000});
 const returning=await location();
 assert.ok(Math.hypot(...returning.map((v,i)=>v-home[i]))>.1);
 await page.waitForFunction(()=>premiere.scene.relic.state==='ready',null,{timeout:2000});
 assert.deepEqual(await location(),home);
 await page.evaluate(async()=>{
  const s=premiere.scene,next=structuredClone(s.blueprint);
  s.command({action:'sandbox'});
  Object.assign(next.effects.find(e=>e.type==='lotus-relic'),{enabled:true,position:[-.9,1,.8]});
  await s.applyBlueprint(next);
 });
 await page.waitForFunction(()=>premiere.scene.snapshot.evaluated.effects['lotus-relic'].intensity>0&&
  premiere.scene.snapshot.interaction.relic?.state==='ready');
 const authored=await location();
 assert.ok(Math.hypot(authored[0]+.9,authored[1]-.061,authored[2]-.8)<1e-5);
 await page.addInitScript(mockXR);await goto();
 const xr=await page.evaluate(async()=>{
  const {scene,diagnostics,host}=premiere,{physics:p}=scene;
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
  const act=async action=>{
   if(scene.snapshot.pill)throw Error('Dock visible during performance');
   scene.command({action});await step();
  };
  const grab=async()=>{
   f.aimAt(scene.relic.position);await step(3);await press(true);
   if(scene.relic.state!=='held')throw Error('Failed grab '+JSON.stringify(scene.snapshot.interaction.owners));
  };
  const base=count();
  await act('sandbox');
  const active=count(),lamp=scene.relic;
  const sensor=lamp.shield.isSensor();
  const groups=[lamp.shield.collisionGroups(),lamp.hull.collisionGroups(),lamp.deck.collisionGroups()];
  let foleys=0;
  const foley=scene.audio.foley.bind(scene.audio);
  scene.audio.foley=(...args)=>{foleys++;return foley(...args);};
  const center=scene.snapshot.stageRoot.center;
  const home=[...lamp.position];
  f.viewerX=.4;await step(6);
  if(Math.hypot(...lamp.position.map((n,i)=>n-home[i]))>1e-5)throw Error('Lamp followed the headset');
  f.viewerX=0;await step(3);
  if(Math.abs(home[1]-center[1]-.061)>1e-5)throw Error('Lamp off floor');
  await grab();
  f.aimAt([center[0],center[1]+1.18,center[2]]);await step(18);await press(false);
  await new Promise(r=>setTimeout(r,1850));
  const stats={...lamp.stats};
  await act('sandbox');await act('sandbox');await grab();
  f.session.inputSources=[];await step();
  const dropped=scene.relic.stats.drops;
  f.session.inputSources=[source];await press(false);
  await act('sandbox');await act('sandbox');
  const hand=async(down,y,n=3)=>{
   f.setHand({wrist:[.2,y-.07,-.41],'thumb-tip':[.21,y,-.48],
    'index-finger-tip':[down?.219:.28,y,-.48],'middle-finger-tip':[.31,y,-.48]});
   await step(n);
  };
  f.aimAt(scene.relic.position);await hand(false,1.15);await hand(true,1.15,8);
  await hand(true,1.36,13);
  const lifted=scene.relic.position[1]-center[1];
  await hand(false,1.42);
  const byHand={...scene.relic.stats,lifted};
  f.setHand(null);await step(3);
  await act('sandbox');
  return {base,active,after:count(),dropped,stats,byHand,groups,sensor,foleys,center,errors:diagnostics.current.errors,
   gl:f.layer.gl.getError(),ledger:host.renderer.diagnosticsSnapshot().ledger};
 });
 console.log(xr);save('relic',xr);
 assert.ok(xr.stats.shield>0&&xr.sensor&&xr.foleys>0);
 assert.equal(xr.byHand.grabs,1);assert.equal(xr.byHand.throws,1);assert.ok(xr.byHand.lifted>.3);
 assert.equal(xr.gl,0);assert.deepEqual(xr.errors,[]);assert.equal(xr.dropped,1);
 assert.deepEqual(xr.base,xr.after);assert.equal(xr.active[0]-xr.base[0],1);assert.equal(xr.active[1]-xr.base[1],3);
},{viewport:{width:1280,height:720}}).catch(e=>{console.error(e);process.exitCode=1});
