'use strict';
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {run}=require('./show-browser.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');

run('premiere-blueprints',async({origin,wifi,token,page,screenshot,frame,ranges})=>{
 const api=async(path,method='GET',body,headers={})=>{
  const response=await fetch(origin+'/api/'+path,{method,headers:{Authorization:'Bearer '+token,...headers},body});
  const value=await response.json();
  assert.ok(response.ok,JSON.stringify(value));
  return value;
 };
 const custom=await api('shows/celestial-pavilion');
 custom.id='studio-live';custom.title='夜航 · 第一幕';
 custom.tables=[{id:'t',position:[1,0,.6],yaw:.35,appear:0,dissolve:'end'}];
 const prop={assetId:'shiba',scale:1,appear:0,dissolve:'end'};
 custom.props=[{...prop,id:'pet',behavior:'grabbable',tableId:'t',slot:{x:.1,z:0,yaw:0}},
  {...prop,id:'deco',behavior:'decor',tableId:null,position:[-1,.3,.8],yaw:.2,scale:1.5,
   decorMotion:{floatAmp:.12,spinSpeed:1}}];
 for(const effect of custom.effects)effect.enabled=true;
 custom.effects.find(f=>f.type==='lotus-relic').position=[.45,.96,1.5];
 const pcm=Buffer.alloc(18*192000);
 for(let i=0;i<pcm.length;i+=4){
  const s=Math.round(1800*Math.sin(2*Math.PI*220*i/192000));
  pcm.writeInt16LE(s,i);pcm.writeInt16LE(s,i+2);
 }
 const meta={sampleRate:48000,channels:2,bpm:120,durationSec:18,originalName:'pulse.wav',firstDownbeatSec:0,
  bytes:pcm.length,sha256:createHash('sha256').update(pcm).digest('hex')};
 const track=await api('local-media/audio','POST',pcm,{'X-Track-Meta':encodeURIComponent(JSON.stringify(meta))});
 custom.audio={...custom.audio,source:{kind:'local-media',mediaId:track.id},fit:'loop'};
 await api('shows/'+custom.id,'PUT',JSON.stringify(custom),{'If-None-Match':'*'});
 await api('show-default','PUT',JSON.stringify({id:custom.id}));
 const url='/ar/xr/premiere.html?profile=v2';
 await page.goto(wifi+url);
 await page.waitForSelector('#enter:enabled');
 const list=await page.locator('#venues button').evaluateAll(items=>items.map(b=>b.dataset.show));
 const {STAGES}=await import('../../ar/xr/show-blueprint.js');
 assert.equal(list.length,Object.keys(STAGES).length+1);
 assert.ok(list.includes('neon-arena'));
 assert.equal(list[0],custom.id);
 assert.equal(await page.locator('#title').innerText(),custom.title);
 await screenshot('foyer');
 const ready=async id=>page.waitForFunction(id=>{
  if(window.premiere&&!premiere.scene&&!document.querySelector('#notice').hidden&&!document.querySelector('#enter').disabled)
   throw Error(document.querySelector('#notice').textContent);
  const s=window.premiere?.scene;
  return s?.snapshot?.blueprint?.id===id&&!s.applying&&!s.switching&&(s.snapshot.clock.time>.1||s.standby&&s.canPerform);
 },id,{timeout:60000});
 await page.click('#enter');await ready(custom.id);
 const probe=async()=>page.evaluate(()=>{
  const {scene,session,audio}=premiere,d=scene.director,s=scene.snapshot;
  const {objectSplats,objectAtlasSplats,objectSorts,overlayDrawCalls,stage,glLost}=session.renderer.diagnosticsSnapshot();
  return {id:scene.blueprint.id,stage:stage.id,ready:stage.ready,glLost,gl:session.gl.getError(),clock:s.clock.time,
   source:s.clock.source,level:d.adaptive.level,objectSplats,objectAtlasSplats,objectSorts,overlayDrawCalls,
   windows:audio.track?.windows?.blocks.size,pcm:audio.ledger.main,props:s.instances.length,tables:s.tables.length,
   colliderCount:scene.physics.world.colliders.len(),bodyCount:scene.physics.world.bodies.len()};
 });
 const audio=await probe();
 assert.equal(audio.source,'audio');assert.equal(audio.windows,2);assert.equal(audio.pcm,6144000);
 await page.evaluate(()=>{const d=premiere.scene.director;d.playing=false;d.seek(10);});
 await frame(5);await screenshot('custom');
 const actual=await probe();
 assert.deepEqual([actual.tables,actual.props,actual.objectSplats,actual.objectAtlasSplats],[1,2,16502,14770]);
 assert.equal(actual.overlayDrawCalls,2);
 assert.equal(actual.bodyCount,2);
 assert.equal(actual.gl,0);assert.equal(actual.glLost,false);assert.ok(actual.objectSorts<=1);
 const pivotError=await page.evaluate(async()=>{
  const {point}=await import('/ar/spatial/math.js');
  const {scene,session}=premiere;
  const {posesData}=session.renderer.objects;
  const items=[...scene.snapshot.tables,...scene.snapshot.instances];
  return Math.max(...items.map((item,index)=>{
   const view=point(posesData.subarray(index*32,index*32+16),item.asset.pivot);
   const position=point(session.rig.camera.matrixWorld.elements,view);
   const {x,y,z}=item.body?.translation()??{};
   const expected=item.fixedPose?.slice(12,15)??[x,y,z];
   return Math.hypot(...position.map((x,i)=>x-expected[i]));
  }));
 });
 assert.ok(pivotError<1e-5,'Object and collider pivots differ by '+pivotError+' m');
 const hit=await page.evaluate(async()=>{
  const {Vector3}=await import('/ar/vendor/three/build/three.module.min.js');
  const item=premiere.scene.grabTargets.find(row=>row.id==='pet');
  const p=new Vector3(...item.position).project(premiere.session.rig.camera);
  return [(1+p.x)*innerWidth/2,(1-p.y)*innerHeight/2];
 });
 await page.mouse.move(...hit);await page.mouse.down();
 await page.mouse.move(hit[0]-50,hit[1]-90,{steps:9});await frame(4);
 assert.equal(await page.evaluate(()=>premiere.scene.stageProps.bodies.get('pet').state),'held');
 await page.mouse.up();await frame(3);
 assert.equal(await page.evaluate(()=>premiere.scene.stageProps.bodies.get('pet').stats.throws),1);
 const reset=await page.evaluate(()=>{
  const scene=premiere.scene,body=scene.stageProps.bodies.get('pet');
  scene.replay();
  return {pos:body.body.translation(),home:body.home,sleep:body.body.isSleeping()};
 });
 assert.ok(reset.sleep&&Math.hypot(...['x','y','z'].map((k,i)=>reset.pos[k]-reset.home[i]))<1e-5);
 const stages=[],cameras=[];
 for(const id of list.slice(1)){
  await page.evaluate(()=>premiere.scene.command({action:'venue'}));await ready(id);
  if(await page.evaluate(()=>premiere.scene.standby)){
   await page.evaluate(()=>premiere.scene.command({action:'snap'}));
   await page.waitForFunction(()=>!premiere.scene.standby&&premiere.scene.snapshot.clock.time>.1);
  }
  await page.evaluate(()=>{const d=premiere.scene.director;d.playing=false;d.seek(13.2);});
  await frame(5);
  const info=await probe();
  assert.equal(info.stage,id);assert.equal(info.gl,0);assert.equal(info.glLost,false);
  assert.equal(info.objectAtlasSplats,0);assert.equal(info.ready,true);
  assert.equal(await page.locator('#current').getAttribute('data-stage'),id);
  assert.equal(await page.locator('#camera').count(),0);
  cameras.push(await page.evaluate(()=>premiere.session.rig.camera.position.toArray()));
  stages.push(info.stage);await screenshot(id);
 }
 const {seatForStage}=await import('../../ar/xr/premiere/viewing-zone.js');
 assert.deepEqual(cameras,stages.map(id=>[...seatForStage(id).seat]));
 await page.evaluate(()=>premiere.scene.command({action:'exit'}));
 await page.waitForSelector('#enter:enabled');
 await page.addInitScript(mockXR);
 await page.goto(origin+url+'&show='+custom.id);await page.click('#enter');await ready(custom.id);
 const measure=()=>page.evaluate(async()=>{
  const s=premiere.scene,d=s.director,renderer=premiere.host.renderer;
  d.playing=false;d.seek(10);
  const samples=[];
  for(let i=0;i<32;i++){
   fakeXR.viewerYaw+=.006;
   const previous=renderer.propLayer;
   for(let tick=0;renderer.propLayer===previous;tick++){
    if(tick>60)throw Error('Stereo frames stalled');
    await new Promise(r=>requestAnimationFrame(r));
   }
   const stats=renderer.diagnosticsSnapshot();
   samples.push({sorts:stats.objectSorts,ms:stats.objectSortMs,overlays:stats.overlayDrawCalls});
  }
  const sorted=samples.map(row=>row.ms).sort((a,b)=>a-b);
  return {sortMs:samples.map(sample=>Number(sample.ms.toFixed(3))),sortP95Ms:sorted[Math.ceil(sorted.length*.95)-1],sorts:Math.max(...samples.map(x=>x.sorts)),eyes:premiere.diagnostics.current.lastRenderedViews,
   overlays:samples.at(-1).overlays,gl:fakeXR.layer.gl.getError(),errors:premiere.diagnostics.current.errors,
   budget:premiere.report().picoBudget,center:s.snapshot.stageRoot.center,decorY:s.snapshot.evaluated.props[1].position[1]};
 });
 const xr=await measure();
 assert.equal(xr.gl,0);assert.equal(xr.eyes,2);assert.deepEqual(xr.errors,[]);
 assert.ok(xr.sortP95Ms<=1.5,'Prop sort p95 exceeded 1.5 ms '+JSON.stringify(xr));
 assert.equal(xr.sorts,1);assert.equal(xr.overlays,2);assert.equal(xr.decorY,.3);
 assert.equal(xr.budget.maxObjectSplats,16502);assert.equal(xr.budget.maxSortsPerFrame,1);
 assert.equal(xr.budget.maxOverlayDrawsPerEye,2);assert.equal(xr.budget.peakStreamPcmBytes,6144000);
 assert.ok(xr.budget.sortSamples>0&&Number.isFinite(xr.budget.sortP95Ms));
 await page.evaluate(async()=>{
  const scene=premiere.scene,show=structuredClone(scene.blueprint);
  for(const [i,x] of [-2.4,-1.1,2.4].entries()){
   show.tables.push({...show.tables[0],id:'table-'+i,position:[x,0,0]});
   if(i!==1)show.props.push({...show.props[1],id:'statue-'+i,position:[x,.75,0]});
  }
  await scene.applyBlueprint(show);
 });
 const nearlyFull=await measure();
 assert.equal(nearlyFull.budget.maxObjectSplats,59080);
 assert.equal(nearlyFull.gl,0);assert.equal(nearlyFull.eyes,2);assert.deepEqual(nearlyFull.errors,[]);
 assert.equal(nearlyFull.sorts,1);assert.equal(nearlyFull.budget.maxSortsPerFrame,1);
 assert.ok(nearlyFull.sortP95Ms<=1.5,'59,080 splats exceeded 1.5 ms '+JSON.stringify(nearlyFull));
 assert.ok(ranges.length>=4&&ranges.every(r=>r.status===206&&r.etag&&r.range));
 return {stages,cameras,pivotError,actual,xr,nearlyFull,rangeCount:ranges.length};
}).catch(error=>{console.error(error);process.exitCode=1;});
