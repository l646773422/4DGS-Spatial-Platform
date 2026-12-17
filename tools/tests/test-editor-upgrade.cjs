'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');
const {clickTrack,artwork}=require('./editor-fixtures.cjs');

run('upgrade-editor',async({page,origin,wifi,token,frame,screenshot})=>{
 const ready=async()=>{
  await page.waitForFunction(()=>{
   const e=window.showEditor,issue=document.querySelector('#loading.error');
   if(issue)throw Error(issue.textContent);
   return e?.ready&&e.session.scene.snapshot?.blueprint?.stage.id===e.show.stage.id;
  },null,{timeout:60000});
  await frame(3);
 };
 const value=()=>page.evaluate(()=>showEditor.show);
 const click=async selector=>{await page.click(selector);await ready();};
 const select=async (selector,v)=>{await page.selectOption(selector,v);await ready();};
 const field=async(selector,v)=>{
  await page.fill(selector,String(v));await page.press(selector,'Tab');await ready();
 };
 const drag=async(x,y,u,v)=>{
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(u,v,{steps:7});
  await page.mouse.up();await ready();
 };
 const assertLayout=async()=>{
  const issues=await page.evaluate(()=>{
   const errors=[];
   for(const sel of ['#inspectorBody','#authoring','.tl-transport','.workbench','.panel-left .panel-header']){
    const e=document.querySelector(sel);
    if(e.scrollWidth>e.clientWidth+2)errors.push([sel,e.scrollWidth,e.clientWidth]);
   }
   const keys=['.tl-track-label','.tl-lane'].map(selector=>[...document.querySelectorAll(selector)]
    .filter(e=>e.clientHeight).map(e=>e.getBoundingClientRect().top));
   if(keys[0].length!==keys[1].length||keys[0].some((v,i)=>Math.abs(v-keys[1][i])>1))errors.push(keys);
   return errors;
  });
  assert.deepEqual(issues,[]);
 };
 await page.goto(origin+'/ar/xr/editor/#token='+token);
 await ready();await click('#btnDuplicate');
 await click('[data-select="@opening"]');
 assert.equal(await page.innerText('#cueTag'),'未启用');
 assert.equal(await page.locator('.audio-clip').count(),1);
 await click('#openingEnabled');
 assert.equal(await page.innerText('#cueTag'),'1.25 s');
 assert.equal(await page.innerText('#tcDur'),'00:42.00');
 await select('#entryMode','blackout-drop');
 await field('#openingTitle','流光');await field('#openingSubtitle','序曲');
 await field('#artistName','舞者');await field('#artistTags','水袖、独舞');
 await field('#pageTitle0','启程');await field('#pageBody0','灯起，水面荡开。');
 await field('#pageTitle1','夜景');await field('#pageBody1','远灯再次亮起。');
 for(let i=0;i<5;i++)await page.fill('#radar'+i,String(21+i*14));
 await click('#setRadar');
 const image=await artwork(page);
 await page.setInputFiles('#titleLogoFile',image);
 await page.waitForFunction(()=>showEditor.show.opening.logo);
 await ready();
 const logo=(await value()).opening.logo;
 for(const id of ['portrait','signature','still0','still1'])await select('#'+id,logo);
 await click('[data-jump="13.4"]');
 await page.evaluate(()=>{document.querySelector('#inspectorBody').scrollTop=0;});
 await frame(5);
 await assertLayout();await screenshot('artist');
 await click('[data-jump="17.2"]');
 await screenshot('logo');
 const tour=await value();
 assert.deepEqual(tour.opening.artist.radar,[21,35,49,63,77]);
 assert.deepEqual(tour.opening.artist.tags,['水袖','独舞']);
 assert.equal(tour.opening.pages[1].image,logo);
 assert.equal(tour.opening.pages[0].body,'灯起，水面荡开。');
 assert.equal(await page.locator('.audio-clip').count(),3);
 assert.equal(await page.innerText('#cueTag'),'1.85 s');
 assert.equal(await page.innerText('#introTag'),'18.15 s');
 await click('[data-select="@music"]');
 for(const [i,id] of ['introTrackUpload','transitionCueUpload','btnOpenAudioModal'].entries()){
  await page.click('#'+id);
  await page.setInputFiles('#musicFile',{...clickTrack(),name:['引子.wav','钟.wav','舞曲.wav'][i]});
  await page.waitForFunction(()=>{
   if(!document.querySelector('#audioModal').open)return true;
   if(!document.querySelector('#btnCloseAudio').disabled)throw Error(document.querySelector('#audioProcStep').textContent);
   return false;
  });
  await ready();
 }
 await click('[data-fit="loop"]');
 const {audio}=await value();
 assert.equal(new Set([audio.introTrack.mediaId,audio.transitionCue.mediaId,audio.mainTrack.mediaId]).size,3);
 await assertLayout();await screenshot('tracks');
 await click('[data-select="@actions"]');
 await click('[data-marker="cue-lift"][data-take="second"]');
 assert.ok(Math.abs(await page.evaluate(()=>showEditor.session.scene.director.clock.time)-32.7)<.01);
 await click('#addAction');
 await select('#actionKind','sleeve');await select('#actionSide','right');await select('#actionTake','second');
 await field('#clipTime',1.125);await field('#actionDuration',.38);
 await click('#rebindAction');
 const cue=(await value()).actionCues.at(-1);
 assert.deepEqual([cue.kind,cue.side,cue.take,cue.actorClipTime,cue.duration],['sleeve','right','second',1.125,.38]);
 assert.match(cue.sourceSha256,/^[0-9a-f]{64}$/);
 await click('#lockMarker');assert.ok(await page.isDisabled('#clipTime'));
 await assertLayout();await screenshot('actions');
 await click('[data-select="@curves"]');
 const lane='[data-curve="particleDensity"]';
 const area=await page.locator(lane+' .curve-plot').boundingBox();
 const point=(time,v)=>[area.x+time/42*area.width,area.y+(1-v/2)*area.height];
 await page.mouse.dblclick(...point(28.26,1.4));await ready();
 const key=(await value()).curves.particleDensity.at(-1);
 assert.equal(key.at,14.25);
 const dot=await page.locator('[data-key="'+key.id+'"]').boundingBox();
 await drag(dot.x+dot.width/2,dot.y+dot.height/2,...point(29.14,.6));
 const edited=(await value()).curves.particleDensity.at(-1);
 assert.equal(edited.at,15.125);
 assert.ok(Math.abs(edited.value-.6)<.08);
 await field('#keyTime','release+0.375');await field('#keyValue',1.55);
 await select('#keyInterpolation','step');
 await field('#keyTime','release');
 assert.equal((await value()).curves.particleDensity.at(-1).at,'release+0.375');
 assert.ok(await page.locator('#toast.error').count());
 await click('#lockMarker');
 assert.ok(await page.isDisabled('#keyValue'));
 await assertLayout();
 await page.waitForFunction(()=>getComputedStyle(document.querySelector('#toast')).opacity==='0');
 await screenshot('curves');
 await click('[data-curve-tab="lightIntensity"]');
 await field('#keyValue',.78);await select('#keyInterpolation','linear');
 assert.equal((await value()).curves.lightIntensity[0].value,.78);
 await click('[data-select="@widgets"]');
 await assertLayout();await screenshot('palette');
 const types=['halo-ring','basketball-hoop','balloon-cluster','top-light-rig','crystal-shards','scoreboard'];
 for(const type of types){
  await click('[data-select="@widgets"]');
  await click('[data-add-widget="'+type+'"]');
 }
 await click('#btnCamReset');
 await field('#widgetTimer',25);await field('#widgety',1.42);await field('#widgetx',-.84);
 await page.locator('#widgetColor').evaluate(el=>{
  el.value='#63dccb';el.dispatchEvent(new Event('input'));el.dispatchEvent(new Event('change'));
 });
 await ready();
 const handle=await page.evaluate(()=>{
  const h=showEditor.controls.handles.find(v=>v.axis==='x');
  const r=document.querySelector('#output').getBoundingClientRect();
  return [h.x+r.left,h.y+r.top];
 });
 await drag(...handle,handle[0]+28,handle[1]);
 const board=(await value()).widgets.at(-1);
 assert.equal(board.position[1],1.42);assert.ok(board.position[0]>-.84);
 assert.equal(board.countdown,25);assert.ok(board.color[1]>.8&&board.color[0]<.4);
 const budget=await page.evaluate(()=>showEditor.budget);
 assert.deepEqual([budget.widgetDraws,budget.widgetTriangles,budget.propSplats],[6,1756,0]);
 await assertLayout();await screenshot('widget');
 await click('[data-tier="pico"]');
 const probe=()=>page.evaluate(()=>{
  const {session}=showEditor,{scene,renderer,gl,target}=session,s=scene.snapshot;
  return {optics:s.stageState.opticsV2,bloom:renderer.desktopOptions.bloom,hdr:target.hdr,
   path:s.stageState.accumulation,stage:s.stageState.id,gl:gl.getError(),lost:gl.isContextLost(),
   pcm:scene.audio.ledger.peak,artwork:scene.artwork.size,remaining:s.evaluated.widgets.at(-1).remaining};
 });
 const pico=await probe();
 assert.equal(pico.path,'direct');assert.ok(!pico.bloom&&!pico.hdr&&!pico.optics.coreDepth&&!pico.optics.reflection);
 await click('#previewMirror');await frame(9);
 const mirror=await probe();
 assert.ok(mirror.optics.reflection&&!mirror.optics.coreDepth);
 await screenshot('mirror');
 for(const w of [1024,1280,1920]){
  await page.setViewportSize({width:w,height:w===1024?720:960});await frame(4);await assertLayout();
  if(w===1024)await screenshot('compact');
 }
 const put=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/api/shows/'));
 await page.click('#btnSave');assert.equal((await put).status(),201);
 await page.waitForFunction(()=>showEditor.ready&&showEditor.show.revision===1);
 const saved=await value();
 await page.reload();await ready();
 assert.deepEqual(await value(),saved);
 await click('[data-select="@curves"]');
 await page.evaluate(()=>showEditor.session.scene.director.seek(32.5));
 await frame(6);
 const restored=await probe();
 for(const report of [pico,mirror,restored]){
  assert.equal(report.gl,0);assert.ok(!report.lost&&report.pcm<=24*1024*1024);assert.equal(report.artwork,1);
 }
 assert.equal(restored.remaining,7);
 assert.equal((await (await fetch(wifi+'/api/shows/'+saved.id)).json()).opening.logo,logo);
 return {revision:saved.revision,cue,edited,board,budget,pico,mirror,restored};
},{width:1536,height:960}).catch(e=>{console.error(e);process.exitCode=1;});
