import {errorDetail,timestamp} from '../../spatial/error-detail.js';
import {ShowAudio} from '../objects/show-audio.js';
import {usesTransition} from '../show-timing.js';
import {WindowTrack,loopFrames} from './window-track.js';

async function loadProgramme(id,signal){
 const {readStageProgramme}=await import('../objects/stage/assets.js');
 return readStageProgramme(id,signal);
}

const MiB=1024*1024,MASTER=10**(-3/20),FADE=.006;
const bytes=b=>b?b.length*b.numberOfChannels*4:0;
const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
const distance=(p,q)=>Math.max(.32,Math.hypot(p[0]-q[0],p[1]-q[1],p[2]-q[2]));
function move(param,value,t,seconds=FADE){
 if(param.cancelAndHoldAtTime)param.cancelAndHoldAtTime(t);
 else{param.cancelScheduledValues(t);param.setValueAtTime(param.value,t);}
 param.linearRampToValueAtTime(value,t+seconds);
}
function point(panner,p,when){
 for(let i=0;i<3;i++)panner[['positionX','positionY','positionZ'][i]].setValueAtTime(p[i],when);
}

export class HRTFPannerPool{
 constructor(ctx,bus){
  this.ctx=ctx;
  this.nodes=new Set();
  this.stolen=this.ignored=0;
  this.slots=Array.from({length:8},()=>{
   const volume=ctx.createGain(),air=ctx.createBiquadFilter(),pan=ctx.createPanner();
   pan.panningModel='HRTF';pan.distanceModel='inverse';pan.refDistance=.8;
   pan.rolloffFactor=.82;pan.maxDistance=18;
   air.type='lowpass';air.Q.value=.28;volume.gain.value=0;
   volume.connect(air);air.connect(pan);pan.connect(bus);
   return {volume,air,pan,voice:null};
  });
 }
 retire(slot,t){
  const current=slot.voice;
  if(!current)return;
  move(slot.volume.gain,0,t);
  current.source.stop(t+FADE);
  slot.releaseUntil=t+FADE;
  slot.voice=null;
 }
 play(buffer,pos,listener,level=1,when=this.ctx.currentTime,kind='phrase'){
  if(!buffer||!pos||!(level>0))return null;
  const ctx=this.ctx,now=ctx.currentTime,d=distance(pos,listener),priority=level/d;
  let slot=this.slots.find(s=>!s.voice);
  if(!slot){
   slot=this.slots.reduce((best,s)=>s.voice.priority<best.voice.priority?s:best);
   if(slot.voice.priority>priority){this.ignored++;return null;}
   this.stolen++;
   this.retire(slot,now);
   when=Math.max(when,now+FADE);
  }
  const start=Math.max(when,now,slot.releaseUntil??0);
  const source=ctx.createBufferSource();
  const voice={source,priority,start,kind};
  slot.voice=voice;
  const {volume,air,pan}=slot;
  for(const k of ['positionX','positionY','positionZ'])pan[k].cancelScheduledValues(now);
  point(pan,pos,start);
  air.frequency.cancelScheduledValues(now);
  air.frequency.setValueAtTime(clamp(18000/(1+.09*d*d),1700,19000),start);
  volume.gain.setValueAtTime(0,start);
  volume.gain.linearRampToValueAtTime(clamp(level,0,1.25),start+.003);
  source.buffer=buffer;source.connect(volume);
  this.nodes.add(source);
  source.onended=()=>{
   source.disconnect();this.nodes.delete(source);
   if(slot.voice===voice)slot.voice=null;
  };
  source.start(start);
  return start;
 }
 cancel(kind){
  for(const s of this.slots)if(s.voice&&(!kind||kind===s.voice.kind))this.retire(s,this.ctx.currentTime);
 }
 dispose(){
  for(const node of this.nodes){node.onended=null;node.stop();node.disconnect();}
  this.nodes.clear();
  for(const {volume,air,pan} of this.slots){volume.disconnect();air.disconnect();pan.disconnect();}
  this.slots.length=0;
 }
}

