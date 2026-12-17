const HZ=48000,SECONDS=8,WINDOW=HZ*SECONDS;

export function loopFrames(samples,bpm,downbeat=0){
 const first=Math.round(downbeat*HZ),bar=240*HZ/bpm;
 const bars=Math.floor((samples-first)/bar);
 return bars>0?Math.min(samples,Math.round(first+bars*bar)):samples;
}

export class WindowTrack{
 constructor(audio,reader,{duration,offsetSec=0,lead=0,prelude,gain=.89,fit='pad',bpm=120,downbeat=0,fillToEnd=false,continuous=false}){
  this.audio=audio;this.ctx=audio.ctx;this.reader=reader;
  this.continuous=continuous;
  this.fit=fit;this.downbeat=downbeat;this.fillToEnd=fillToEnd;
  this.lead=Math.round(lead*HZ);this.gain=gain;
  this.offset=Math.round(offsetSec*HZ);
  this.blocks=new Map();
  this.retime(duration,bpm);
  if(prelude&&offsetSec<0){
   this.prelude=[0,1].map(ch=>prelude.getChannelData(ch).slice(0,this.lead));
  }
 }
 get bytes(){return this.windowBytes+(this.reader.retainedBytes??0);}
 get windowBytes(){
  let n=this.prelude?2*4*this.lead:0;
  for(const b of this.blocks.values())n+=b.length*8;
  return n;
 }
 retime(duration,bpm){
  const samples=this.reader.size/4,durationFrames=this.continuous?Infinity:Math.round(duration*HZ);
  const loop=this.fit==='loop'&&samples-this.offset<durationFrames;
  const period=loop?loopFrames(samples,bpm,this.downbeat):samples;
  const length=loop||this.fillToEnd?durationFrames:Math.min(durationFrames,Math.max(this.lead,samples-this.offset));
  const fade=this.fit==='trim'&&samples-this.offset>durationFrames;
  if(length===this.length&&period===this.period&&fade===this.fade&&loop===this.loop)return;
  if(this.length!==undefined){this.pause();this.blocks.clear();}
  this.period=period;
  this.loop=loop;this.length=length;this.fade=fade;
 }
 async fill(i){
  const start=i*WINDOW,n=Math.min(WINDOW,this.length-start);
  if(n<=0||this.blocks.has(i))return;
  const signal=this.reader.epoch.signal;
  const first=Math.min(n,Math.max(0,-this.offset-start,this.prelude?this.lead-start:0));
  const block=this.ctx.createBuffer(2,n,HZ);
  if(this.reader.render){
   await this.reader.render(block,start,signal);
   signal.throwIfAborted();
   this.blocks.set(i,block);
   this.audio.checkBudget();
   return;
  }
  const left=block.getChannelData(0),right=block.getChannelData(1);
  if(this.prelude&&start===0){
   for(let ch=0;ch<2;ch++){
    const data=block.getChannelData(ch);
    data.set(this.prelude[ch].subarray(0,n));
    for(let j=0;j<4800&&j<this.lead;j++)data[this.lead-j-1]*=j/4800;
   }
  }
  let cursor=first;
  const end=this.loop?n:Math.min(n,this.period-start-this.offset);
  while(cursor<end){
   // Short loops repeat the samples already read into this window.
   if(this.loop&&cursor-first>=this.period){
    for(let j=cursor;j<n;j++){left[j]=left[j-this.period];right[j]=right[j-this.period];}
    break;
   }
   const at=(start+this.offset+cursor)%this.period;
   const count=Math.min(this.period-at,end-cursor,this.period-(cursor-first));
   const bytes=await this.reader.read(at*4,count*4,signal);
   signal.throwIfAborted();
   const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
   for(let j=0;j<count;j++){
    left[cursor+j]=view.getInt16(j*4,true)/32768;
    right[cursor+j]=view.getInt16(j*4+2,true)/32768;
   }
   cursor+=count;
  }
  if(this.fade){
   for(let j=Math.max(0,this.length-start-.8*HZ);j<n;j++){
    const factor=(this.length-start-j)/(.8*HZ);
    left[j]*=factor;right[j]*=factor;
   }
  }
  signal.throwIfAborted();
  this.blocks.set(i,block);
  this.audio.checkBudget();
 }
 report(stage,error,windowIndex,scheduledAt,voice=this.audio.trackVoice){
  if(error?.name!=='AbortError')this.audio.streamFailure?.(stage,error,{
   windowIndex,scheduledAt,voiceEnd:voice?.end,part:this.reader.part
  });
 }
 async prime(signal){
  const cancel=()=>this.reader.abort();
  signal.addEventListener('abort',cancel,{once:true});
  try{
   for(const i of [0,1]){
    signal.throwIfAborted();
    try{await this.fill(i);}catch(error){this.report('prime',error,i);throw error;}
   }
  }finally{signal.removeEventListener('abort',cancel);}
 }
 request(i){
  if(this.pending||this.blocks.has(i)||this.blocks.size>=2||i*WINDOW>=this.length)return;
  this.pendingIndex=i;
  const job=this.pending=this.fill(i).catch(e=>{
   if(this.pending===job&&e.name!=='AbortError'){
    this.error=e;this.report('fill',e,i);
   }
  }).finally(()=>{if(this.pending===job)this.pending=null;});
 }
 sync(time,rate,display){
  if(this.error||!this.gain||time*HZ>=this.length){this.pause();return null;}
  const slot=this.windowIndex=Math.floor(time/SECONDS),{audio,ctx}=this;
  if(this.pending&&(this.pendingIndex<slot||this.pendingIndex>slot+1))this.pause();
  if(audio.trackVoice&&(audio.trackVoice.rate!==rate||time<audio.trackVoice.time||time>audio.trackVoice.end+.05))this.pause();
  for(const i of this.blocks.keys())if(i<slot||i>slot+1)this.blocks.delete(i);
  if(!this.blocks.has(slot)){this.request(slot);return null;}
  this.request(slot+1);
  if(!audio.trackVoice){
   const analyser=ctx.createAnalyser(),volume=ctx.createGain(),at=ctx.currentTime+.032;
   analyser.fftSize=4096;analyser.smoothingTimeConstant=0;
   analyser.connect(volume);volume.connect(audio.musicBus);
   volume.gain.setValueAtTime(0,at);volume.gain.linearRampToValueAtTime(this.gain,at+.008);
   audio.trackVoice={time,rate,at,analyser,volume,next:slot,live:new Map(),end:time};
  }
  const v=audio.trackVoice;
  while(this.blocks.has(v.next)){
   const block=this.blocks.get(v.next),t=v.next*SECONDS;
   const at=v.at+(Math.max(t,v.time)-v.time)/rate;
   // Recover from a late Range response without dropping a musical phrase.
   if(at<ctx.currentTime-.015){this.pause();return null;}
   let stage='createBufferSource',node;
   try{
    node=ctx.createBufferSource();
    stage='connect';
    node.buffer=block;node.playbackRate.value=rate;
    node.connect(v.analyser);
    node.onended=()=>{v.live.delete(node);node.disconnect();};
    stage='start';
    node.start(Math.max(ctx.currentTime,at),Math.max(0,v.time-t));
   }catch(error){
    this.report(stage,error,v.next,at,v);
    try{node?.disconnect();}catch{}
    throw error;
   }
   v.live.set(node,v.next);
   this.lastSchedule={windowIndex:v.next,scheduledAt:at};
   v.next++;v.end=t+block.duration;
  }
  return Math.min(v.end,v.time+Math.max(0,audio.outputTime(display)-v.at)*rate);
 }
 pause(){
  if(this.pending){this.reader.abort();this.pending=null;}
  const v=this.audio.trackVoice;
  if(!v)return;
  this.audio.trackVoice=null;
  const now=this.ctx.currentTime;
  v.volume.gain.cancelScheduledValues(now);
  v.volume.gain.setValueAtTime(v.volume.gain.value,now);
  v.volume.gain.linearRampToValueAtTime(0,now+.006);
  let failed;
  for(const [node,index] of v.live)try{node.stop(now+.007);}catch(error){
   this.report('stop',error,index,now+.007,v);failed??=error;
  }
  setTimeout(()=>{v.analyser.disconnect();v.volume.disconnect();},40);
  if(failed)throw failed;
 }
 dispose(){
  this.pause();this.reader.abort();this.blocks.clear();this.prelude=null;
 }
}
