'use strict';
const {run}=require('../studio-test.cjs');
const assert=require('node:assert/strict');
const stage=process.argv[2]||'celestial-pavilion';
run('v2-art-'+stage,async({page,origin,pixels,save})=>{
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&stage='+stage);
 await page.click('#enter');
 await page.waitForFunction(()=>{
  if(premiere.host.phase==='idle'&&!document.querySelector('#enter').disabled)throw Error(document.querySelector('#notice').textContent);
  return premiere.scene?.snapshot?.clock.time>.1;
 },null,{timeout:45000});
 const states=[];
 for(const [shot,positions] of [[0,[.75,3.2,5.5,6.28,8.5,12.85,16.65,18.55,22.4,26.97]],[1,[9,14.6,23]],[2,[7.65,16.54,22.25]]]){
  for(const time of positions){
   const info=await page.evaluate(async({shot,time})=>{
    const {scene,session,audio}=premiere,d=scene.director;
    session.rig.cut(shot);d.playing=false;d.seek(time);
    for(let i=0;i<9;i++)await new Promise(resolve=>requestAnimationFrame(resolve));
    const {clock,stageState:s}=scene.snapshot;
    const {ledger,stage}=session.renderer.diagnosticsSnapshot();
    return {shot,time,clock,grade:s.grade,active:s.opticsV2,stage:stage.id,ledger,pcm:audio.ledger,draws:stage.calls,triangles:stage.triangles,
     lights:session.renderer.stage.box.wrapParticles,gl:session.gl.getError()};
   },{shot,time});
   states.push(info);assert.equal(info.gl,0);assert.equal(info.stage,stage);assert.equal(time,info.clock.time);
   if(time===16.65){assert.ok(Math.abs(info.grade.exposure-.22)<.001);assert.equal(info.grade.rimBoost,1.85);}
   await pixels(shot+'-'+time);
  }
 }
 save('art',states);console.log('PASS',stage,states.length,states.at(-1).ledger);
},{viewport:{width:1920,height:1080}}).catch(e=>{console.error(e);process.exitCode=1});
