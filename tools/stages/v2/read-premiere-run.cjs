'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {parseArgs}=require('node:util');

function packets(input){
 const files=fs.statSync(input).isDirectory()?fs.readdirSync(input,{withFileTypes:true})
  .filter(row=>row.isFile()&&row.name.endsWith('.json')).map(row=>path.join(input,row.name)):[input];
 const result=[];
 for(const file of files){
  try{
   if(fs.statSync(file).size>1024*1024)continue;
   const data=JSON.parse(fs.readFileSync(file,'utf8'));
   if(data?.kind==='xr-crash-log')result.push(data);
  }catch{} // An active server may still be writing its newest file.
 }
 return result;
}

function summarize(items,{run,show,frames=false}={}){
 const eligible=items.filter(p=>p?.app==='premiere'&&p.kind==='xr-crash-log'&&p.schemaVersion===2&&
  typeof p.runId==='string'&&Number.isInteger(p.seq)&&(!run||p.runId===run));
 const candidates=eligible.filter(p=>p.context?.started&&(!show||p.context.showId===show));
 candidates.sort((a,b)=>b.context.started.wallMs-a.context.started.wallMs||b.seq-a.seq);
 if(!candidates.length)throw Error('没有匹配的剧场记录，请核对 runId、剧目和上报服务。');
 const {runId}=candidates[0];
 const rows=eligible.filter(p=>p.runId===runId).sort((a,b)=>a.seq-b.seq);
 const full=rows.filter(p=>p.context);
 const last=full.at(-1);
 const survival=new Map(),samples=new Map(),actions=new Map();
 for(const row of rows){
  for(const mark of row.breadcrumbs??[]){
   if(mark.tag==='playback-action')actions.set(JSON.stringify(mark),mark);
  }
  const markers=row.trigger==='survival'?[row.point]:row.survival??[];
  for(const sample of markers)if(sample?.delaySec)survival.set(sample.delaySec,sample);
  const ring=row.frameRing;
  if(!Array.isArray(ring?.columns)||!Array.isArray(ring.rows))continue;
  for(const values of ring.rows){
   if(!Array.isArray(values)||values.length!==ring.columns.length)continue;
   const frame=Object.fromEntries(ring.columns.map((name,index)=>[name,values[index]]));
   if(Number.isSafeInteger(frame.frameId))samples.set(frame.frameId,frame);
  }
 }
 const decoded=[...samples.values()].sort((a,b)=>a.frameId-b.frameId);
 const firstFatal=full.find(r=>r.firstFatal)?.firstFatal??null;
 const status=firstFatal?'fatal':last.stopReason==='native-end'?'native-end':
  last.released?'released':last.stopIntent?'stopping':'incomplete';
 const {renderer,audio,clockTime,clockSource,actorError}=last.snapshot??{};
 const sequence=renderer?.motions?.[0];
 return {runId,build:last.build,status,context:last.context,seq:last.seq,lastPacketWallMs:rows.at(-1).wallMs,
  stopReason:last.stopReason??null,stopIntent:last.stopIntent,nativeEnd:last.nativeEnd,released:last.released,
  firstFatal,secondary:last.secondary,firstFailedFrame:samples.get(firstFatal?.frameId)??null,
  checkpoints:last.checkpoints,frameCount:decoded.length,lastFrame:decoded.at(-1),clockTime,clockSource,
  quality:{modelQuality:renderer?.modelQuality,actorScale:renderer?.actorScale,
   adaptiveLevel:renderer?.adaptive?.level,floatAccum:renderer?.floatAccum??sequence?.float,
   ...(last.snapshot?.fixedFoveation?{layerAntialias:last.snapshot.layerAntialias,fixedFoveation:last.snapshot.fixedFoveation}:{})},
  actions:[...actions.values()],actorError,sequence,audio,lastAllocation:last.lastAllocation,
  glLost:renderer?.glLost,lastProgram:renderer?.stage?.lastProgram,
  survival:[...survival.values()].sort((a,b)=>a.delaySec-b.delaySec),
  truncated:full.some(p=>p.truncated),...(frames?{frames:decoded}:{})};
}

if(require.main===module)try{
 const {values,positionals}=parseArgs({allowPositionals:true,options:{
  run:{type:'string'},show:{type:'string'},frames:{type:'boolean'}
 }});
 if(positionals.length>1)throw Error('请指定一个报告目录或一份导出的 JSON。');
 const input=positionals[0]??path.resolve('test-results/ar-reports');
 const result=summarize(packets(input),values);
 console.log(JSON.stringify(result,null,2));
}catch(error){
 console.error(error.message);
 process.exitCode=1;
}

module.exports={summarize};
