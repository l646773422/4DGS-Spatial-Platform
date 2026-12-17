// This file lives only in the temporary test APK. It never requests an XR session or plays sound.
(()=>{
 if(!window.premiere?.preflight?.result)return 'waiting';
 if(window.offlineProbeResult)return window.offlineProbeResult;
 window.offlineProbeResult='checking';

 async function digest(){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('abc'));
  return Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('')===
   'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
 }
 async function range(){
  const reply=await fetch('../content/id01/model.ftc',{headers:{Range:'bytes=0-3'},redirect:'error'});
  return reply.status===206&&/^bytes 0-3\/\d+$/.test(reply.headers.get('Content-Range'))&&
   /^"[a-f0-9]{64}"$/.test(reply.headers.get('ETag'))&&await reply.text()==='FTC1';
 }
 async function decoder(type){
  const ctx=new OfflineAudioContext(1,4096,48000);
  const response=await fetch('./premiere/audio/probe.'+type);
  const buffer=await ctx.decodeAudioData(await response.arrayBuffer());
  return buffer.sampleRate===48000&&buffer.length>0;
 }
 async function worker(type){
  const source='self.onmessage=e=>self.postMessage(e.data+1)';
  const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
  let thread;
  try{
   thread=new Worker(url,{type});
   return await new Promise(resolve=>{
    thread.onmessage=event=>resolve(event.data===42);
    thread.onerror=()=>resolve(false);
    thread.postMessage(41);
   });
  }finally{
   thread?.terminate();
   URL.revokeObjectURL(url);
  }
 }
 const tests={
  crypto:digest,range,
  esm:async()=>(await import(new URL('./offline/api.js',document.baseURI).href)).offline,
  classicWorker:()=>worker('classic'),moduleWorker:()=>worker('module'),
  basisWasm:async()=>(await WebAssembly.compileStreaming(
   fetch('../vendor/three/examples/jsm/libs/basis/basis_transcoder.wasm'))) instanceof WebAssembly.Module,
  ogg:()=>decoder('ogg'),m4a:()=>decoder('m4a')
 };
 Promise.all(Object.entries(tests).map(async([name,test])=>{
  try{return name+'='+!!(await test())}catch{return name+'=error'}
 })).then(values=>window.offlineProbeResult=values.join(','));
 return 'checking';
})()
