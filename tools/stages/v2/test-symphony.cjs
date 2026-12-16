'use strict';
const {serverTest}=require('./test-stream.cjs');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {execFileSync}=require('node:child_process'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../../..');
const out=path.resolve(root,process.env.STUDIO_OUT||'test-results/lumina-v2/n3/long');
fs.mkdirSync(out,{recursive:true});
const mount=execFileSync(process.env.PYTHON||'python',['tools/stages/v2/long-fixture.py',out],{encoding:'utf8'}).trim().split('\n').at(-1).trim();
serverTest(mount,async url=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE});
 try{
  const page=await browser.newPage({viewport:{width:960,height:540}});
  const errors=[];
  page.on('pageerror',e=>{console.error(e.message);errors.push(e.message);});
  page.on('console',m=>{if(m.type()==='error'){errors.push(m.text());console.error(m.text());}});
  await page.goto(url.href);
  await page.click('#enter');
  await page.waitForFunction(()=>{
   if(!document.querySelector('#enter').disabled&&!premiere.scene)throw Error(document.querySelector('#notice').textContent);
   return premiere.scene?.snapshot?.clock.time>.04;
  },null,{timeout:60000});
  const result=await page.evaluate(async()=>{
   const {scene,session,audio}=premiere,d=scene.director,clock=d.clock;
   if(!clock.line.long||!audio.track.windows)throw Error('Symphony not selected');
   const tick=()=>new Promise(r=>requestAnimationFrame(r));
   const since=performance.now(),acts=[],banks=[],voice=audio.trackVoice;
   let last=-1,frames=0,maxDelta=0,back=0;
   const score=audio.track.windows;
   while(!clock.ended){
    await tick();
    if(performance.now()-since>62000||!premiere.scene)throw Error('Interrupted show at '+clock.time);
    const c=scene.snapshot.clock;
    if(c.act!==acts.at(-1)?.act)acts.push({time:c.time,act:c.act});
    const i=Math.floor(c.time/8);
    if(banks.at(-1)?.block!==i)banks.push({block:i,at:c.time,pcm:audio.ledger.total,scheduled:audio.trackVoice?.end});
    if(!clock.ended&&voice!==audio.trackVoice)throw Error('Voice interrupted '+c.time);
    if(last>=0)maxDelta=Math.max(maxDelta,c.time-last);
    if(c.time<last)back++;
    if(Math.abs(c.actorClipTime-Math.min(44.9999,Math.max(0,c.time-6)))>1e-4)throw Error('Invalid clip time');
    last=c.time;frames++;
   }
   const elapsed=(performance.now()-since)/1000;
   scene.replay();d.seek(32.9);
   const start=performance.now();
   while(clock.time<33.2&&performance.now()-start<4000)await tick();
   const seek=clock.time;scene.command({action:'play'});await tick();
   const paused=clock.time;
   for(let i=0;i<10;i++)await tick();
   const hold=clock.time-paused;
   const result={synthetic:true,elapsed,frames,banks,acts,maxDelta,back,pcm:audio.ledger,seek,hold,reader:score.reader.stats,gl:session.gl.getError()};
   scene.command({action:'exit'});result.after=audio.ledger;
   return result;
  });
  fs.writeFileSync(path.join(out,'symphony.json'),JSON.stringify({...result,errors},null,2));
  console.log(result);assert.deepEqual(errors,[]);assert.equal(result.gl,0);
  assert.ok(result.pcm.peak<24*1048576&&result.after.main===0&&result.after.stingers===0);
  assert.ok(result.elapsed>50&&result.elapsed<52&&result.back===0&&result.seek>33.19&&result.hold===0);
  assert.deepEqual(result.acts.map(x=>x.act),[1,2,3,4,5]);assert.equal(result.banks.length,7);
 }finally{await browser.close();}
}).catch(e=>{console.error(e);process.exitCode=1});
