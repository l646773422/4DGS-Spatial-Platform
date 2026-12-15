function download(blob,name){
 if(!blob?.size)throw Error('未生成有效画面');
 const link=document.createElement('a');
 link.download='lumina-'+name+'-'+Date.now()+'.'+(blob.type.startsWith('image/')?'png':'webm');
 link.href=URL.createObjectURL(blob);
 link.click();
 setTimeout(()=>URL.revokeObjectURL(link.href),20000);
}

// Record the resolved canvas, keeping all editor chrome out of the stream.
// A second output from the show mixer carries the same gain and spatial mix.
export class Capture{
 constructor(canvas,audio,update,error){
  Object.assign(this,{canvas,audio,update,error});
 }
 shot(name){
  this.canvas.toBlob(blob=>{
   try{download(blob,name);}catch(e){this.error(e);}
  },'image/png');
 }
 toggle(name){
  if(this.recorder){this.stop();return;}
  const {audio,canvas}=this;
  const stream=canvas.captureStream(30);
  let mix,silence;
  const cleanup=()=>{
   clearTimeout(this.drainTimer);
   this.stopRequested=this.hasVideo=false;
   silence?.stop();silence?.disconnect();
   if(mix)audio.master?.disconnect(mix);
   for(const track of stream.getTracks())track.stop();
   this.recorder=null;this.update(false);
  };
  try{
   if(audio.ensureContext()){
    mix=audio.ctx.createMediaStreamDestination();
    // WebAudio can stop pulling an idle graph after the last SFX decays.
    // Without PCM timestamps the AV muxer may emit a zero-byte recording.
    silence=audio.ctx.createConstantSource();
    silence.offset.value=0;silence.connect(mix);silence.start();
    audio.master.connect(mix);
    stream.addTrack(mix.stream.getAudioTracks()[0]);
   }
   const chunks=[];
   const mimeType=['video/webm;codecs=vp8,opus','video/webm;codecs=vp9,opus','video/webm']
    .find(type=>MediaRecorder.isTypeSupported(type));
   if(!mimeType)throw Error('此浏览器无法录制 WebM');
   const recorder=this.recorder=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:18000000});
   recorder.ondataavailable=e=>{
    if(e.data.size)chunks.push(e.data);
    // Some encoders emit an empty first timeslice before their first
    // keyframe. Let a short recording drain instead of exporting 0 bytes.
    if(e.data.size>1024)this.hasVideo=true;
    if(this.stopRequested&&this.hasVideo&&recorder.state==='recording')recorder.stop();
   };
   recorder.onerror=e=>this.error(e.error);
   recorder.onstop=()=>{
    cleanup();
    try{download(new Blob(chunks,{type:mimeType}),name);}catch(e){this.error(e);}
   };
   recorder.start(250);
   this.update(true);
  }catch(e){cleanup();throw e;}
 }
 stop(force=false){
  const r=this.recorder;
  if(r?.state!=='recording')return;
  if(force||this.hasVideo){r.stop();return;}
  if(this.stopRequested)return;
  this.stopRequested=true;
  this.update(true,true);
  r.stream.getVideoTracks()[0]?.requestFrame?.();
  this.drainTimer=setTimeout(()=>{if(r.state==='recording')r.stop();},4000);
 }
}

