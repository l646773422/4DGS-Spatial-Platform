import test from 'node:test';
import assert from 'node:assert/strict';
import {XRCrashRecorder} from '../../ar/xr/objects/crash-recorder.js';

function harness(t){
 const data=new Map(),requests=[];
 const storage={get length(){return data.size;},key:i=>[...data.keys()][i],
  getItem:key=>data.get(key)??null,setItem:(key,val)=>data.set(key,val),removeItem:key=>data.delete(key)};
 const patch=(k,value)=>{
  const original=Object.getOwnPropertyDescriptor(globalThis,k);
  Object.defineProperty(globalThis,k,{value,writable:true,configurable:true});
  t.after(()=>{if(original)Object.defineProperty(globalThis,k,original);else delete globalThis[k];});
 };
 patch('localStorage',storage);
 patch('location',{origin:'https://loopback',pathname:'/ar/xr/premiere.html',href:'https://loopback/ar/xr/premiere.html?token=secret#secret'});
 const ack=()=>new Response(JSON.stringify({saved:true,id:'saved.json'}),{status:201});
 let respond=ack;
 patch('fetch',async(url,opts)=>{
  const {body}=opts;
  requests.push({url,body,report:JSON.parse(body)});
  return respond();
 });
 let snapshot={renderer:{motions:[{frame:17,error:'no data'}]}};
 const create=(app='premiere',reportUrl='/ar/report')=>new XRCrashRecorder({
  app,build:'test-build',reportUrl,getSnapshot:()=>snapshot
 });
 return {create,requests,data,storage,ack,respond:fn=>respond=fn,snapshot:value=>snapshot=value};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const failure=()=>({firstFatal:{stage:'frame',name:'Error',message:'first error',stack:'at render',cause:{message:'cause'}},
 stopReason:'frame-errors',stopIntent:{reason:'frame-errors',frameId:33},secondary:[]});
const context={showId:'test-show',revision:7,source:'file',mediaDigest:'sample:123',mode:'immersive-ar'};

test('a fatal snapshot is detached before cleanup and scoped by app and run',async t=>{
 const h=harness(t),r=h.create();
 r.startRun(context);
 const runId=r.runId,record=failure();
 r.stopIntent(record);
 h.snapshot({phase:'idle',renderer:null});
 record.secondary.push({message:'cleanup'});
 r.finish(record);
 record.firstFatal.message='mutated';
 const prev=r.reportFor(runId);
 assert.equal(prev.snapshot.renderer.motions[0].frame,17);
 assert.equal(prev.firstFatal.message,'first error');assert.equal(prev.secondary[0].message,'cleanup');
 assert.equal(h.create('objects').recoverPreviousCrash(),null);
 assert.equal(h.create().recoverPreviousCrash().runId,runId);
 r.startRun(context);
 assert.notEqual(r.runId,runId);
 assert.equal(r.reportFor(runId).firstFatal.message,'first error');
 assert.equal(r.reportFor(r.runId).firstFatal,null);
 assert.equal(r.reportFor(r.runId).errors.length,0);
 await settle();
});

test('a clean exit has no crash, a missing terminal checkpoint is explicitly inconclusive',async t=>{
 const h=harness(t),r=h.create();
 r.startRun(context);r.recordError('frame',Error('recovered'),false);
 r.finish({stopReason:'user-exit',firstFatal:null});
 assert.equal(h.create().recoverPreviousCrash(),null);
 r.startRun(context);r.checkpoint('awaken',{frameId:88});
 const saved=h.create().recoverPreviousCrash();
 assert.equal(saved.runId,r.runId);assert.equal(saved.firstFatal,null);assert.equal(saved.stopReason,null);
 assert.equal(saved.checkpoints.at(-1).tag,'awaken');
 await settle();
});

test('only a confirmed 201 save ACK clears delivery, stale ACK cannot clear a newer record',async t=>{
 const h=harness(t);
 let release;
 h.respond(()=>new Promise(resolve=>release=()=>resolve(h.ack())));
 const r=h.create();r.startRun(context);
 const first=release;
 h.respond(()=>new Response('{}',{status:201}));
 r.stopIntent(failure());r.finish(failure());
 first();await settle();
 const blocked=h.create('premiere',null),before=h.requests.length;
 await blocked.retryPending();
 assert.equal(h.requests.length,before);
 h.respond(()=>new Response('server error',{status:500}));
 await h.create().retryPending();
 assert.ok(h.requests.length>before);
 h.respond(h.ack);
 await h.create().retryPending();
 const last=h.requests.at(-1);
 assert.equal(last.report.runId,r.runId);assert.equal(last.report.firstFatal.message,'first error');
 const count=h.requests.length;
 await h.create().retryPending();
 assert.equal(h.requests.length,count);
 assert.equal(h.create().recoverPreviousCrash().firstFatal.message,'first error');
});

test('UTF-8 reports retain cause, run and frame evidence but never a local filename, token or URL fragment',async t=>{
 const h=harness(t),r=h.create();
 const snapshot={renderer:{motions:[{error:'bad'}]},extra:'💻汉字'.repeat(20000)};
 snapshot.circular=snapshot;h.snapshot(snapshot);
 r.startRun({...context,href:location.href});
 r.mark('upload',{name:'Private Name.gsseq',filename:'personal.ply',url:location.href,token:'secret'});
 const record=failure();
 record.firstFatal.message='缺少帧 PrivateName.gsseq https://loopback/ar?a=1&token=secret#secret';
 record.firstFatal.stack='stage https://loopback/ar/xr/objects/renderer.js:134:9\n    at next (https://loopback/ar/xr/app.js?token=secret#secret:96:5)\n'+('新🌐'.repeat(20000));
 for(let i=0;i<20;i++)r.recordError('decode',Error('损坏'.repeat(800)),false);
 r.stopIntent(record);r.finish(record);
 await settle();
 assert.ok(h.requests.length>0);
 for(const {body} of h.requests){
  assert.ok(Buffer.byteLength(body)<=60000);
  assert.doesNotMatch(body,/secret|Private|personal|\uFFFD/);
 }
 for(const raw of h.data.values())assert.doesNotMatch(raw,/secret|Private|personal|\uFFFD/);
 const report=h.create().recoverPreviousCrash();
 assert.match(report.firstFatal.stack,/^stage https:\/\/loopback\/ar\/xr\/objects\/renderer\.js:134:9/);
 assert.match(report.firstFatal.stack,/app\.js:96:5\)/);
 assert.equal(report.firstFatal.cause.message,'cause');
 assert.equal(report.context.showId,context.showId);assert.equal(report.truncated,true);
});

