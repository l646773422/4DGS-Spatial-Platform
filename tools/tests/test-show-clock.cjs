const assert = require('node:assert/strict');
const close = (a,b) => assert.ok(Math.abs(a-b)<1e-8, a+' != '+b);
const frame = t => ({time:(t-.009)*1000,displayTimeSeconds:t});

async function run(){
 const {ShowClock,AudioReactor} = await import('../../ar/xr/objects/stage/show-clock.js');
 const {ShowAudio} = await import('../../ar/xr/objects/show-audio.js');
 const {ActorPlayer} = await import('../../ar/actor.js');
 const {PlySequenceController} = await import('../../ar/ply-sequence-player.js');
 const {AnchorSequenceController} = await import('../../ar/anchor-sequence-player.js');

 // Match beat phase even when different display refresh rates cross the same beat.
 for(const hz of [60,72,90,120]){
  const clock=new ShowClock({bpm:117});
  let snapshot;
  for(let i=0;i<=4*hz;i++)snapshot=clock.tick(frame(5+i/hz));
  assert.ok(Object.isFrozen(snapshot));
  close(snapshot.time,4);close(snapshot.beat,7.8);close(snapshot.phase,.8);
  assert.equal(snapshot.source,'bpm');
  const held=clock.tick(frame(9.1),{timeScale:0});
  assert.equal(held.delta,0);
  for(const k of ['time','beat','phase','bass','mid','high','onset','pulse'])assert.equal(held[k],snapshot[k]);
  assert.equal(clock.tick(frame(900)).delta,0);
  close(clock.tick(frame(900.5),{timeScale:.35}).time,4.175);
  close(clock.tick(frame(901),{timeScale:-1}).time,3.675);
  close(clock.tick(frame(902),{hidden:true}).time,3.675);
  assert.equal(clock.tick(frame(2000)).delta,0);
  clock.suspend();
  assert.equal(clock.tick(frame(3000)).delta,0);
  clock.seek(4);
  assert.deepEqual(clock.tick({time:3001000}),{...snapshot,delta:0});
  assert.throws(()=>clock.seek(Infinity));
  assert.equal(clock.tick(frame(3002),{playing:false}).time,4);
  clock.dispose();
 }

 // A pending resume must not make the context usable before it really runs.
 let resume;
 const previous=global.AudioContext;
 const param=()=>({value:1,setValueAtTime(){},cancelScheduledValues(){},linearRampToValueAtTime(){}});
 const connectable=()=>({connect(){},disconnect(){}});
 class FakeContext{
  state='suspended';
  sampleRate=48000;
  currentTime=20;
  getOutputTimestamp(){return {contextTime:this.currentTime-.05,performanceTime:1000*(this.currentTime-10)};}
  createBuffer(){return {getChannelData:()=>new Float32Array(2)};}
  createGain(){return {...connectable(),gain:param()};}
  createBufferSource(){return {...connectable(),playbackRate:param(),start(when,pos){this.startAt=[when,pos];},stop(){this.stopped=true;this.onended?.();}};}
  createAnalyser(){return {...connectable(),context:this,frequencyBinCount:2048,getFloatFrequencyData:data=>data.fill(-Infinity)};}
  async resume(){await new Promise(resolve=>resume=resolve);this.state='running';}
  async close(){this.state='closed';}
 }
 global.AudioContext=FakeContext;
 try{
  const audio=new ShowAudio();
  const unlocking=audio.unlock();
  assert.equal(audio.ready,false);
  resume();
  assert.equal(await unlocking,true);
  const clock=new ShowClock({audio});
  assert.equal(clock.tick(frame(10)).source,'bpm');
  const score={duration:3,getChannelData(){}};
  await audio.loadTrack(score,{offset:.25});
  const initial=clock.tick(frame(10));
  assert.equal(initial.source,'audio');
  assert.deepEqual(audio.trackVoice.source.startAt,[20,.25]);
  assert.equal(audio.trackVoice.analyser.fftSize,4096);
  const first=audio.trackVoice;
  audio.ctx.currentTime=20.5;
  // The score at the predicted display instant is .5-.05+.009, not the wall delta.
  close(clock.tick(frame(10.509)).time,.459);
  assert.equal(audio.trackVoice,first);
  close(clock.tick(frame(10.503)).time,.459);
  const frozen=clock.tick(frame(10.55),{playing:false});
  assert.equal(first.source.stopped,true);
  audio.ctx.currentTime+=90;
  close(clock.tick(frame(100.5),{timeScale:.5}).time,frozen.time);
  audio.ctx.currentTime+=.5;
  close(clock.tick(frame(101),{timeScale:.5}).time,frozen.time+.225);
  clock.seek(6.15);
  clock.tick(frame(101));
  close(audio.trackVoice.source.startAt[1],.4);
  audio.muted=true;
  assert.equal(clock.tick(frame(101.1)).source,'bpm');
  assert.equal(audio.trackVoice,null);
  assert.equal(audio.master.gain.value,0);
  audio.muted=false;
  clock.seek(0);
  await audio.loadTrack(score,{offset:-.5,loop:false});
  clock.tick(frame(101),{timeScale:.5});
  assert.deepEqual(audio.trackVoice.source.startAt,[112,0]);
  clock.seek(4);
  assert.equal(clock.tick(frame(102)).source,'bpm');
  const staleJob=new AbortController();
  let finish;
  audio.ctx.decodeAudioData=()=>new Promise(resolve=>{finish=resolve;});
  const decoding=audio.loadTrack(new ArrayBuffer(4),{signal:staleJob.signal});
  staleJob.abort();
  finish(score);
  await assert.rejects(decoding,{name:'AbortError'});
  assert.equal(audio.track.offset,-.5);
  const obsolete=audio.loadTrack(new ArrayBuffer(4));
  audio.dispose();
  finish(score);
  await assert.rejects(obsolete,{name:'AbortError'});
  assert.equal(audio.ready,false);
  assert.equal(audio.track,null);
  const rejected=new ShowAudio();
  rejected.ensureContext().resume=async()=>{throw new Error('blocked');};
  assert.equal(await rejected.unlock(),false);
  assert.equal(rejected.ready,false);
  rejected.dispose();
 }finally{
  if(previous===undefined)delete global.AudioContext;
  else global.AudioContext=previous;
 }

 // Spectral flux responds to rises; the peak decays even for a sustained tone.
 const bins=new Float32Array(2048).fill(-Infinity);
 const fft=new AudioReactor({context:{sampleRate:48000},frequencyBinCount:2048,fftSize:4096,getFloatFrequencyData:a=>a.set(bins)});
 assert.equal(fft.sample(0,0).onset,0);
 bins[7]=-10;
 const attack=fft.sample(.1,.1);
 assert.ok(attack.bass>.8&&attack.mid===0&&attack.high===0&&attack.onset>.9);
 const held=fft.sample(.3,.2);
 assert.ok(held.onset<.2);
 bins[65]=bins[500]=-12;
 const rise=fft.sample(.55,.25);
 assert.ok(rise.mid>.6&&rise.high>.6&&rise.onset>.9);

 const view=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],anchor={x:0,y:0,z:-2};
 const config={sourceRight:[1,0,0],sourceUp:[0,1,0],sourceFront:[0,0,1],referenceHeight:1.7,pivot:[0,0,0],fps:25};
 const actor=new ActorPlayer(null);
 actor.config=config;
 actor.sequence={duration:1,segments:[{start:0,duration:.5},{start:.5,duration:.5}]};
 actor.resident={active:0,entries:[{live:{}},{live:{}}],activate(i){this.active=i;},request(){}};
 actor.renderer={drawnFrames:0,sortHz:30};
 actor.metrics.ready=true;
 const sample=(t,now)=>{
  actor.setExternalClock(t);
  return actor.prepareFrame(view,anchor,1.7,0,now);
 };
 close(sample(0,0).time,0);
 close(sample(.02,20).time,.02);
 assert.equal(actor.metrics.clockSeeks,undefined);
 close(sample(.7,40).local,.2);
 assert.equal(actor.metrics.clockSeeks,1);
 assert.equal(actor.resident.active,1);
 close(sample(3.12,60).time,.12);
 close(actor.playbackPosition,3.12);
 close(sample(3.12,200).time,.12);
 assert.equal(actor.metrics.clockSeeks,2);
 close(sample(null,1000).time,.12);
 close(sample(null,1030).time,.15);
 assert.throws(()=>actor.setExternalClock(NaN));

 // A hard scrub into an unbuffered range must be able to decode even when
 // every CPU queue entry belongs to the old lookahead window.
 for(const Controller of [PlySequenceController,AnchorSequenceController]){
  const stream=actor.plySequence=new Controller(actor,{fps:25,frames:Array(60).fill({})});
  stream.decodeWorkers=[{}];
  stream.slots=Array.from({length:4},(_,frameIndex)=>({frameIndex}));
  stream.decodedQueue=new Map([[3,{}],[4,{}],[5,{}]]);
  stream.seek=()=>{};
  actor.setExternalClock(1.2);
  actor.syncExternalClock(1100);
  assert.ok(stream.decodedQueue.size<3);
  assert.equal(actor.metrics.clockTargetFrame,30);
  assert.equal(stream.nextPrefetchTarget(30),30);
  actor.setExternalClock(7.2);
  actor.syncExternalClock(1120);
  assert.equal(actor.metrics.clockTargetFrame,0);
 }
 console.log('PASS: display alignment, BPM, 4096-point FFT, audio lifecycle, external FTC/PLY/Anchor clocks, scrub and rewind');
}

run().catch(error=>{console.error(error);process.exitCode=1;});
