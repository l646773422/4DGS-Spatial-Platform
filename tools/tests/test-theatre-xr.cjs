'use strict';
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');
const {inspectFrame,stop}=require('./test-stage-switch.cjs');
const {install,enter}=require('./test-theatre-browser.cjs');

run('upgrade-theatre-xr',async ctx=>{
 const {page,file}=ctx;
 const show=await install(ctx);
 await page.addInitScript(mockXR);
 await enter(ctx,show);
 async function frame(n){
  const target=await page.evaluate(n=>premiere.diagnostics.current.frames+n,n);
  await page.waitForFunction(k=>premiere.diagnostics.current.frames>=k,target,{timeout:5000});
 }
 await frame(6);
 const shot=async name=>{
  const {eyes,png,glError,sessionErrors,center,borrowed}=await page.evaluate(inspectFrame);
  fs.writeFileSync(file(name+'.png'),Buffer.from(png,'base64'));
  assert.equal(glError,0);assert.deepEqual(sessionErrors,[]);assert.equal(borrowed,false);
  assert.deepEqual(eyes.map(e=>e.width),[500,524]);
  return {center,eyes};
 };
 // Drive the gesture on actual XR frame boundaries. Warm hand rendering
 // before measuring the short middle-finger contact and release.
 const snap=async()=>{
  await page.evaluate(()=>{
   const f=fakeXR;
   f.session.inputSources[0].gripSpace=undefined;
   f.aimAt([2.4,1.52,-.8]);
   const pose=down=>f.setHand({'wrist':[.27,1.23,-.4],'index-finger-tip':[.36,1.36,-.5],
    'middle-finger-tip':[down?.255:.31,1.34,-.5],'thumb-tip':[.25,1.34,-.5]});
   pose(false);
   // Simulate the device cadence, including on a cold shader cache.
   const base=performance.now();
   let n=0;
   f.beforeFrame=()=>{
    if(++n===12)pose(true);
    if(n===14)pose(false);
    if(n===17){f.setHand(null);delete f.beforeFrame;}
    return base+n*20;
   };
  });
  await page.waitForFunction(()=>!fakeXR.beforeFrame,null,{timeout:6000});
 };
 const plaque=await shot('standby');
 await snap();
 await page.waitForFunction(()=>!premiere.scene.standby&&premiere.scene.snapshot.clock.time>.85,null,{timeout:5000});
 const samples=[];
 for(const t of [24.1,24.8,25.8,28.2,75]){
  await page.evaluate(t=>{const d=premiere.scene.director;d.playing=false;d.seek(t);},t);
  await frame(8);
  const image=await shot(String(t));
  assert.deepEqual(image.center,plaque.center);
  const state=await page.evaluate(()=>{
   const s=premiere.scene.snapshot;
   return {t:s.clock.time,zone:s.zone,fx:s.clock.actorFx,ended:s.clock.ended,cues:s.stageState.theatreCues,
    path:s.stageState.accumulation,guide:premiere.host.renderer.stage.box.C.getObjectByName('Viewing zone').visible};
  });
  assert.ok(!state.zone.outside&&!state.guide&&!state.fx&&!state.ended);
  assert.equal(state.t,t);
  assert.equal(state.path,'direct');
  samples.push({...image,...state});
 }
 const travel=async(x,yaw=0)=>{
  await page.evaluate(([x,yaw])=>{fakeXR.viewerX=x;fakeXR.viewerYaw=yaw;},[x,yaw]);
  await frame(3);
  await page.waitForFunction(away=>{
   const g=premiere.host.renderer.stage.box.C.getObjectByName('Viewing zone');
   return premiere.scene.snapshot.zone.outside===away&&(away?g.visible&&g.children[1].material.opacity>.88:!g.visible);
  },Math.abs(x)>1.35,{timeout:5000});
  const row=await page.evaluate(()=>{
   const s=premiere.scene.snapshot,g=premiere.host.renderer.stage.box.C.getObjectByName('Viewing zone');
   return {zone:s.zone,center:s.stageRoot.center,visible:g.visible,y:g.children[0].position.y,
    arrow:g.children[1].children[0].rotation.z};
  });
  assert.deepEqual(row.center,plaque.center);
  assert.ok(Math.abs(row.zone.x-x)<.001&&Math.abs(row.zone.heading-yaw)<.001);
  return row;
 };
 const right=await travel(1.76);
 assert.ok(Math.cos(right.arrow)<-.99&&right.y<.02);
 const away=await shot('outside-right');
 const left=await travel(-1.72,-.27);
 assert.ok(Math.cos(left.arrow)>.9);await shot('outside-left');
 const home=await travel(0);
 assert.ok(!home.visible);await shot('returned');
 await page.evaluate(()=>premiere.scene.command({action:'play'}));await frame(6);
 await page.evaluate(()=>premiere.scene.command({action:'wave',position:[-.42,1.3,-.6]}));
 await page.waitForFunction(()=>premiere.scene.lastCue?.kind==='wave'&&premiere.scene.snapshot.stageState.response>0,null,{timeout:3000});
 const response=await page.evaluate(()=>{
  const s=premiere.scene.snapshot;
  const petals=premiere.host.renderer.stage.box.A.getObjectByName('Gold petals');
  return {kind:s.interaction.lastCue.kind,age:s.stageState.age,level:s.stageState.response,time:s.clock.time,
   breeze:petals.material.uniforms.breeze.value,clock:s.clock.playing,opening:!!s.opening,petal:!!premiere.scene.petal};
 });
 assert.ok(response.clock&&!response.opening&&!response.petal&&response.time>75);
 assert.ok(response.breeze>0&&response.breeze===response.level);
 await shot('wave');
 await page.evaluate(()=>premiere.scene.command({action:'sandbox'}));
 await page.waitForFunction(()=>premiere.scene.sandbox&&premiere.scene.snapshot.interaction.relic);
 await page.evaluate(()=>premiere.scene.command({action:'sandbox'}));
 await page.waitForFunction(()=>!premiere.scene.sandbox&&!premiere.scene.snapshot.interaction.relic);
 // Snapping during performance returns cleanly to standby opening, and snapping again re-opens.
 await page.waitForTimeout(1250);
 await snap();
 await page.waitForFunction(()=>premiere.scene.standby===true,null,{timeout:3000});
 await page.waitForTimeout(850);
 await snap();
 await page.waitForFunction(()=>premiere.scene.standby===false&&premiere.scene.director.playing===true,null,{timeout:3000});
 await stop(page);
 return {samples,away,right,left,home,response};
}).catch(error=>{console.error(error);process.exitCode=1;});
