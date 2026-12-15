// Recheck stable resolves at independent paused actor times and view angles.
// Keep both PNGs and timing on any mismatch. The reference is the FIRST
// completed show frame after a reversed reconstruction, without settling.
const assert=require('node:assert/strict');
const {run}=require('./studio-test.cjs');
run('m5-pause',async({page,open,frames,save,check})=>{
 await open('stage=celestial-pavilion&path=float&tier=high');
 await page.keyboard.press('h');
 const samples=[];
 for(let i=0;i<12;i++){
  await page.evaluate(i=>{
   const d=studio.session.scene.director;
   studio.rig.cut(i%5);d.playing=true;
  },i);
  await frames(15+i%5);
  await page.keyboard.press('Space');
  const item=await page.evaluate(async()=>{
   const s=studio.session,d=s.scene.director,canvas=s.gl.canvas;
   if(d.playing||d.reveal!==1)throw Error('Not paused and fully revealed');
   const start=d.clock.time;
   const frame=()=>new Promise(requestAnimationFrame);
   d.target=0;
   while(d.reveal>.36)await frame();
   d.target=1;
   while(d.reveal<1)await frame();
   const shot=()=>({frame:s.frameId,clock:d.clock.time,actor:s.renderer.renderScene.actorTime,url:canvas.toDataURL()});
   const reused=s.reusedFrames??0;
   const a=shot();
   await frame();await frame();
   const b=shot();
   for(let j=0;j<8;j++)await frame();
   const c=shot();
   const stable=[a,b,c].every(v=>v.clock===start&&v.actor===start&&v.url===a.url);
   if(stable)for(const v of [a,b,c])delete v.url;
   return {stable,start,a,b,c,reused:(s.reusedFrames??0)-reused};
  });
  samples.push({...item,camera:i%5+1});save('paused',samples);
  assert.ok(item.stable&&item.a.frame<item.b.frame&&item.b.frame<item.c.frame,'Paused image changed at round '+i);
  assert.ok(item.reused>=8,'The settled position was submitted again');
  await check();
 }
 const changes=[];
 const current=()=>page.evaluate(()=>{
  const s=studio.session;
  return {frame:s.frameId,submitted:s.renderer.renderTime,reused:s.reusedFrames,
    video:s.gl.canvas.toDataURL(),time:s.scene.director.clock.time};
 });
 let previous=await current();
 async function change(label,action,expectedDifference=true){
  await action();
  await frames(8);
  const next=await current();
  assert.ok(next.submitted>previous.submitted,label+' did not redraw');
  assert.equal(next.time,previous.time,label+' advanced the actor');
  const changed=next.video!==previous.video;
  if(expectedDifference)assert.ok(changed,label+' did not change the displayed frame');
  changes.push({label,changed,frame:next.frame,at:next.time});
  previous=next;
 }
 await change('camera',()=>page.evaluate(()=>studio.rig.cut(0)));
 await change('lighting',()=>page.evaluate(()=>{studio.session.scene.director.light=.36;}));
 await change('FXAA',()=>page.evaluate(()=>document.getElementById('fxaa').click()));
 await change('Bloom',()=>page.evaluate(()=>document.getElementById('bloom').click()));
 await change('resize',()=>page.setViewportSize({width:1100,height:708}));
 await change('lens on',()=>page.keyboard.press('x'));
 await change('lens off',()=>page.keyboard.press('x'));
 await change('direct',()=>page.evaluate(()=>{studio.session.scene.director.accumulation='direct';}),false);
 await change('lite',()=>page.evaluate(()=>{
  const e=document.getElementById('quality');e.value='lite';e.dispatchEvent(new Event('change'));
 }));
 await change('new stage',()=>page.evaluate(()=>studio.select('prism-nova')));
 await page.keyboard.press('Space');
 await frames(10);
 assert.ok((await current()).time>previous.time);
 save('changes',changes);await check();
 console.log('PASS 12 paused reversals, 5 views, three byte-identical PNGs per pose, 10 invalidations and resume');
},{viewport:{width:1280,height:720}}).catch(e=>{console.error(e);process.exitCode=1;});
