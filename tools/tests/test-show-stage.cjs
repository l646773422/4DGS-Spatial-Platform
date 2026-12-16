'use strict';
const {run}=require('./show-browser.cjs');
const assert=require('node:assert/strict');
run('upgrade-stage',async({page,origin,frame,screenshot})=>{
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&show=celestial-pavilion&reflection=0&coreDepth=0');
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.time>.12);
 const stages={
  'celestial-pavilion':[4.95,6.7,8.3,16.7,18.16,18.72,20.38,23,24.73,27.39,27.94],
  'prism-nova':[8.12,16.7,18.13,18.26,18.34,20.37]
 };
 const rows=[];
 for(const [id,times] of Object.entries(stages)){
  await page.evaluate(async id=>{
   const s=premiere.scene;
   if(s.blueprint.id!==id)await s.applyBlueprint((await s.library.get(id)).show,{restart:true});
   s.director.playing=false;
  },id);
  await page.waitForFunction(id=>premiere.scene?.snapshot?.blueprint?.id===id&&premiere.scene.stageStatus==='ready',id);
  for(const time of times){
   await page.evaluate(time=>premiere.scene.director.seek(time),time);
   await frame(8);
   await screenshot(id+'-'+time.toFixed(2));
   const row=await page.evaluate(()=>{
    const {scene,session}=premiere,view=scene.snapshot,stage=view.stageState;
    const {A}=session.renderer.stage.box;
    const uniform=(name,key)=>A.getObjectByName(name)?.material.uniforms[key]?.value;
    return {id:scene.blueprint.id,t:view.clock.time,clip:view.clock.actorClipTime,level:stage.adaptive.level,
     moves:stage.actions,water:stage.waterArc,lamps:stage.lamp,hold:stage.hold,
     swarm:view.evaluated.effects['particle-swarm'].density,
     prism:uniform('Wing prisms','prism')?.toArray(),
     lost:session.gl.isContextLost(),error:session.gl.getError()};
   });
   assert.equal(row.error,0);assert.equal(row.lost,false);assert.ok(Math.abs(row.t-time)<.001);
   rows.push(row);
  }
 }
 const sample=(id,t)=>rows.find(r=>r.id.startsWith(id)&&Math.abs(r.t-t)<.001);
 assert.equal(sample('cel',16.7).swarm,0);
 assert.equal(sample('cel',16.7).hold,1);
 assert.equal(sample('cel',8.3).water[2],0);
 assert.ok(sample('cel',20.38).water[2]>.1);
 assert.ok(sample('cel',18.72).lamps[0]>sample('cel',18.72).lamps[1]);
 assert.equal(sample('prism',18.13).prism[2],0);
 assert.ok(sample('prism',18.26).prism[2]>.75);
 return {rows};
},{width:1200,height:720}).catch(e=>{console.error(e);process.exitCode=1;});
