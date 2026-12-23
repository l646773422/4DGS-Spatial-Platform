const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');

(async()=>{
 const {AdaptiveQuality,FrameGpuMeter}=await import('../../ar/xr/objects/stage/quality.js');
 const {StageDirector}=await import('../../ar/xr/objects/stage/director.js');
 const out=path.resolve(__dirname,'../..',process.env.STUDIO_OUT||'test-results/stage-upgrade/adaptive-quality');
 fs.mkdirSync(out,{recursive:true});
 const data={};

 function playback(search='',profile={}){
  const policy=new AdaptiveQuality(search);
  let time=0,frame=0;
  let latest=policy.tick({time,...profile});
  const log=[];
  function step(dt=1000/72,input={}){
   time+=dt;frame++;
   const before=latest.level;
   latest=policy.tick({time,...profile,...input});
   if(latest.level!==before)log.push({time,...latest});
   return latest;
  }
  function drive(ms,dt=1000/72,input={}){
   const until=time+ms;
   while(time<until){
    const interval=typeof dt==='function'?dt(frame):dt;
    step(interval,typeof input==='function'?input(frame,policy):input);
   }
   return latest;
  }
  return {policy,log,step,drive,get latest(){return latest;}};
 }

 // An interruption or a late result from the previous stage cannot influence
 // the first full window after the warm-up period.
 const cold=playback();
 assert.equal(cold.latest.targetHz,72);
 assert.equal(cold.latest.enabled,true);
 assert.ok(Object.isFrozen(cold.latest)&&Object.isFrozen(cold.latest.effects));
 cold.drive(2070,140);
 for(const excluded of ['loading','hidden','transition','opening','mr','paused']){
  const old=cold.policy.epoch;
  const blocked=cold.drive(5300,53,{excluded});
  assert.equal(blocked.status,excluded);
  assert.equal(blocked.sampleEpoch,0);
  assert.equal(blocked.frames,undefined);
  cold.drive(3830,1000/72,{gpu:{epoch:old,ms:33}});
  assert.equal(cold.latest.gpuSamples,0);
  assert.equal(cold.latest.level,0);
 }
 assert.equal(cold.step(2000).status,'interrupted');
 cold.drive(2800);
 cold.step(210);
 assert.equal(cold.drive(10000).level,0);
 data.interruptions=cold.latest;

 // The real desktop defaults to monitoring, including when performance is
 // intentionally restricted by an offline recording or a background tab.
 const manual=playback('',{desktop:true});
 manual.drive(45000,34);
 assert.deepEqual([manual.latest.level,manual.latest.targetHz,manual.latest.enabled],[0,60,false]);
 assert.equal(manual.latest.effects.bloom,true);
 data.desktopManual=manual.latest;

 const full=playback('?adaptive=on',{desktop:true});
 full.drive(34000,35);
 assert.deepEqual(full.log.map(s=>s.level),[1,2,3,4]);
 assert.ok(full.log[0].time>4500);
 for(const [index,row] of full.log.entries()){
  assert.equal(row.holdMs,6000);
  assert.equal(row.reason,'callback');
  if(index)assert.ok(row.time-full.log[index-1].time>=6000);
  for(const [i,key] of ['bloom','beams','particles','pool'].entries()){
   assert.equal(row.effects[key],i>index);
  }
 }
 assert.equal(full.latest.thermalLock,true);
 assert.equal(full.latest.thermalSource,'pressure');
 full.drive(48000,1000/60);
 assert.equal(full.latest.level,4);
 full.policy.pause('change');
 assert.equal(full.drive(30000,1000/60).level,4);
 data.sustainedPressure=full.log.slice();
 full.policy.configure({enabled:false});
 assert.equal(full.step().level,0);
 assert.equal(full.latest.sampleEpoch,0);

 const xr=playback();
 xr.drive(5100,1000/48);
 // VR spends its first step on fragments, with the same four effect switches as high.
 assert.deepEqual(xr.latest.effects,{bloom:false,beams:true,particles:true,pool:true});
 assert.equal(xr.latest.level,1);
 xr.drive(13500);
 assert.equal(xr.latest.level,1);
 xr.drive(6300);
 assert.deepEqual(xr.log.map(p=>p.level),[1,0]);
 assert.equal(xr.latest.reason,'recovered');
 data.hysteresis=xr.log.slice();
 xr.drive(8200,28);
 assert.equal(xr.latest.level,1);
 xr.step(14,{thermal:true});
 const locked=xr.latest.level;
 xr.drive(68000);
 assert.equal(xr.latest.level,locked);
 assert.equal(xr.latest.status,'locked');
 assert.equal(xr.latest.thermalSource,'host');
 data.thermalSignal=xr.latest;

 // Real budget excess can advance a tier at 72 Hz, but cannot prove overheating.
 for(const pressure of [{objectSplats:60001},{overlayDrawCalls:3},{objectSortMs:1.51}]){
  const props=playback();
  props.drive(35000,1000/72,pressure);
  assert.deepEqual(props.log.map(row=>row.level),[1,2,3,4]);
  assert.equal(props.latest.reason,'objects');
  assert.equal(props.policy.pressureMs,0);
  assert.equal(props.latest.thermalSource,'none');
  assert.equal(props.latest.thermalLock,false);
  assert.equal(props.drive(24000).level,3);
 }
 const host=playback();
 host.drive(25000,30);
 assert.equal(host.latest.thermalSource,'pressure');
 host.step(30,{thermal:true});
 host.policy.pause('change');
 assert.equal(host.drive(25000,30).thermalSource,'host');

 const lite=playback('?adaptiveMax=3',{tier:'lite'});
 assert.deepEqual(lite.drive(17000,24).effects,{bloom:false,beams:false,particles:false,pool:true});
 assert.equal(lite.latest.level,0);
 const cap=playback('?adaptiveMax=2');
 assert.equal(cap.drive(25000,25).level,2);
 const off=playback('?adaptive=off');
 assert.equal(off.drive(64000,27).level,0);
 assert.equal(off.latest.sampleEpoch,0);
 assert.equal(playback('?adaptiveMax=0').drive(23000,24).level,0);
 assert.equal(playback('?gpuTimer=off').drive(24000,24).sampleEpoch,0);

 const gpu=playback();
 gpu.drive(5900,1000/72,(i,p)=>i%8?{}:{gpu:{epoch:p.epoch,ms:13.7}});
 assert.equal(gpu.latest.level,1);
 assert.equal(gpu.latest.reason,'gpu');
 assert.equal(gpu.latest.gpuP95Ms,13.7);
 data.gpuPressure=gpu.log;
 const tail=playback();
 tail.drive(5920,i=>i%9?1000/72:20);
 assert.equal(tail.latest.reason,'tail');
 assert.equal(tail.latest.p95Ms,20);
 assert.ok(tail.latest.callbackHz>71);
 data.tailPressure=tail.log;

 // End-to-end director exclusions. The actual session owns its frame cadence
 // and may supply a measured callback frequency through the media API.
 const director=new StageDirector();
 const viewerMatrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,1.6,4.2,1];
 const mock={media:{stageWarmed:()=>true,stageHz:()=>73},stageStatus:'ready',
  canPerform:true,playbackRate:1,motions:[{transform:{anchor:{x:0,y:0,z:0},yaw:0}}],
  stageConfig:{id:'prism-nova',transition:'blueprint'},intro:{reducedMotion:false},
  display:{phase:'visible'},lastSnapTime:-Infinity};
 let ts=0;
 const frame=(opts={})=>director.tick({time:ts+=14,spaceId:1,viewerMatrix,...opts},mock).stageState;
 mock.media.stageLoading=()=>true;
 assert.equal(frame().adaptive.status,'loading');
 mock.media.stageLoading=()=>false;
 for(let i=0;i<320;i++)frame();
 assert.equal(frame().adaptive.callbackHz,73);
 assert.equal(frame({visibility:'hidden'}).adaptive.status,'hidden');
 assert.equal(frame({visibility:'visible-blurred'}).adaptive.status,'hidden');
 assert.equal(frame({roomWait:'locating'}).adaptive.status,'hidden');
 director.target=0;
 assert.equal(frame().adaptive.status,'transition');
 for(let i=0;i<130;i++)frame();
 assert.equal(frame().adaptive.status,'mr');
 director.reveal=director.target=1;
 director.playing=false;
 assert.equal(frame().adaptive.status,'paused');
 director.playing=true;
 director.quality='lite';
 const result=frame();
 assert.deepEqual([result.quality,result.accumulation,result.effects.pool],['lite','float',true]);
 mock.display.phase='awakening';
 assert.equal(frame().adaptive.status,'transition');
 director.dispose();

 // Deterministic WebGL surrogates make it possible to test disjoint loss,
 // stale epochs and permanently unavailable results without a GPU stall.
 const ext={TIME_ELAPSED_EXT:21,GPU_DISJOINT_EXT:22};
 let active=null,lost=false,available=false,reads=0,created=0;
 const outstanding=new Set();
 const gl={
  QUERY_RESULT_AVAILABLE:31,QUERY_RESULT:32,
  getExtension(id){assert.equal(id,'EXT_disjoint_timer_query_webgl2');return ext;},
  getParameter(key){assert.equal(key,22);return lost;},
  createQuery(){const id=++created;outstanding.add(id);return id;},
  deleteQuery(q){assert.ok(outstanding.delete(q));},
  beginQuery(target,q){assert.equal(target,21);assert.equal(active,null);active=q;},
  endQuery(target){assert.equal(target,21);assert.ok(active);active=null;},
  getQueryParameter(q,k){
   assert.ok(outstanding.has(q));
   if(k===31)return available;
   assert.equal(k,32);
   assert.ok(available&&!lost,'synchronous read of unavailable query');
   reads++;
   return 6800000;
  }
 };
 const timer=new FrameGpuMeter(gl);
 function draw(n,epoch=11){
  for(let i=0;i<n;i++)if(timer.begin(epoch))timer.end();
 }
 draw(7);
 assert.equal(created,0);
 draw(40);
 assert.equal(reads,0);
 assert.equal(created,4);
 assert.equal(timer.snapshot().pending,4);
 assert.equal(timer.snapshot().dropped,1);
 lost=true;available=true;
 draw(8);
 assert.equal(timer.snapshot().disjoint,1);
 assert.equal(timer.snapshot().pending,0);
 assert.equal(outstanding.size,0);
 assert.equal(reads,0);
 lost=false;
 draw(8);
 draw(8,12);
 assert.equal(timer.take(),null);
 draw(8,12);
 assert.deepEqual(timer.take(),{epoch:12,ms:6.8});
 assert.equal(timer.take(),null);
 data.timer=timer.snapshot();
 timer.dispose();timer.dispose();
 assert.equal(outstanding.size,0);
 assert.equal(active,null);
 const unavailable=new FrameGpuMeter({getExtension:()=>null});
 assert.equal(unavailable.begin(1),false);
 assert.equal(unavailable.snapshot().supported,false);
 unavailable.dispose();
 fs.writeFileSync(path.join(out,'metrics.json'),JSON.stringify(data,null,2)+'\n');
 console.log('PASS warmup, exclusions, desktop, XR, thermal latch, four effects, cap, cooldown, recovery, GPU, disjoint and release');
})().catch(error=>{console.error(error);process.exitCode=1;});

