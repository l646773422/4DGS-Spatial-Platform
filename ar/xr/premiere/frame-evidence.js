// 2.5 seconds at 120 Hz plus a separate tail for faults after the entrance.
const WINDOW=320,TAIL=24;
const columns=['frameId','nowMs','intervalMs','predictedDisplayTime','visibility','pose',
 'clockIn','clockOut','actorClipTime','targetFrame','drawnFrame','lastCompletedStep',
 'eyeMask','actorEyeMask','renderedViews','consecutiveFrameErrors','errorAfterStep'];
const rounded=value=>Number.isFinite(value)?Math.round(value*1000)/1000:null;
const bit=eye=>eye==='left'?1:eye==='right'?2:4;

export class FrameEvidence{
 constructor(readClock,checkpoint,glProbe){
  this.glProbe=glProbe;
  this.readClock=readClock;
  this.checkpoint=checkpoint;
  this.window=Array.from({length:WINDOW},()=>({}));
  this.tail=Array.from({length:TAIL},()=>({}));
  this.windowIndex=this.tailIndex=0;
  this.spare={};
  this.marks=new Set();
  this.lastDrawn=null;
 }
 begin(frameId,predictedDisplayTime,visibility,now=performance.now()){
  if(this.frozen)return;
  const clock=this.readClock();
  const row=this.row=this.spare;
  row.frameId=frameId;
  row.nowMs=rounded(now);
  row.intervalMs=this.previousNow==null?null:rounded(now-this.previousNow);
  row.predictedDisplayTime=rounded(predictedDisplayTime);
  row.visibility=visibility;
  row.pose=false;row.gl=undefined;
  row.clockIn=row.clockOut=rounded(clock?.time);
  row.actorClipTime=row.targetFrame=row.drawnFrame=null;
  row.lastCompletedStep=row.errorAfterStep=null;
  row.eyeMask=row.actorEyeMask=row.renderedViews=row.consecutiveFrameErrors=0;
  this.playing=false;this.clip=null;
  this.frameCount=0;
  this.awaken=clock?.line?.awakenAtSec;
  this.previousNow=now;
 }
 get lastCompletedStep(){return this.row?.lastCompletedStep??this.lastStep;}
 pose(valid){if(this.row)this.row.pose=valid;}
 step(name){
  if(!this.row)return;
  this.row.lastCompletedStep=name;
  const samples=this.row.gl;
  if(!samples||name==='rAF'||samples.some(s=>s.after===name))return;
  const gl=this.glProbe();
  if(gl)samples.push({after:name,code:gl.getError()});
 }
 failure(count){
  if(!this.row)return;
  this.row.consecutiveFrameErrors=count;
  this.row.errorAfterStep=this.row.lastCompletedStep;
 }
 scene(scene){
  if(!this.row||!scene)return;
  const {clock}=scene;
  if(!clock){this.step('scene');return;}
  this.row.clockOut=rounded(clock.time);
  if(this.glProbe){
   const delta=this.row.clockOut-this.awaken;
   const tag=delta>=.5?'awaken+0.5':delta>=0?'awaken':'awaken-0.5';
   if(delta>=-.5&&delta<=1.5&&!this.marks.has(tag))this.row.gl=[];
  }
  this.step('scene');
  this.clip=scene.actorTime??clock.actorClipTime;
  this.row.actorClipTime=rounded(this.clip);
  this.playing=clock.playing;
 }
 target(metrics){
  const row=this.row;
  if(!row||!metrics.frameCount)return;
  const {frameCount,fps,clockTargetFrame}=metrics;
  this.frameCount=frameCount;
  const clip=this.clip;
  row.targetFrame=fps&&Number.isFinite(clip)?
   Math.floor(Math.max(0,clip)*fps+1e-7)%frameCount:clockTargetFrame??null;
 }
 draw(eye,index){
  if(!this.row)return;
  this.row.actorEyeMask|=bit(eye);
  this.row.drawnFrame=index??null;
  this.step('actor');
 }
 eye(eye){
  if(!this.row)return;
  this.row.eyeMask|=bit(eye);
  this.row.renderedViews++;
 }
 mark(tag,row){
  if(this.marks.has(tag))return;
  this.marks.add(tag);
  this.checkpoint(tag,{...row});
 }
 checkLag(row){
  const {drawnFrame:drawn,targetFrame:target,nowMs}=row;
  if(drawn!==null){
   if(this.lastDrawn!==null&&drawn!==this.lastDrawn)this.mark('first-frame-change',row);
   this.lastDrawn=drawn;
  }
  const n=this.frameCount;
  const lag=target!=null&&this.lastDrawn!=null&&n?(target-this.lastDrawn+n)%n:0;
  // Small negative drift around frame zero is a leading frame, not a full-loop stall.
  if(!this.playing||!row.pose||row.visibility!=='visible'||lag<=10||lag>=n-1||row.actorClipTime<this.lastClip){
   this.lagStart=null;this.alerted=false;
  }else{
   this.lagStart??=nowMs;
   const durationMs=rounded(nowMs-this.lagStart);
   if(!this.alerted&&durationMs>=1000){
    this.alerted=true;
    this.checkpoint('actor-stall',{...row,lastDrawnFrame:this.lastDrawn,lagFrames:lag,durationMs});
   }
  }
  this.lastClip=row.actorClipTime;
 }
 end(errors=0){
  const row=this.row;
  if(!row)return;
  this.row=null;
  row.consecutiveFrameErrors=Math.max(errors,row.consecutiveFrameErrors);
  this.lastStep=row.lastCompletedStep;
  const time=row.clockOut,at=this.awaken;
  const inWindow=Number.isFinite(at)&&time!=null&&time>=at-1&&time<=at+1.5;
  const pool=inWindow?this.window:this.tail;
  const index=inWindow?this.windowIndex++%WINDOW:this.tailIndex++%TAIL;
  this.spare=pool[index];pool[index]=row;
  if(inWindow){
   if(time>=at-.5)this.mark('awaken-0.5',row);
   if(time>=at)this.mark('awaken',row);
   if(time>=at+.5)this.mark('awaken+0.5',row);
  }
  this.checkLag(row);
 }
 freeze(){
  this.end();
  this.frozen=true;
 }
 pack(limit=WINDOW+TAIL){
  const rows=this.window.concat(this.tail).filter(r=>r.frameId!=null).sort((a,b)=>a.frameId-b.frameId)
   .slice(-limit).map(r=>columns.map(key=>r[key]));
  return {columns,rows};
 }
}
