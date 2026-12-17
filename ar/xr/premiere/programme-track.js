import {shortForm} from './cue-sheet.js';
import {loopFrames} from './window-track.js';

const HZ=48000,frames=t=>Math.round(t*HZ);
const clamp=x=>Math.min(1,Math.max(0,x));
const tau=2*Math.PI;

// Both five-bar phrases in the stage masters have a pickup. Crossfade into that
// pickup before each downbeat, bypassing the freeze bar and the closing silence.
const firstTake=frames(shortForm.awakenAtSec),secondTake=frames(shortForm.releaseAtSec);
const takeLength=frames(shortForm.clipPeriod),pickup=frames(.38);

// A seekable, quiet fallback for the vault, folio and title. Generate only the
// current window, directly into the same stereo bus as the other two tracks.
function prelude(left,right,start,n,bpm,endSec=18.75){
 const interval=60/bpm,scale=[220,277.18,329.63,415.3,493.88,554.37,659.26,830.61];
 for(let j=0;j<n;j++){
  const t=(start+j)/HZ,beat=Math.floor(t/interval),u=t-beat*interval;
  const freq=scale[(beat*3+(t>=15.8?1:0))%8];
  const p=tau*freq*u;
  const note=.095*clamp(u*360)*Math.exp(-u*6)*(Math.sin(p)+.24*Math.sin(2.003*p));
  const bed=.035*(Math.sin(t*tau*110)+Math.sin(t*tau*164.81));
  const depth=clamp((t-.55)*1.2)*clamp((endSec-.35-t)*1.8);
  const pan=.35*Math.sin(beat);
  left[j]+=depth*(bed+note*(1-pan));right[j]+=depth*(bed+note*(1+pan));
 }
}

// All slots share the same pair of 8-second output blocks. A compressed stage
// master is retained once. Local PCM is read sequentially in half-second slices.
export class ProgrammeReader{
 constructor({main,intro,cue},line,settings){
  this.main=main;this.intro=intro;this.cue=cue;this.line=line;this.settings=settings;
  this.epoch=new AbortController();
  this.size=frames(line.duration)*4;
  this.retainedBytes=main?.buffer?main.buffer.length*8:0;
 }
 abort(){
  this.epoch.abort();this.epoch=new AbortController();
  for(const track of [this.intro,this.cue,this.main])track?.reader?.abort();
 }
 async render(block,start,signal){
  const {main,intro,cue,line,settings}=this;
  const left=block.getChannelData(0),right=block.getChannelData(1);
  const n=block.length,wake=frames(line.awakenAtSec),end=line.continuous?Infinity:frames(line.duration);
  const drop=line.entryMode==='blackout-drop';
  const transition=frames(line.transitionSec),begin=line.introDuration?wake:0;
  async function add(track,from,to,offset,level,fit='pad',fade=480){
   if(!track)return;
   const {buffer,reader,meta}=track;
   const samples=buffer?.length??reader.size/4;
   const loop=fit==='loop'&&samples-offset<to-from;
   const phrases=loop&&line.continuous&&buffer&&offset>=0&&samples>=secondTake+takeLength;
   const period=loop?loopFrames(samples,line.bpm,meta?.firstDownbeatSec):samples;
   const last=Math.min(start+n,to,loop?Infinity:from+samples-offset);
   const first=Math.max(start,from,from-offset);
   const repeated=reader&&loop&&period<=HZ/2&&first<last?await reader.read(0,period*4,signal):null;
   for(let cursor=first;cursor<last;){
    const elapsed=cursor-from+offset;
    let at=elapsed%period,available=period-at,next=0;
    if(phrases){
     if(elapsed<firstTake)available=firstTake-elapsed;
     else{
      const phase=(elapsed-firstTake)%(2*takeLength);
      at=(phase<takeLength?firstTake:secondTake)+phase%takeLength;
      next=phase<takeLength?secondTake:firstTake;
      available=takeLength-phase%takeLength;
     }
    }
    const count=Math.min(last-cursor,available,HZ/2);
    const chunk=repeated??(reader?await reader.read(at*4,count*4,signal):null);
    // A local PCM cut may not fall at a zero crossing. Ease the first few
    // milliseconds from the preceding sample without shifting the beat grid.
    const ramp=loop&&line.continuous&&!phrases?Math.min(192,period>>2):0;
    const seam=reader&&at<ramp&&elapsed>=period?
     repeated??await reader.read((period-1)*4,4,signal):null;
    signal.throwIfAborted();
    const view=chunk&&new DataView(chunk.buffer,chunk.byteOffset,chunk.byteLength);
    const l=buffer?.getChannelData(0),r=buffer?.getChannelData(1);
    const tail=seam&&new DataView(seam.buffer,seam.byteOffset+seam.byteLength-4,4);
    for(let j=0;j<count;j++){
     const k=cursor+j,i=k-start,index=(repeated?at+j:j)*4;
     const gain=level*clamp((k-from)/192)*clamp((to-k)/fade);
     let a=view?view.getInt16(index,true)/32768:l[at+j];
     let b=view?view.getInt16(index+2,true)/32768:r[at+j];
     const remaining=available-j;
     if(next&&remaining<pickup){
      const mix=.5+.5*Math.cos(Math.PI*remaining/pickup);
      a+=(l[next-remaining]-a)*mix;
      b+=(r[next-remaining]-b)*mix;
     }else if(at+j<ramp&&elapsed>=period){
      const mix=1-(at+j)/ramp;
      a+=((tail?tail.getInt16(0,true)/32768:l[period-1])-a)*mix;
      b+=((tail?tail.getInt16(2,true)/32768:r[period-1])-b)*mix;
     }
     left[i]+=gain*a;right[i]+=gain*b;
    }
    cursor+=count;
   }
  }
  this.part='intro';
  if(begin>start){
   if(intro)await add(intro,0,transition,0,.85,'pad',frames(.26));
   else if(!settings.introTrack){
    const length=Math.min(n,transition-start);
    prelude(left,right,start,length,line.bpm,line.transitionSec);
    for(let i=Math.max(0,length-frames(.26));i<length;i++){
     const weight=clamp((transition-start-i)/frames(.26));left[i]*=weight;right[i]*=weight;
    }
   }
  }
  this.part='main';
  await add(main,begin,end,frames(settings.offsetSec)+(begin?frames(line.awakenAtSec-line.mainOffsetSec):0),
   1,line.continuous?'loop':settings.fit,settings.fit==='trim'?frames(.8):480);
  if(!begin&&drop){
   for(let i=Math.max(0,transition-start);i<Math.min(n,wake-start);i++){
    const k=i+start;
    const dip=.08+.92*clamp(Math.max(1-(k-transition)/9600,1-(wake-k)/2400));
    left[i]*=dip;right[i]*=dip;
   }
  }
  if(cue){
   this.part='transition';
   await add(cue,transition,wake,0,.86,'trim',frames(.08));
  }
  this.part=null;
 }
}