test('bounded storage expires only this app’s old reports and survives denied storage',async t=>{
 const h=harness(t);
 let now=Date.now();
 t.mock.method(Date,'now',()=>now);
 h.storage.setItem('unrelated','safe');
 h.respond(()=>{throw Error('offline');});
 const r=h.create();
 for(let i=0;i<20;i++){
  now+=2000;
  r.startRun(context);r.stopIntent(failure());r.finish(failure());
 }
 await settle();
 assert.ok(h.data.size<=7);assert.ok(Object.values(Object.fromEntries(h.data)).join('').length<400000);
 const recovered=h.create();
 assert.equal(recovered.recoverPreviousCrash().runId,r.runId);
 for(let i=0;i<8;i++)await recovered.retryPending();
 const count=h.requests.length;
 await h.create().retryPending();assert.equal(h.requests.length,count);
 now+=8*24*3600e3;
 assert.equal(h.create().recoverPreviousCrash(),null);
 assert.equal(h.storage.getItem('unrelated'),'safe');
 h.storage.setItem=()=>{throw Error('quota');};
 r.startRun(context);r.stopIntent(failure());r.finish(failure());
 assert.equal(r.reportFor(r.runId).firstFatal.message,'first error');
 await settle();
});

test('survival markers belong to the released run even after entering another show',async t=>{
 const h=harness(t),r=h.create();
 t.mock.timers.enable({apis:['setTimeout']});
 r.startRun(context);
 const first=r.runId;
 r.stopIntent(failure());r.finish(failure());
 await settle();
 r.startRun({...context,showId:'other'});
 for(const delta of [1000,4000,5000,5000]){t.mock.timers.tick(delta);await settle();}
 assert.deepEqual(r.reportFor(first).survival.map(item=>item.delaySec),[1,5,10,15]);
 assert.equal(r.reportFor(r.runId).survival.length,0);
 assert.equal(r.reportFor(first).context.showId,'test-show');
 assert.equal(r.reportFor(first).firstFatal.message,'first error');
});
