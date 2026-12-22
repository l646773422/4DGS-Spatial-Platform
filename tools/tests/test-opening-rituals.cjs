'use strict';
// Use the production two-pass renderer, its own depth and the full simulated
// XR layer. Inspect both eyes before the callback releases the framebuffer.
const {run}=require('./show-browser.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');
const {writeFileSync}=require('node:fs');
const assert=require('node:assert/strict');
const stages=['snowfield-sunrise','steppe-horizon','dunhuang-grotto','celestial-pavilion',
 'prism-nova','abyssal-aurora','cyber-observatory','neon-arena'];
const only=process.argv.find(a=>a.startsWith('--stage='))?.slice(8);
const optimized=process.argv.includes('--optimized');
const direct=process.argv.includes('--direct');
// Identical, paused D3D11 draws can disagree by one byte even within an
// A/A pair. Use a repeatable WebGL2 backend for the reference. --device
// also exercises the native driver with the very same zero tolerance.
// An explicit ANGLE backend allows cross-checks on the same GPU. Reject
// software fallbacks so a hardware result cannot silently become a reference.
const angle=process.argv.find(a=>a.startsWith('--angle='))?.slice(8);
assert.ok(angle===undefined||['vulkan','d3d11on12'].includes(angle),'unsupported ANGLE backend');
const device=process.argv.includes('--device')||angle!==undefined;
const launch=angle?['--use-angle='+angle]:device?[]:['--use-angle=swiftshader'];
if(angle==='vulkan')launch.push('--enable-features=Vulkan','--disable-vulkan-surface');
const times=[0,1.3,2,2.6,3.4,4.8,5.75,6,6.5,8.6,8.999,9,9.001,10.4,13.5,60];

