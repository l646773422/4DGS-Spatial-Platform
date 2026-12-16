// Real AudioContext, FTC and v3 GPU MLP in headless Chrome. No headset timing claims.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname, '../..');

async function run(){
 const server=spawn(process.env.PYTHON||'python',['-u','tools/stages/serve-probe.py','--port','0'],
  {cwd:root,windowsHide:true,stdio:['ignore','pipe','ignore']});
 let browser;
 try{
  const port=await new Promise((resolve,reject)=>{
   server.stdout.once('data',d=>resolve(Number(d.toString().trim())));
   server.once('error',reject);
   server.once('exit',code=>reject(Error('Probe server exited '+code)));
  });
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/clock-test.html',route=>route.fulfill({contentType:'text/html',body:'<button>Start</button><canvas width="512" height="512"></canvas>'}));
  await page.goto('http://127.0.0.1:'+port+'/clock-test.html');
  await page.evaluate(async()=>{
   const {ShowAudio}=await import('/ar/xr/objects/show-audio.js');
   const {ShowClock}=await import('/ar/xr/objects/stage/show-clock.js');
   const audio=new ShowAudio(),clock=new ShowClock({audio});
   window.test={audio,clock};
   document.querySelector('button').onclick=()=>{test.running=audio.unlock();};
  });
  await page.click('button');
  const audio=await page.evaluate(async()=>{
   const {audio,clock}=test;
   if(!await test.running)throw Error('Audio unlock failed');
   const ctx=audio.ctx,rate=ctx.sampleRate;
   const mix=ctx.createBuffer(1,rate,rate),samples=mix.getChannelData(0);
   for(let i=0;i<samples.length;i++){
    const t=i/rate;
    samples[i]=.18*Math.sin(t*2*Math.PI*90)+.16*Math.sin(t*2*Math.PI*980)+.14*Math.sin(t*2*Math.PI*6000);
   }
   await audio.loadTrack(mix,{gain:.001});
   const frame=()=>new Promise(resolve=>requestAnimationFrame(time=>resolve({time,displayTimeSeconds:time/1000})));
   const max={bass:0,mid:0,high:0,onset:0};
   const initial=clock.tick(await frame());
   const voice=audio.trackVoice;
   const drift=[];
   let latest=initial;
   for(let i=0;i<48;i++){
    const f=await frame();
    latest=clock.tick(f);
    for(const band of Object.keys(max))max[band]=Math.max(max[band],latest[band]);
    const stamp=ctx.getOutputTimestamp();
    if(stamp.performanceTime>0&&latest.time>.12){
     const predicted=stamp.contextTime+(f.displayTimeSeconds-stamp.performanceTime/1000);
     drift.push(Math.abs((predicted-voice.at)-latest.time)*1000);
    }
   }
   const frozen=clock.tick(await frame(),{timeScale:0});
   await new Promise(resolve=>setTimeout(resolve,180));
   const resumed=clock.tick(await frame());
   audio.muted=true;
   const muted=clock.tick(await frame());
   const result={source:latest.source,elapsed:latest.time,fftSize:voice.analyser.fftSize,max,
    driftSamples:drift.length,maxDriftMs:Math.max(...drift),frozen:frozen.time,resumed:resumed.time,mutedSource:muted.source};
   clock.dispose();audio.dispose();
   return result;
  });
  console.log('Web Audio',JSON.stringify(audio));
  assert.equal(audio.source,'audio');
  assert.ok(audio.elapsed>.12);
  assert.equal(audio.fftSize,4096);
  assert.ok(Object.values(audio.max).every(x=>x>.1));
  assert.ok(audio.driftSamples>=8&&audio.maxDriftMs<=40);
  assert.ok(Math.abs(audio.resumed-audio.frozen)<.04);
  assert.equal(audio.mutedSource,'bpm');

  const actors=await page.evaluate(async()=>{
   const {ActorPlayer}=await import('/ar/actor.js');
   const {inspectLocalPlySequence}=await import('/ar/ply-sequence-source.js');
   const canvas=document.querySelector('canvas'),gl=canvas.getContext('webgl2',{antialias:false});
   const response=await fetch('/actor.gsseq');
   if(!response.ok)throw Error('Missing dist/I3DV_Anchor_690_v3.gsseq');
   const file=new File([await response.blob()],'actor.gsseq');
   const localSequence=await inspectLocalPlySequence([file],{fps:25});
   if(localSequence.version!==3||localSequence.codec!=='i3dv-anchor')throw Error('Expected v3 Anchor');
   const view=[1,0,0,0,0,1,0,0,0,0,1,0,0,-.82,0,1];
   const projection=[2,0,0,0,0,2,0,0,0,0,-1.003,-1,0,0,-.10015,0];
   const anchor={x:0,y:0,z:-2.4};
   const reports=[];
   for(const content of [
    {id:'id01',name:'FTC',configUrl:new URL('/ar/content/id01/config.json',location.href).href},
    {id:'anchor-v3',name:'Anchor v3',localSequence}
   ]){
    const actor=new ActorPlayer(gl);
    try{
     await actor.load(content);
     if(!actor.metrics.ready)throw Error(actor.metrics.error);
     const duration=actor.metrics.duration;
     const samples=[];
     const positions=content.localSequence?[0,.08,.36,.4,.48,1.2,1.36,1.36,.12]:[0,3.61,9.94,10,11.44,11.44,3.2];
     for(const t of positions){
      const desired=content.localSequence?Math.floor(t*25+1e-8)%actor.metrics.frameCount:null;
      let frame;
      for(let attempt=0;attempt<180;attempt++){
       const now=await new Promise(resolve=>requestAnimationFrame(resolve));
       actor.setExternalClock(t);
       frame=actor.prepareFrame(view,anchor,1.65,0,now);
       if(desired===null||actor.metrics.currentFrame===desired)break;
      }
      gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
      actor.drawView(projection,view,frame);
      const rgba=new Uint8Array(512*512*4);
      gl.readPixels(0,0,512,512,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
      let covered=0;
      for(let i=3;i<rgba.length;i+=4)if(rgba[i]>0)covered++;
      samples.push({t,desired,frame:actor.metrics.currentFrame,wrapped:frame.time,position:actor.playbackPosition,
       target:actor.metrics.clockTargetFrame,covered});
     }
     reports.push({content:content.id,glError:gl.getError(),duration,samples,seeks:actor.metrics.clockSeeks,expands:actor.metrics.mlpExpands});
    }finally{actor.dispose();}
   }
   return reports;
  });
  const out=path.resolve(root,process.env.STUDIO_OUT||'test-results/stage-upgrade');
  fs.mkdirSync(out,{recursive:true});
  fs.writeFileSync(path.join(out,'show-clock.json'),JSON.stringify({environment:'Desktop Chrome WebGL2 and Web Audio',audio,actors,errors},null,2));
  for(const actor of actors){
   console.log(actor.content,'seeks',actor.seeks,'frames',actor.samples.length);
   assert.equal(actor.glError,0);
   assert.ok(actor.seeks>=2);
   if(actor.content==='anchor-v3')assert.ok(actor.expands>=4);
   for(const s of actor.samples){
    if(s.desired!==null){assert.equal(s.frame,s.desired);assert.equal(s.target,s.desired);}
    assert.equal(s.position,s.t);
    assert.ok(Math.abs(s.wrapped-(s.t-Math.floor(s.t/actor.duration+1e-9)*actor.duration))<1e-7);
    assert.ok(s.covered>100);
   }
  }
  assert.deepEqual(errors,[]);
  console.log('PASS: real Web Audio, deterministic freeze and mute, FTC and Anchor v3 external-clock rendering');
 }finally{await browser?.close();server.kill();}
}

run().catch(error=>{console.error(error);process.exitCode=1;});
