'use strict';
const {run}=require('./show-browser.cjs');
const assert=require('node:assert/strict');

// Three.js counts its own objects. Also count explicit GL handle lifetimes
// on the editor's shared context, including allocations made outside Three.
function traceGL(){
 const proto=WebGL2RenderingContext.prototype;
 const balances=new WeakMap();
 window.liveResources=gl=>({...balances.get(gl)});
 for(const type of ['Texture','Buffer','VertexArray','Framebuffer','Renderbuffer','Program','Shader']){
  const create='create'+type,remove='delete'+type;
  const allocate=proto[create],release=proto[remove];
  const names=new WeakSet();
  proto[create]=function(...args){
   const resource=allocate.apply(this,args);
   if(resource){
    if(!balances.has(this))balances.set(this,{});
    const counts=balances.get(this);
    counts[type]=(counts[type]??0)+1;names.add(resource);
   }
   return resource;
  };
  proto[remove]=function(resource){
   if(resource&&names.delete(resource))balances.get(this)[type]--;
   return release.call(this,resource);
  };
 }
}

run('upgrade-soak',async({page,origin,token,frame,screenshot,file})=>{
 const fs=require('node:fs');
 const stages=['celestial-pavilion','prism-nova','abyssal-aurora','cyber-observatory','neon-arena'];
 await page.addInitScript(traceGL);
 await page.goto(origin+'/ar/xr/editor/?show=neon-arena#token='+token);
 const ready=async(id,long)=>{
  await page.waitForFunction(({id,long})=>{
   const editor=window.showEditor,problem=document.querySelector('#loading.error');
   if(problem)throw Error(problem.textContent);
   const s=editor?.session?.scene.snapshot;
   return editor?.ready&&s?.stageState?.id===id&&!!s.line.introDuration===long&&
    editor.session.renderer.diagnosticsSnapshot().stage?.ready;
  },{id,long},{timeout:60000});
 };
 const rows=[];
 async function check(id,long){
  await ready(id,long);
  const state=await page.evaluate(async long=>{
   const {session}=showEditor;
   const {renderer,gl,scene}=session,d=scene.director;
   d.playing=false;
   let error=0;
   // Visit the middle reconstruction waves on every short show. Jumping
   // straight to 13.2 leaves some material VAOs dependent on handoff timing.
   for(const t of long?[1.55,5.85,7.32,11.49,21.2,26.70]:[1.67,2.4,3.7,13.2,18.70]){
    d.seek(t);
    for(let i=0;i<6;i++)await new Promise(requestAnimationFrame);
    error|=gl.getError();
   }
   const {ledger,stage,glLost,motions}=renderer.diagnosticsSnapshot();
   return {stage:stage.id,long,t:scene.snapshot.clock.time,trackedBytes:ledger.trackedBytes,
    textures:stage.textures,geometries:stage.geometries,actorCount:motions.length,
    live:liveResources(gl),pcm:scene.audio.ledger.peak,glLost,gl:error,widgets:renderer.stage.box.widgets.stats};
  },long);
  assert.equal(state.stage,id);
  assert.ok(!state.glLost&&state.gl===0&&state.actorCount===1);
  assert.equal(state.t,long?26.7:18.7);
  assert.equal(state.widgets.draws,6);
  assert.ok(state.pcm<=24*1024*1024&&state.trackedBytes>0&&state.live.Texture>0);
  rows.push(state);
  fs.writeFileSync(file('samples.json'),JSON.stringify(rows,null,2));
  if(rows.length<=10||rows.length>=40)await screenshot(rows.length+'-'+id+(long?'-opening':'-short'));
 }
 // An inter-venue transition is the first normal use of the desktop
 // room compositor. Exercise that lazy shader before taking the baseline.
 await ready('neon-arena',false);
 for(const target of [0,1]){
  await page.evaluate(()=>showEditor.session.scene.command({action:'reality'}));
  await page.waitForFunction(target=>{
   const s=showEditor.session.scene.snapshot.stageState;
   return s.target===target&&s.house===target;
  },target,{timeout:8000});
 }
 assert.ok(await page.evaluate(()=>!!showEditor.session.target.shaders.room));
 // Prime the actor's alternate depth VAO during the first handoff.
 // The desktop and actor caches are session-scoped, so exercise both
 // lifetimes before measuring 20 further changes of each kind.
 const warm=[];
 for(const id of ['celestial-pavilion','neon-arena']){
  await page.click('[data-pick-stage="'+id+'"]');
  await ready(id,false);await frame(8);
  warm.push(await page.evaluate(()=>liveResources(showEditor.session.gl)));
 }
 // The first long opening also initializes the session's alternate actor
 // pipeline. Warm it once before measuring both directions of the swap.
 await page.click('[data-select="@opening"]');
 for(const long of [true,false]){
  await page.click('#openingEnabled');await ready('neon-arena',long);
  await page.evaluate(()=>showEditor.session.scene.director.seek(2.4));
  await frame(8);warm.push(await page.evaluate(()=>liveResources(showEditor.session.gl)));
 }
 await check('neon-arena',false);
 let long=false;
 for(let i=0;i<20;i++){
  const id=stages[i%5];
  await page.click('[data-select="@stage"]');await page.click('[data-pick-stage="'+id+'"]');
  await check(id,long);
  await page.click('[data-select="@opening"]');await page.click('#openingEnabled');
  long=!long;
  await check(id,long);
 }
 await frame();
 const summary=[];
 for(const id of stages)for(const opening of [false,true]){
  const group=rows.filter(p=>p.stage===id&&p.long===opening);
  assert.ok(group.length>=4);
  const base=group[0],last=group.at(-1),delta={};
  const variation={};
  for(const k of ['trackedBytes','textures','geometries']){
   assert.ok(base[k]>0);
   variation[k]=Math.max(...group.map(item=>Math.abs(item[k]/base[k]-1)));
   assert.ok(variation[k]<=.05,JSON.stringify({id,opening,k,base,last,variation}));
  }
  for(const name of Object.keys(base.live)){
   delta[name]=last.live[name]-base.live[name];
   assert.ok(delta[name]<=0,JSON.stringify({id,opening,name,base,last}));
  }
  summary.push({id,opening,variation,delta});
 }
 return {warm,stageSwitches:20,formSwitches:20,states:rows.length,glLost:rows.some(x=>x.glLost),
  peakPcm:Math.max(...rows.map(x=>x.pcm)),summary};
},{width:1320,height:820}).catch(e=>{console.error(e);process.exitCode=1;});