function observe(){
 const {host}=premiere,r=host.renderer,gl=host.gl,{stage}=r;
 const original=r.render,draw=stage.draw;
 let request,views,uniform;
 stage.draw=function(pass,view,...args){
  const stats=this.renderer.info.render,start=stats.calls;
  const result=draw.call(this,pass,view,...args);
  const eye=views[view.eye]??={};
  eye[pass]=stats.calls-start;
  return result;
 };
 function sample(frame,scene,fb,shot){
  const {clock,stageState:s,ritualStage}=scene,{box}=stage;
  const mesh=n=>box.A.getObjectByName(n);
  const us=n=>mesh(n)?.material?.uniforms;
  const refs=new Set();
  for(const root of [box.A,box.C])root.traverse(o=>{
   const entry=o.material?.uniforms?.uRitual;
   if(entry)refs.add(entry);
  });
  const current=[...refs][0];
  if(refs.size!==1||uniform&&current!==uniform)throw Error('ritual uniform duplicated or replaced');
  uniform=current;
  const deck=us('Deck'),lamps=us('Amber haze'),water=us('Pavilion reflection bounds');
  const bridge=mesh('Bridge'),edge=mesh('Edge');
  const flame=box.C.getObjectByName('Oil flames');
  const wick=flame?.material.uniforms.wick;
  if(flame&&wick!==deck.wick)throw Error('flame and lamp pool diverged');
  if(lamps&&(!water||water.dimmer!==lamps.dimmer||water.wick!==lamps.wick))throw Error('reflection field diverged');
  const data={t:clock.time,id:s.id,stage:stage.id,ritualStage:ritualStage??null,enabled:box.experiments.ritual,
   vector:current.value.toArray(),views,programs:stage.renderer.info.programs.length,
   calls:stage.diagnostics().calls,ready:stage.warmed,quality:s.quality,level:s.adaptive.level,
   built:s.built,house:s.house,zones:s.zones,cues:s.theatreCues??null,light:s.light,age:s.solarAge,
   disabled:Object.keys(scene.evaluated.effects).filter(k=>!scene.evaluated.effects[k].intensity),
   actor:r.motionFrames[0]?.actor.metrics.contentId,actorLight:r.motionFrames[0]?.animation?.stageLight?.strength,
   frame:r.motionFrames[0]?.actor.metrics.currentFrame,
   passage:deck?.passage?.value.toArray(),wick:wick&&[...wick.value].filter((_,i)=>i%4===3),
   lampMean:deck?.uLampMean?.value,frontShaft:box.C.getObjectByName('Sun shaft · front')?.visible,
   gilding:deck?.gilding?.value,dimmers:lamps&&[...lamps.dimmer.value],shaft:mesh('Sun shaft · back')?.visible,
   beams:mesh('Prism shafts')?.count,curtains:mesh('Auroral oval')?.geometry.drawRange.count,
   gridOrder:mesh('Grid')?.renderOrder,headOrder:mesh('MovingHeads')?.renderOrder,
   bridgeScan:s.id==='prism-nova'&&clock.time===3.4?{
    rebuilt:[edge,bridge].every(o=>o.visible&&o.material.customProgramCacheKey().endsWith('-rebuild')),
    edgeFirst:edge.renderOrder===bridge.renderOrder&&edge.material.id<bridge.material.id
   }:undefined,
   heads:mesh('Arena spotlights')?.geometry.instanceCount,
   axis:mesh('Axis MeridianA')?.matrix.toArray(),lost:gl.isContextLost(),borrowed:stage.borrowing};
  if(shot){
   const {framebufferWidth:w,framebufferHeight:h}=frame;
   const previous=gl.getParameter(gl.FRAMEBUFFER_BINDING),bytes=new Uint8Array(w*h*4);
   gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
   gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
   gl.bindFramebuffer(gl.FRAMEBUFFER,previous);
   const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
   const ctx=canvas.getContext('2d'),image=ctx.createImageData(w,h);
   for(let j=0;j<h;j++)image.data.set(bytes.subarray(j*w*4,(j+1)*w*4),(h-j-1)*w*4);
   ctx.putImageData(image,0,0);data.png=canvas.toDataURL().split(',')[1];
   if(shot==='raw'){
    // Compare the original RGBA bytes, including alpha and both viewport edges.
    let binary='';
    for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384));
    data.raw=btoa(binary);
    data.width=w;data.height=h;
    data.split=frame.views[1].viewport.x;
    const ext=gl.getExtension('WEBGL_debug_renderer_info');
    data.renderer=ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER);
   }
  }
  data.error=gl.getError();return data;
 }
 r.render=function(frame,scene,fb){
  views={};
  const result=original.call(this,frame,scene,fb);
  if(request&&!--request.n){
   const job=request;request=null;
   try{job.resolve(sample(frame,scene,fb,job.shot));}catch(e){job.reject(e);}
  }
  return result;
 };
 window.ritualFrame=({time,n,shot})=>new Promise((resolve,reject)=>{
  if(time!=null){
   const d=premiere.scene.director;d.playing=false;d.seek(time);
  }
  request={resolve,reject,n,shot};
 });
}

function compare(a,b,frame){
 const {width:w,height:h,split}=frame;
 assert.ok(w>split&&split>0&&h>0);
 assert.equal(a.length,w*h*4);assert.equal(b.length,a.length);
 const changed=[0,0],examples=[];
 for(let i=0;i<a.length;i++)if(a[i]!==b[i]){
  const x=(i>>2)%w,y=Math.floor(i/4/w);
  changed[Number(x>=split)]++;
  if(examples.length<5)examples.push([x,y,i%4,a[i],b[i]]);
 }
 return {left:split*h,right:(w-split)*h,changed,examples};
}

