'use strict';
// A real headset browser tab with the desktop drawing path. No XR layer or pose.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {pico}=require('./pico.cjs');
const portable=process.argv.includes('--portable');
const visibilityTest=portable&&process.argv.includes('--visibility');
const base=portable?path.resolve(__dirname,'../../../test-results/lumina-v2/n4/unpacked'):undefined;
async function completeShow(){
 const {session,scene,audio}=premiere,{gl,renderer}=session,d=scene.director;
 const start=session.frameId,began=performance.now(),frames=[],events=[];
 const voice=audio.trackVoice,actions=[[1.5,'ignite'],[12.85,'petal'],[19.1,'wave'],[22.45,'snap']];
 const visibility=[],changes=[],stalls=[];
 const onVisibility=()=>visibility.push([performance.now()-began,document.visibilityState,audio.ctx.state,d.clock.time]);
 document.addEventListener('visibilitychange',onVisibility);audio.ctx.addEventListener('statechange',onVisibility);
 let last,interrupted=false,peak=0,previous=voice;
 do{
  const stamp=await new Promise(r=>requestAnimationFrame(r));
  const {time:t,events:hits}=scene.snapshot.clock;
  if(performance.now()-began>45000||gl.isContextLost()||premiere.session!==session)throw Error('Browser playback stopped');
  if(last!==undefined)frames.push([t,stamp-last]);
  if(frames.length%35===0)peak=Math.max(peak,renderer.diagnosticsSnapshot().ledger.trackedBytes);
  if(last!==undefined&&stamp-last>50)stalls.push([t,stamp-last,document.visibilityState,audio.ctx.state]);
  if(audio.trackVoice!==previous){
   changes.push([t,d.clock.running,scene.snapshot.clock.source,document.visibilityState,audio.ctx.state]);
   previous=audio.trackVoice;
   if(t<27.95)interrupted=true;
  }
  last=stamp;
  if(actions.length&&t>=actions[0][0]){
   const [,action]=actions.shift();scene.command({action,position:scene.core??scene.petal??[0,1.4,2]});
  }

  events.push(...hits.map(e=>({at:e.at,kind:e.kind,observed:t})));
 }while(!d.clock.ended);
 const stats=rows=>{
  const deltas=rows.map(v=>v[1]).sort((a,b)=>a-b);
  return {count:rows.length,p95:deltas[Math.ceil(deltas.length*.95)-1],max:deltas.at(-1)};
 };
 const full=stats(frames);
 document.removeEventListener('visibilitychange',onVisibility);audio.ctx.removeEventListener('statechange',onVisibility);
 return {stage:scene.stageConfig.id,visibility,changes,stalls,width:gl.drawingBufferWidth,height:gl.drawingBufferHeight,
  elapsed:performance.now()-began,frames:session.frameId-start,time:d.clock.time,p95:full.p95,
  full,steady:stats(frames.filter(([t])=>t>10.5&&t<26.2)),events,peak,
  ledger:renderer.diagnosticsSnapshot().ledger,pcm:audio.ledger,
  active:!!voice&&!interrupted,gl:gl.getError(),lost:gl.isContextLost()};
}
pico('http://localhost:18768/ar/xr/premiere.html?profile=v2&reflection=0&coreDepth=0&detailPbr=0',async({page,output})=>{
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
 await page.waitForSelector('#enter:enabled');
 await page.evaluate(()=>{
  const c=document.getElementById('output'),s=Math.min(devicePixelRatio,2);
  c.style.width=Math.ceil(960/s)+'px';c.style.height=Math.ceil(540/s)+'px';
  const a=premiere.audio,ensure=a.ensureContext.bind(a);
  a.ensureContext=()=>{
   const fresh=!a.ctx,ctx=ensure();
   if(fresh){
    const out=ctx.createGain();out.gain.value=.0001;
    a.compressor.disconnect();a.compressor.connect(out);out.connect(ctx.destination);
   }
   return ctx;
  };
 });
 const rows=[];
 let version,wakeLock;
 if(portable){
  // Test only. The browser may refuse or revoke this page-scoped wake lock.
  // Never change Android settings or native consent.
  if(process.argv.includes('--screen'))wakeLock=await page.evaluate(async()=>{
   if(!navigator.wakeLock)return 'unsupported';
   try{window.testLock=await navigator.wakeLock.request('screen');return window.testLock.released?'released':'held';}
   catch(e){return e.name;}
  });
  console.log('page wake lock',wakeLock??'not requested');
  version=JSON.parse(fs.readFileSync(path.join(base,'4dgs/release.json'))).version;
  assert.equal(await page.evaluate(async()=>(await fetch(location.href,{cache:'no-store'})).headers.get('X-Lumina-Stage')),version);
 }
 try{
  await page.click(await page.isVisible('#desktop')?'#desktop':'#enter');
  for(const stage of ['celestial-pavilion','prism-nova','abyssal-aurora','cyber-observatory']){
   await page.waitForFunction(stage=>{
    if(!document.getElementById('enter').disabled&&!document.getElementById('notice').hidden)throw Error(document.getElementById('notice').textContent);
    return premiere.scene?.stageConfig?.id===stage&&!premiere.scene.venueChange&&premiere.scene.snapshot?.clock.time>.14;
   },stage,{timeout:90000});
   const row=portable?await page.evaluate(completeShow):await page.evaluate(async()=>{
    const {session,scene,audio}=premiere,{gl,renderer}=session,d=scene.director;
    const start=session.frameId;
    scene.command({action:'ignite',position:scene.core});
    d.seek(7.5);session.intervals.length=0;
    const at=performance.now();
    while(performance.now()-at<3400)await new Promise(requestAnimationFrame);
    const deltas=session.intervals.slice().sort((a,b)=>a-b);
    return {stage:scene.stageConfig.id,width:gl.drawingBufferWidth,height:gl.drawingBufferHeight,
     time:d.clock.time,source:scene.snapshot.clock.source,frames:session.frameId-start,elapsed:performance.now()-at,
     p95:deltas[Math.floor(deltas.length*.95)],ledger:renderer.diagnosticsSnapshot().ledger,pcm:audio.ledger,
     active:!!audio.trackVoice,gl:gl.getError(),lost:gl.isContextLost()};
   });
   rows.push(row);
   console.log(row.stage,row.width,row.height,row.frames,row.elapsed,row.gl,row.active,row.time,row.p95);
   const data=await page.evaluate(()=>document.getElementById('output').toDataURL().split(',')[1]);
   if(portable){
    console.log(row.visibility,row.changes,row.stalls.slice(0,4));
    assert.equal(row.events.length,3);assert.equal(row.time,28);
    assert.ok(row.peak>0&&row.peak<215*1048576);
   }
   fs.writeFileSync(path.join(output,stage+'.png'),Buffer.from(data,'base64'));
   assert.ok(row.frames>2&&row.time>8&&!row.lost&&row.pcm.peak<24*1048576);
   if(visibilityTest){
    // During a real document hide the transport must stop and instantiate a
    // fresh audio source at the frozen score position, never run in background.
    const hidden=row.visibility.filter(v=>v[1]==='hidden');
    const resumed=row.changes.filter(c=>c[0]<27.95);
    assert.equal(resumed.length,hidden.length);
    for(const [i,event] of hidden.entries()){
     const visible=row.visibility.find(v=>v[0]>event[0]&&v[1]==='visible');
     assert.ok(visible&&Math.abs(visible[3]-event[3])<.001,'Hidden time leaked into score');
     assert.ok(Math.abs(resumed[i][0]-event[3])<.04&&resumed[i][2]==='audio','Resume offset');
    }
    if(!hidden.length)assert.ok(row.active);
   }else assert.ok(row.active,'Continuous playback required');
   assert.equal(row.gl,0);
   if(rows.length<4)await page.evaluate(()=>premiere.scene.command({action:'venue'}));
  }
  await page.evaluate(()=>premiere.scene.command({action:'exit'}));
  assert.deepEqual(errors,[]);
 }finally{
  if(portable)await page.evaluate(()=>window.testLock?.release()).catch(()=>{});
  console.log(errors.slice(0,3));
  fs.writeFileSync(path.join(output,'flat.json'),JSON.stringify({version,wakeLock,visibilityTest,path:'PICO browser, flat desktop HDR, no XR',rows,errors},null,2));
 }
},{base,portable}).catch(e=>{console.error(e);process.exitCode=1});
