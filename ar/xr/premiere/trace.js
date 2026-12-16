// Opt-in diagnostics. Record state transitions and one sample per second.
// Never serialise XR poses, input sources, camera images, URLs or error messages.
const key='lumina.premiere.trace.v1';
const token=value=>typeof value==='string'&&/^[a-zA-Z0-9_.-]{1,40}$/.test(value)?value:'unknown';
const ms=seconds=>Number.isFinite(seconds)?Math.round(seconds*1000):null;

export function clockGate(host,scene){
 if(host.phase!=='running')return host.phase;
 if(host.session?.visibilityState!=='visible')return host.session?.visibilityState??'no-session';
 if(!host.state.current?.tracking)return 'tracking';
 if(!scene?.director)return 'director';
 if(scene.venueChange)return 'venue-change';
 if(scene.stageStatus!=='ready')return 'stage';
 if(!scene.canPerform)return 'performer';
 if(!host.renderer?.stage?.warmed)return 'shaders';
 if(!host.renderer.stage.primed)return 'first-draw';
 const clock=scene.snapshot?.clock;
 if(clock?.ended)return 'ended';
 if(!scene.director.playing||!scene.director.clock.playing)return 'paused';
 if(clock?.previewSeekTime!=null)return 'seek';
 return clock?.playing?'playing':'waiting';
}

export class PremiereTrace{
 constructor(lan){
  this.lan=lan;
  this.active=false;
  try{this.previous=JSON.parse(localStorage.getItem(key));}catch{}
  for(const type of ['visibilitychange','freeze','resume'])document.addEventListener(type,()=>this.mark(type));
  for(const type of ['focus','blur','pageshow','pagehide'])window.addEventListener(type,()=>this.mark(type));
  window.addEventListener('error',e=>this.error('window',e.error));
  window.addEventListener('unhandledrejection',e=>this.error('promise',e.reason));
 }
 start(host,scene,audio,mode,stage){
  this.host=host;this.scene=scene;this.audio=audio;
  this.run=Date.now();this.origin=performance.now();this.entries=[];this.active=true;
  this.seq=this.frames=this.stereo=this.longestGap=this.longestRender=0;
  this.lastFrame=this.lastSample=this.origin;
  this.lastStep=this.failure=this.renderStart=this.lastGate=null;
  this.sent=0;this.inFlight=false;
  const canvas=host.canvas;
  this.lost=()=>this.mark('context-lost');
  canvas.addEventListener('webglcontextlost',this.lost);
  this.detach=()=>canvas.removeEventListener('webglcontextlost',this.lost);
  this.loading='engine';
  this.mark('click',{mode,stage,activation:!!navigator.userActivation?.isActive});
  this.timer=setInterval(()=>{
   const now=performance.now();
   if(now-this.lastFrame>=1000)this.sample('no-xr-frame',now);
  },1000);
 }
 mark(event,data={}){
  if(!this.active)return;
  const entry={run:this.run,seq:++this.seq,at:Date.now(),ms:Math.round(performance.now()-this.origin),
   event,phase:this.host.phase,doc:document.visibilityState,focus:document.hasFocus(),
   xr:this.host.session?.visibilityState??null,...data};
  for(const k in entry)if(typeof entry[k]==='string')entry[k]=token(entry[k]);
  this.entries.push(entry);
  // Keep the start of the run even during a prolonged interruption.
  if(this.entries.length>150)this.entries.splice(40,1);
  if(!this.pending){
   this.pending=setTimeout(()=>this.flush(),150);
  }
 }
 flush(){
  clearTimeout(this.pending);this.pending=null;
  if(!this.entries?.length)return;
  try{localStorage.setItem(key,JSON.stringify(this.entries));}catch{}
  if(this.lan&&!this.inFlight)void this.send(this.run);
 }
 async send(run){
  // A queued beacon can be lost when PICO backgrounds the browser. Advance
  // the cursor only on acknowledgement. Retry on the next sample, off the XR path.
  this.inFlight=true;
  try{
   while(this.run===run){
    const batch=this.entries.filter(row=>row.seq>this.sent).slice(0,24);
    if(!batch.length)return;
    const response=await fetch('/_premiere_trace',{method:'POST',keepalive:true,
     headers:{'Content-Type':'application/json'},body:JSON.stringify(batch),
     credentials:'omit',redirect:'error',signal:AbortSignal.timeout(5000)});
    if(this.run!==run||!response.ok)return;
    this.sent=batch.at(-1).seq;
   }
  }catch{}finally{if(this.run===run)this.inFlight=false;}
 }
 step(name,data){
  if(!this.active)return;
  this.loading=name;
  this.mark(name,data);
 }
 error(where,error){
  if(!this.active)return;
  this.mark('error',{where:token(where),name:token(error?.name)});
  this.flush();
 }
 beginFrame(){
  this.renderStart=performance.now();
 }
 frame(views){
  if(!this.active)return;
  const now=performance.now(),gap=now-this.lastFrame;
  this.longestGap=Math.max(this.longestGap,gap);
  if(this.renderStart!=null)this.longestRender=Math.max(this.longestRender,now-this.renderStart);
  this.renderStart=null;this.lastFrame=now;this.frames++;this.stereo+=Number(views===2);
  const scene=this.scene(),gate=clockGate(this.host,scene);
  const step=scene?.snapshot?.state?.arrival?.step??null;
  if(this.lastGate!==gate||this.lastStep!==step||gap>500||now-this.lastSample>=1000){
   this.sample(this.lastGate!==gate?'gate':gap>500?'gap':'sample',now);
   this.lastGate=gate;this.lastStep=step;
  }
 }
 sample(event,now){
  const host=this.host,scene=this.scene(),clock=scene?.snapshot?.clock,r=host.renderer;
  const actor=r?.motionFrames?.[0]?.actor,stage=r?.stage,record=host.state.current;
  this.mark(event,{gate:clockGate(host,scene),loading:this.loading,
   hud:scene?.snapshot?.state?.arrival?.step??null,status:scene?.stageStatus??null,
   ready:!!scene?.canPerform,warmed:!!stage?.warmed,primed:!!stage?.primed,
   tracking:!!record?.tracking,frames:this.frames,stereo:this.stereo,
   sinceFrame:Math.round(now-this.lastFrame),gap:Math.round(this.longestGap),
   render:Math.round(this.longestRender),playing:!!clock?.playing,score:ms(clock?.time),
   source:clock?.source??null,actor:ms(actor?.metrics?.time),drawn:!!actor?.renderer?.lastDrawStats?.drawn,
   audio:this.audio.ctx?.state??null,audioTime:ms(this.audio.ctx?.currentTime),
   contextLost:!!host.contextLost,errors:record?.errors.length??0});
  this.longestGap=this.longestRender=0;this.lastSample=now;
 }
 stop(){
  if(!this.active)return;
  this.mark('end',{frames:this.frames,stereo:this.stereo});
  this.detach();clearInterval(this.timer);this.active=false;this.flush();
 }
}
