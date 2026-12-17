const assert=require('node:assert/strict');
const {analyze,timingIssues}=require('../stages/analyze-jitter.cjs');
const {validateProbe}=require('../stages/assert-probe.cjs');

function fixture(){
 const intervals=Array(360).fill(11);
 intervals[4]=55;
 let time=2000;
 const rows=intervals.map((ms,i)=>{
  const r={time,at:time,end:time+ms,wallMs:ms,visibility:'visible',submitMs:.4,sourceFrame:i%10,
   mlp:i%4===0?1:0,mlpSubmitMs:i%4===0?.25:null};
  time+=ms;
  return r;
 });
 return {done:true,visibility:'visible',samples:360,p50:11,p95:11,p99:11,max:55,meanHz:89.91,
  intervals,interruptions:0,trace:{version:1,rows,startedRaf:0,startedAt:0,endedAt:time,endedRaf:time,
   interruptions:[],events:[{at:0,visibility:'visible'}],longTasks:[{at:2044,ms:54}]}};
}

const clean=fixture();
assert.deepEqual(timingIssues(clean),[]);
const report=analyze(clean);
assert.equal(report.overBudget,1);
assert.deepEqual(report.withExpand,{n:90,p95:11,spikes:1});
assert.deepEqual(report.withoutExpand,{n:270,p95:11,spikes:0});
assert.deepEqual(report.longTaskOverlap,{n:1,p95:55,spikes:1});
assert.equal(analyze({...clean,trace:{...clean.trace,longTasks:null}}).longTaskOverlap,null);

function reject(edit,reason){
 const run=fixture();
 edit(run);
 assert.ok(timingIssues(run).includes(reason),reason);
 assert.doesNotThrow(()=>analyze(run));
}
reject(r=>{r.trace.rows[22].visibility='visible-blurred';},'invalid-frame');
reject(r=>{r.trace.rows[22].wallMs=3589;},'invalid-frame');
reject(r=>{r.trace.rows[22].wallMs=-1;},'invalid-frame');
reject(r=>{r.trace.rows[22].submitMs=undefined;},'invalid-frame');
reject(r=>{r.trace.rows[4].mlpSubmitMs=null;},'invalid-frame');
reject(r=>{r.intervals[3]=0;},'invalid-frame');
reject(r=>{r.intervals[3]=1300;},'invalid-frame');
reject(r=>{r.trace.startedRaf=1;},'warmup');
reject(r=>{r.trace.events.push({at:2166,visibility:'hidden'},{at:2167,visibility:'visible'});},'visibility-change');
reject(r=>{r.trace.interruptions.push({index:15,reason:'tracking-or-visibility'});},'interrupted');
reject(r=>{r.done=false;},'incomplete');
reject(r=>{r.p95=10;},'summary-mismatch');
reject(r=>{r.intervals.pop();},'incomplete-trace');
reject(r=>{delete r.intervals;},'no-frame-trace');

const {runs}=require('../../docs/stage-upgrade/evidence/probe-runs.json');
const direct=analyze(runs['pico-browser-stage-direct-default']);
assert.ok(direct.issues.includes('no-frame-trace'));
assert.equal(direct.minimumOverBudget,19);
assert.equal(direct.excessWithoutMaxVs90HzMs,766.799);
assert.ok(timingIssues(runs['interrupted-stage-direct']).includes('suspension-or-stall'));
assert.ok(timingIssues(runs['pico-browser-baseline-direct-default']).includes('interrupted'));
console.log('stage timing traces PASS');

async function browserInterruption(){
 const {spawn}=require('node:child_process');
 const path=require('node:path');
 const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
 const {captureProbe,output}=require('../stages/pico.cjs');
 const server=spawn(process.env.PYTHON||'python',['-u','tools/stages/serve-probe.py','--port','0'],
  {cwd:path.resolve(__dirname, '../..'),windowsHide:true,stdio:['ignore','pipe','ignore']});
 let browser;
 try{
  const port=await new Promise((resolve,reject)=>{
   server.stdout.once('data',d=>resolve(Number(d.toString().trim())));
   server.once('error',reject);server.once('exit',code=>reject(Error('probe server exited '+code)));
  });
  const url='http://127.0.0.1:'+port+'/probe.html';
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  const page=await browser.newPage();
  await page.addInitScript(()=>{
   // Simulate blur and resume between callbacks, when a final visibility check
   // alone would incorrectly pass a complete 360-frame record.
   const timer=setInterval(()=>{
    if(!(window.probe?.stats.intervals.length>=12))return;
    clearInterval(timer);
    Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.visibilityState;
    document.dispatchEvent(new Event('visibilitychange'));
   },10);
  });
  const {run}=await captureProbe(page,new URLSearchParams('desktop=1&path=direct'),{
   url,local:true,out:path.join(output,'negative-visibility')});
  assert.equal(run.samples,360);
  assert.equal(run.visibility,'visible');
  assert.ok(run.trace.interruptions.some(e=>e.reason==='visibility'));
  assert.ok(run.failure);
  assert.throws(()=>validateProbe(run),/interrupted/);
  console.log('interrupted sample retained and rejected PASS');
 }finally{await browser?.close();server.kill();}
}
if(process.argv.includes('--browser'))browserInterruption().catch(e=>{console.error(e);process.exitCode=1;});
