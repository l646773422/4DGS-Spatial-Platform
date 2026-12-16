'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');

function clickTrack(){
 const rate=44100,size=rate*5,buf=Buffer.alloc(44+size*2);
 buf.write('RIFF');buf.writeUInt32LE(buf.length-8,4);
 buf.write('WAVEfmt ',8);buf.writeUInt32LE(16,16);buf.writeUInt16LE(1,20);
 buf.writeUInt16LE(1,22);buf.writeUInt32LE(rate,24);buf.writeUInt32LE(rate*2,28);
 buf.writeUInt16LE(2,32);buf.writeUInt16LE(16,34);buf.write('data',36);buf.writeUInt32LE(size*2,40);
 for(let n=rate/4;n<size;n+=rate/2)for(let j=0;j<2000;j++){
  buf.writeInt16LE(Math.round(9000*Math.sin(.13*j)*Math.exp(-j/600)),44+(n+j)*2);
 }
 return {name:'节拍 样本.wav',mimeType:'audio/wav',buffer:buf};
}

run('editor-e2e',async({page,origin,wifi,token,frame,screenshot,requests,ranges})=>{
 const ready=async()=>{
  await page.waitForFunction(()=>{
   const e=window.showEditor,problem=document.querySelector('#loading.error');
   if(problem)throw Error(problem.textContent);
   return e?.ready&&e.session.scene.snapshot?.blueprint?.stage.id===e.show.stage.id;
  },null,{timeout:60000});await frame(3);
 };
 const show=()=>page.evaluate(()=>showEditor.show);
 const enter=async(selector,value)=>{
  await page.fill(selector,String(value));await page.press(selector,'Enter');
 };
 const save=async()=>{
  const put=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/api/shows/'));
  await page.click('#btnSave');
  const response=await put;
  assert.ok(response.ok(),await response.text());
  const headers=response.request().headers();
  assert.ok(headers.authorization==='Bearer '+token);
  if(response.status()===201)assert.equal(headers['if-none-match'],'*');
  else assert.ok(headers['if-match']);
  await page.waitForFunction(()=>showEditor.ready&&!document.querySelector('#dirtyDot').classList.contains('show'));
  return (await response.json()).revision;
 };
 await page.goto(origin+'/ar/home/');
 assert.equal(await page.locator('a[href="../xr/editor/"]').count(),2);
 await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished)));
 await screenshot('home');
 await page.goto(origin+'/ar/xr/editor/#token='+token);
 await ready();
 assert.equal(new URL(page.url()).hash,'');
 assert.equal(await page.locator('#gizmoOverlay').evaluate(el=>getComputedStyle(el).pointerEvents),'none');
 await screenshot('desktop');
 await page.click('#btnDuplicate');
 const id=(await show()).id;
 await page.click('[data-pick-stage="prism-nova"]');
 await ready();
 await enter('#showTitle','镜中实验场');
 await page.click('[data-tint="#7addcb"]');
 const tint=(await show()).atmosphere.tint;
 await ready();
 assert.deepEqual(await page.evaluate(()=>showEditor.session.scene.snapshot.stageState.grade.tint),tint);
 await page.click('[data-add-asset="display-table"]');await ready();
 await page.click('[data-add-asset="shiba"]');await ready();
 const getPose=()=>page.evaluate(()=>{
  const {session,controls,selection,show}=showEditor;
  const {left,top}=document.querySelector('#output').getBoundingClientRect();
  const {x,y}=controls.handles.find(h=>h.axis==='xz');
  return {x:left+x,y:top+y,id:selection,focus:session.rig.focus.toArray(),camera:session.rig.camera.position.toArray(),
   position:show.props[0].position,at:session.scene.director.clock.time};
 });
 const before=await getPose();
 const drag=async(x,y,endX,endY)=>{
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(endX,endY,{steps:8});await page.mouse.up();
  await ready();
 };
 await drag(before.x,before.y,before.x+54,before.y-13);
 const after=await getPose();
 assert.ok(after.position[0]-before.position[0]>.1);
 assert.deepEqual(after.camera,before.camera);assert.deepEqual(after.focus,before.focus);
 await page.keyboard.press('g');await ready();
 const snapped=await show();
 assert.equal(snapped.props[0].tableId,snapped.tables[0].id);
 assert.ok(snapped.props[0].slot&&!('position' in snapped.props[0])&&!('yaw' in snapped.props[0]));
 await page.click('[data-beh="grabbable"]');await ready();
 assert.equal(await page.evaluate(()=>showEditor.session.scene.stageProps.bodies.size),1);
 await screenshot('table');
 await page.click('#inLock');
 await ready();
 assert.ok((await show()).props[0].locked);assert.ok(await page.isDisabled('#pDel'));
 await page.click('#inLock');
 await page.click('[data-select="actor-main"]');await ready();
 await screenshot('envelope');
 const anchor='[data-item="fx-follow-shaft"]';
 const from=await page.getAttribute(anchor,'data-start');
 const pin=await page.locator('[data-cue="awaken"] .cue-diamond').boundingBox();
 const lanes=await page.locator('#tlLanes').boundingBox();
 await drag(pin.x+pin.width/2,pin.y+pin.height/2,lanes.x+lanes.width*7/28,pin.y+pin.height/2);
 const moved=await show();
 assert.equal(from,'6');assert.equal(moved.timeline.awakenAtSec,7);
 assert.equal(await page.getAttribute(anchor,'data-start'),'7');
 assert.equal(moved.effects.find(f=>f.type==='follow-shaft').start,'awaken');
 assert.equal(await page.evaluate(()=>showEditor.session.scene.director.clock.time),before.at);
 await page.mouse.move(lanes.x+lanes.width*.25,lanes.y+8);await page.mouse.down();
 await page.mouse.move(lanes.x+lanes.width*.5,lanes.y+8,{steps:4});await frame();
 const preview=await page.evaluate(()=>{
  const c=showEditor.session.scene.director.clock;
  return {preview:c.previewSeekTime,time:c.time};
 });
 assert.equal(preview.time,before.at);assert.ok(Math.abs(preview.preview-14)<.05);
 await page.mouse.up();await frame();
 assert.ok(await page.evaluate(()=>{
  const c=showEditor.session.scene.director.clock;
  return c.previewSeekTime===null&&Math.abs(c.time-14)<.05;
 }));
 await page.click('[data-toggle-fx="fx-ambient-dust"]');
 await page.click('[data-toggle-fx="fx-floor-sigil"]');await ready();
 assert.equal(await page.evaluate(()=>showEditor.session.renderer.diagnosticsSnapshot().overlayDrawCalls),2);
 await page.click('[data-select="fx-particle-swarm"]');
 const stage=await page.evaluate(()=>{window.hostBefore=showEditor.session.renderer.stage;return hostBefore.id;});
 await page.selectOption('#fxMotif','orbit');await ready();
 assert.ok(stage&&await page.evaluate(()=>hostBefore===showEditor.session.renderer.stage));
 await screenshot('cues');
 await page.click('[data-select="@music"]');await page.click('#btnOpenAudioModal');
 await page.setInputFiles('#musicFile',clickTrack());
 await page.waitForFunction(()=>{
  if(!document.querySelector('#audioModal').open)return true;
  if(!document.querySelector('#btnCloseAudio').disabled)throw Error(document.querySelector('#audioProcStep').textContent);
  return false;
 });
 await ready();
 assert.equal((await show()).timeline.bpm,120);
 await page.click('[data-fit="loop"]');await ready();
 await page.click('#alignBeat');await ready();
 await page.click('[data-inter="allowWaveRipple"]');
 await page.fill('#notesInput','定格时保留星轨，桌面小狗可抓取。');
 await page.click('[data-tier="pico"]');await ready();
 const pico=await page.evaluate(()=>{
  const {session,budget}=showEditor,r=session.renderer;
  const actor=[...r.motions.values()][0];
  return {budget,quality:actor.modelQuality,scale:r.gl.canvas.width/r.gl.canvas.clientWidth,
   hdr:session.target.hdr,bloom:r.desktopOptions.bloom,clock:session.scene.director.clock.time,
   pcm:session.scene.audio.ledger.main,overlays:r.diagnosticsSnapshot().overlayDrawCalls,gl:session.gl.getError()};
 });
 assert.equal(pico.quality,'medium');assert.ok(Math.abs(pico.scale-.85)<.01);
 assert.equal(pico.bloom,false);assert.equal(pico.hdr,false);
 assert.equal(pico.gl,0);assert.equal(pico.budget.propSplats,14770);assert.equal(pico.overlays,2);
 assert.equal(pico.pcm,6144000);
 await screenshot('pico');
 for(let i=0;i<4;i++){
  await page.click('[data-add-asset="display-table"]');await ready();
 }
 const over=await page.evaluate(()=>showEditor.budget);
 assert.equal(over.picoVerdict,'block');assert.equal(over.propSplats,66922);
 assert.equal(await save(),1);
 assert.equal(await page.isDisabled('#btnPushPico'),true);
 assert.match(await page.innerText('#budgetDetail'),/60,000/);
 await screenshot('blocked');
 await page.click('#btnUndo');assert.equal((await show()).tables.length,4);
 await page.click('#btnRedo');assert.equal((await show()).tables.length,5);
 for(let i=0;i<4;i++)await page.click('#btnUndo');
 await ready();
 assert.equal((await show()).tables.length,1);
 assert.equal(await save(),2);
 const data=await show();
 assert.equal(data.interactions.allowWaveRipple,false);
 assert.ok(await page.isEnabled('#btnPushPico'));
 await page.click('#btnPushPico');
 await page.waitForFunction(()=>document.querySelector('#access').textContent==='默认首映');
 const store=await (await fetch(wifi+'/api/shows')).json();
 assert.equal(store.defaultShowId,id);
 assert.deepEqual(await (await fetch(wifi+'/api/shows/'+id)).json(),data);
 await page.click('#btnPlay');await frame(12);
 assert.ok(await page.evaluate(()=>showEditor.session.scene.director.clock.time>14));
 await page.click('#btnPlay');
 await page.goto(wifi+'/ar/xr/premiere.html?profile=v2');
 await page.waitForSelector('#enter:enabled');
 assert.equal(await page.getAttribute('#venues button:first-child','data-show'),id);
 assert.equal(await page.innerText('#title'),'镜中实验场');
 await screenshot('foyer');
 await page.click('#enter');
 await page.waitForFunction(()=>window.premiere?.scene?.snapshot?.clock.time>.1,null,{timeout:60000});
 await page.evaluate(()=>{const d=premiere.scene.director;d.playing=false;d.seek(14);});
 await frame(6);
 const result=await page.evaluate(()=>{
  const {session,scene,audio}=premiere;
  return {show:scene.blueprint,splats:session.renderer.diagnosticsSnapshot().objectSplats,
   pcm:audio.ledger.main,gl:session.gl.getError(),overlays:session.renderer.diagnosticsSnapshot().overlayDrawCalls};
 });
 assert.deepEqual(result.show,data);assert.equal(result.splats,14770);
 assert.equal(result.gl,0);assert.equal(result.overlays,2);assert.equal(result.pcm,6144000);
 await screenshot('published');
 assert.ok(ranges.length>=4&&ranges.every(r=>r.status===206&&r.range&&r.etag));
 assert.ok(!requests.some(url=>url.includes(token)));
 return {id,title:data.title,revision:data.revision,stage:data.stage.id,awaken:data.timeline.awakenAtSec,
  dx:after.position[0]-before.position[0],cameraStable:true,budgetBlocked:over.propSplats,pico,
  pcmRanges:ranges.length,requests:requests.length,matchedReadOnlyPlayback:true};
}).catch(error=>{console.error(error);process.exitCode=1;});
