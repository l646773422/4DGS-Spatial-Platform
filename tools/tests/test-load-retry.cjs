const assert=require('node:assert/strict');
(async()=>{
 const {AssetSource}=await import('../../ar/asset-source.js');
 const {ResidentSequence}=await import('../../ar/generated/ftc-core.js');
 const content={id:'sample',name:'Sample',configUrl:'https://example.test/config.json'};
 const config={asset:'./model.ftc',sha256:'a'.repeat(64),referenceHeight:1,pivot:[0,0,0],sourceRight:[1,0,0],sourceUp:[0,1,0],sourceFront:[0,0,1]};
 const payload=()=>new Response(new Uint8Array([1,2,3,4]),{headers:{'Content-Length':'4'}});
 const options={delays:[0,0],timeoutMs:1000};
 const sourceFor=fetchImpl=>new AssetSource(content,{...options,fetchImpl});
 let configs=0,models=0,caches=[],progress=[];
 const recovered=sourceFor(async function(url,options){
  assert.ok(this===undefined||this===globalThis,'Fetch implementations must be invoked without binding the source as this');
  if(String(url).endsWith('config.json')){configs++;return Response.json(config);}
  caches.push(options.cache);return ++models<3?new Response('',{status:503}):payload();
 });recovered.subscribe(p=>progress.push(p));
 assert.deepEqual([...new Uint8Array((await recovered.promise).buffer)],[1,2,3,4]);
 assert.equal(configs,1);assert.equal(models,3);assert.deepEqual(caches,['force-cache','reload','reload']);
 assert.equal(progress.filter(p=>p.retrying).length,2);assert.ok(!progress.some(p=>p.stage==='error'));
 const freshCaches=[];
 const fresh=new AssetSource(content,{...options,cache:'reload',fetchImpl:async(url,options)=>{freshCaches.push(options.cache);return String(url).endsWith('config.json')?Response.json(config):payload();}});
 await fresh.promise;assert.deepEqual(freshCaches,['reload','reload'],'Manual recovery refreshes both config and model');
 for(const status of [401,403,404]){
  let calls=0;const source=sourceFor(async url=>String(url).endsWith('config.json')?Response.json(config):(++calls,new Response('',{status})));
  await assert.rejects(source.promise,e=>e.sourceExhausted&&e.stage==='download');assert.equal(calls,1);
 }
 let failures=0;
 const unavailable=sourceFor(async()=>{failures++;throw new TypeError('network offline');});
 await assert.rejects(unavailable.promise,e=>e.sourceExhausted&&e.stage==='config');assert.equal(failures,3);
 const invalid=sourceFor(async()=>Response.json({...config,referenceHeight:0}));
 await assert.rejects(invalid.promise,e=>!e.retryable&&e.sourceExhausted&&e.stage==='config');
 let chunks=0;
 const truncated=sourceFor(async url=>String(url).endsWith('config.json')?Response.json(config):++chunks===1?new Response(new Uint8Array([1]),{headers:{'Content-Length':'4'}}):payload());
 await truncated.promise;assert.equal(chunks,2,'Truncated cached body is re-fetched');
 let hanging=0;
 const timeout=new AssetSource(content,{...options,timeoutMs:12,fetchImpl:async(url,{signal})=>{hanging++;return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true}));}});
 await assert.rejects(timeout.promise,/长时间没有响应/);assert.equal(hanging,3);
 let stalled=0;
 const bodyTimeout=new AssetSource(content,{...options,timeoutMs:12,fetchImpl:async url=>String(url).endsWith('config.json')?Response.json(config):(++stalled,new Response(new ReadableStream({start(){}}),{headers:{'Content-Length':'4'}}))});
 await assert.rejects(bodyTimeout.promise,/长时间没有响应/);assert.equal(stalled,3);
 let cancelledCalls=0;
 const cancelled=new AssetSource(content,{...options,delays:[30,30],fetchImpl:async()=>{cancelledCalls++;return new Response('',{status:503});}});
 cancelled.subscribe(p=>{if(p.retrying)queueMicrotask(()=>cancelled.abort());});
 await assert.rejects(cancelled.promise,{name:'AbortError'});await new Promise(r=>setTimeout(r,40));assert.equal(cancelledCalls,1);

 // Exercise the actual scheduler watchdog without a browser or a 30-second wait.
 const originalWorker=globalThis.Worker,originalDocument=globalThis.document;
 class FakeWorker{postMessage(){}terminate(){this.terminated=true;}}
 globalThis.Worker=FakeWorker;const doc=new EventTarget();doc.hidden=false;globalThis.document=doc;
 const renderer={captureResident:()=>null,useResident(){},releaseResidents(){}};
 const make=()=>new ResidentSequence(renderer,{generation:1,scale:[1,1,1],camera:()=>({}),onSorted(){},onError(){},onProgress(){},preparationTimeoutMs:24});
 try{
  doc.hidden=true;let sourceSettled=false;
  const hiddenSource=new AssetSource(content,{...options,attempts:1,timeoutMs:12,fetchImpl:async(url,{signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true}))});
  const hiddenResult=hiddenSource.promise.catch(e=>{sourceSettled=true;return e;});
  await new Promise(r=>setTimeout(r,35));assert.equal(sourceSettled,false,'Hidden requests do not consume the idle timeout');
  doc.hidden=false;doc.dispatchEvent(new Event('visibilitychange'));assert.match((await hiddenResult).message,/长时间没有响应/);
  const hung=make(),result=hung.prepare(new ArrayBuffer(4),1);
  await assert.rejects(result,e=>e.stage==='decode'&&/长时间/.test(e.message));assert.equal(hung.entries[0].worker.terminated,true);hung.dispose();
  const background=make();let settled=false;
  const result2=background.prepare(new ArrayBuffer(4),1).catch(e=>{settled=true;return e;});
  doc.hidden=true;doc.dispatchEvent(new Event('visibilitychange'));
  await new Promise(r=>setTimeout(r,40));assert.equal(settled,false,'Background time is excluded');
  doc.hidden=false;doc.dispatchEvent(new Event('visibilitychange'));assert.match((await result2).message,/长时间/);background.dispose();
  const active=make(),started=performance.now();
  const result3=active.prepare(new ArrayBuffer(4),1).catch(e=>e);
  for(let i=0;i<5;i++){await new Promise(r=>setTimeout(r,8));await active.entries[0].worker.onmessage({data:{type:'decompressing',generation:1,completed:i,total:10}});}
  assert.match((await result3).message,/长时间/);assert.ok(performance.now()-started>=50,'Real progress resets watchdog');active.dispose();
  const disposed=make(),result4=disposed.prepare(new ArrayBuffer(4),1);disposed.dispose();await assert.rejects(result4,{name:'AbortError'});
 }finally{globalThis.Worker=originalWorker;if(originalDocument===undefined)delete globalThis.document;else globalThis.document=originalDocument;}
 console.log('Bounded network retries, fresh-cache reads, permanent failures, header/body timeout, cancellation and foreground-only Worker watchdog: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
