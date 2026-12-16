import {RangeSource} from './remote-sequence.js';

const HZ=48000,SECONDS=8,LEAD=6;
const finite=Number.isFinite;
export function symphony(meta,files,index,url){
 const duration=index.frames.length/index.fps;
 const {musicSHA256,musicOffsetSec,bpm,breathsSec,climaxSec,footContacts}=meta;
 const pcm=files.get('score.pcm'),song=files.get('music.ogg')??files.get('music.m4a');
 if(duration<45||duration>90||meta.schemaVersion!==1||
    !/^[0-9a-f]{64}$/.test(musicSHA256)||song?.sha256!==musicSHA256||
    !finite(musicOffsetSec)||musicOffsetSec<=-duration||musicOffsetSec>90||
    !Number.isSafeInteger(pcm?.bytes)||pcm.bytes%4||pcm.bytes>181*HZ*4||
    pcm.bytes/4/HZ+.05<duration+musicOffsetSec||!finite(bpm)||bpm<40||bpm>220)
  throw Error('Unmatched long choreography or score');
 if(!Array.isArray(breathsSec)||!breathsSec.length||!finite(climaxSec)||climaxSec>=duration-5||
    !breathsSec.every((t,i)=>finite(t)&&t>0&&t<duration&&(!i||t>breathsSec[i-1])))
  throw Error('Invalid choreography landmarks');
 const breath=breathsSec.filter(t=>t>=5&&t<climaxSec-.5).at(-1);
 if(!breath||meta.reviewed!==true||!Array.isArray(footContacts)||footContacts.length<2)
  throw Error('Missing approved foot contacts or breath');
 const sides=new Set();
 for(const [i,key] of footContacts.entries()){
  if(!finite(key.time)||key.time<0||key.time>duration||i&&key.time<=footContacts[i-1].time||!(key.left||key.right))
   throw Error('Invalid contact key');
  for(const side of ['left','right']){
   const foot=key[side];if(!foot)continue;
   if(!Array.isArray(foot.position)||foot.position.length!==3||!foot.position.every(finite)||
      !finite(foot.confidence)||foot.confidence<.8||foot.confidence>1)throw Error('Invalid foot label');
   sides.add(side);
  }
 }
 if(sides.size!==2)throw Error('Both soles must be reviewed');
 const line=Object.freeze({long:true,bpm,clipPeriod:duration,awakenAtSec:LEAD,openingDuration:10.5,firstDownbeatSec:LEAD,
  freezeAtSec:LEAD+breath,releaseAtSec:LEAD+climaxSec,finaleAtSec:LEAD+duration-4,
  dissolveAtSec:LEAD+duration-1.9,duration:LEAD+duration,petalAtSec:12,breathsSec});
 return {line,open:(audio,prelude)=>new WindowTrack(audio,new RangeSource(new URL('score.pcm',url),pcm.bytes),line,musicOffsetSec,prelude)};
}

// The original compressed master is hashed at mount time. Only a moving pair
// of 8 s stereo windows from its signed 48 kHz PCM companion enters Web Audio.
class WindowTrack{
 constructor(audio,reader,line,offset,main){
  this.audio=audio;this.ctx=audio.ctx;this.reader=reader;
  this.length=Math.round(line.duration*HZ);
  this.offset=Math.round((offset-LEAD)*HZ);
  this.blocks=new Map();
  if(offset<LEAD){
   this.prelude=[0,1].map(ch=>main.getChannelData(ch).slice(0,LEAD*HZ));
  }
 }
 get bytes(){
  let n=this.prelude?2*4*LEAD*HZ:0;
  for(const b of this.blocks.values())n+=b.length*8;
  return n;
 }
 async fill(i){
  const start=i*HZ*SECONDS,n=Math.min(HZ*SECONDS,this.length-start);
  if(n<=0||this.blocks.has(i))return;
  const signal=this.reader.epoch.signal,first=Math.max(0,-this.offset-start,this.prelude?LEAD*HZ-start:0);
  const at=start+this.offset+first,count=Math.min(n-first,this.reader.size/4-at);
  const bytes=count>0?await this.reader.read(at*4,count*4,signal):null;
  signal.throwIfAborted();
  const source=bytes&&new DataView(bytes.buffer);
  const block=this.ctx.createBuffer(2,n,HZ);
  for(let ch=0;ch<2;ch++){
   const samples=block.getChannelData(ch);
   if(this.prelude&&start===0){
    samples.set(this.prelude[ch]);
    for(let j=0;j<4800;j++)samples[LEAD*HZ-j-1]*=j/4800;
   }
   for(let j=0;j<count;j++)samples[first+j]=source.getInt16(j*4+ch*2,true)/32768;
  }
  this.blocks.set(i,block);
  this.audio.checkBudget();
 }
 async prime(signal){
  const cancel=()=>this.reader.abort();
  signal.addEventListener('abort',cancel,{once:true});
  try{
   for(const i of [0,1]){signal.throwIfAborted();await this.fill(i);}
  }finally{signal.removeEventListener('abort',cancel);}
 }
 request(i){
  if(this.pending||this.blocks.has(i)||i*SECONDS*HZ>=this.length)return;
  const job=this.pending=this.fill(i).catch(e=>{
   if(this.pending===job&&e.name!=='AbortError')this.error=e;
  }).finally(()=>{if(this.pending===job)this.pending=null;});
 }
 sync(time,rate,display){
  if(this.error)throw this.error;
  const slot=Math.floor(time/SECONDS),{audio,ctx}=this;
  if(audio.trackVoice&&audio.trackVoice.rate!==rate)this.pause();
  for(const i of this.blocks.keys())if(i<slot||i>slot+1)this.blocks.delete(i);
  if(!this.blocks.has(slot)){this.request(slot);return time;}
  this.request(slot+1);
  if(!audio.trackVoice){
   const analyser=ctx.createAnalyser(),volume=ctx.createGain(),at=ctx.currentTime+.032;
   analyser.fftSize=4096;analyser.smoothingTimeConstant=0;
   analyser.connect(volume);volume.connect(audio.musicBus);
   volume.gain.setValueAtTime(0,at);volume.gain.linearRampToValueAtTime(.89,at+.008);
   audio.trackVoice={time,rate,at,analyser,volume,next:slot,live:new Set(),end:time};
  }
  const v=audio.trackVoice;
  while(this.blocks.has(v.next)){
   const block=this.blocks.get(v.next),t=v.next*SECONDS;
   const at=v.at+(Math.max(t,v.time)-v.time)/rate;
   // Recover from a late Range response without dropping a musical phrase.
   if(at<ctx.currentTime-.015){this.pause();return time;}
   const node=ctx.createBufferSource();node.buffer=block;node.playbackRate.value=rate;
   node.connect(v.analyser);v.live.add(node);
   node.onended=()=>{v.live.delete(node);node.disconnect();};
   node.start(Math.max(ctx.currentTime,at),Math.max(0,v.time-t));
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
  for(const node of v.live)node.stop(now+.007);
  setTimeout(()=>{v.analyser.disconnect();v.volume.disconnect();},40);
 }
 dispose(){
  this.pause();this.reader.abort();this.blocks.clear();this.prelude=null;
 }
}
