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

test('a newer clean run supersedes older unclosed or fatal runs and dismissal persists across reloads',async t=>{
 const h=harness(t);
 let now=Date.now();
 t.mock.method(Date,'now',()=>now);
 const r=h.create();
 r.startRun(context);
 const staleId=r.runId;
 assert.equal(h.create().recoverPreviousCrash().runId,staleId);
 now+=5000;
 r.startRun(context);
 r.finish({stopReason:'user-exit',firstFatal:null});
 assert.equal(h.create().recoverPreviousCrash(),null);
 now+=5000;
 r.startRun(context);
 const fatalId=r.runId;
 r.stopIntent(failure());r.finish(failure());
 assert.equal(h.create().recoverPreviousCrash().runId,fatalId);
 r.dismissFault(fatalId);
 assert.equal(h.create().recoverPreviousCrash(),null);
 r.survived(fatalId,1);
 assert.equal(h.create().recoverPreviousCrash(),null);
 await settle();
 assert.equal(h.create().recoverPreviousCrash(),null);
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

test('a retry from an older tab cannot overwrite a newer fault for the same run',async t=>{
 const h=harness(t);
 h.respond(()=>new Response('',{status:503}));
 const live=h.create();
 live.startRun(context);await settle();
 const stale=h.create();
 live.stopIntent(failure());live.finish(failure());await settle();
 const count=h.requests.length;
 await stale.retryPending();
 assert.equal(h.requests.length,count);
 assert.equal(h.create().recoverPreviousCrash().firstFatal.message,'first error');
});

test('bare credentials are removed even without URL punctuation',async t=>{
 const h=harness(t),r=h.create();
 r.startRun(context);
 r.recordError('audio',Error('Bearer sensitiveValue'));
 await settle();
 for(const raw of h.data.values())assert.doesNotMatch(raw,/sensitiveValue/);
 for(const {body} of h.requests)assert.doesNotMatch(body,/sensitiveValue/);
});

test('entrance checkpoints retain the earlier rows if the process is lost before another heartbeat',async t=>{
 const h=harness(t),r=h.create('premiere',null);
 const rows=Array.from({length:301},(_,i)=>[i+1,5600123.331+i,11.523,5600134.021+i,'visible',true,
  23+i/120,23+(i+1)/120,i/120-1,i%250,i%250,'rAF',3,3,2,0,null]);
 const frames={pack:(limit=rows.length)=>({columns:['frameId'],rows:rows.slice(-limit)}),freeze(){}};
 r.startRun(context,frames);
 r.flush('heartbeat');
 r.checkpoint('awaken+0.5',{frameId:301});
 r.checkpoint('first-growth',{frameIndex:41,slotId:1});
 const saved=h.create().recoverPreviousCrash();
 assert.equal(saved.frameRing.rows.length,301);
 assert.equal(saved.frameRing.rows[0][0],1);
 assert.ok(Buffer.byteLength(JSON.stringify(saved))<=60000);
});

test('actor release errors cannot suppress the original midshow failure or skip later cleanup',async t=>{
 const {ActorPlayer}=await import('../../ar/actor.js');
 const h=harness(t),r=h.create('premiere',null);
 r.startRun(context);
 const old=globalThis.__xrRecorder;
 globalThis.__xrRecorder=r;
 t.after(()=>{globalThis.__xrRecorder=old;});
 const actor=new ActorPlayer(null),order=[];
 actor.metrics.loading=false;
 actor.plySequence={dispose(){order.push('worker');throw Error('release worker');}};
 actor.renderer={dispose(){order.push('gpu');throw Error('release gpu');}};
 const root=Error('bad frame',{cause:Error('decode')});
 actor.fail(root,'decode');
 assert.equal(actor.loadError,root);
 assert.equal(actor.metrics.error,'bad frame');
 assert.deepEqual(order,['worker','gpu']);
 r.finish({...failure(),stopReason:'actor-midshow',firstFatal:{message:root.message,stack:root.stack}});
 const report=r.reportFor(r.runId);
 assert.equal(report.firstFatal.message,'bad frame');
 assert.deepEqual(report.secondary.map(e=>e.message),['release worker','release gpu']);
});

test('a report-capable desktop sends only the fatal packet and retries it without enabling routine telemetry',async t=>{
 const h=harness(t);
 h.respond(()=>new Response('',{status:503}));
 const r=h.create('premiere',null);
 r.faultUrl='/ar/report';
 r.startRun({...context,mode:'desktop'});
 r.recordError('frame',Error('transient'),false);
 r.finish({stopReason:'user-exit'});
 assert.equal(h.requests.length,0);
 r.startRun({...context,mode:'desktop'});
 const id=r.runId;
 r.finish(failure());
 await settle();
 assert.ok(h.requests.length>0);
 assert.ok(h.requests.every(req=>req.report.runId===id&&req.report.firstFatal));
 const before=h.requests.length,reopened=h.create('premiere',null);
 reopened.faultUrl='/ar/report';
 h.respond(h.ack);
 await reopened.retryPending();
 assert.equal(h.requests.length,before+1);
 await reopened.retryPending();
 assert.equal(h.requests.length,before+1);
});

test('delivery state distinguishes volatile, local, unconfirmed and acknowledged reports',async t=>{
 const h=harness(t);
 const local=h.create('premiere',null);
 local.startRun(context);
 assert.equal(local.deliveryFor(local.runId),'local');
 const r=h.create(),changes=[];
 r.onDelivery=id=>changes.push(r.deliveryFor(id));
 h.respond(()=>new Response('{}',{status:201}));
 r.startRun(context);await settle();
 assert.equal(r.deliveryFor(r.runId),'pending');
 h.respond(h.ack);
 await r.retryPending();
 assert.equal(r.deliveryFor(r.runId),'delivered');
 assert.equal(h.create().deliveryFor(r.runId),'delivered');
 assert.ok(changes.includes('delivered'));
 h.storage.setItem=()=>{throw Error('quota');};
 local.startRun(context);
 assert.equal(local.deliveryFor(local.runId),'memory');
});
