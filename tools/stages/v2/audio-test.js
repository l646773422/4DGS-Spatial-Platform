import {PremiereAudio} from '/ar/xr/premiere/audio.js';
import {ShowTransport} from '/ar/xr/premiere/transport.js';
import {createScore} from '/ar/xr/objects/stage/intro-score.js';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const check=(v,why)=>{if(!v)throw Error(why);};
const base=new URL('./audio/',import.meta.url);
export async function audioTest(){
 const audio=new PremiereAudio();
 const unlocked=audio.unlock();
 const ctx=audio.ctx;
 // Route a private test bus to the device at -80 dB. Do not change system volume.
 audio.compressor.disconnect();
 const quiet=ctx.createGain();quiet.gain.value=.0001;
 audio.compressor.connect(quiet);quiet.connect(ctx.destination);
 check(await unlocked,'No activation');
 const spec=await (await fetch(new URL('fixture.json',base))).json();
 const info={rate:ctx.sampleRate,outputLatency:ctx.outputLatency,baseLatency:ctx.baseLatency,worklet:!!ctx.audioWorklet};
 const transport=new ShowTransport(audio);
 try{
  info.selection=await audio.codec();
  info.ledger=await audio.loadVenue(spec,base);
  const {ledger}=audio;
  check(ledger.slots===8&&ledger.total<=24*1048576&&ledger.impulse>0&&ledger.main>10e6,'Audio budget');
  const hits=[];
  let meter,samples;
  if(ctx.audioWorklet){
   await ctx.audioWorklet.addModule(new URL('./meter.js',import.meta.url));
   meter=new AudioWorkletNode(ctx,'meter');
   meter.port.onmessage=e=>{if(e.data.hit)hits.push(e.data.hit);else samples=e.data;};
   audio.musicBus.connect(meter);meter.connect(ctx.destination);
  }
  const tick=(options={})=>transport.tick({time:performance.now(),visibility:'visible'},options);
  const frame=()=>new Promise(r=>requestAnimationFrame(r));
  let last=0;
  const offsets=[];
  tick();const voice=audio.trackVoice;
  while(transport.time<2.19){
   await frame();
   const out=tick();
   check(out.scoreTime>=last&&out.actorClipTime===0,'Intro drift');
   check(out.source==='audio'&&voice===audio.trackVoice,'Replaced the active source');
   const stamp=ctx.getOutputTimestamp?.();
   if(stamp?.performanceTime>0&&out.scoreTime>.25)
    offsets.push(1000*Math.abs(stamp.contextTime+performance.now()/1000-stamp.performanceTime/1000-voice.at-out.scoreTime));
   last=out.scoreTime;
  }
  if(meter){
   meter.port.postMessage('report');
   await wait(45);
   info.hits=hits.map(t=>+(t-voice.at).toFixed(6));
   info.signal=samples;
   check(info.hits.length>=4,'Missing audio pulses '+JSON.stringify(info.hits));
   info.onsetErrorMs=Math.max(...info.hits.map(t=>Math.abs(t-Math.round(t*2)/2)*1000));
   check(info.onsetErrorMs<40,'Audio click not aligned '+info.onsetErrorMs);
  }
  info.timestampSamples=offsets.length;
  info.maxClockMs=offsets.length?Math.max(...offsets):null;
  check(!offsets.length||info.maxClockMs<=40,'Clock drift '+info.maxClockMs);
  transport.pause();const paused=transport.time;
  await wait(105);check(tick().time===paused&&!audio.trackVoice,'Pause');
  transport.resume();tick();await wait(180);info.resume=tick().time-paused;
  check(info.resume>0&&info.resume<.25,'Resume');
  audio.muted=true;const silent=tick();
  await wait(80);check(silent.source==='bpm'&&tick().time>silent.time,'Mute fallback');
  audio.muted=false;tick();
  check(audio.trackVoice,'No track on unmute');
  transport.preview(16.6);
  const frozen=tick();
  check(frozen.hold&&frozen.scoreTime!==16.6&&frozen.actorClipTime>9.99,'Independent seek');
  const preview=tick().scoreTime;await wait(110);
  check(tick().scoreTime===preview,'Score changed during preview');
  transport.commitPreview(18.14);
  const committed=tick();
  check(Math.abs(committed.actorClipTime-.14)<.04,'Seek did not re-anchor');
  const event=transport.trigger({position:[.2,1,0]});
  check(event&&Math.abs(event.at*4-Math.round(event.at*4))<1e-6,'Not an eighth note');
  check(!transport.trigger({position:[.2,1,0]}),'Duplicate gesture');
  info.quantized=event.at;
  transport.preview(12);check(!transport.pending.length,'Uncleared phrase');
  transport.commitPreview(12);tick();
  const saved=tick({hidden:true});
  await wait(100);check(tick({hidden:true}).time===saved.time,'Visibility gap');
  tick();audio.setSpace(.9,true,true);
  const pos=[0,1.3,-1];
  for(let i=0;i<9;i++)audio.stinger(i,pos,.3+i*.05);
  check(audio.pool.stolen>0&&audio.pool.slots.length===8,'Missing voice stealing');
  check(!audio.stinger(0,[0,0,-120],.001),'Low priority stole channel');
  await wait(65);
  info.voices={stolen:audio.pool.stolen,ignored:audio.pool.ignored,
   hp:audio.musicBus.frequency.value,bass:audio.bass.gain.value,wet:audio.wet.gain.value};
  check(info.voices.hp>120&&info.voices.bass<0&&info.voices.wet>0,'Comfort filters');
  const pulses=[];
  audio.pulse({gamepad:{hapticActuators:[{pulse:(a,b)=>{pulses.push([a,b]);}}]}},.6,45);
  check(pulses.length===1&&pulses[0][0]<.2,'Haptic damping');
  audio.pool.cancel();await wait(70);
  check(audio.foley(pos,.36)&&!audio.foley(pos,.36),'Foley refractory period');
  transport.pause();
  audio.releaseVenue();await wait(90);
  info.released=audio.ledger;
  check(!audio.track&&!audio.trackVoice&&!audio.reverb.buffer&&!audio.bank.length&&!audio.ledger.voices,'Retained score');
  // Simulate a deployment missing the preferred representation.
  const nativeFetch=globalThis.fetch;
  try{
   globalThis.fetch=(url,...args)=>String(url).endsWith('/main.'+info.selection)?
    Promise.resolve(new Response(null,{status:404})):nativeFetch(url,...args);
   info.fallback=await audio.loadVenue(spec,base);
   check(info.fallback.fallbacks===1,'Fallback not exercised');
  }finally{globalThis.fetch=nativeFetch;}
  const abort=new AbortController();
  const stale=audio.loadVenue(spec,base,abort.signal);
  abort.abort();
  check(await stale.then(()=>false,e=>e.name==='AbortError'),'No stale cancellation');
  await audio.loadVenue(spec,base);
  audio.releaseVenue();
  const intro=createScore({sound:{tuning:440,gain:1,enabled:true},bpm:120},{duration:3,tunnel:0,impact:2});
  check(intro.buffer.sampleRate===48000&&intro.buffer.numberOfChannels===2,'Legacy playback format');
  const l=intro.buffer.getChannelData(0),r=intro.buffer.getChannelData(1);
  check(l.some((x,i)=>Math.abs(x-r[i])>.01),'Duplicated mono');
  if(meter){meter.disconnect();meter.port.close();}
  info.legacyStereo=true;
  return info;
 }finally{transport.dispose();audio.dispose();}
}
