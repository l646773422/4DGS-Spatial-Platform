'use strict';
const {run}=require('./show-browser.cjs');
const assert=require('node:assert/strict');
run('upgrade-flight',async({origin,page,frame,screenshot})=>{
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&show=celestial-pavilion');
 await page.click('#enter');
 await page.waitForFunction(()=>window.premiere?.scene?.snapshot?.clock.time>.05);
 const rows=await page.evaluate(async()=>{
  const rows=[];
  for(let i=0;i<1200;i++){
   await new Promise(r=>requestAnimationFrame(r));
   const s=premiere.scene.snapshot;
   rows.push({t:s.clock.time,origin:!!s.interaction.origin,hit:!!s.interaction.core,
    actor:s.clock.actorClipTime,star:s.evaluated.effects['star-core'].intensity,flight:s.evaluated.flight});
   if(s.clock.time>6.1)break;
  }
  return rows;
 });
 const flight=rows.filter(r=>r.t>=3.45&&r.t<=4.5);
 assert.ok(flight.length>=3&&flight.every(r=>r.origin&&!r.hit&&r.star>.99));
 assert.ok(rows.some(r=>r.t>4.5&&r.flight?.ripple>0));
 assert.ok(rows.at(-1).actor>0);
 const details=[];
 for(const mode of ['auto',2,3.4,'replay','off']){
  await page.evaluate(async mode=>{
   const s=premiere.scene;
   s.replay();s.director.playing=false;
   if(mode==='off'){
    const show=structuredClone(s.blueprint);
    show.effects.find(f=>f.type==='star-core').enabled=false;
    await s.applyBlueprint(show);
   }
   if(typeof mode==='number'){s.director.seek(mode);s.command({action:'ignite'});}
  },mode);
  const start=typeof mode==='number'?mode:3.45;
  const end=Math.min(4.5,start+1.2);
  for(const t of mode==='auto'?[1.5,3.3,3.45,3.8,4.15,4.5,4.75,6]:[start,(start+end)/2,end,end+.12]){
   await page.evaluate(t=>premiere.scene.director.seek(t),t);
   await frame(4);
   const row=await page.evaluate(()=>{
    const s=premiere.scene.snapshot;
    return {t:s.clock.time,flight:s.evaluated.flight,hit:!!s.interaction.core,origin:!!s.interaction.origin,
     gl:premiere.session.gl.getError(),ignited:s.interaction.ignitedAt};
   });
   assert.equal(row.gl,0);assert.ok(Math.abs(row.t-t)<.001);
   if(mode==='off'||t===6)assert.ok(!row.flight&&!row.hit&&!row.origin);
   else{
    assert.equal(row.ignited,typeof mode==='number'?mode:null);
    assert.equal(row.flight.landing,end);assert.equal(row.hit,t<start);
    assert.ok(row.origin);
   }
   if(mode==='auto'||t===end||t===(start+end)/2)await screenshot(mode+'-'+t.toFixed(2));
   details.push({mode,...row});
  }
 }
 return {continuousSamples:rows.length,inFlight:flight.length,details};
},{width:1280,height:720}).catch(e=>{console.error(e);process.exitCode=1});
