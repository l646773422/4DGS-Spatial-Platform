// Immersive WebXR owns presentation. On PICO the document can be visible
// while its window rAF queue is stopped. Never wait 50 ms per upload there.
let immersiveTasks=0;
export function beginImmersiveTasks(){
 let released=false;
 immersiveTasks++;
 return ()=>{if(!released){released=true;immersiveTasks--;}};
}

// Prefer a paint opportunity, with a bounded new-task fallback. Immersive XR
// browsers can suspend window.rAF while XRSession.rAF continues rendering.
// A resolved Promise alone would keep running in the same microtask turn.
export function yieldToBrowser(signal){
 signal?.throwIfAborted();
 return new Promise((resolve,reject)=>{
  let frame=null,timer=null;
  const cleanup=()=>{if(frame!==null)cancelAnimationFrame(frame);clearTimeout(timer);signal?.removeEventListener('abort',abort);};
  const finish=()=>{cleanup();resolve();};
  const abort=()=>{cleanup();reject(signal.reason);};
  signal?.addEventListener('abort',abort,{once:true});
  if(!immersiveTasks&&typeof requestAnimationFrame==='function'&&(typeof document==='undefined'||!document.hidden)){
   timer=setTimeout(finish,50);
   frame=requestAnimationFrame(()=>{frame=null;clearTimeout(timer);timer=setTimeout(finish,0);});
  }else timer=setTimeout(finish,0);
 });
}

export async function copyBytes(source,target,targetOffset=0,signal){
 signal?.throwIfAborted();
 let offset=0,began=performance.now(),bytes=0;
 while(offset<source.length){
  const next=Math.min(source.length,offset+262144);
  target.set(source.subarray(offset,next),targetOffset+offset);bytes+=next-offset;offset=next;
  if(offset<source.length&&(bytes>=1048576||performance.now()-began>=2)){
   await yieldToBrowser(signal);began=performance.now();bytes=0;
  }
 }
}

// Copy compressed clips in bounded turns instead of one large ArrayBuffer.slice.
export async function copyBufferRange(buffer,start,end,signal){
 signal?.throwIfAborted();
 const source=new Uint8Array(buffer,start,end-start),target=new Uint8Array(source.length);
 await yieldToBrowser(signal);
 await copyBytes(source,target,0,signal);
 return target.buffer;
}
