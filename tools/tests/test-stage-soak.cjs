'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {run}=require('../stages/studio-test.cjs');
const {install,monitorGL}=require('../stages/soak-driver.cjs');
const {setTimeout:delay}=require('node:timers/promises');
const {gzipSync}=require('node:zlib');
const root=path.resolve(__dirname, '../..');
const args=process.argv.slice(2);
const mode=args.includes('--pico')?'pico':args.includes('--mock-xr')?'mock-xr':'desktop';
const full=args.includes('--full');
const stages=['prism-nova','celestial-pavilion','abyssal-aurora','cyber-observatory'];
const query='stage=prism-nova&showcase=1&preview=1&intro=wormhole-full&mode=auto&motion=normal&content=id01&tier=lite&path=direct&soak=1';
const rounds=full?20:2,duration=full?1800000:0;
const name='soak/'+mode+'-'+(full?'full':'smoke')+'-'+Date.now();
const fixture=path.join(root,'dist','I3DV_Anchor_690_v3.gsseq');
function fingerprint(){
 const digest=file=>createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex');
 const files=['ar/xr/studio/app.js','ar/xr/objects/app.js','ar/xr/objects/scene.js','ar/xr/objects/renderer.js',
  'ar/actor.js','ar/gaussian-renderer.js','ar/anchor-sequence-player.js','ar/content/stages/catalog.json',
  'tools/stages/soak-driver.cjs','tools/tests/test-stage-soak.cjs',
  ...fs.readdirSync(path.join(root,'ar/xr/objects/stage')).filter(f=>/\.(js|json)$/.test(f)).sort().map(f=>'ar/xr/objects/stage/'+f)];
 return Object.fromEntries(files.map(file=>[file,digest(file)]));
}
async function record(page,out,check){
 async function evaluate(fn,arg,ms=15000){
  let timer;
  try{
   return await Promise.race([page.evaluate(fn,arg),new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error('Browser unavailable for '+ms+' ms')),ms);
   })]);
  }finally{clearTimeout(timer);}
 }
 fs.mkdirSync(out,{recursive:true});
 const save=(name,obj)=>fs.writeFileSync(path.join(out,name+'.json'),JSON.stringify(obj,null,2));
 const trace=path.join(out,'trace.ndjson');
 fs.writeFileSync(trace,'',{flag:'wx'});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.stack));
 page.on('console',m=>{if(m.type()==='error'||/GL_INVALID|WebGL: .*INVALID|THREE.WebGLProgram/.test(m.text()))errors.push(m.text());});
 const fixtureBytes=fs.statSync(fixture).size;
 const info=await evaluate(install,{mode,rounds,duration,stages,fixtureBytes},90000);
 info.sha256=createHash('sha256').update(fs.readFileSync(fixture)).digest('hex');
 console.log(out,info);
 save('setup',info);
 const source=fingerprint();
 save('files',source);
 let progress=-1,last=null;
 const from=performance.now();
 try{
  while(true){
   await delay(full?4000:1500);
   const data=await evaluate(()=>__stageSoak.poll());
   fs.appendFileSync(trace,JSON.stringify(data)+'\n');
   last=data;
   if(data.events.length||data.at-progress>30000){
    console.log(Math.round(data.at/1000)+'s',data.round,data.id,data.phase,data.frames,data.events.map(e=>e.phase).join(' '));
    progress=data.at;
   }
   assert.ok(!data.failure,data.failure);
   assert.deepEqual(errors,[]);
   assert.ok(data.lastFrameAge<45000,'Render loop stalled');
   assert.ok(performance.now()-from<(full?2400:240)*1000,'Soak watchdog expired');
   if(data.finished)break;
  }
  await check?.();
  if(mode==='desktop'){
   const jpg=await evaluate(()=>document.querySelector('#output').toDataURL('image/jpeg',.92).split(',')[1]);
   fs.writeFileSync(path.join(out,'final.jpg'),Buffer.from(jpg,'base64'));
  }
 }finally{
  const release=await evaluate(()=>__stageSoak.detach()).catch(e=>({error:String(e)}));
  if(mode==='desktop'){
   const cdp=await page.context().newCDPSession(page);
   await cdp.send('HeapProfiler.collectGarbage');
   release.afterGC=await evaluate(()=>__released());
   await cdp.detach();
  }
  const changed=Object.entries(fingerprint()).filter(([f,digest])=>source[f]!==digest).map(([f])=>f);
  const readout={...info,changed,eyeSizes:last?.eyeSizes,startedAt:last?.startedAt,elapsed:last?.at,endedAt:last?.endedAt,
   finished:last?.finished,hostElapsed:performance.now()-from,release,errors};
  save('run',readout);
  fs.writeFileSync(trace+'.gz',gzipSync(fs.readFileSync(trace)));
  console.log('End',JSON.stringify({...release,afterGC:release.afterGC?.gl}));
 }
 const {report}=require('../stages/soak-report.cjs');
 const result=report(out);
 console.log('Result',result.status,result.periodMs);
 assert.equal(result.status,'pass');
}
async function main(){
 assert.ok(args.every(a=>['--desktop','--mock-xr','--pico','--full','--smoke'].includes(a))&&
  args.filter(a=>['--desktop','--mock-xr','--pico'].includes(a)).length<=1&&
  args.filter(a=>['--full','--smoke'].includes(a)).length===1,'Usage: node tools/tests/test-stage-soak.cjs [--desktop|--mock-xr|--pico] (--smoke|--full)');
 if(mode==='pico')return require('../stages/soak-pico.cjs').attach({name,query,record,root});
 await run(name,async({page,open,origin,out,check})=>{
  await page.addInitScript(monitorGL);
  if(mode==='desktop'){
   await open('stage=prism-nova&content=id01&mode=auto&intro=wormhole-full&preview=1&motion=normal&tier=high&path=float');
   await page.click('#output');
  }else{
   await page.addInitScript(require('./test-xr-check-ui.cjs').mockXR);
   await page.goto(origin+'/ar/xr/?'+query);
   const {candidate}=require('../stages/soak-pico.cjs');
   assert.ok(candidate(page.url(),query,new URL(origin).port));
   assert.ok(!candidate(page.url().replace('soak=1','soak=0'),query,new URL(origin).port));
   await page.waitForFunction(()=>window.xrObjects&&!document.querySelector('#start-ar').disabled);
   const params=new URLSearchParams(query);
   await page.evaluate(require('./test-stage-switch.cjs').attachShowcase,{
    stageId:params.get('stage'),mode:params.get('path'),
    intro:{preset:params.get('intro'),mode:params.get('mode')}
   });
   await page.click('#start-ar');
   await page.waitForFunction(()=>{
    const h=xrObjects.host;
    return h.phase==='running'&&h.state.current.lastRenderedViews===2&&h.renderer.stage?.warmed&&
     h.renderer.motions.values().next().value?.metrics.drawnFrames>=6;
   },null,{timeout:90000});
  }
  await record(page,out,check);
  if(mode==='mock-xr'){
   await page.click('#stop');
   await page.waitForFunction(()=>xrObjects.host.phase==='idle');
   await page.evaluate(()=>window.detachShowcase());
  }
 },{viewport:{width:1920,height:1080},args:['--enable-precise-memory-info']});
}
main().catch(e=>{console.error(e);process.exitCode=1;});
