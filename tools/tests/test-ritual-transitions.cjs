'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');

// The server owns a disposable library. Save a real same-id override even
// though the authored cues and timing themselves still look built-in.
run('ritual-transitions',async({page,origin,static:offline,token,frame,save})=>{
 const id='prism-nova',path=origin+'/api/shows/'+id;
 const source=await fetch(path),show=await source.json();
 const result=await fetch(path,{method:'PUT',headers:{Authorization:'Bearer '+token,
  'If-Match':source.headers.get('ETag')},body:JSON.stringify({...show,title:'玻璃穹顶'})});
 assert.ok(result.ok);
 const copy={...show,id:'copy-for-audition'};
 const saved=await fetch(origin+'/api/shows/'+copy.id,{method:'PUT',headers:{Authorization:'Bearer '+token,
  'If-None-Match':'*'},body:JSON.stringify(copy)});
 assert.ok(saved.ok);
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&all=1&show=celestial-pavilion&ritual=1');
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.canPerform&&premiere.session?.renderer.stage?.primed);
 await page.evaluate(()=>premiere.scene.boot);
 const samples=[];
 async function verify(label,id,active,intro=0){
  await page.waitForFunction(id=>{
   const {scene,session}=premiere;
   return scene?.blueprint?.id===id&&scene.stageStatus==='ready'&&
    !scene.switching&&!scene.applying&&session?.renderer.stage?.primed;
  },id,{timeout:60000});
  await page.evaluate(()=>{const d=premiere.scene.director;d.playing=false;d.seek(3.4);});
  await frame(6);
  const state=await page.evaluate(()=>{
   const {scene,session}=premiere,{stage}=session.renderer;
   let value;
   stage.box.A.traverse(o=>{value??=o.material?.uniforms?.uRitual?.value;});
   const {blueprint,ritualStage,clock,line}=scene.snapshot;
   return {id:blueprint.id,stage:stage.id,eligibility:ritualStage,vector:value.toArray(),
    intro:line.introDuration,t:clock.time,change:scene.lastChange,error:session.gl.getError(),lost:session.gl.isContextLost()};
  });
  samples.push({label,...state});save('samples',samples);
  assert.deepEqual([state.id,state.t,state.eligibility,state.intro,state.error,state.lost],
   [id,3.4,active?id:null,intro,0,false],label);
  assert.equal(state.vector.some(Boolean),active,label);
  if(active)assert.equal(state.stage,id);
 }
 await verify('original','celestial-pavilion',true);
 // Even a library original handed directly to the editor is ineligible.
 const inEditor=await page.evaluate(()=>{
  const scene=premiere.scene,{blueprint,editor}=scene;
  try{
   scene.editor=true;
   scene.setBlueprint(blueprint);
   return scene.ritualStage;
  }finally{
   scene.editor=editor;
   scene.setBlueprint(blueprint);
  }
 });
 assert.equal(inEditor,null);
 await page.evaluate(async()=>{
  const scene=premiere.scene,hot=structuredClone(scene.blueprint);
  hot.atmosphere.lightIntensity=.83;
  await scene.applyBlueprint(hot);
 });
 await verify('edited in place','celestial-pavilion',false);
 assert.equal(samples.at(-1).change,'hot');
 const replace=async id=>page.evaluate(async id=>{
  const scene=premiere.scene;
  const {show}=await scene.library.get(id);
  await scene.applyBlueprint(show);
 },id);
 await replace('celestial-pavilion');
 await verify('live library restore','celestial-pavilion',true);
 await page.evaluate(()=>premiere.scene.nextShow());
 await verify('saved override',id,false);
 await page.evaluate(()=>premiere.scene.nextShow());
 await verify('next original','abyssal-aurora',true);
 await replace(copy.id);
 await verify('saved copy',copy.id,false);
 for(const [variant,duration] of [['default',20],['codex',24]]){
  await page.evaluate(async variant=>{
   const scene=premiere.scene,show=structuredClone(scene.blueprint);
   show.opening={enabled:true,variant};
   await scene.applyBlueprint(show,{restart:true});
  },variant);
  await verify('long '+variant,copy.id,false,duration);
 }
 await replace('neon-arena');
 await verify('short after long','neon-arena',true);
 await page.evaluate(async()=>{
  const scene=premiere.scene,show=structuredClone(scene.blueprint);
  show.entryMode='spotlight-reveal';
  await scene.applyBlueprint(show,{restart:true});
 });
 await verify('custom entry','neon-arena',false);

 // Select the lower tier explicitly for this functional test only. The
 // same stage sets must obey the director's existing effect restrictions.
 await page.goto(offline+'/ar/xr/premiere.html?profile=v2&show=prism-nova&ritual=1&stageOpt=1');
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.canPerform&&premiere.session?.renderer.stage?.primed);
 await page.evaluate(()=>premiere.scene.boot);
 const low=[];
 for(const id of ['prism-nova','abyssal-aurora','neon-arena','steppe-horizon']){
  if(id!=='prism-nova')await replace(id);
  await page.evaluate(()=>{premiere.scene.director.quality='lite';});
  await verify('explicit lite '+id,id,true);
  const row=await page.evaluate(()=>{
   const {stageState:s}=premiere.scene.snapshot;
   const scene=premiere.session.renderer.stage.box.A;
   const mesh=name=>scene.getObjectByName(name);
   return {id:s.id,quality:s.quality,beams:s.effects.beams,shafts:mesh('Prism shafts')?.count,
    fabric:mesh('Auroral oval')?.geometry.drawRange.count,fog:mesh('Sunken fog')?.visible,
    cones:mesh('Arena light shafts')?.visible,spots:mesh('Stage light pools')?.visible,
    sun:mesh('Sun shaft · back')?.visible};
  });
  low.push(row);save('low',low);
  assert.equal(row.quality,'lite');assert.equal(row.beams,false);
  const vector=samples.at(-1).vector;
  if(id==='prism-nova'){assert.equal(row.shafts,2);assert.deepEqual(vector.slice(2),[0,0]);}
  if(id==='abyssal-aurora'){assert.equal(row.fabric,12*(335+310));assert.equal(row.fog,false);}
  if(id==='neon-arena')assert.deepEqual([row.cones,row.spots],[false,false]);
  if(id==='steppe-horizon'){assert.equal(row.sun,false);assert.equal(vector[3],0);}
 }
 return {scenarios:samples.length,inEditor,low};
}).catch(e=>{console.error(e);process.exitCode=1;});