run('opening-rituals',async({page,origin,static:offline,save,file})=>{
 // Software rendering a full-resolution stereoscopic reality transition
 // (including the local Latin sequence) can take over thirty seconds.
 if(!device)page.setDefaultTimeout(180000);
 await page.addInitScript(mockXR);
 const rows=[],exact=[];
 const observeAt=(time,n=7,shot=false)=>page.evaluate(args=>ritualFrame(args),{time,n,shot});
 const zeros=[0,0,0,0];
 async function take(id,enabled){
  const entry=id==='celestial-pavilion'||id==='prism-nova'?offline:origin;
  await page.goto(entry+'/ar/xr/premiere.html?profile=v2&show='+id+(direct?'':'&xrQuality=clear')+
   '&stageOpt='+Number(optimized)+'&ritual='+Number(enabled));
  await page.waitForSelector('#vrOnly:visible');
  const local=id==='snowfield-sunrise'&&process.env.LATIN_GSSEQ;
  if(local){
   // Preflight runs on the UI thread and does not require a compositor frame.
   const poll=device?{}:{polling:100};
   await page.waitForFunction(()=>window.premiere?.preflight&&!document.querySelector('#localSeqInput').disabled,null,poll);
   await page.setInputFiles('#localSeqInput',process.env.LATIN_GSSEQ);
   await page.waitForFunction(()=>premiere.preflight?.castValue==='file',null,poll);
  }
  await page.evaluate(()=>{fakeXR.scaleFramebuffer=true;});
  await page.click('#enter');
  await page.waitForFunction(()=>premiere.scene?.canPerform&&premiere.host.renderer?.stage?.primed,null,{timeout:90000});
  await page.evaluate(()=>premiere.scene.boot);
  await page.evaluate(observe);
  const natural=stages.indexOf(id)<3;
  if(natural){
   await page.waitForFunction(()=>premiere.scene.standby&&premiere.scene.standbyClock>.55);
   const waiting=await observeAt(null);
   assert.equal(waiting.ritualStage,null);assert.deepEqual(waiting.vector,zeros);
   await page.evaluate(()=>{
    const s=premiere.scene;
    s.command({action:'snap'});
    if(s.standby)throw Error('plaque ignored');
    s.director.playing=false;s.director.seek(.05);
   });
   const click=await observeAt(null,1);
   assert.equal(click.t,.05);assert.deepEqual(click.vector,zeros);
   await page.waitForFunction(()=>!premiere.scene.snapshot.opening);
  }
  await page.waitForFunction(()=>premiere.scene.snapshot.stageState.house===1);
  const frames=[];
  let raw;
  for(const t of times){
   const {png,raw:bytes,...data}=await observeAt(t,t===13.5?18:8,t===13.5?'raw':true);
   writeFileSync(file(id+'-'+Number(enabled)+'-'+t+'.png'),Buffer.from(png,'base64'));
   if(bytes)raw=Buffer.from(bytes,'base64');
   frames.push(data);rows.push(data);
   assert.equal(data.t,natural?t:Math.min(28,t));
   assert.equal(data.id,id);assert.equal(data.stage,id);
   assert.equal(data.ritualStage,id,'source: '+id);
   assert.equal(data.enabled,enabled);
   if(t===13.5&&local)assert.equal(data.actor,'local-file-sequence');
   if(t===13.5&&id==='prism-nova')assert.ok(data.gridOrder<data.headOrder,'stable depth tie at lamp mounts');
   if(t===3.4&&id==='prism-nova')assert.deepEqual(data.bridgeScan,{rebuilt:true,edgeFirst:true},
    'preserve the authored bridge scan over its emissive edge');
   if(t===13.5){
    if(device)assert.doesNotMatch(data.renderer,/SwiftShader|llvmpipe|Microsoft Basic Render Driver|WARP/i);
    else assert.match(data.renderer,/SwiftShader/i);
    if(angle==='vulkan')assert.match(data.renderer,/Vulkan/i);
    if(angle==='d3d11on12')assert.match(data.renderer,/Direct3D11on12/i);
   }
   assert.ok(data.ready&&!data.error&&!data.borrowed&&!data.lost);
   assert.deepEqual(Object.keys(data.views),['left','right']);
   if(!enabled||!t||t>=8.999)assert.deepEqual(data.vector,zeros);
   if(!natural)assert.equal(data.cues,null);
   if(data.wick){
    assert.equal(data.wick.length,12);assert.ok(data.wick[0]>.78);
    if(t<=2)assert.deepEqual(data.wick.slice(1),Array(11).fill(0));
    if(t>=5.75&&enabled)assert.ok(data.wick.every(x=>x>.78),'wick handover '+t);
   }
  }
  save('frames',rows);
  const at=frames.find(r=>r.t===3.4);
  assert.equal(at.vector.some(Boolean),enabled);
  for(const frame of [await observeAt(3.4),await observeAt(null),await observeAt(13.5),await observeAt(3.4)]){
   assert.deepEqual(frame.vector,frame.t===3.4?at.vector:zeros);
   if(frame.t===3.4)assert.deepEqual(frame.wick,at.wick);
  }
  await page.evaluate(()=>premiere.scene.command({action:'comfort'}));
  assert.deepEqual((await observeAt(null)).vector,zeros);
  await page.evaluate(()=>premiere.scene.command({action:'comfort'}));
  assert.deepEqual((await observeAt(null)).vector,at.vector);
  await page.evaluate(()=>premiere.scene.command({action:'reality'}));
  await page.waitForFunction(()=>!premiere.scene.isInVr&&premiere.scene.snapshot.stageState.house===0);
  const mr=await observeAt(null);assert.deepEqual(mr.vector,zeros);
  assert.equal(mr.ritualStage,null);
  // Short classical shows can still render their authored foreground
  // particles in the room. Compare those draws with the unmodified show.
  if(natural)assert.equal(mr.calls,0);
  await page.evaluate(()=>premiere.scene.command({action:'reality'}));
  await page.waitForFunction(()=>premiere.scene.snapshot.stageState.house===1);
  assert.deepEqual((await observeAt(null)).vector,at.vector);
  await page.evaluate(()=>premiere.scene.replay());
  // The mock XR scheduler can submit many more Latin frames than software
  // GL can render. Drain the queued replay before navigating to the next cast.
  const replay=await observeAt(null,2,!device&&!!local);
  assert.deepEqual(replay.vector,zeros);
  if(natural)assert.equal(replay.ritualStage,null);
  const g=await page.evaluate(async()=>{const g=premiere.preflight.generation;await fakeXR.session.end();return g;});
  await page.waitForSelector('#foyer:visible');
  await page.waitForFunction(g=>premiere.preflight?.generation>g,g);
  const report=await page.evaluate(()=>premiere.report());
  assert.deepEqual(report.errors,[]);
  return {raw,frames,mr};
 }
 for(const id of only?only.split(','):stages){
  assert.ok(stages.includes(id));
  const a=await take(id,false),b=await take(id,true);
  assert.deepEqual(b.mr.views,a.mr.views);
  const frame=b.frames.find(row=>row.t===13.5);
  exact.push({id,...compare(a.raw,b.raw,frame)});
  save('exact',exact);
  for(let i=0;i<times.length;i++){
   const base=a.frames[i],trial=b.frames[i];
   for(const k of ['views','calls','quality','level','built','house','zones','cues','light','age','disabled','passage',
    'shaft','gilding','beams','curtains','heads','width','height','split','renderer','actor'])
    assert.deepEqual(trial[k],base[k],id+' '+times[i]+'s '+k);
   if(trial.t===13.5)assert.equal(trial.frame,base.frame);
   if(id==='dunhuang-grotto'){
    assert.equal(trial.lampMean,trial.wick.reduce((sum,x)=>sum+x,0)/12);
    assert.equal(trial.shaft,trial.frontShaft);
    if(trial.t===8.6)assert.equal(trial.shaft,true);
    if(trial.age>=7.5)assert.equal(trial.shaft,false);
   }
   if(i&&trial.t>=2&&trial.t<=9)assert.equal(trial.programs,b.frames[0].programs,id+' cold link at '+trial.t);
   if(trial.t>=9)for(const k of ['wick','dimmers','axis','actorLight'])assert.deepEqual(trial[k],base[k]);
   if(trial.t===3.4){
    if(id==='steppe-horizon')assert.ok(trial.actorLight>base.actorLight*2&&trial.shaft===false);
    if(id==='dunhuang-grotto')assert.deepEqual(trial.wick.map(x=>x>0),Array.from({length:12},(_,j)=>j<6));
    if(id==='celestial-pavilion')assert.ok(trial.dimmers.length===18&&trial.dimmers.some((x,j)=>x!==base.dimmers[j]));
    if(id==='cyber-observatory')assert.notDeepEqual(trial.axis,base.axis);
    if(id==='neon-arena')assert.equal(trial.heads,16);
    if(id==='prism-nova')assert.equal(trial.beams,4);
    if(id==='abyssal-aurora')assert.equal(trial.curtains,Infinity);
   }
  }
  console.log(id,'13.5 s',exact.at(-1));
 }
 // Finish both eyes on every stage even if the native driver drifted.
 // No channel, viewpoint, edge pixel or non-zero difference is excluded.
 assert.deepEqual(exact.filter(r=>r.changed[0]||r.changed[1]),[],'13.5 s changed RGBA bytes');
 return {exact,times,optimized,direct,device,angle,frames:rows.length};
},undefined,launch).catch(e=>{console.error(e);process.exitCode=1;});
