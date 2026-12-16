'use strict';
// Captures the actual WebGL output and post-compressor mix, including interactions.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {run}=require('../studio-test.cjs');
const stage=process.argv.find(a=>a.startsWith('--stage='))?.slice(8)||'celestial-pavilion';
const calibration=process.argv.includes('--calibrate');
const length=calibration?6:28;
run('v2-record-'+stage,async({root,page,origin,save,file})=>{
 const tools=path.join(root,'dist/stage-tools');
 const bin=path.join(tools,fs.readdirSync(tools).find(x=>x.startsWith('ffmpeg-')),'bin');
 const raw=file('show.webm'),mp4=file('show.mp4');
 fs.writeFileSync(raw,'');
 await page.exposeFunction('writeChunk',data=>fs.appendFileSync(raw,Buffer.from(data,'base64')));
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&stage='+stage);
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.time>.2,null,{timeout:60000});
 const result=await page.evaluate(async({length,calibration})=>{
  const {session,scene,audio}=premiere,d=scene.director,canvas=document.querySelector('#output');
  d.playing=false;d.clock.suspend();
  const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  if(calibration){
   const base=new URL('/v2/audio/',location.href);
   await audio.loadVenue(await (await fetch(new URL('fixture.json',base))).json(),base);
  }
  if(!audio.ready||!audio.track)throw Error('Missing soundtrack');
  const t0=calibration?6:0;
  d.seek(t0);
  for(let i=0;i<15;i++)await frame();
  const dest=audio.ctx.createMediaStreamDestination();
  audio.compressor.connect(dest);
  const stream=canvas.captureStream(30);
  stream.addTrack(dest.stream.getAudioTracks()[0]);
  const rec=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8,opus',videoBitsPerSecond:14000000,audioBitsPerSecond:192000});
  let pending=Promise.resolve();
  rec.ondataavailable=e=>{
   pending=pending.then(()=>new Promise((resolve,reject)=>{
    const reader=new FileReader();reader.onload=()=>writeChunk(reader.result.split(',').at(-1)).then(resolve,reject);
    reader.onerror=reject;reader.readAsDataURL(e.data);
   }));
  };
  const finished=new Promise(resolve=>rec.onstop=resolve);
  const hits=calibration?[[.75,'snap'],[2.1,'wave'],[4.1,'charge']]:[[1.65,'ignite'],[12.84,'petal'],[19.14,'wave'],[21.82,'snap'],[24.14,'wave']];
  let last,frames=0,source;
  const events=[],times=[],intervals=[],sampleTimes=[],offsets=[];
  const begin=performance.now();
  rec.start(500);
  d.playing=true;d.clock.resume();
  while(true){
   const stamp=await frame(),snap=scene.snapshot.clock,t=snap.time-t0;
   if(performance.now()-begin>length*1300+2000)throw Error('Playback stalled');
   if(last)intervals.push(stamp-last);
   last=stamp;frames++;
   if(snap.source==='audio'&&audio.trackVoice){
    source??=audio.trackVoice;
    if(source!==audio.trackVoice)throw Error('Interrupted audio');
    const ct=audio.ctx.getOutputTimestamp?.();
    if(ct?.performanceTime>0&&t>.2&&t<length-.05){
     const display=ct.contextTime+(stamp-ct.performanceTime)/1000;
     offsets.push(Math.abs((display-source.at)*source.rate+source.time-snap.time)*1000);
    }
   }
   if(t>=times.length*.25)times.push([t,snap.actorClipTime,snap.act,snap.actorFx]);
   for(const e of snap.events)events.push({at:e.at,kind:e.kind,observed:snap.time});
   if(hits.length&&t>=hits[0][0]){
    const [,action]=hits.shift();scene.command({action,position:scene.core??scene.petal??[-.23,1.15,2.7]});
   }
   if(t>=length-1e-5)break;
  }
  rec.stop();await finished;await pending;
  stream.getTracks().forEach(t=>t.stop());audio.compressor.disconnect(dest);
  intervals.sort((a,b)=>a-b);offsets.sort((a,b)=>a-b);
  const q=(arr,f)=>arr[Math.floor((arr.length-1)*f)];
  return {calibration,duration:length,frames,events,sampleTimes:times,glError:session.gl.getError(),
   pcm:audio.ledger,graphics:session.renderer.diagnosticsSnapshot().ledger,
   displayP95:q(intervals,.95),displayP99:q(intervals,.99),maxDisplay:intervals.at(-1),
   clockP95:q(offsets,.95),clockMax:offsets.at(-1),clockSamples:offsets.length};
 },{length,calibration});
 save('timing',result);
 const ff=path.join(bin,'ffmpeg.exe');
 execFileSync(ff,['-v','error','-y','-i',raw,'-c:v','libx264','-preset','fast','-crf','17','-pix_fmt','yuv420p','-c:a','aac','-b:a','192k','-movflags','+faststart',mp4]);
 const info=JSON.parse(execFileSync(path.join(bin,'ffprobe.exe'),['-v','error','-show_entries','stream=codec_name,codec_type,width,height,duration,channels,sample_rate,nb_frames','-of','json',mp4],{encoding:'utf8'}));
 const samples=execFileSync(ff,['-v','error','-i',mp4,'-vn','-f','f32le','-ac','1','pipe:1'],{maxBuffer:12*1024*1024});
 const y=new Float32Array(samples.buffer,samples.byteOffset,samples.length/4);
 result.rms=Math.sqrt(y.reduce((n,v)=>n+v*v,0)/y.length);result.streams=info.streams;
 save('recording',result);console.log({...result,sampleTimes:undefined});
 assert.ok(result.rms>.001&&result.clockSamples>40&&result.clockP95<40);
 assert.ok(info.streams.some(x=>x.codec_type==='audio'&&x.channels===2&&Number(x.duration)>length-.28));
 assert.ok(info.streams.some(x=>x.codec_type==='video'&&Number(x.nb_frames)>length*20));
 assert.equal(result.glError,0);assert.equal(result.events.length,calibration?3:4);
},{viewport:{width:1920,height:1080},args:['--autoplay-policy=no-user-gesture-required']}).catch(e=>{console.error(e);process.exitCode=1});
