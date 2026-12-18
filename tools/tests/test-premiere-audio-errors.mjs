import test from 'node:test';
import assert from 'node:assert/strict';
import {PremiereAudio} from '../../ar/xr/premiere/audio.js';
import {WindowTrack} from '../../ar/xr/premiere/window-track.js';

function fixture(t){
 const audio=new PremiereAudio(),marks=[];
 const old=globalThis.__xrRecorder;
 globalThis.__xrRecorder={checkpoint:(tag,point)=>marks.push({tag,...point})};
 t.after(()=>globalThis.__xrRecorder=old);
 const gain={value:1,cancelScheduledValues(){},setValueAtTime(){},linearRampToValueAtTime(){}};
 const node=()=>({connect(){},disconnect(){},playbackRate:{},gain,start(){},stop(){}});
 const ctx=audio.ctx={state:'running',currentTime:1,createBufferSource:node,createAnalyser:node,createGain:node,
  createBuffer(channels,length){return {duration:length/48000,length};}};
 const reader={epoch:new AbortController(),size:40*48000*4,abort(){this.epoch.abort();this.epoch=new AbortController();},
  async render(){}};
 const track=new WindowTrack(audio,reader,{duration:40});
 audio.track={windows:track};
 return {audio,ctx,reader,track,node,marks};
}

test('a failed 24s prefetch is recorded once, then the display clock continues',async t=>{
 const {audio,reader,track,ctx,marks}=fixture(t);
 await track.fill(2);
 const failure=Error('lost PCM range',{cause:Error('inconsistent ETag')});
 reader.render=async()=>{throw failure;};
 assert.ok(Number.isFinite(audio.syncTrack(16,1,1)));
 await track.pending;
 assert.equal(track.error,failure);
 ctx.currentTime+=.02;
 assert.equal(audio.syncTrack(16.02,1,1.02),null);
 const snapshot=audio.diagnosticsSnapshot();
 assert.equal(snapshot.clockSource,'bpm');
 const first=snapshot.firstStreamError;
 assert.equal(first.stage,'fill');assert.equal(first.context.windowIndex,3);
 assert.equal(first.context.ctxState,'running');assert.equal(first.context.voiceEnd,24);
 assert.equal(first.context.clockSource,'audio');assert.ok(first.context.pcm.main>0);
 assert.equal(first.stack,failure.stack);assert.equal(first.cause.stack,failure.cause.stack);
 assert.equal(marks.length,1);
 assert.equal(marks[0].tag,'audio-stream-error');
 audio.syncTrack(16.04,1,1.04);assert.equal(marks.length,1);
 audio.beginRun();
 assert.equal(audio.diagnosticsSnapshot().firstStreamError,null);
});

for(const stage of ['createBufferSource','start','stop']){
 test('preserve synchronous '+stage+' failure and scheduled window',async t=>{
  const {audio,track,ctx,node,marks}=fixture(t);
  await track.fill(3);
  const failure=Error('device '+stage);
  const fail=()=>{throw failure;};
  ctx.createBufferSource=stage==='createBufferSource'?fail:()=>({...node(),[stage]:fail});
  if(stage==='stop')audio.syncTrack(24,1,1);
  assert.throws(()=>stage==='stop'?track.pause():audio.syncTrack(24,1,1),error=>error===failure);
  const first=audio.diagnosticsSnapshot().firstStreamError;
  assert.equal(first.stage,stage);assert.equal(first.context.windowIndex,3);
  assert.ok(first.context.scheduledAt>=ctx.currentTime);
  assert.equal(first.stack,failure.stack);
  assert.equal(marks.length,1);
  assert.equal(track.error,undefined,'sync throws must keep their XR failure semantics');
 });
}

test('an intentional scrub cancels pending audio without recording a stream failure',async t=>{
 const {audio,track,reader,marks}=fixture(t);
 reader.render=(_,start,signal)=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)));
 track.request(3);const pending=track.pending;
 track.pause();await pending;
 assert.equal(audio.diagnosticsSnapshot().firstStreamError,null);
 assert.equal(marks.length,0);
});
