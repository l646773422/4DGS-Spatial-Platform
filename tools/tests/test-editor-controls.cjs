'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');

run('editor-controls',async({page,origin,token,frame,screenshot})=>{
 const ready=async()=>{
  await page.waitForFunction(()=>{
   const issue=document.querySelector('#loading.error');
   if(issue)throw Error(issue.textContent);
   return window.showEditor?.ready;
  },null,{timeout:60000});
  await frame(3);
 };
 const draft=()=>page.evaluate(()=>showEditor.show);
 const input=async(id,value)=>{await page.fill(id,String(value));await page.press(id,'Enter');await ready();};
 const drag=async(x,y,dx,dy)=>{
  await page.mouse.move(x,y);await page.mouse.down();
  await page.mouse.move(x+dx,y+dy,{steps:6});await page.mouse.up();await ready();
 };
 const handle=async(axis,dx,dy)=>{
  await frame(2);
  const [x,y]=await page.evaluate(axis=>{
   const {left,top}=document.getElementById('output').getBoundingClientRect();
   const handle=showEditor.controls.handles.find(h=>h.axis===axis);
   if(!handle)throw Error('No '+axis+' handle');
   return [left+handle.x,top+handle.y];
  },axis);
  await drag(x,y,dx,dy);
 };
 const layout=async(width,height)=>{
  await page.setViewportSize({width,height});await frame(5);
  const issues=await page.evaluate(()=>{
   const rect=s=>document.querySelector(s).getBoundingClientRect();
   const hud=rect('.vp-hud-tr'),errors=[];
   for(const el of document.querySelectorAll('.vp-pill-group')){
    if(el.getBoundingClientRect().right>hud.left)errors.push(el.id);
   }
   for(const el of document.querySelectorAll('.act-title')){
    const a=el.getBoundingClientRect();
    for(const tag of document.querySelectorAll('.cue-tag')){
     const b=tag.getBoundingClientRect();
     if(a.width&&a.left<b.right&&b.left<a.right)errors.push(el.textContent);
    }
   }
   if(rect('#btnPushPico').right>innerWidth||rect('.timeline-dock').bottom>innerHeight)errors.push('clipped');
   return errors;
  });
  assert.deepEqual(issues,[],width+'px · '+issues);
  await screenshot('desktop-'+width);
 };
 await page.goto(origin+'/ar/xr/editor/#token='+token);
 await ready();
 for(const [w,h] of [[1024,720],[1920,1080],[1280,720]])await layout(w,h);

 const imported=await draft();
 imported.id='minimal';
 imported.props=[{id:'test',assetId:'shiba',behavior:'decor',scale:1,tableId:null,
  position:[.67,0,.95],yaw:0,appear:0,dissolve:'end'}];
 delete imported.effects.find(f=>f.type==='lotus-relic').position;
 await page.click('#btnExportJson');
 await page.setInputFiles('#jsonFile',{name:'minimal.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(imported))});
 await page.waitForFunction(()=>showEditor.show.id==='minimal');await ready();
 await page.click('[data-select="fx-lotus-relic"]');
 assert.equal(await page.inputValue('#fxx'),'1.3');
 assert.ok(await page.isDisabled('#fxy'));
 await page.fill('#fxx','.56');await page.click('#fxEn');await ready();
 const lamp=(await draft()).effects.find(f=>f.type==='lotus-relic');
 assert.ok(lamp.enabled);assert.deepEqual(lamp.position,[.56,.061,.45]);
 await page.click('[data-select="test"]');
 await page.focus('#pFloat');await page.keyboard.press('ArrowRight');await frame();
 assert.deepEqual((await draft()).props[0].decorMotion,{floatAmp:.01,spinSpeed:0});
 await page.click('#pName');await page.keyboard.press('Tab');
 await page.click('[data-gizmo="move"]');
 const camera=()=>page.evaluate(()=>showEditor.session.rig.camera.position.toArray());
 const start=await camera();
 await handle('y',0,-30);
 const raised=(await draft()).props[0].position[1];
 assert.ok(raised>.1);
 await page.keyboard.press('e');await handle('rotate',42,0);
 assert.ok((await draft()).props[0].yaw>.5);
 await page.keyboard.press('r');await handle('scale',22,-20);
 const scale=(await draft()).props[0].scale;assert.ok(scale>1.2);
 await page.keyboard.press('w');await handle('x',-24,0);
 assert.ok((await draft()).props[0].position[0]<.6);
 await page.keyboard.press('g');
 assert.equal((await draft()).props[0].position[1],0);
 assert.deepEqual(await camera(),start);
 await page.click('[data-cam="cinema"]');await frame();
 assert.notDeepEqual(await camera(),start);
 await page.click('#btnCamReset');await frame();
 assert.deepEqual(await camera(),start);
 await page.click('[data-beh="grabbable"]');await ready();
 await page.click('#tryGrab');await frame();
 const [x,y]=await page.evaluate(()=>{
  const {scene,rig}=showEditor.session;
  const {width,height,left,top}=document.getElementById('output').getBoundingClientRect();
  const p=rig.focus.clone().fromArray(scene.grabTargets.find(t=>t.id==='test').position).project(rig.camera);
  return [left+(1+p.x)*width/2,top+(1-p.y)*height/2];
 });
 await page.mouse.move(x,y);await page.mouse.down();await frame();
 assert.ok(await page.evaluate(()=>showEditor.session.scene.heldBody!=null));
 await page.mouse.move(x-30,y-62,{steps:7});await page.mouse.up();await frame();
 assert.equal(await page.evaluate(()=>showEditor.session.scene.heldBody==null),true);
 await page.click('#tryGrab');await frame();
 assert.equal(await page.evaluate(()=>showEditor.session.scene.stageProps.bodies.get('test').state),'ready');
 await input('#pAppear','awaken+0.5');
 const edge=await page.locator('[data-item="test"] .clip-handle.l').boundingBox();
 const lanes=await page.locator('#tlLanes').boundingBox();
 await drag(edge.x+3,edge.y+6,lanes.x+lanes.width*7.5/28-edge.x-3,0);
 assert.equal((await draft()).props[0].appear,'awaken+1.5');
 await page.click('#editTimeline');
 await input('#clipPeriod','3');
 assert.equal(await page.locator('.cov-seg.loop').count(),2);
 await input('#duration','14');
 const line=(await draft()).timeline;
 assert.equal(line.duration,14);
 assert.equal(Number(await page.inputValue('#awakenAtSec')),line.awakenAtSec);
 assert.equal(line.awakenAtSec,3);
 assert.equal((await draft()).props[0].appear,'awaken+0.75');
 await page.click('#btnBeatGrid');
 assert.equal(await page.locator('.tl-beat').count(),0);
 await page.click('#btnBeatGrid');
 assert.ok(await page.locator('.tl-beat').count()>10);
 await screenshot('coverage');
 await page.click('#btnRewind');await frame();
 assert.equal(await page.evaluate(()=>showEditor.session.scene.director.clock.time),0);
 await page.click('#btnPlay');
 await page.waitForFunction(()=>showEditor.session.scene.director.clock.time>.25);
 await page.click('#btnPlay');await frame();
 assert.equal(await page.evaluate(()=>showEditor.session.scene.director.playing),false);
 assert.equal(await page.evaluate(()=>showEditor.session.gl.getError()),0);
 return {widths:[1024,1280,1920],raised,scale,tryGrab:true,editedAnchor:'awaken+0.75',duration:line.duration};
}).catch(error=>{console.error(error);process.exitCode=1;});
