// Opt-in diagnostics. Record state transitions and one sample per second.
// Never serialise XR poses, input sources, camera images, URLs or error messages.
const key='lumina.premiere.trace.v1';
const token=value=>typeof value==='string'&&/^[a-zA-Z0-9_.-]{1,40}$/.test(value)?value:'unknown';
const ms=seconds=>Number.isFinite(seconds)?Math.round(seconds*1000):null;

// Count color and alpha in a small patch of our virtual layer only. Issue
// reads inside XR rAF and fetch once the fence signals, never wait on the GPU.
// No pixel values leave this function or enter the log.
const side=16,eyeBytes=side*side*4;
function eyeCounts(bytes,offset){
 let lit=0,alpha=0;
 for(let i=offset;i<offset+eyeBytes;i+=4){
  if(bytes[i+3]>8)alpha++;
  if(Math.max(bytes[i],bytes[i+1],bytes[i+2])>8)lit++;
 }
 return {lit,alpha};
}

export function clockGate(host,scene){
 if(host.phase!=='running')return host.phase;
 if(host.session?.visibilityState!=='visible')return host.session?.visibilityState??'no-session';
 if(!host.state.current?.tracking)return 'tracking';
 if(host.renderer?.waitingForFocus)return 'focus-settling';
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
  this.gpuPeak=this.gpuSample=null;
  this.eyeStep=-1;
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
 releaseEyes(){
  const p=this.eyeRead;
  if(!p)return;
  this.eyeRead=null;
  if(p.fence)p.gl.deleteSync(p.fence);
  p.gl.deleteBuffer(p.buffer);
 }
 sampleEyes(views,clock){
  const {gl,layer,state}=this.host;
  if(!gl||this.eyeStep===Infinity)return;
  const pack=gl.PIXEL_PACK_BUFFER;
  try{
   const p=this.eyeRead;
   if(p){
    const status=gl.clientWaitSync(p.fence,0,0);
    if(status===gl.TIMEOUT_EXPIRED)return;
    if(status===gl.WAIT_FAILED)throw Error('Fence failed');
    const bytes=new Uint8Array(eyeBytes*2);
    gl.bindBuffer(pack,p.buffer);
    try{gl.getBufferSubData(pack,0,bytes);}finally{gl.bindBuffer(pack,null);}
    const left=eyeCounts(bytes,0),right=eyeCounts(bytes,eyeBytes);
    this.releaseEyes();
    this.mark('eye-output',{task:p.task,score:p.score,leftLit:left.lit,rightLit:right.lit,
     leftAlpha:left.alpha,rightAlpha:right.alpha});
    return;
   }
   if(views!==2||!layer||this.host.session?.visibilityState!=='visible')return;
   const t=clock?.time??0,step=t>=18?3:t>=7?2:t>=1?1:0;
   if(step<=this.eyeStep||step&&!clock?.playing)return;
   const eyes=['left','right'].map(eye=>state.current.views.find(v=>v.eye===eye)?.viewport);
   if(!eyes.every(v=>v&&v.width>=side&&v.height>=side))return;
   const buffer=gl.createBuffer();
   if(!buffer)throw Error('No readback buffer');
   this.eyeStep=step;
   const read=this.eyeRead={gl,buffer,task:['entry','opening','dance','finale'][step],score:ms(t)};
   gl.bindFramebuffer(gl.READ_FRAMEBUFFER,layer.framebuffer);
   gl.bindBuffer(pack,buffer);
   try{
    gl.bufferData(pack,eyeBytes*2,gl.STREAM_READ);
    eyes.forEach((v,i)=>gl.readPixels(v.x+Math.floor((v.width-side)/2),v.y+Math.floor((v.height-side)/2),
     side,side,gl.RGBA,gl.UNSIGNED_BYTE,i*eyeBytes));
   }finally{gl.bindBuffer(pack,null);}
   read.fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);
   if(!read.fence)throw Error('No readback fence');
  }catch{
   this.releaseEyes();this.eyeStep=Infinity;this.mark('eye-read-unavailable');
  }
 }
 frame(views){
  if(!this.active)return;
  const now=performance.now(),gap=now-this.lastFrame;
  this.longestGap=Math.max(this.longestGap,gap);
  if(this.renderStart!=null)this.longestRender=Math.max(this.longestRender,now-this.renderStart);
  this.renderStart=null;this.lastFrame=now;this.frames++;this.stereo+=Number(views===2);
  // Observe the existing delayed result without consuming it or synchronizing GL.
  const gpu=this.host.renderer?.qualityTimer?.sample;
  if(gpu&&gpu!==this.gpuSample){
   this.gpuSample=gpu;
   this.gpuPeak=Math.max(this.gpuPeak??0,gpu.ms);
  }
  const scene=this.scene(),gate=clockGate(this.host,scene);
  this.sampleEyes(views,scene?.snapshot?.clock);
  const step=scene?.snapshot?.state?.arrival?.step??null;
  if(this.lastGate!==gate||this.lastStep!==step||gap>500||now-this.lastSample>=1000){
   this.sample(this.lastGate!==gate?'gate':gap>500?'gap':'sample',now);
   this.lastGate=gate;this.lastStep=step;
  }
 }
 sample(event,now){
  const host=this.host,scene=this.scene(),clock=scene?.snapshot?.clock,r=host.renderer;
  const actor=r?.motionFrames?.[0]?.actor,stage=r?.stage,record=host.state.current;
  if(this.gpuPeak!=null){
   this.mark('gpu-peak-ms',{frames:this.frames,render:Math.round(this.gpuPeak*100)/100});
   this.gpuPeak=null;
  }
  this.mark(event,{gate:clockGate(host,scene),loading:this.loading,
   hud:r?.waitingForFocus?null:scene?.snapshot?.state?.arrival?.step??null,status:scene?.stageStatus??null,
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
  this.releaseEyes();
  this.mark('end',{frames:this.frames,stereo:this.stereo});
  this.detach();clearInterval(this.timer);this.active=false;this.flush();
 }
}
