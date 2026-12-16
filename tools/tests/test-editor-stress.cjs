'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');

run('editor-stress',async({page,origin,token,frame,screenshot})=>{
 await page.goto(origin+'/ar/xr/editor/#token='+token);
 const ready=async()=>{
  await page.waitForFunction(()=>{
   const el=document.querySelector('#loading.error');
   if(el)throw Error(el.textContent);
   const e=window.showEditor;
   return e?.ready&&e.session.scene.snapshot?.blueprint?.stage.id===e.show.stage.id&&
    e.session.renderer.diagnosticsSnapshot().stage?.ready;
  },null,{timeout:60000});
  await frame(5);
 };
 await ready();
 await page.evaluate(()=>{
  const {scene}=showEditor.session,load=scene.media.loadStage;
  window.stageLoads=0;
  scene.media.loadStage=function(...args){window.stageLoads++;return load.apply(this,args);};
 });
 const sample=async name=>page.evaluate(name=>{
  const {renderer,gl,scene}=showEditor.session;
  const {ledger,stage,glLost,objectSplats,objectAtlasSplats,motions}=renderer.diagnosticsSnapshot();
  return {name,stage:stage.id,trackedBytes:ledger.trackedBytes,textures:stage.textures,geometries:stage.geometries,
   objectSplats,objectAtlasSplats,glLost,gl:gl.getError(),stageLoads,actors:motions.length,
   clock:scene.director.clock.time,colliders:scene.physics.world.colliders.len(),bodies:scene.physics.world.bodies.len()};
 },name);
 const baseline=await sample('baseline'),checkpoints=[baseline];
 for(const k of ['trackedBytes','textures','geometries'])assert.ok(baseline[k]>0,k+' not measured');
 const check=point=>{
  assert.equal(point.glLost,false);assert.equal(point.gl,0);assert.equal(point.actors,1);
  assert.equal(point.clock,baseline.clock);
 };
 const compare=async name=>{
  const point=await sample(name);
  check(point);
  assert.equal(point.stage,baseline.stage);
  for(const k of ['objectSplats','objectAtlasSplats','colliders','bodies'])assert.equal(point[k],baseline[k],k);
  for(const k of ['trackedBytes','textures','geometries']){
   const ratio=point[k]/baseline[k];
   assert.ok(Math.abs(ratio-1)<=.05,k+' '+JSON.stringify({baseline,point}));
  }
  checkpoints.push(point);
 };
 const stages=['prism-nova','abyssal-aurora','cyber-observatory','celestial-pavilion'];
 for(let i=0;i<20;i++){
  const id=stages[i%stages.length];
  await page.click('[data-pick-stage="'+id+'"]');
  await ready();
  const point=await sample('switch-'+(i+1));
  assert.equal(point.stage,id);
  check(point);
  if((i+1)%4===0)await compare('switch-'+(i+1));
 }
 assert.equal(checkpoints.at(-1).stageLoads,20);
 const assets=['shiba','jake','yes_hand','kunkun','squirtle'];
 for(let i=0;i<20;i++){
  const asset=assets[i%assets.length];
  await page.click('[data-add-asset="'+asset+'"]');
  await ready();
  if(i%2===0){
   await page.click('[data-beh="grabbable"]');await ready();
  }
  const added=await sample('add');
  check(added);assert.ok(added.objectSplats>0&&added.objectAtlasSplats>0);
  assert.equal(added.bodies,baseline.bodies+(i%2===0?1:0));
  await page.click('#pDel');
  await ready();
  await compare('remove-'+(i+1));
 }
 await page.click('[data-select="@stage"]');
 await page.click('[data-pick-stage="prism-nova"]');await ready();
 await page.click('[data-pick-stage="celestial-pavilion"]');await ready();
 const pre=await sample('before burst');
 for(let group=0;group<5;group++){
  const results=await page.evaluate(()=>{
   const ids=[];
   for(let j=0;j<10;j++){
    for(const button of ['btnUndo','btnRedo']){
     document.getElementById(button).click();ids.push(showEditor.show.stage.id);
    }
   }
   return ids;
  });
  assert.deepEqual(results,Array.from({length:20},(_,k)=>k%2?'celestial-pavilion':'prism-nova'));
  await ready();await compare('history-'+((group+1)*10));
 }
 assert.equal(checkpoints.at(-1).stageLoads,pre.stageLoads,'Undo burst caused redundant stage reloads');
 await screenshot('after');
 const final=checkpoints.at(-1);
 return {stageSwitches:20,addRemovePairs:20,undoRedoPairs:50,baseline,final,
  measurements:checkpoints.length,worstDrift:Object.fromEntries(['trackedBytes','textures','geometries'].map(k=>
   [k,Math.max(...checkpoints.map(s=>Math.abs(1-s[k]/baseline[k])))]))};
},{width:1280,height:800}).catch(error=>{console.error(error);process.exitCode=1;});
