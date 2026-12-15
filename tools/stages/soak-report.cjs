'use strict';

// Offline nearest-rank statistics from the original continuous interval stream.
// Keep loading, transition and idle intervals. Label their own populations too.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {gunzipSync}=require('node:zlib');
const {createHash}=require('node:crypto');
// From the SHA-256 pinned fixture header. The two sort buffers in
// GaussianRenderer.uploadOrderImmediate can hold 10 uint32 slots per anchor.
const anchorCounts=[34552,35777,39171,38489,38618,36079,34990,35722,35947,36140];
const orderBytes=anchorCounts.flatMap(a=>anchorCounts.map(b=>(a+b)*10*4));
const rounded=n=>Math.round(n*1e4)/1e4;
const sum=xs=>xs.reduce((a,b)=>a+b,0);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function timing(raw){
 if(!raw.length)return null;
 const sorted=raw.slice().sort((a,b)=>a-b);
 const p=f=>sorted[Math.ceil(f*sorted.length)-1];
 return {n:raw.length,mean:rounded(sum(raw)/raw.length),p50:p(.5),p95:p(.95),p99:p(.99),max:p(1)};
}
function cadence(frames){
 if(!frames.length)return null;
 const periods=frames.map(f=>f[3]),duration=sum(periods);
 return {periodMs:timing(periods),meanHz:rounded(1000*periods.length/duration),durationMs:rounded(duration),
  over50:periods.filter(t=>t>50).length,over1000:periods.filter(t=>t>=1000).length,
  rendererStartIntervalMs:timing(frames.map(f=>f[4])),rendererSubmitMs:timing(frames.map(f=>f[5])),
  delayedGpuMs:timing(frames.map(f=>f[11]).filter(Number.isFinite))};
}
function range(list){
 const values=list.filter(Number.isFinite);
 if(!values.length)return null;
 return {first:values[0],last:values.at(-1),min:Math.min(...values),max:Math.max(...values)};
}
function count(list){
 const result={};
 for(const k of list)result[k]=(result[k]??0)+1;
 return result;
}
function memory(snapshots){
 const rangeOf=fn=>range(snapshots.map(fn));
 return {
  samples:snapshots.length,
  ledger:Object.fromEntries(['actorBytes','stageBytes','propBytes','desktopBytes','trackedBytes','externalLayerEstimate']
   .map(key=>[key,rangeOf(s=>s.ledger[key])])),
  threeGeometries:rangeOf(s=>s.stage.geometries),threeTextures:rangeOf(s=>s.stage.textures),
  calls:rangeOf(s=>s.stage.calls),triangles:rangeOf(s=>s.stage.triangles),
  actorAllocations:rangeOf(s=>s.actor.accumAllocations),jsHeap:rangeOf(s=>s.heap)
 };
}
function releaseOK(r){
 return r?.disposed===true&&r.warmups===0&&r.geometries===0&&r.textures===0&&!r.target;
}
function evidence(out){
 const read=name=>fs.readFileSync(path.join(out,name));
 const has=name=>fs.existsSync(path.join(out,name));
 const json=name=>JSON.parse(read(name));
 const compressed=has('trace.ndjson.gz')?read('trace.ndjson.gz'):null;
 const trace=compressed?gunzipSync(compressed):read('trace.ndjson');
 if(compressed&&has('trace.ndjson'))assert.ok(trace.equals(read('trace.ndjson')),'Trace changed after compression');
 const thermal=has('thermal.ndjson')?read('thermal.ndjson').toString().trim().split('\n').filter(Boolean).map(JSON.parse):[];
 return {meta:json('run.json'),rows:trace.toString().trim().split('\n').filter(Boolean).map(JSON.parse),thermal,
  hashes:{trace:hash(trace),run:hash(read('run.json')),files:has('files.json')?hash(read('files.json')):null,
   image:has('final.jpg')?hash(read('final.jpg')):null}};
}
function summarize({meta,rows,thermal,hashes}){
 const frames=rows.flatMap(r=>r.batch),samples=rows.flatMap(r=>r.samples),events=rows.flatMap(r=>r.events);
 const failures=[],warnings=[];
 const check=(ok,msg)=>{if(!ok)failures.push(msg);};
 const full=meta.duration===1800000,pico=meta.mode==='pico',desktop=meta.mode==='desktop';
 const final=rows.at(-1);
 const steady=samples.filter(s=>s.reason==='steady');
 const completed=events.filter(e=>e.phase==='completed');
 const releases=events.filter(e=>e.released).map(e=>e.released);
 const overall=cadence(frames),show=cadence(frames.filter(f=>f[2]==='steady'));
 check(['desktop','mock-xr','pico'].includes(meta.mode),'Unknown mode');
 check((full&&meta.rounds===20)||(!full&&meta.duration===0&&meta.rounds===2),'Wrong profile');
 check(meta.fixture?.version===3&&meta.fixture?.codec==='i3dv-anchor'&&meta.fixture.frames===10&&meta.fixture.fps===25&&
  meta.sha256==='0e1228e968dc4b59746dc74e971e57262ce99f29296e18c786f3135d04385256','Unexpected Anchor v3 data');
 check(meta.preset==='wormhole-full'&&meta.modeOfIntro==='auto'&&meta.blend==='alpha-blend','Wrong intro or blend path');
 check(meta.eyeSizes?.length===(desktop?1:2)&&meta.eyeSizes.every(eye=>eye[0]>0&&eye[1]>0),'Invalid submitted eye dimensions');
 check(desktop?meta.hdr&&meta.requestedPath==='float':meta.sessionMode==='immersive-ar'&&['direct','float'].includes(meta.requestedPath),
  'Wrong render profile');
 check(meta.finished&&final?.finished&&!rows.some(r=>r.failure)&&!meta.errors.length&&!meta.release.error,'Interrupted run or browser error');
 check(meta.elapsed>=meta.duration&&meta.elapsed===final?.at&&meta.hostElapsed>=meta.duration&&
  Date.parse(meta.endedAt)-Date.parse(meta.startedAt)>=meta.duration&&overall?.durationMs>=meta.duration,
  'Insufficient real elapsed time or submitted display intervals');
 check(final?.frames===frames.length&&frames.every((f,i)=>f[0]===i+1&&Number.isFinite(f[3])&&f[3]>0&&
  Number.isFinite(f[4])&&f[4]>=0&&Number.isFinite(f[5])&&f[5]>=0),'Missing, nonmonotonic or invalid frame samples');
 check(completed.length===meta.rounds&&steady.length===meta.rounds,'Rounds missing');
 check(releases.length===meta.rounds-1&&releases.every(releaseOK),'Unreleased prior stage');
 check(meta.release.glError===0,'WebGL error after teardown');
 if(desktop){
  const end=meta.release,post=end.afterGC;
  check(end.actorDisposed&&end.rendererDisposed&&end.remainingActors===0&&releaseOK(end.stage),'Desktop teardown incomplete');
  check(post?.glError===0&&post?.gl?.Texture?.created>0&&
   Object.values(post.gl).every(c=>c.reachable===0),'WebGL handles remain reachable after disposal');
  if(post?.gl)for(const [kind,values] of Object.entries(post.gl)){
   if(kind!=='Shader')check(values.created===values.deleted,'Unbalanced explicit deletion for '+kind);
  }
 }
 if(meta.changed?.length)warnings.push('Files changed on disk during run: '+meta.changed.join(', '));
 if(overall?.over1000)warnings.push('Submitted gaps of at least 1 second: '+overall.over1000);
 const phases=['warmup','intro','show','light','lens','slow','freeze','resume','toMR','MR','toVR','steady','completed'];
 const byRound=[];
 for(let n=1;n<=meta.rounds;n++){
  const stage=meta.stages[(n-1)%meta.stages.length];
  const e=events.filter(e=>e.round===n),s=steady.find(s=>s.round===n);
  const order=n>1?['switch',...phases]:phases;
  const at=phase=>e.find(v=>v.phase===phase);
  const trace=frames.filter(f=>f[1]===n),ss=trace.filter(f=>f[2]==='steady');
  const intro=at('show'),finish=at('completed'),camera=at('steady')?.camera;
  const prefix='Round '+n+' ';
  check(e.length===order.length&&e.every((event,i)=>event.id===stage&&event.phase===order[i]&&
   (!i||e[i-1].at<=event.at&&e[i-1].frame<=event.frame)),prefix+'incomplete or disordered cue sequence');
  check(intro?.completion?.kind==='complete'&&intro.completion.time>=14&&intro.elapsed>=13850&&intro.chapters===31,
   prefix+'incomplete intro');
  check(at('resume')?.frozen?.every(Number.isFinite)&&finish?.drawn>0&&finish?.expanded>0,prefix+'freeze, resume or actor expansion missing');
  check(samples.some(r=>r.round===n&&r.reason==='mr')&&s?.stage?.id===stage&&s?.stage.ready&&
   s.actor.frameCount===10&&s.actor.float===(meta.requestedPath==='float'),prefix+'MR, stage readiness or actor path missing');
  if(desktop)check(camera===Math.floor((n-1)/4)%5,prefix+'missing studio camera');
  check(ss.length>0&&new Set(ss.map(f=>f[6])).size===10,prefix+'not all source frames observed');
  byRound.push({round:n,stage,camera,elapsedMs:rounded(finish?.at-e[0]?.at),introMs:rounded(intro?.elapsed),
   switchMs:n===1?null:rounded(at('warmup')?.at-at('switch')?.at),drawn:s?.actor.drawnFrames,
   expands:s?.actor.mlpExpands,steadyPeriodMs:timing(ss.map(f=>f[3])),trackedBytes:s?.ledger.trackedBytes,
   heap:s?.heap,geometries:s?.stage.geometries,textures:s?.stage.textures,
   level:s?.adaptive?.level,timer:s?.adaptive?.timer,thermalLock:s?.adaptive?.thermalLock});
 }
 // Different source frames can cause a bounded buffer expansion before both
 // alternating buffers have seen the largest permutation. Include it in all
 // plots. Require constant textures/depth, exact allocation accounting, and
 // a byte-for-byte flat tail from the end of the first complete cycle on.
 const capacities=steady.map(s=>s.detail?.allocatedBufferBytes);
 const tail=samples.filter(s=>s.at>=steady[meta.stages.length-1]?.at);
 const buffers={maxBytes:Math.max(...orderBytes),endOfRound:capacities,
  firstCycleEndMs:steady[meta.stages.length-1]?.at??null,tail:range(tail.map(s=>s.ledger.actorBytes))};
 check(capacities.every((n,i)=>orderBytes.includes(n)&&(!i||n>=capacities[i-1])),'Unexpected order buffer growth');
 check(samples.every(s=>s.ledger.trackedBytes===s.ledger.actorBytes+s.ledger.propBytes+s.ledger.stageBytes+s.ledger.desktopBytes),
  'Tracked allocation arithmetic mismatch');
 for(const key of ['allocatedTextureBytes','allocatedDepthBytes','accumulationColorBytes','reallocCount']){
  check(new Set(steady.map(s=>s.detail?.[key])).size===1,'Actor allocation changed '+key);
 }
 check(steady.every(s=>s.ledger.actorBytes===s.detail?.totalAllocatedBytes&&
  s.ledger.actorBytes===s.detail.allocatedBufferBytes+s.detail.allocatedTextureBytes+s.detail.allocatedDepthBytes),
  'Actor allocation change unexplained');
 if(full){
  check(buffers.tail?.min===buffers.tail?.max&&tail.length>meta.rounds-meta.stages.length,'Actor allocations changed after first cycle');
  check(new Set(tail.map(s=>s.actor.accumAllocations)).size===1,'Accumulation target reallocated after first cycle');
 }
 const byStage={};
 for(const id of meta.stages){
  const ends=steady.filter(s=>s.id===id);
  if(!ends.length)continue;
  const stats=memory(ends);
  const series=frames.filter(f=>meta.stages[(f[1]-1)%meta.stages.length]===id&&f[2]==='steady');
  byStage[id]={steady:cadence(series),endOfRound:stats};
  if(full){
   check(ends.length===5,id+' visit count');
   for(const [key,r] of Object.entries(stats.ledger)){
    if(key==='actorBytes'||key==='trackedBytes')continue; // bounded actor capacity is checked separately above
    check(r&&r.max===r.min,id+' changed '+key);
   }
   const plateau=range(tail.filter(s=>s.id===id).map(s=>s.ledger.trackedBytes));
   check(plateau&&plateau.min===plateau.max,id+' changed tracked bytes after the first cycle');
   check(stats.threeTextures.min===stats.threeTextures.max,id+' Three.js texture growth');
   if(stats.threeGeometries.min!==stats.threeGeometries.max)warnings.push(id+' camera-dependent geometry count varies');
  }
 }
 const byCycle=[];
 for(let i=0;i<meta.rounds;i+=meta.stages.length){
  const belongs=n=>n>i&&n<=i+meta.stages.length;
  const all=samples.filter(s=>belongs(s.round));
  const stable=frames.filter(f=>belongs(f[1])&&f[2]==='steady');
  byCycle.push({firstRound:i+1,lastRound:Math.min(i+meta.stages.length,meta.rounds),
   trackedBytes:range(all.map(s=>s.ledger.trackedBytes)),heap:range(all.map(s=>s.heap)),
   glTextures:range(all.map(s=>s.gl?.Texture?.reachable)),glBuffers:range(all.map(s=>s.gl?.Buffer?.reachable)),
   steady:cadence(stable)});
 }
 const byPhase={};
 for(const phase of new Set(frames.map(f=>f[2])))byPhase[phase]=cadence(frames.filter(f=>f[2]===phase));
 const high=frames.slice().sort((a,b)=>b[3]-a[3]).slice(0,12);
 const thermalRows=thermal.filter(s=>s.thermalStatus!=null);
 const thermalSummary={samples:thermal.length,thermalStatus:range(thermalRows.map(s=>s.thermalStatus)),
  batteryC:range(thermal.map(s=>s.batteryC)),adaptiveLockObserved:samples.some(s=>s.adaptive?.thermalLock)};
 const meets=c=>!!c&&c.meanHz>=72&&c.periodMs.p95<=13.9;
 const headset=pico?{nativeSession:true,full,all:meets(overall),steady:meets(show),
  stages:Object.fromEntries(Object.entries(byStage).map(([id,b])=>[id,meets(b.steady)])),
  uninterrupted:!overall?.over1000,thermalStatusObserved:thermalRows.length>0}:null;
 if(pico&&full){
  check(headset.all&&headset.steady&&Object.values(headset.stages).every(Boolean),'PICO 72 Hz or p95 >13.9 ms budget missed');
  check(headset.uninterrupted,'PICO gap exceeded 1 second');
  if(!thermalRows.length)warnings.push('Device thermal service unavailable');
  if(thermalRows.some(r=>r.thermalStatus>=3))warnings.push('Device reported severe or higher thermal status');
 }
 return {version:1,mode:meta.mode,profile:full?'full':'smoke',status:failures.length?'fail':'pass',failures,warnings,
  headset,startedAt:meta.startedAt,endedAt:meta.endedAt,elapsed:meta.elapsed,hostElapsed:meta.hostElapsed,
  rounds:completed.length,releasedStages:releases.length,events:count(events.map(e=>e.phase)),
  framesByClock:count(frames.map(f=>f[9])),adaptiveLevels:count(frames.map(f=>f[10])),
  periodMs:overall?.periodMs,overall,steady:show,byPhase,byStage,byRound,byCycle,highestPeriods:high,
  samples:memory(samples),buffers,thermal:thermalSummary,release:meta.release,hashes};
}

function report(out,verify=false){
 const result=summarize(evidence(out));
 const filename=path.join(out,'summary.json'),text=JSON.stringify(result,null,2)+'\n';
 if(verify)assert.deepEqual(JSON.parse(text),JSON.parse(fs.readFileSync(filename,'utf8')),'Archived report mismatch');
 else fs.writeFileSync(filename,text);
 return result;
}
module.exports={evidence,summarize,report};
if(require.main===module){
 const out=process.argv[2];
 if(!out)throw Error('node tools/stages/soak-report.cjs <evidence directory> [--verify]');
 const result=report(out,process.argv.includes('--verify'));
 console.log(result.mode,result.profile,result.status,result.rounds,result.overall,result.failures,result.warnings);
 if(result.status!=='pass')process.exitCode=1;
}
