const {run}=require('../studio-test.cjs');
const assert=require('node:assert/strict');
const stage=process.argv[2]||'celestial-pavilion';
run('v2-cadence',async({page,origin,save})=>{
 const xr=process.argv.includes('--xr');
 if(xr)await page.addInitScript(require('../../tests/test-xr-check-ui.cjs').mockXR);
 await page.addInitScript(()=>{
  const api=WebGL2RenderingContext.prototype;
  window.cold=[];
  for(const name of ['linkProgram','getProgramParameter','texImage2D','drawElements','getUniformLocation']){
   const fn=api[name];
   api[name]=function(...args){
    const begin=performance.now(),r=fn.apply(this,args),dt=performance.now()-begin;
    if(dt>3||name==='linkProgram')cold.push([name,dt,window.premiere?.scene?.snapshot?.clock.time??-1]);
    return r;
   };
  }
 });
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&stage='+stage+(xr?'&reflection=1&coreDepth=1&path=float&adaptive=off':''));
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.time>.01,null,{timeout:65000});
 const r=await page.evaluate(async xr=>{
  const {session,scene,host,audio}=premiere,frames=[],events=[],stats=[];
  const renderer=session?.renderer??host.renderer;
  let prev=performance.now(),voice=audio.trackVoice;
  const base=renderer.render.bind(renderer);
  await new Promise((resolve,reject)=>{
   renderer.render=(f,s,b)=>{
    const time=s.clock.time,now=performance.now();
    const r=base(f,s,b),elapsed=performance.now()-now;
    if(time>.1)frames.push([time,now-prev,elapsed]);
    if(voice!==audio.trackVoice&&time<27.99)reject(Error('Music interrupted'));
    if(time>=stats.length*.5)stats.push([time,s.clock.actorClipTime,renderer.diagnosticsSnapshot().ledger.trackedBytes]);
    if(time>=12.22&&time<=15&&!scene.lastCue)scene.command({action:'wave',position:[-.4,1.2,-.5]});
    if(s.clock.events.length)events.push(...s.clock.events);
    if(time>=27.999)resolve();
    prev=now;return r;
   };
   setTimeout(()=>reject(Error('Show stalled')),38000);
  });
  const distribution=a=>{
   const d=a.map(f=>f[1]).sort((a,b)=>a-b);
   return {count:d.length,p95:d[Math.floor(.95*d.length)],p99:d[Math.floor(.99*d.length)],max:d.at(-1)};
  };
  return {platform:xr?'simulated stereo':'desktop',full:distribution(frames),steady:distribution(frames.filter(f=>f[0]>10.5&&f[0]<26.2)),
   events,stats,stalls:frames.filter(f=>f[1]>35||f[2]>25),cold:cold.filter(c=>c[2]>.01),gl:renderer.gl.getError(),pcm:audio.ledger,
   errors:premiere.diagnostics.current?.errors??[],time:scene.director.clock.time};
 },xr);
 save(xr?'stereo':'desktop',r);
 console.log(r.platform,r.full,r.steady,r.stalls.slice(0,10),r.cold.slice(0,18),r.events.length);
 assert.equal(r.events.length,1);assert.equal(r.events[0].kind,'wave');
 assert.ok(r.events[0].at>=12.25&&r.events[0].at%.25===0);assert.equal(r.gl,0);assert.deepEqual(r.errors,[]);
 assert.ok(Math.max(...r.stats.map(a=>a[2]))<215*1048576&&r.pcm.peak<24*1048576);
},{viewport:{width:1920,height:1080}}).catch(e=>{console.error(e);process.exitCode=1});
