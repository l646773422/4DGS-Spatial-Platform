'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');
run('upgrade-venues',async({page,origin,screenshot,frame})=>{
 const classic=process.argv.includes('--classic');
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&show=abyssal-aurora&path=direct&reflection=0&coreDepth=0'+(classic?'&classicOpt=1':''));
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.time>.13);
 const rows=[],voices=[];
 const pose=async time=>{
  await page.evaluate(time=>{
   const d=premiere.scene.director;
   d.playing=false;d.seek(time);
  },time);
  await frame(9);
  const view=await page.evaluate(async()=>{
   const {scene,session,audio}=premiere;
   const {clock,evaluated}=scene.snapshot,box=session.renderer.stage.box;
   const mesh=name=>box.A.getObjectByName(name);
   const axes=box.A.children.length&&['A','B'].map(s=>mesh('Axis Meridian'+s));
   const matrices=axes.map(q=>q?.matrix.toArray());
   let parallel=null;
   if(axes.every(Boolean)){
    const T=await import('/ar/vendor/three/build/three.module.min.js');
    const {ORBITS}=await import('/ar/xr/objects/stage/observatory-rings.js');
    const normal=axes.map((axis,i)=>new T.Vector3(-ORBITS[i][1],1,-ORBITS[i][2]).transformDirection(axis.matrix));
    parallel=normal[0].dot(normal[1]);
   }
   return {id:scene.blueprint.stage.id,t:clock.time,err:session.gl.getError(),lost:session.gl.isContextLost(),
    orbit:!!mesh('Planisphere')?.material.defines.CLASSIC_OPT,
    mix:evaluated.alignment?.mix,parallel,matrices,peak:audio.ledger.peak,
    suspended:mesh('Suspended ice')?.material.uniforms.air.value.x,sky:mesh('Auroral oval')?.material.uniforms.clock.value,
    bubbles:mesh('Release bubbles')?.visible,tide:evaluated.tide,
    wings:(mesh('Nacre wings')??mesh('Meridian sights'))?.geometry.instanceCount};
  });
  assert.ok(!view.lost&&view.err===0&&view.peak<=24*1024**2);
  if(view.id==='cyber-observatory')assert.equal(view.orbit,classic);
  assert.equal(view.wings,2);
  await screenshot(view.id+'-'+time.toFixed(2));
  rows.push(view);return view;
 };
 async function play(from,to){
  const sounds=await page.evaluate(async([from,to])=>{
   const {audio,scene}=premiere,d=scene.director,played=[],phrase=audio.phrase.bind(audio);
   audio.phrase=(buffer,pos,level,time,kind)=>{
    const name=Object.keys(audio.tones).find(k=>audio.tones[k]===buffer);
    const at=phrase(buffer,pos,level,time,kind);
    if(name)played.push({name,pos,time,at});
    return at;
   };
   d.seek(from);d.playing=true;
   const start=performance.now();
   while(d.clock.time<to){
    if(performance.now()-start>8000)throw Error('Audio stopped');
    await new Promise(requestAnimationFrame);
   }
   d.playing=false;audio.phrase=phrase;
   return played;
  },[from,to]);
  for(const event of sounds)assert.ok(event.at>0);
  voices.push(...sounds);
 }
 await pose(8.23);
 for(const t of [16,16.74,17.94,18.15,18.34]){
  const v=await pose(t);
  assert.equal(v.bubbles,t>=18);
  assert.equal(v.suspended,16);assert.equal(v.sky,16);
 }
 assert.ok((await pose(18.71)).suspended>16);
 await pose(19.5);
 await play(17.69,19.33);
 await page.evaluate(async()=>{
  const s=premiere.scene;await s.applyBlueprint((await s.library.get('cyber-observatory')).show,{restart:true});
 });
 await page.waitForFunction(()=>premiere.scene?.snapshot?.blueprint?.stage.id==='cyber-observatory');
 assert.ok((await pose(6)).parallel<.95);
 const hit=await pose(6.7),hold=await pose(7.07);
 assert.ok(hit.parallel>.99999&&hold.parallel>.99999);
 assert.deepEqual(hit.matrices,hold.matrices);
 assert.ok((await pose(8.3)).parallel<.95);
 await pose(16.5);await pose(18.7);await pose(19.94);
 await play(6.21,8.43);await play(18.2,20.7);
 assert.deepEqual(voices.map(v=>v.name),['glass','echo','bronze','bronze']);
 assert.deepEqual(voices.map(v=>v.time),[18,18.42,6.7,18.7]);
 return {voices,rows};
},{width:1280,height:720}).catch(error=>{console.error(error);process.exitCode=1;});
