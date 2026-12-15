// Seconds on the shared show timeline. Display timestamps have the same origin
// as performance.now(); a track's clock origin instead belongs to AudioContext.
const clamp01=x=>Math.max(0,Math.min(1,x));
const fract=x=>x-Math.floor(x);

function bpmEnvelope(beat){
 const phase=fract(beat);
 return {
  bass:Math.exp(-phase*6),
  mid:.25+.45*(1-Math.cos(Math.PI*beat*.5))*.5+.25*Math.exp(-fract(beat+.5)*7),
  high:Math.exp(-fract(2*beat)*9),
  onset:Math.exp(-phase*14)
 };
}

// Analyse only the score. Hand, portal and snap sounds never advance the timeline.
export class AudioReactor{
 constructor(analyser){
  this.analyser=analyser;
  this.spectrum=new Float32Array(analyser.frequencyBinCount);
  this.previous=new Float32Array(analyser.frequencyBinCount);
  const bin=hz=>Math.min(analyser.frequencyBinCount,Math.ceil(hz*analyser.fftSize/analyser.context.sampleRate));
  this.edges=[bin(30),bin(180),bin(2000),bin(12000)];
  this.fluxFloor=0;
  this.onset=0;
  this.lastOnset=-Infinity;
 }

 sample(time,elapsed){
  this.analyser.getFloatFrequencyData(this.spectrum);
  let flux=0;
  const bands=[0,0,0];
  for(let group=0;group<3;group++){
   let energy=0;
   for(let i=this.edges[group];i<this.edges[group+1];i++){
    const level=this.spectrum[i];
    const amplitude=level>-100?Math.exp(level*.1151292546497):0; // dB to linear amplitude
    const rise=Math.max(0,amplitude-this.previous[i]);
    flux+=rise*rise;
    energy+=amplitude*amplitude;
    this.previous[i]=amplitude;
   }
   bands[group]=clamp01(Math.sqrt(energy)*3);
  }
  flux=Math.sqrt(flux);
  this.onset*=Math.exp(-elapsed*10);
  if(flux>Math.max(.01,this.fluxFloor*1.8)&&time-this.lastOnset>.09){
   this.onset=clamp01(flux*8);
   this.lastOnset=time;
  }
  this.fluxFloor+=(flux-this.fluxFloor)*(1-Math.exp(-elapsed*4));
  return {bass:bands[0],mid:bands[1],high:bands[2],onset:this.onset};
 }
}

export class ShowClock{
 constructor({audio=null,bpm=120}={}){
  this.audio=audio;
  this.bpm=Number.isFinite(bpm)&&bpm>0?bpm:120;
  this.time=0;
  this.lastDisplay=null;
  this.reactor=null;
  this.bands=null;
 }

 // An explicit seek is a discontinuity, not an elapsed interval. The director
 // can re-evaluate the destination without firing all the skipped cues.
 seek(seconds){
  if(!Number.isFinite(seconds))throw new TypeError('Invalid show time');
  this.suspend();
  this.time=Math.max(0,seconds);
  this.bands=null;
 }

 suspend(){
  this.lastDisplay=null;
  this.audio?.pauseTrack?.();
  this.reactor=null;
 }

 tick(frame,{timeScale=1,playing=true,hidden,bpm,score}={}){
  const display=frame.displayTimeSeconds??frame.time/1000;
  if(!Number.isFinite(display)||!Number.isFinite(timeScale))throw new TypeError('Invalid frame time or playback rate');
  if(Number.isFinite(bpm)&&bpm>0)this.bpm=bpm;
  const inactive=hidden??(frame.visibility==='hidden'||globalThis.document?.hidden);
  const rate=inactive||!playing?0:timeScale;
  const prior=this.time;
  let source='bpm';
  if(rate===0){
   this.suspend();
  }else{
   const elapsed=this.lastDisplay===null?0:Math.max(0,display-this.lastDisplay);
   this.lastDisplay=display;
   const position=this.audio?.syncTrack?.(prior,rate,display,score);
   if(Number.isFinite(position)){
    source='audio';
    // Timestamp estimates can fluctuate by a render quantum. Never rewind a
    // playing score, and never integrate display dt on top of an audio sample.
    this.time=Math.max(prior,position);
   }else{
    this.time=Math.max(0,prior+rate*elapsed);
   }
  }
  const beat=this.time*this.bpm/60,delta=this.time-prior;
  if(rate!==0||!this.bands){
   const analyser=source==='audio'?this.audio.trackVoice?.analyser:null;
   if(analyser){
    if(this.reactor?.analyser!==analyser)this.reactor=new AudioReactor(analyser);
    this.bands=this.reactor.sample(this.time,delta);
   }else{
    this.reactor=null;
    this.bands=bpmEnvelope(beat);
   }
  }
  const pulse=Math.max(this.bands.onset,this.bands.bass*.7);
  return Object.freeze({time:this.time,delta,beat,phase:fract(beat),pulse,...this.bands,timeScale:rate,source,bpm:this.bpm});
 }

 dispose(){
  this.suspend();
  this.audio=null;
 }
}
