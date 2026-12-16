'use strict';
// One page, one GL context, one audio context. Run the short lifecycle check
// with --probe before the full real-time test. Only the latter qualifies.
const {run}=require('../studio-test.cjs');
const fs=require('node:fs'),assert=require('node:assert/strict');
const probe=process.argv.includes('--probe');
const ids=['celestial-pavilion','prism-nova','abyssal-aurora','cyber-observatory'];

function instruments(trace){
 const gl=WebGL2RenderingContext.prototype,counts={},created={},peaks={};
 let contexts=0,lost=0;
 const calls=new Map();
 for(const name of ['Texture','Framebuffer','Renderbuffer','Program','Shader','Buffer','VertexArray','Sampler','Query','TransformFeedback']){
  const live=new WeakMap(),create=gl['create'+name],free=gl['delete'+name];
  counts[name]=created[name]=peaks[name]=0;
  gl['create'+name]=function(...args){
   const item=create.apply(this,args);
   if(item){
    const id=name+'-'+(++created[name]);
    live.set(item,id);
    if(trace)calls.set(id,Error().stack);
    peaks[name]=Math.max(peaks[name],++counts[name]);
   }
   return item;
  };
  gl['delete'+name]=function(item){
   if(trace)calls.delete(live.get(item));
   if(live.delete(item))counts[name]--;
   return free.call(this,item);
  };
 }
 const original=HTMLCanvasElement.prototype.getContext,seen=new WeakSet();
 HTMLCanvasElement.prototype.getContext=function(kind,...args){
  const result=original.call(this,kind,...args);
  if(kind==='webgl2'&&result&&!seen.has(result)){
   seen.add(result);contexts++;
   this.addEventListener('webglcontextlost',()=>lost++);
  }
  return result;
 };
 window.glStats=()=>({traces:Object.fromEntries(calls),counts:{...counts},created:{...created},peaks:{...peaks},lost,contexts});
}
async function exercise({probe,ids}){
 const {session,scene,audio}=premiere,{gl,renderer}=session,errors=[],rows=[];
 const began=performance.now(),wall=[],steady=[],drawn=[];
 let previous=null,lastRendered,lastSteady=false,active=true,lastCount=session.frameId;
 let glChecks=0,peakGpu=0,peakLoad=0,peakPcm=0;
 const guard=(ok,msg)=>{if(!ok)throw Error(msg);};
 function sample(){
  const ledger=renderer.diagnosticsSnapshot().ledger,pcm=audio.ledger;
  peakGpu=Math.max(peakGpu,ledger.trackedBytes);
  peakLoad=Math.max(peakLoad,ledger.loadPeakEstimate);
  peakPcm=Math.max(peakPcm,pcm.peak);
  const e=gl.getError();glChecks++;
  if(e||gl.isContextLost())errors.push([session.frameId,e,gl.isContextLost()]);
  return {ledger,pcm};
 }
 function tick(t){
  if(!active)return;
  if(previous!=null)wall.push(t-previous);
  previous=t;
  if(session.frameId!==lastCount){
   const s=scene.snapshot?.clock;
   const stable=s?.playing&&s.time>10.5&&s.time<26.2&&!scene.venueChange;
   if(lastRendered!=null){
    drawn.push(t-lastRendered);
    if(stable&&lastSteady)steady.push(t-lastRendered);
   }
   lastRendered=t;lastSteady=stable;lastCount=session.frameId;
   if(lastCount%30===0)sample();
  }else lastSteady=false;
  requestAnimationFrame(tick);
 }
 requestAnimationFrame(tick);
 const frame=()=>new Promise(r=>requestAnimationFrame(r));
 const wait=async(predicate,timeout=6000)=>{
  const limit=performance.now()+timeout;
  do{
   await frame();
   guard(session===premiere.session&&!errors.length&&!document.hidden,'Session interrupted '+JSON.stringify(errors));
   guard(performance.now()<limit,'Timeout '+predicate+' at '+scene.director?.clock.time);
  }while(!predicate());
 };
 const until=async t=>wait(()=>scene.snapshot.clock.time>=t,16000);
 const hold=async ms=>{const when=performance.now()+ms;await wait(()=>performance.now()>=when);};
 const action=(name,params)=>scene.command({action:name,...params});
 const elapsed=()=>Math.round(performance.now()-began);
 const summary=values=>{
  const a=values.slice().sort((a,b)=>a-b),n=a.length;
  return {n,p95:a[Math.ceil(n*.95)-1],p99:a[Math.ceil(n*.99)-1],max:a.at(-1),over50:a.filter(x=>x>50).length};
 };
 // A cold load has different VAOs from a venue reached through the closing
 // transition. Exercise all four once, then run 30 minutes of like-for-like
 // changes. The cold lap stays in the timing, errors and memory measurements.
 for(let i=0;probe?i<12:i<4||elapsed()-rows[3].elapsed<1800000;i++){
  const stage=ids[i%4],start=elapsed(),index=session.frameId;
  if(i){
   action('venue');
   await wait(()=>!scene.venueChange&&scene.stageConfig.id===stage&&scene.snapshot.clock.time>.05,90000);
  }
  guard(scene.stageConfig.id===stage,'Wrong stage');
  const changeMs=elapsed()-start,d=scene.director;
  action('ignite',{position:scene.core});
  guard(scene.ignitedAt!=null,'No ignition');
  if(probe)d.seek(8.8);
  await until(9);
  action('play');await hold(probe?60:220);
  const pause=d.clock.time;
  d.clock.preview(16.5);await frame();await frame();
  guard(d.clock.time===pause&&scene.snapshot.clock.hold,'Preview drift');
  d.clock.commitPreview(9);await hold(150);
  const physics={bodies:scene.physics.world.bodies.len(),colliders:scene.physics.world.colliders.len()};
  const early=sample();
  action('play');await until(9.04);
  action('mute');action('comfort');action('palm');action('lens');
  await hold(probe?100:610);
  for(const id of ['lens','palm','comfort','mute'])action(id);
  if(probe)d.seek(12.2);
  await until(12.31);
  guard(scene.petal,'Missing petal');
  action('petal',{position:scene.petal});guard(scene.pickedAt!=null,'No hit');
  action('sandbox');await wait(()=>scene.relic?.state==='ready');
  const position=scene.relic.position;
  action('grab',{position});await frame();action('hold',{position});
  await hold(75);action('throw',{ray:{direction:[0,-.36,-.93]}});
  await hold(probe?400:1500);
  const impacts={...scene.relic.stats};
  guard(impacts.throws===1&&impacts.grabs===1,'Relic stalled');
  action('sandbox');
  guard(scene.physics.world.bodies.len()===physics.bodies&&scene.physics.world.colliders.len()===physics.colliders,'Physics leak');
  action('wave',{position});guard(scene.lastCue?.kind==='wave','Unquantized hit');
  action('reality');await wait(()=>d.reveal===0);action('reality');await wait(()=>d.reveal===1);
  if(probe)d.seek(21);
  await until(21.25);action('snap',{position});guard(scene.lastCue?.kind==='snap','Snap interrupted');
  if(probe)d.seek(27.9);
  await until(27.999);await wait(()=>scene.snapshot.clock.ended);
  // Compare after the same completed performance and gestures at every venue.
  // Both sort buffers for all FTC chunks have now been used, even on lap one.
  d.playing=false;d.seek(9);await hold(230);window.gc?.();await frame();
  const actor=[...renderer.motions.values()][0].renderer;
  const check={...sample(),actor:actor.getMemoryLedger(false),resources:glStats().counts,
   heap:performance.memory.usedJSHeapSize,earlyBytes:early.ledger.trackedBytes};
  guard(check.pcm.slots===8&&check.pcm.main>0&&check.pcm.impulse>0,'Missing bank');
  const row={i,stage,initialLap:i<4,stampVaos:actor.optics.stampVaos.size,elapsed:elapsed(),changeMs,frames:session.frameId-index,impacts,...physics,...check};
  rows.push(row);await progress(row);
 }
 active=false;
 sample();
 action('exit');await holdExit();
 async function holdExit(){
  await new Promise(r=>setTimeout(r,420));window.gc?.();await frame();
 }
 const final=glStats();
 const releaseError=gl.getError();if(releaseError)errors.push(['exit',releaseError]);
 return {platform:'Chrome desktop HDR 1920 × 1080',probe,clickToStartMs:began-window.launchAt,durationMs:rows.at(-1).elapsed,afterWarmupMs:rows.at(-1).elapsed-rows[3].elapsed,frames:session.frameId,
  errors,glChecks,peakGpu,peakLoad,peakPcm,wall:summary(wall),rendered:summary(drawn),steady:summary(steady),
  final,after:audio.ledger,rows};
}
function verify(r){
 assert.ok(r.probe?r.rows.length===12:r.afterWarmupMs>=1800000&&r.rows.length>=16);
 assert.equal(r.final.lost,0);assert.equal(r.final.contexts,1);
 assert.ok(r.peakGpu<=215*1048576&&r.peakPcm<=24*1048576&&r.glChecks>r.frames/40);
 assert.deepEqual(r.errors,[]);
 assert.equal(r.after.main+r.after.impulse+r.after.stingers+r.after.voices,0);
 for(const id of ids){
  const rows=r.rows.filter(row=>row.stage===id);
  const first=rows[0],viaSwitch=rows[1];
  for(const row of rows.slice(1)){
   assert.equal(row.pcm.total,first.pcm.total);
   assert.equal(row.ledger.trackedBytes,first.ledger.trackedBytes);
   assert.deepEqual(row.resources,viaSwitch.resources);
   assert.equal(row.stampVaos,viaSwitch.stampVaos);
   assert.equal(row.bodies,first.bodies);
   assert.equal(row.colliders,first.colliders);
  }
  if(!probe)assert.ok(rows.at(-1).heap<rows[1].heap+16*1048576,'Retained heap '+id);
 }
 assert.deepEqual(Object.values(r.final.counts).filter(Boolean),[]);
}
run(probe?'lifecycle':'endurance',async({page,origin,file,save})=>{
 fs.writeFileSync(file('checkpoints.jsonl'),'');
 await page.addInitScript(instruments,process.argv.includes('--trace'));
 await page.exposeFunction('progress',r=>{
  fs.appendFileSync(file('checkpoints.jsonl'),JSON.stringify(r)+'\n');
  console.log(r.i,r.stage,r.elapsed,r.ledger.trackedBytes,r.pcm.total,r.heap,...Object.values(r.resources));
 });
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2');
 await page.evaluate(()=>document.getElementById('enter').addEventListener('click',()=>{window.launchAt=performance.now();},{capture:true,once:true}));
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.time>.1,null,{timeout:75000});
 const report=await page.evaluate(exercise,{probe,ids});
 report.browser=page.context().browser().version();
 save('endurance',report);
 console.log({...report,rows:report.rows.length});
 verify(report);
},{viewport:{width:1920,height:1080},args:['--enable-precise-memory-info','--js-flags=--expose-gc']})
.catch(e=>{console.error(e);process.exitCode=1});

