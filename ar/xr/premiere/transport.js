import {isNaturalReveal} from '../show-timing.js';
import {ShowClock} from '../objects/stage/show-clock.js';
import {assertCueSheet,shortForm} from './cue-sheet.js';

const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
export {shortForm};

// Keep the authored span finite for the editor. Only the playback clock is unbounded.
const limit=line=>line.continuous?Infinity:line.duration;

export function sampleCue(line,t,clipLength=line.clipPeriod){
 const {awakenAtSec:wake,freezeAtSec:freeze,releaseAtSec:release,duration}=line;
 t=clamp(t,0,limit(line));
 const before=t<wake,hold=!line.continuous&&t>=freeze&&t<release;
 let actorClipTime=before?0:hold?freeze-wake-.0001:t>=release?t-release:t-wake;
 // Keep both complete takes for ID01 and scale the source phase for other
 // short clips. There is no accumulated rate change across the hold.
 if(line.continuous)actorClipTime=before?0:(t-wake)%clipLength;
 else if(line.long)actorClipTime=clamp(t-wake,0,Math.max(0,clipLength-.0001));
 else if(clipLength>0)actorClipTime*=clipLength/line.clipPeriod;
 const reveal=isNaturalReveal(line.entryMode)||['blackout-drop','spotlight-reveal'].includes(line.entryMode);
 const effect=!line.continuous&&t>=line.dissolveAtSec?'dissolve':reveal?null:
  before?(t<wake-1.5?'gather':'statue'):t<wake+.95?'awaken':null;
 const phase=effect==='gather'?clamp((t-(wake-3.7))/2.2,0,1):effect==='awaken'?(t-wake)/.95:
  effect==='dissolve'?clamp((t-line.dissolveAtSec)/(duration-line.dissolveAtSec),0,1):1;
 return {openingTime:t<line.introDuration?t:null,scoreTimeMain:t-(line.mainOffsetSec??0),
  actorClipTime:Math.max(0,actorClipTime),actorFx:effect,fxProgress:phase,hold,
  act:line.continuous?(before?0:1):line.long?(before?1:t<freeze?2:t<release?3:t<line.finaleAtSec?4:5):before?0:hold?2:t>=release?3:1,ended:t>=limit(line)};
}

export class ShowTransport{
 constructor(audio,line=shortForm){
  this.audio=audio;this.clock=new ShowClock({audio,bpm:line.bpm});
  this.pending=[];this.previewSeekTime=null;this.playing=true;
  this.lastHit=-Infinity;this.revision=0;
  this.select(line);
 }
 get scoreTime(){return this.clock.time;}
 get time(){return this.scoreTime;}
 select(line,clipLength=line.clipPeriod){
  this.line=assertCueSheet(line,clipLength);this.clipLength=clipLength;
  this.seek(0);this.playing=true;
 }
 retime(line){
  this.line=assertCueSheet(line,this.clipLength);
  this.cancel();
  if(this.time>limit(line))this.clock.seek(line.duration);
  if(this.previewSeekTime!==null)this.previewSeekTime=Math.min(this.previewSeekTime,limit(line));
  this.ended=this.time>=limit(line);
  if(this.ended)this.clock.suspend();
 }
 cancel(){
  this.pending.length=0;this.lastHit=-Infinity;
  this.audio?.pool?.cancel('phrase');this.revision++;
 }
 suspend(){
  this.cancel();this.clock.suspend();this.running=false;
 }
 pause(){this.playing=false;this.suspend();}
 resume(){if(!this.ended)this.playing=true;}
 seek(seconds){
  if(!Number.isFinite(seconds))throw Error('Invalid score position');
  this.cancel();this.previewSeekTime=null;
  this.clock.seek(clamp(seconds,0,limit(this.line)));
  this.ended=this.time>=limit(this.line);
  this.running=false;
 }
 replay(){this.seek(0);this.playing=true;}
 preview(seconds){
  if(!Number.isFinite(seconds))throw Error('Invalid preview position');
  if(this.previewSeekTime===null){
   this.wasPlaying=this.playing;
   this.pause();
  }
  this.previewSeekTime=clamp(seconds,0,limit(this.line));
  return sampleCue(this.line,this.previewSeekTime,this.clipLength);
 }
 commitPreview(seconds=this.previewSeekTime){
  if(this.previewSeekTime===null)return;
  this.seek(seconds);this.playing=!!this.wasPlaying&&!this.ended;
 }
 trigger({position,side,replyPosition=position,kind='touch',note=0,strength=.65,input}={}){
  const t=this.time;
  if(!this.running||this.ended||this.previewSeekTime!==null||t<this.line.awakenAtSec||
     (!this.line.continuous&&t>=this.line.dissolveAtSec)||t-this.lastHit<.35)return null;
  const voice=this.audio?.trackVoice;
  const lead=voice&&this.audio.ready?Math.max(0,voice.time+(this.audio.ctx.currentTime+.008-voice.at)*voice.rate-t):0;
  const eighth=30/this.line.bpm;
  const origin=this.line.firstDownbeatSec;
  const at=origin+(Math.floor((t+lead-origin)/eighth+1e-7)+1)*eighth;
  if(at>=limit(this.line))return null;
  this.lastHit=t;
  const event=Object.freeze({at,kind,note,strength,side,revision:this.revision,position:position?[...position]:null,from:t});
  this.pending.push(event);
  this.audio?.stinger?.(6,position,.105,null,'preview');
  this.audio?.pulse?.(input,.23,22);
  this.audio?.stinger?.(note,replyPosition,strength,at);
  return event;
 }
 tick(frame,{playing=true,timeScale=1,hidden=false}={}){
  const visible=!hidden&&!frame.roomWait&&(frame.visibility==null?!globalThis.document?.hidden:frame.visibility==='visible');
  const active=this.playing&&!this.ended&&playing&&timeScale>0&&visible&&this.previewSeekTime===null;
  if(this.running&&(!active||timeScale!==this.scale||this.muted!==this.audio?.muted))this.suspend();
  this.running=active;this.scale=timeScale;this.muted=this.audio?.muted;
  const raw=this.clock.tick(frame,{playing:active,timeScale,hidden:!visible,bpm:this.line.bpm});
  frame.evidence?.step('audio');
  const time=Math.min(this.previewSeekTime??raw.time,limit(this.line));
  const cue=sampleCue(this.line,time,this.clipLength);
  const events=[];
  while(this.pending.length&&this.pending[0].at<=time+1e-6)events.push(this.pending.shift());
  if(cue.ended&&this.previewSeekTime===null&&!this.ended){
   this.ended=true;this.clock.time=this.line.duration;this.pause();
  }
  const beat=time*this.line.bpm/60;
  return this.snapshot=Object.freeze({...raw,...cue,time,beat,phase:beat%1,scoreTime:this.scoreTime,
   previewSeekTime:this.previewSeekTime,stageTime:time,playing:this.running,events,revision:this.revision});
 }
 dispose(){this.suspend();this.clock.dispose();this.audio=null;}
}