async function decode(ctx,url,signal,files){
 const file=files?.get(url.href);
 if(files&&!file)throw Error('Unregistered audio');
 const response=await fetch(url,{signal});
 if(!response.ok)throw Error('Audio '+response.status+' '+url);
 const data=await response.arrayBuffer();
 signal?.throwIfAborted();
 if(file){
  const hash=await crypto.subtle.digest('SHA-256',data);
  if(data.byteLength!==file.bytes||Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')!==file.sha256)
   throw Error('Audio integrity check failed');
 }
 const buffer=await ctx.decodeAudioData(data);
 signal?.throwIfAborted();
 if(buffer.sampleRate!==48000||buffer.duration<=0)throw Error('Expected 48 kHz audio');
 return buffer;
}
// A short glass chime has its own HRTF position. Bake it once while loading
// the venue, with no oscillator graph or allocations on the render thread.
function glassChime(ctx){
 const wave=ctx.createBuffer(1,Math.round(.89*ctx.sampleRate),ctx.sampleRate);
 const data=wave.getChannelData(0);
 for(let i=0;i<data.length;i++){
  const t=i/wave.sampleRate,p=t*2*Math.PI*1046.5;
  data[i]=Math.min(1,t*500)*Math.exp(-6.4*t)*Math.min(1,(.89-t)*36)*
   (.47*Math.sin(p)+.24*Math.sin(1.504*p)+.15*Math.sin(2.607*p)+.09*Math.sin(3.29*p));
 }
 return wave;
}

function venueVoice(ctx,bronze){
 const length=bronze?1.24:1.49;
 const wave=ctx.createBuffer(1,Math.round(length*ctx.sampleRate),ctx.sampleRate);
 const data=wave.getChannelData(0);
 for(let i=0;i<data.length;i++){
  const t=i/wave.sampleRate,u=t/length;
  if(bronze){
   const p=t*Math.PI*2*196;
   data[i]=Math.min(1,t*530)*Math.exp(-3.35*t)*Math.min(1,(length-t)*31)*
    (.38*Math.sin(p)+.26*Math.sin(2.014*p)+.17*Math.sin(2.706*p)+.13*Math.sin(4.14*p));
  }else{
   const p=Math.PI*2*(148*t+11*t*t-5*Math.sin(u*4.7));
   data[i]=Math.sin(u*Math.PI)**2*(.47*Math.sin(p)+.21*Math.sin(2.008*p));
  }
 }
 return wave;
}

const formats=['ogg','m4a'];
export class PremiereAudio extends ShowAudio{
 constructor(){
  super();
  this.contextOptions={sampleRate:48000,latencyHint:'interactive'};
  this.rung=new Map();this.tones={};
  this.head=[0,1.6,0];this.bank=[];this.peak=0;
  this.lastContact=-Infinity;this.lastPulse=-Infinity;
  this.beginRun();
 }
 beginRun(){
  this.firstStreamError=null;
  this.clockSource='bpm';
 }
 diagnosticsSnapshot(){
  const stream=this.track?.windows,voice=this.trackVoice;
  return {ctxState:this.ctx?.state,ctxTime:this.ctx?.currentTime,clockSource:this.clockSource,muted:this.muted,
   windowIndex:stream?.windowIndex,pending:stream?.pending?stream.pendingIndex:null,
   buffers:stream?[...stream.blocks.keys()]:[],lastSchedule:stream?.lastSchedule,voiceEnd:voice?.end,
   pcm:this.ledger,firstStreamError:this.firstStreamError};
 }
 streamFailure(stage,error,details){
  if(this.firstStreamError||error?.name==='AbortError')return;
  const context={...details,ctxState:this.ctx?.state,ctxTime:this.ctx?.currentTime,clockSource:this.clockSource,pcm:this.ledger};
  try{error.context={...error.context,...context,stage};}catch{}
  this.firstStreamError={...timestamp(),...errorDetail(stage,error),context};
  globalThis.__xrRecorder?.checkpoint?.('audio-stream-error',{stage,windowIndex:details.windowIndex});
 }
 get muted(){return this._muted;}
 set muted(value){
  this._muted=!!value;
  if(!this.ctx)return;
  move(this.master.gain,this._muted?0:MASTER,this.ctx.currentTime,.012);
  if(this._muted){
   this.pauseTrack();this.pool?.cancel();
   this.stopCharge(true);this.stopAmbience(true);
  }
 }
 ensureContext(){
  if(this.ctx&&this.ctx.state!=='closed')return this.ctx;
  const ctx=super.ensureContext();
  if(!ctx)return null;
  this.master.disconnect();
  this.master.gain.value=this.muted?0:MASTER;
  const comp=this.compressor=ctx.createDynamicsCompressor();
  comp.threshold.value=-5;comp.knee.value=6;comp.ratio.value=6;comp.attack.value=.003;comp.release.value=.13;
  this.master.connect(comp);comp.connect(ctx.destination);
  const hp=this.musicBus=ctx.createBiquadFilter();
  hp.type='highpass';hp.frequency.value=16;hp.Q.value=.45;
  const bass=this.bass=ctx.createBiquadFilter();
  bass.type='lowshelf';bass.frequency.value=155;
  hp.connect(bass);bass.connect(this.master);
  const effects=this.effects=ctx.createGain();
  effects.connect(this.master);
  this.pool=new HRTFPannerPool(ctx,effects);
  const wet=this.wet=ctx.createGain(),reverb=this.reverb=ctx.createConvolver();
  wet.gain.value=0;reverb.normalize=false;
  bass.connect(reverb);effects.connect(reverb);reverb.connect(wet);wet.connect(this.master);
  return ctx;
 }
 async codec(){
  const ctx=this.ensureContext();
  if(!ctx)throw Error('Web Audio unavailable');
  return this.probing??=(async()=>{
   for(const ext of formats){
    try{
     const buffer=await decode(ctx,new URL('./audio/probe.'+ext,import.meta.url));
     if(buffer.length>=400&&buffer.duration<.08)return ext;
    }catch{}
   }
   throw Error('Opus/AAC decoder unavailable');
  })();
 }
 async read(name,base,ext,signal,files){
  if(!/^[a-zA-Z0-9_-]+$/.test(name))throw Error('Invalid audio entry');
  try{return await decode(this.ctx,new URL(name+'.'+ext,base),signal,files);}
  catch(error){
   signal.throwIfAborted();
   const other=ext==='ogg'?'m4a':'ogg';
   const buffer=await decode(this.ctx,new URL(name+'.'+other,base),signal,files);
   this.fallbacks++;return buffer;
  }
 }
 get ledger(){
  const main=this.track?.windows?.bytes??bytes(this.track?.buffer);
  const stingers=this.bank.concat(Object.values(this.tones)).reduce((n,b)=>n+bytes(b),bytes(this.chime));
  const impulse=bytes(this.reverb?.buffer),noise=bytes(this.noise);
  const total=main+stingers+impulse+noise;
  return {main,stingers,impulse,noise,total,peak:this.peak,format:this.format,fallbacks:this.fallbacks,
   slots:this.pool?.slots.length??0,voices:this.pool?.nodes.size??0,stolen:this.pool?.stolen??0};
 }
 checkBudget(){
  const {main,stingers,total}=this.ledger;
  this.peak=Math.max(total,this.peak);
  if(main>18*MiB||stingers>5*MiB||total>24*MiB)throw Error('PCM budget exceeded');
 }
 async bufferFor(source,signal,programme){
  const {base,files,show:{audio:spec}}=programme??await loadProgramme(source.stageId,signal);
  if(!(spec.duration>0&&spec.duration<=46.5))throw Error('Invalid score manifest');
  this.format=await this.codec();
  signal.throwIfAborted();
  const main=await this.read(spec.main,base,this.format,signal,files);
  signal.throwIfAborted();
  if(main.numberOfChannels!==2||Math.abs(main.duration-spec.duration)>.05)throw Error('Incorrect score duration or layout');
  return {main,spec};
 }
 async openWindows(reader,settings,signal){
  const windows=new WindowTrack(this,reader,settings);
  const track=this.track={windows,priming:true};
  try{
   await windows.prime(signal);
   signal.throwIfAborted();
   track.priming=false;
  }catch(error){
   if(this.track===track)this.clearTrack();
   throw error;
  }
 }
 async loadMain(source,signal,programme,settings,timeline){
  this.clearTrack();
  if(usesTransition(timeline,settings)){
   const {ProgrammeReader}=await import('./programme-track.js');
   const {pcmReader}=await import('./remote-sequence.js');
   const local=track=>track?.kind==='local-media'?pcmReader(track.mediaId,signal):null;
   const intro=timeline.introDuration?await local(settings.introTrack):null;
   const cue=await local(settings.transitionCue);
   const main=source.kind==='stage'?{buffer:(await this.bufferFor(source,signal,programme)).main}:await local(source);
   signal.throwIfAborted();
   if(!this.ensureContext())return;
   if(!settings.transitionCue&&(timeline.introDuration||timeline.entryMode==='blackout-drop'))this.chime=glassChime(this.ctx);
   const reader=new ProgrammeReader({main,intro,cue},timeline,settings);
   if(reader.retainedBytes+16*48000*8>18*MiB)throw Error('主曲与序章超出音频预算');
   return this.openWindows(reader,{duration:timeline.duration,bpm:timeline.bpm,continuous:timeline.continuous,gain:settings.volume,fillToEnd:true},signal);
  }
  if(source.kind==='none')return;
  if(source.kind==='local-media'){
   const {pcmReader}=await import('./remote-sequence.js');
   const {reader,meta}=await pcmReader(source.mediaId,signal);
   signal.throwIfAborted();
   if(!this.ensureContext())return;
   return this.openWindows(reader,{...settings,...timeline,gain:settings.volume,downbeat:meta.firstDownbeatSec},signal);
  }
  const {main,spec}=await this.bufferFor(source,signal,programme);
  this.track={buffer:main,offset:0,loop:false,gain:clamp(spec.gain??.9,0,1)};
  if(settings)this.setMix(settings,timeline);
  this.checkBudget();
  if(spec.symphony){
   const windows=spec.symphony.open(this,main);
   this.track={windows};await windows.prime(signal);
   signal.throwIfAborted();
  }
 }
 setMix(settings,timeline){
  this.stingersEnabled=settings.stingersEnabled;
  const track=this.track;
  if(!track)return;
  if(track.windows){
   track.windows.gain=settings.volume;
   track.windows.retime(timeline.duration,timeline.bpm);
  }else{
   track.offset=settings.offsetSec;
   track.loop=settings.fit==='loop'&&track.buffer.duration-track.offset<timeline.duration;
   track.loopEnd=track.loop?loopFrames(track.buffer.length,timeline.bpm)/48000:0;
   track.fade=settings.fit==='trim'&&track.buffer.duration-track.offset>timeline.duration;
   track.duration=timeline.duration;
   track.gain=settings.volume;
  }
  if(this.trackVoice){
   move(this.trackVoice.volume.gain,settings.volume,this.ctx.currentTime,.012);
  }
  this.mixLevel=settings.volume;
 }
 async loadStingers(stageId,signal,programme,story=false){
  const {base,files,show:{audio:spec}}=programme??await loadProgramme(stageId,signal);
  if(!Array.isArray(spec.stingers)||spec.stingers.length<8||spec.stingers.length>12||
     !/^[a-zA-Z0-9_-]+\.wav$/.test(spec.ir))throw Error('Invalid score manifest');
  this.format=await this.codec();
  signal.throwIfAborted();
  this.bank.length=0;
  for(const name of spec.stingers){
   const note=await this.read(name,base,this.format,signal,files);
   signal.throwIfAborted();
   if(note.duration<.59||note.duration>1.53)throw Error('Incorrect phrase duration');
   this.bank.push(note);this.checkBudget();
  }
  const ir=await decode(this.ctx,new URL(spec.ir,base),signal,files);
  signal.throwIfAborted();
  const limit=(stageId==='dunhuang-grotto'||stageId==='basketball-arena')?1.8+1/ir.sampleRate:1.6;
  if(ir.duration>limit||![1,2].includes(ir.numberOfChannels))throw Error('Invalid IR');
  this.tones={};
  if(story&&stageId==='cyber-observatory')this.tones.bronze=venueVoice(this.ctx,true);
  if(story&&stageId==='abyssal-aurora')this.tones={glass:glassChime(this.ctx),echo:venueVoice(this.ctx,false)};
  this.reverb.buffer=ir;this.checkBudget();
  this.loaded=true;
 }
 async loadVenue(spec,base,signal){
  signal?.throwIfAborted();
  this.releaseVenue();
  const job=this.job=new AbortController();
  const cancel=()=>job.abort();
  signal?.addEventListener('abort',cancel,{once:true});
  const programme={base,files:spec.files,show:{audio:spec}};
  this.fallbacks=0;
  try{
   await this.loadMain({kind:'stage',stageId:spec.stageId},job.signal,programme);
   await this.loadStingers(spec.stageId,job.signal,programme);
   return this.ledger;
  }catch(e){
   if(this.job===job)this.releaseVenue();
   throw e;
  }finally{signal?.removeEventListener('abort',cancel);}
 }
 syncTrack(time,rate,display,score){
  const track=this.track;
  const stream=track?.windows;
  if(track?.priming||stream&&(!this.ready||rate<=0)){
   this.clockSource='bpm';
   if(!track.priming)stream.pause();
   return null;
  }
  const clock=stream?stream.sync(time,rate,display):super.syncTrack(time,rate,display,score);
  this.clockSource=Number.isFinite(clock)?'audio':'bpm';
  if(!track)return clock;
  const level=stream?.gain??track.gain*(track.fade?clamp((track.duration-time)/.8,0,1):1);
  const voice=this.trackVoice;
  if(voice&&level!==this.mixLevel){
   if(this.mixLevel!==null&&this.mixLevel!==undefined||level!==(stream?.gain??track.gain))
    move(voice.volume.gain,level,this.ctx.currentTime,.012);
   this.mixLevel=level;
  }
  return clock;
 }
 pauseTrack(){
  if(this.track?.windows)this.track.windows.pause();
  else super.pauseTrack();
 }
 clearTrack(){
  this.chime=null;this.rung.clear();
  this.track?.windows?.dispose();
  super.clearTrack();
 }
 releaseVenue(){
  this.stopAmbience(true);
  this.job?.abort();this.job=null;
  this.loaded=false;this.stingersEnabled=true;this.mixLevel=null;this.spaceKey=null;this.pool?.cancel();this.clearTrack();
  this.bank.length=0;this.tones={};
  if(this.reverb){this.reverb.buffer=null;this.wet.gain.value=0;}
  this.lastContact=-Infinity;
 }
 setSpace(reveal,palm=false,reduced=false){
  if(!this.ctx)return;
  this.reduced=!!reduced;
  const now=this.ctx.currentTime;
  const key=[Math.round(clamp(reveal,0,1)*50),palm,reduced].join('/');
  if(key===this.spaceKey)return;
  this.spaceKey=key;
  this.wet.gain.setTargetAtTime(.06+.30*clamp(reveal,0,1),now,.065);
  this.musicBus.frequency.setTargetAtTime(palm?280:16,now,.04);
  this.bass.gain.setTargetAtTime(reduced?-7:0,now,.035);
 }
 updateListener(viewer){
  if(viewer)for(let i=0;i<3;i++)this.head[i]=viewer[i+12];
  super.updateListener(viewer);
 }
 scoreVoice(clock,at,pos,buffer,level){
  if(!buffer||this.stingersEnabled===false||!this.ready||!clock.playing)return;
  if(clock.previewSeekTime!=null||clock.time<at-.09||clock.time>at+.065)return;
  if(!this.trackVoice&&clock.time<at)return;
  const last=this.rung.get(buffer);
  if(last?.at===at&&(last.revision===clock.revision||clock.time>at))return;
  this.rung.set(buffer,{at,revision:clock.revision});
  this.phrase(buffer,pos,level,at,'phrase');
 }
 stinger(index,pos,level=.6,scoreTime=null,kind='phrase'){
  if(this.stingersEnabled===false||!this.ready||!this.loaded||!this.bank.length)return null;
  return this.phrase(this.bank[index%this.bank.length],pos,level,scoreTime,kind);
 }
 phrase(buffer,pos,level,scoreTime,kind){
  const v=this.trackVoice;
  const when=scoreTime==null||!v?this.ctx.currentTime:v.at+(scoreTime-v.time)/v.rate;
  return this.pool.play(buffer,pos??this.head,this.head,level,when,kind);
 }
 foley(pos,impulse,now=this.ctx?.currentTime){
  if(!this.ready||!(impulse>.06)||now-this.lastContact<.078)return false;
  this.lastContact=now;
  return this.stinger(impulse>.45?7:6,pos,clamp(Math.sqrt(impulse)*.4,.04,.48),null,'foley')!=null;
 }
 pulse(input,amplitude=.38,duration=24,now=performance.now()){
  if(!input||now-this.lastPulse<75)return false;
  const pad=input.gamepad??input.inputSource?.gamepad;
  const strength=clamp(amplitude,0,.75)*(this.reduced?.28:1);
  const ms=clamp(duration,5,58);
  try{
   let result;
   if(pad?.hapticActuators?.[0]?.pulse)result=pad.hapticActuators[0].pulse(strength,ms);
   else if(pad?.vibrationActuator?.playEffect)result=pad.vibrationActuator.playEffect('dual-rumble',
    {duration:ms,weakMagnitude:strength,strongMagnitude:strength*.4});
   else return false;
   result?.catch?.(()=>{});this.lastPulse=now;return true;
  }catch{return false;}
 }
 dispose(){
  this.releaseVenue();this.pool?.dispose();this.pool=null;
  for(const n of [this.musicBus,this.bass,this.reverb,this.wet,this.effects,this.compressor])n?.disconnect();
  super.dispose();this.probing=null;this.spaceKey=null;
  this.musicBus=this.bass=this.reverb=this.wet=this.effects=this.compressor=null;
 }
}
