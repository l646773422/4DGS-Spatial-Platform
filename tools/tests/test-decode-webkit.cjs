const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {webkit}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin=process.env.TEST_ORIGIN||'http://127.0.0.1:8765',out=path.resolve(__dirname, '../../test-results');
(async()=>{
 const browser=await webkit.launch({headless:true}),errors=[];
 try{
  const page=await browser.newPage();page.setDefaultTimeout(90000);page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/__decode_test__',r=>r.fulfill({contentType:'text/html',body:'<button id="control" onclick="window.clicks++">Control</button>'}));
  if(process.env.NATIVE_WORKER_PATH)await page.route('**/generated/ftc-worker.js',r=>r.fulfill({contentType:'text/javascript',body:fs.readFileSync(process.env.NATIVE_WORKER_PATH)}));
  await page.goto(origin+'/__decode_test__');
  await page.evaluate(async()=>{
   const {inspectFtcSequence}=await import('/ar/generated/ftc-core.js');
   const {copyBufferRange}=await import('/ar/task-scheduler.js');
   window.clicks=0;window.results=[];window.done=false;window.failure=null;window.lastProgress=null;window.gaps=[];
   let prior=performance.now();setInterval(()=>{const now=performance.now();gaps.push(now-prior);prior=now;},20);
   window.run=(async()=>{
    for(const id of ['menggu-dance','id01']){
     const buffer=await(await fetch(`/ar/content/${id}/model.ftc`)).arrayBuffer(),sequence=inspectFtcSequence(buffer);
     for(const [index,part] of sequence.segments.entries()){
      const clip=await copyBufferRange(buffer,part.byteStart,part.byteEnd),worker=new Worker('/ar/generated/ftc-worker.js'),started=performance.now();
      try{await new Promise((resolve,reject)=>{
       worker.onerror=e=>reject(new Error(e.message));
       worker.onmessage=({data:m})=>{
        if(m.type==='decompressing')lastProgress={id,index,field:m.field,phase:m.phase};
        if(m.type==='error')reject(new Error(m.message));
        if(m.type==='loaded'){results.push({id,index,count:m.count,ms:performance.now()-started,timings:m.timings});resolve();}
       };worker.postMessage({type:'load',generation:1,buffer:clip},[clip]);
      });}finally{worker.terminate();}
     }
    }
   })().then(()=>done=true,e=>{failure=e.message;done=true;});
  });
  await page.waitForFunction(()=>lastProgress!==null||done);const began=Date.now();await page.click('#control');const inputMs=Date.now()-began;
  await page.waitForFunction(()=>done);const result=await page.evaluate(()=>({results,failure,clicks,gaps,lastProgress}));
  assert.equal(result.failure,null);assert.equal(result.results.length,9);assert.equal(result.clicks,1);assert.ok(inputMs<500);
  if(!process.env.NATIVE_WORKER_PATH)for(const r of result.results){assert.equal(r.timings.codec,'pako-2.2.0');assert.equal(r.timings.directFields,true);}
  assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(out,process.env.NATIVE_WORKER_PATH?'webkit-native-decode.json':'webkit-js-decode.json'),JSON.stringify({environment:'Desktop WebKit; not an iPhone AR test',inputMs,...result},null,2));
  console.log(JSON.stringify({result:'PASS',environment:'Desktop WebKit',inputMs,segments:result.results.map(r=>({id:r.id,index:r.index,ms:Math.round(r.ms)})),maxTimerGap:Math.round(Math.max(...result.gaps))},null,2));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
