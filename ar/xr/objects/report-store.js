const LIMIT=60000,MAX_RUNS=6,MAX_ATTEMPTS=4,TTL_MS=3*24*3600*1000;
const encoder=new TextEncoder();
const size=report=>encoder.encode(JSON.stringify(report)).byteLength;
const privateKey=/^(?:authorization|token|password|cookie|file|originalName|filename|localPath|href)$/i;

function redact(value){
 if(!/[.:#=?]|Bearer\s|\/s\//i.test(value))return value;
 let text=value.replace(/(https?:\/\/[^\s?#)]+)([?#][^\s)]*)/gi,(_,path,query)=>
  path+(query.match(/:\d+:\d+$/)?.[0]??''))
  .replace(/\/s\/[A-Za-z0-9_-]+/g,'/[session]')
  .replace(/(?:file:\/\/|\b[a-z]:[\\/])[^\r\n)]*/gi,'[local]')
  .replace(/(?:[?&#]?(?:token|authorization|access_token)=|Bearer\s+)[^\s&)]+/gi,'[redacted]');
 if(/\.(?:gsseq|gseq|i3dv|ply|ftc)\b/i.test(text))
  text=text.replace(/[^\r\n():/\\]*\.(?:gsseq|gseq|i3dv|ply|ftc)\b/gi,' [asset]');
 return text;
}

// Detach live mutable objects and tolerate cycles, unusual third-party errors
// and strings containing surrogate pairs. Never traverse raw media buffers.
export function snapshotData(value,limit=16000){
 const parents=new Set();
 let truncated=false;
 function copy(x,depth){
  if(typeof x==='string'){
   if(x.length>limit){
    truncated=true;
    x=x.slice(0,limit).replace(/[\uD800-\uDBFF]$/,'')+'…';
   }
   return redact(x);
  }
  if(typeof x==='bigint')return String(x);
  if(x==null||typeof x!=='object')return x;
  if(depth>14||parents.has(x)||ArrayBuffer.isView(x)||x instanceof ArrayBuffer){
   truncated=true;return null;
  }
  parents.add(x);
  const array=Array.isArray(x);
  const result=array?[]:{};
  const keys=Object.keys(x);
  if(keys.length>400)truncated=true;
  for(let i=0;i<Math.min(keys.length,400);i++){
   const key=keys[i];
   if(key==='__proto__'||privateKey.test(key)||key==='name'&&!('message' in x))continue;
   try{result[key]=copy(x[key],depth+1);}catch{truncated=true;}
  }
  parents.delete(x);
  return result;
 }
 const result=copy(value,0);
 if(truncated&&result&&typeof result==='object'&&!Array.isArray(result))result.truncated=true;
 return result;
}

export function compactReport(input){
 let report=snapshotData(input);
 if(size(report)<=LIMIT)return report;
 report.truncated=true;
 report.breadcrumbs=report.breadcrumbs.slice(-6);
 report.errors=report.errors.slice(-3).map(({message,stage,frameId})=>({stage,frameId,message:snapshotData(message,240)}));
 if(size(report)<=LIMIT)return report;
 const s=report.snapshot??{};
 report.snapshot={phase:s.phase,clockTime:s.clockTime,actorError:s.actorError,audio:s.audio,
  renderer:{motions:s.renderer?.motions,glLost:s.renderer?.glLost}};
 report.breadcrumbs=[];
 if(size(report)<=LIMIT)return report;
 report=snapshotData(report,2048);
 while(size(report)>LIMIT&&report.frameRing?.rows.length>16){
  report.frameRing.rows.splice(0,Math.min(32,report.frameRing.rows.length-16));
  report.frameRing.truncated=true;
 }
 if(size(report)<=LIMIT)return report;
 report.checkpoints=report.checkpoints.slice(-4);
 report.secondary=report.secondary.slice(0,2);
 report.snapshot={phase:s.phase,actorError:s.actorError,clockTime:s.clockTime};
 report=snapshotData(report,512);
 if(size(report)<=LIMIT)return report;
 const {app,runId,schemaVersion,build,kind,seq,wallMs,nowMs,trigger,stopReason,firstFatal}=report;
 return {app,runId,schemaVersion,build,kind,seq,wallMs,nowMs,trigger,stopReason,truncated:true,
  firstFatal:firstFatal&&{message:firstFatal.message,stage:firstFatal.stage,stack:firstFatal.stack}};
}

// Each newer packet contains the run's accumulated checkpoints. One pending
// delivery per run bounds both the retry queue and the recovery archive.
export class ReportStore{
 constructor(app){
  this.app=app;
  this.prefix='4dgs-xr-v2:'+app+':';
  this.entries=new Map();
  try{
   this.storage=globalThis.localStorage;
   for(let i=0;i<this.storage.length;i++){
    const key=this.storage.key(i);
    if(!key?.startsWith(this.prefix))continue;
    try{
     const entry=JSON.parse(this.storage.getItem(key)),r=entry.report;
     if(r.app===app&&r.schemaVersion===2&&key===this.prefix+r.runId&&Number.isFinite(r.wallMs)&&size(r)<=LIMIT)
      this.entries.set(r.runId,{...entry,persisted:true});
    }catch{}
   }
  }catch{}
  this.prune();
 }
 prune(){
  const latest=[...this.entries.values()].sort((a,b)=>b.report.wallMs-a.report.wallMs||b.report.nowMs-a.report.nowMs);
  for(const [i,{report}] of latest.entries()){
   if(i<MAX_RUNS&&Math.abs(Date.now()-report.wallMs)<TTL_MS)continue;
   this.entries.delete(report.runId);
   try{
    const key=this.prefix+report.runId;
    if(JSON.parse(this.storage.getItem(key))?.report?.seq===report.seq)this.storage.removeItem(key);
   }catch{}
  }
 }
 previous(){
  this.prune();
  const latest=[...this.entries.values()].sort((a,b)=>
   ((b.report.context?.started?.wallMs??b.report.wallMs)-(a.report.context?.started?.wallMs??a.report.wallMs))||
   ((b.report.context?.started?.nowMs??b.report.nowMs??0)-(a.report.context?.started?.nowMs??a.report.nowMs??0))||
   (b.report.wallMs-a.report.wallMs)||(b.report.nowMs-a.report.nowMs))[0];
  if(!latest||latest.dismissed)return null;
  const r=latest.report;
  return r.firstFatal||(!r.stopReason&&!r.released)?r:null;
 }
 dismiss(runId){
  const entry=this.entries.get(runId);
  if(!entry||entry.dismissed)return;
  entry.dismissed=true;
  this.write(entry);
 }
 write(entry){
  try{
   const {report,pending,attempts,dismissed}=entry;
   this.storage.setItem(this.prefix+report.runId,JSON.stringify({report,pending,attempts,...(dismissed?{dismissed:true}:{})}));
   entry.persisted=true;
  }catch{entry.persisted=false;}
  this.onChange?.(entry.report.runId);
 }
 put(payload,url,keepalive=false,marker=null){
  const report=compactReport(payload);
  const previous=this.entries.get(report.runId);
  const entry={report,attempts:0,pending:!!url,...(previous?.dismissed?{dismissed:true}:{})};
  this.entries.set(report.runId,entry);
  this.prune();
  if(!this.entries.has(report.runId))return report;
  if(url)this.send(entry,url,keepalive,previous?.pending?null:marker);
  else this.write(entry);
  return report;
 }
 isCurrent(entry){
  if(this.entries.get(entry.report.runId)!==entry)return false;
  if(!entry.persisted)return true;
  try{
   const latest=JSON.parse(this.storage.getItem(this.prefix+entry.report.runId));
   return latest?.report?.seq===entry.report.seq&&latest.pending;
  }catch{return false;}
 }
 async send(entry,url,keepalive=false,marker=null){
  if(!url||!entry.pending||entry.sending||entry.attempts>=MAX_ATTEMPTS)return;
  if(!this.isCurrent(entry))return;
  entry.sending=true;
  entry.attempts++;
  this.write(entry);
  try{
   const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(marker??entry.report),keepalive,signal:AbortSignal.timeout(8000)});
   if(response.status!==201)return;
   const ack=await response.json();
   if(ack.saved!==true||!ack.id||typeof ack.id!=='string')return;
   if(!this.isCurrent(entry))return;
   entry.pending=false;
   this.write(entry);
  }catch{}finally{entry.sending=false;}
 }
 async retry(url){
  if(!url)return;
  this.prune();
  for(const entry of this.entries.values())await this.send(entry,url);
 }
}
