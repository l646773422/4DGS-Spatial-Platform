const assert=require('node:assert/strict');
(async()=>{
 const {copyBytes,copyBufferRange,yieldToBrowser}=await import('../../ar/task-scheduler.js');
 const source=Uint8Array.from({length:5*1048576},(_,i)=>i%251),target=new Uint8Array(source.length+8);
 let ticks=0;const timer=setInterval(()=>ticks++,0);
 try{
  await copyBytes(source,target,4);assert.deepEqual(target.subarray(4,-4),source);assert.ok(ticks>0,'Large cached copies must yield to timers');
  const result=await copyBufferRange(source.buffer,3,source.length-7);assert.deepEqual(new Uint8Array(result),source.subarray(3,-7));
  const controller=new AbortController();setTimeout(()=>controller.abort(),0);
  await assert.rejects(copyBufferRange(source.buffer,0,source.length,controller.signal),{name:'AbortError'});
  await assert.rejects(async()=>yieldToBrowser(controller.signal),{name:'AbortError'});
  // Actual PICO immersive mode keeps document visible but stops window.rAF.
  let cancelled=0;global.requestAnimationFrame=()=>123;global.cancelAnimationFrame=()=>cancelled++;
  const bounded=await Promise.race([yieldToBrowser().then(()=>true),new Promise(resolve=>setTimeout(()=>resolve(false),250))]);
  assert.equal(bounded,true,'Suspended DOM rAF must not deadlock decoding/upload');assert.ok(cancelled>0);
  const abortXr=new AbortController();const pending=yieldToBrowser(abortXr.signal);abortXr.abort();await assert.rejects(pending,{name:'AbortError'});
  delete global.requestAnimationFrame;delete global.cancelAnimationFrame;
 }finally{clearInterval(timer);}
 console.log('Bounded buffer copies, browser-task yielding and cancellation: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
