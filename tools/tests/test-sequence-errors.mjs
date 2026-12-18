import test from 'node:test';
import assert from 'node:assert/strict';
import {PlySequenceController} from '../../ar/ply-sequence-player.js';
import {AnchorSequenceController} from '../../ar/anchor-sequence-player.js';

const back=[0,0,1];
const slot=()=>({slotId:2,frameIndex:6,uploadGen:9,resource:{}});
function fixture(t,Player){
 const previous=globalThis.Worker,errors=[];
 globalThis.Worker=class{
  postMessage(data){this.post=data;}
  terminate(){}
 };
 const actor={renderer:{},metrics:{ready:true},runtimeError:error=>errors.push(error)};
 const frames=Array.from({length:7},(_,i)=>({offset:150*i,byteLength:150}));
 const stream=new Player(actor,{frames,codec:Player===PlySequenceController?'ply':'i3dv-anchor'});
 stream.spawnWorkers();
 t.after(()=>{stream.dispose();globalThis.Worker=previous;});
 return {stream,errors,decoder:stream.decodeWorkers[0].worker,sorter:stream.sortWorker};
}
for(const Player of [PlySequenceController,AnchorSequenceController]){
 const name=Player.name;
 test(name+' keeps Worker origin, queue, stage and request',async t=>{
  const {stream,decoder}=fixture(t,Player);
  const pending=stream.decodeFrame(4,back);
  const {requestId}=decoder.post;
  decoder.onmessage({data:{type:'error',errorName:'RangeError',message:'bad bytes',requestId,
   stack:'RangeError: bad bytes\n    at originalDecoder (worker.js:15:9)',cause:{message:'bad offsets',stack:'upstream'}}});
  await assert.rejects(pending,e=>{
   assert.match(e.stack,/originalDecoder/);assert.equal(e.name,'RangeError');assert.equal(e.cause.stack,'upstream');
   const c=e.context;assert.equal(c.workerId,'decode-0');assert.equal(c.stage,'decode');assert.equal(c.requestId,requestId);
   assert.equal(c.frameIndex,4);assert.equal(c.byteLength,150);assert.equal(c.queue.pendingDecodes,1);
   return true;
  });
  assert.equal(stream.pendingDecodes.size,0);assert.equal(stream.decodeWorkers[0].busyCount,0);
 });
 test(name+' postMessage failure frees pending requests and partially registered slots',async t=>{
  const {stream,decoder,sorter}=fixture(t,Player);
  decoder.postMessage=sorter.postMessage=()=>{throw new DOMException('transfer failed','DataCloneError');};
  await assert.rejects(stream.decodeFrame(5,back),error=>error.context?.stage==='decode');
  assert.equal(stream.pendingDecodes.size,0);assert.equal(stream.decodeWorkers[0].busyCount,0);
  await assert.rejects(stream.sortSlot(slot(),back),error=>error.context?.stage==='sort');
  assert.equal(stream.pendingSorts.size,0);
  const target=slot();
  await assert.rejects(stream.uploadToSlot(target,{frameIndex:4,visibleIds:new Uint32Array(1),sortPositions:new Float32Array(3)},back),e=>{
   assert.equal(e.context.stage,'register');assert.equal(e.context.slotId,2);
   assert.equal(e.context.uploadGen,10);assert.equal(e.context.frameIndex,4);
   return true;
  });
  assert.equal(target.uploading,false);assert.equal(target.frameIndex,-1);
 });
 test(name+' messageerror and Worker error unblock decode and sort exactly once',async t=>{
  const {stream,decoder,sorter,errors}=fixture(t,Player);
  assert.equal(typeof decoder.onmessageerror,'function');assert.equal(typeof sorter.onmessageerror,'function');
  const decoding=stream.decodeFrame(4,back),sorting=stream.sortSlot(slot(),back);
  decoder.onmessageerror({type:'messageerror'});sorter.onmessageerror({type:'messageerror'});
  await assert.rejects(decoding,e=>e.context.stage==='decode'&&e.context.event==='messageerror');
  await assert.rejects(sorting,e=>e.context.stage==='sort'&&e.context.slotId===2&&e.context.uploadGen===9);
  assert.equal(stream.pendingDecodes.size+stream.pendingSorts.size,0);
  assert.equal(errors.length,0,'pending caller owns recovery');
  sorter.onerror({type:'error',message:'sort script failed',error:Error('sort script failed'),lineno:32});
  assert.equal(errors.length,1);assert.equal(errors[0].context.workerId,'sort-0');
  assert.equal(errors[0].context.line,32);
 });
 test(name+' timeout carries the original request plus the last progress',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {stream,decoder}=fixture(t,Player);
  const first=stream.decodeFrame(2,back);
  decoder.onmessage({data:{requestId:decoder.post.requestId,type:'decoded',frameIndex:2}});
  await first;
  const next=stream.decodeFrame(4,back);
  t.mock.timers.tick(30000);
  await assert.rejects(next,e=>e.context?.event==='timeout'&&e.context.frameIndex===4&&e.context.queue.lastDecode.frameIndex===2);
  assert.equal(stream.pendingDecodes.size,0);
 });
 test(name+' range read rejection retains the frame and cancellation remains AbortError',async t=>{
  const {stream}=fixture(t,Player);
  stream.sequence.reader={epoch:new AbortController(),frame(){throw Error('bad Range');},abort(){}};
  await assert.rejects(stream.decodeFrame(3,back),e=>e.context?.stage==='read'&&e.context.frameIndex===3);
  stream.sequence.reader.frame=()=>{throw new DOMException('cancelled','AbortError');};
  await assert.rejects(stream.decodeFrame(3,back),{name:'AbortError'});
 });
}
