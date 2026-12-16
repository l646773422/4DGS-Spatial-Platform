'use strict';
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const {spawn,execFileSync}=require('node:child_process');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'../../..');
const out=path.resolve(root,process.env.STUDIO_OUT||'test-results/lumina-v2/n3/remote');
const py=process.env.PYTHON||'python';
fs.mkdirSync(out,{recursive:true});
const save=(k,v)=>fs.writeFileSync(path.join(out,k+'.json'),JSON.stringify(v,null,2));
let cast;
async function serverTest(folder,test){
 const proc=spawn(py,['-u','tools/stages/review.py','--port','0','--no-browser','--premiere',...(folder?['--cast-ext',folder]:[])],
  {cwd:root,windowsHide:true,stdio:['ignore','pipe','inherit']});
 try{
  const url=await new Promise((resolve,reject)=>{
   proc.on('exit',code=>reject(Error('server quit '+code)));proc.on('error',reject);
   proc.stdout.once('data',s=>resolve(new URL(s.toString().split('\n')[0].trim())));
  });
  await test(url);
 }finally{proc.kill();}
}
async function test(){
 cast=fs.mkdtempSync(path.join(out,'source-'));
 const pack=(path,id)=>JSON.parse(execFileSync(py,['tools/stages/v2/pack-v5.py',path,cast,id],{cwd:root,encoding:'utf8'}));
 const original=path.join(root,'dist/I3DV_Anchor_690_v3.gsseq');
 const actor=pack(original,'anchor');
 const data=fs.readFileSync(original),size=data.readUInt32LE(4);
 const header=JSON.parse(data.subarray(8,8+size));
 // A,A,A,B,A: the last A must retain its own copy even though the dictionary has seen A.
 const from=[0,0,0,1,0];
 const short={...header,frames:from.map((i,j)=>({...header.frames[i],sourceFrame:j}))};
 const json=Buffer.from(JSON.stringify(short));assert.ok(json.length<=size);
 data.fill(32,8,8+size);json.copy(data,8);
 const temp=path.join(cast,'example.gsseq');
 fs.writeFileSync(temp,data.subarray(0,header.frames[2].offset));
 const repeated=pack(temp,'repeat');
 assert.equal(actor.distinct,10);assert.equal(actor.references,0);assert.equal(repeated.references,2);
 save('pack',{actor,repeated});
 const prefix='/ar/content/cast-ext/';
 await serverTest(null,async url=>{
  for(const f of [prefix+'catalog.json',prefix+'anchor/actor.gsseq','/dist/actor.gsseq'])
   assert.equal((await fetch(new URL(f,url))).status,404);
 });
 await serverTest(cast,async url=>{
  const media=new URL(prefix+'anchor/actor.gsseq',url);
  for(const f of ['example.gsseq','anchor/../example.gsseq','other/actor.gsseq'])
   assert.equal((await fetch(new URL(prefix+f,url))).status,404);
  const invalid=await fetch(media,{headers:{range:'bytes=999999999-'}});
  assert.equal(invalid.status,416);
  const stale=await fetch(media,{headers:{range:'bytes=0-7','if-range':'"changed"'}});
  assert.equal(stale.status,200);await stale.body.cancel();
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE});
  try{
   const page=await browser.newPage({viewport:{width:1280,height:720}}),errors=[];
   page.on('pageerror',e=>errors.push(e.message));
   page.on('console',m=>{if(m.type()==='error'){console.log(m.text().slice(0,260));errors.push(m.text());}});
   await page.goto(url.href);
   const probes=await page.evaluate(async media=>{
    const {castEntry,RangeSource,indexFrames}=await import('./premiere/remote-sequence.js');
    const signal=new AbortController().signal;
    const actor=await castEntry('anchor',signal);
    const {reader:r}=await actor.remoteSequence.open(signal);
    const alt=await (await castEntry('repeat',signal)).remoteSequence.open(signal);
    await alt.reader.frame(2);await alt.reader.frame(0);await alt.reader.frame(1);await alt.reader.frame(4);
    const frames=r.frames.map(f=>({...f,offset:f.offset-r.frames[0].offset}));
    frames[1].previous=true;
    const failed=[];
    async function reject(label,fn){
     try{await fn();}catch(e){failed.push([label,e.name,e.message]);return;}
     throw Error('Expected rejection: '+label);
    }
    await reject('different MLP',()=>indexFrames({version:5,codec:'i3dv-anchor',frames,blockBytes:8388608,fps:25},r.frames[0].offset,r.size));
    await reject('origin',()=>new RangeSource('https://example.invalid/a.gsseq',200));
    await reject('block',()=>r.read(0,8388609));
    const get=window.fetch;
    let cancels=0,emitted=0,ifRange=false;
    try{
     window.fetch=(url,opts)=>new Promise((resolve,reject)=>{
      ifRange=opts.headers['If-Range']===r.etag;
      opts.signal.addEventListener('abort',()=>reject(opts.signal.reason),{once:true});
     });
     const old=reject('seek',()=>r.frame(1));r.abort();await old;
     for(const [status,variant] of [[200,'200'],[416,'416'],[206,'extent'],[206,'overflow'],[206,'etag'],[206,'truncated']]){
      window.fetch=async()=>new Response(new ReadableStream({
       pull(controller){
        if(variant==='truncated'){controller.close();return;}
        controller.enqueue(new Uint8Array(2048));emitted+=2048;
       },cancel(){cancels++;}
      }),{status,headers:{'Content-Range':'bytes 0-'+(variant==='extent'?9:7)+'/'+r.size,
       'ETag':variant==='etag'?'"new"':r.etag}});
      await reject(variant,()=>r.read(0,8));
     }
    }finally{window.fetch=get;}
    r.frames[0].sha256='f'.repeat(64);
    await reject('corrupt',()=>r.frame(0));
    return {failed,cancels,emitted,ifRange,stats:r.stats,refs:alt.frames.map(f=>f.previous)};
   },media.href);
   save('negative',probes);console.log(probes);
   assert.ok(probes.cancels>=5&&probes.emitted<=24576&&probes.ifRange);
   assert.equal(probes.stats.cancelled,1);assert.deepEqual(probes.refs,[false,true,true,false,false]);
   await page.click('#enter');
   await page.waitForFunction(()=>{
    if(!document.getElementById('enter').disabled&&!premiere.scene)throw Error(document.getElementById('notice').textContent);
    return premiere.scene?.snapshot?.clock.time>.1;
   },null,{timeout:60000});
   const playback=await page.evaluate(async()=>{
    const {scene,session}=premiere,d=scene.director;
    d.playing=false;
    const actor=[...session.renderer.motions.values()][0],stream=actor.plySequence;
    const samples=[];
    for(const time of [6.02,14.1,10.2,8.1,15.7]){
     d.seek(time);
     const goal=Math.floor((time-6)*.04*stream.fps);
     for(let i=0;i<360;i++){
      await new Promise(r=>requestAnimationFrame(r));
      if(actor.metrics.currentFrame===goal&&i>6)break;
     }
     samples.push({goal,current:actor.metrics.currentFrame,program:actor.renderer.lastDrawStats?.programKind});
    }
    return {samples,stats:stream.sequence.reader.stats,load:session.renderer.diagnosticsSnapshot().ledger,gl:session.gl.getError()};
   });
   await page.screenshot({path:path.join(out,'stream.png')});
   console.log(playback);save('playback',{...playback,errors});
   assert.deepEqual(errors,[]);assert.equal(playback.gl,0);
   assert.ok(playback.stats.largest<=8388608&&playback.samples.every(s=>s.current===s.goal&&s.program==='anchor'));
  }finally{await browser.close();}
 });
}
module.exports={serverTest};
if(require.main===module)test().catch(e=>{console.error(e);process.exitCode=1});
