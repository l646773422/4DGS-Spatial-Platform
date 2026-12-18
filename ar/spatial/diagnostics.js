import {errorDetail,timestamp} from './error-detail.js';

export class SessionDiagnostics{
 constructor(build,kind='webxr-session'){this.build=build;this.kind=kind;this.history=[];this.events=[];this.current=null;this.available={secure:false,xr:false,ar:false};}
 event(type,detail={}){this.events.push({at:new Date().toISOString(),type,...detail});if(this.events.length>80)this.events.shift();}
 begin(mode,request){this.current={mode,requested:request,startedAt:new Date().toISOString(),frames:0,renderedViews:0,viewCount:0,eyes:[],ipdMm:null,planeApi:false,planeCount:0,locatedPlanes:0,planeCountMax:0,planes:[],inputs:[],selects:0,placements:0,placement:null,manual:{passthrough:false,stereo:false},errors:[],firstFatal:null,secondary:[],stopReason:null,stopIntent:null,visibility:'visible',referenceSpace:null,spaceId:null};this.event('session-request',{mode,request});return this.current;}
 error(stage,error){
  const detail=errorDetail(stage,error),record=this.current;
  if(record){
   detail.frameId=record.frames;
   record.errors.push(detail);
   if(record.errors.length>12)record.errors.shift();
  }
  this.event('error',detail);
  globalThis.__xrRecorder?.recordError?.(stage,detail,false);
  return detail;
 }
 stop(reason,phase,error,stage=reason){
  const record=this.current;
  if(!record||record.stopReason)return;
  if(error)record.firstFatal=record.errors.includes(error)?error:this.error(stage,error);
  record.stopReason=reason;
  const at={...timestamp(),phase,frameId:record.frames,reason};
  if(reason!=='native-end')record.stopIntent=at;
  this.event('session-stop',at);
  globalThis.__xrRecorder?.stopIntent?.(record);
 }
 secondary(stage,error,record=this.current){
  if(!record)return;
  const detail=errorDetail(stage,error);
  if(record.secondary.length<12)record.secondary.push(detail);
  if(record!==this.current)return;
  this.event('release-error',detail);
  globalThis.__xrRecorder?.recordError?.(stage,detail,false);
 }
 end(){if(!this.current||this.current.endedAt)return;this.current.endedAt=new Date().toISOString();const {views,planes,inputs,...summary}=this.current;this.history.push(JSON.parse(JSON.stringify(summary)));if(this.history.length>6)this.history.shift();this.event('session-ended');}
 report(){
  const report={kind:this.kind,schemaVersion:1,build:this.build,createdAt:new Date().toISOString(),url:location.origin+location.pathname,userAgent:navigator.userAgent,available:this.available,current:this.current,previousSessions:this.current?.endedAt?this.history.slice(0,-1):this.history,events:this.events};
  // Existing /report accepts 64 KiB; retain the current sample and newest events.
  const bytes=()=>new TextEncoder().encode(JSON.stringify(report)).length;
  while(bytes()>60000&&report.previousSessions.length){report.previousSessions=report.previousSessions.slice(1);report.historyTruncated=true;}
  while(bytes()>60000&&report.events.length>5){report.events=report.events.slice(5);report.eventsTruncated=true;}
  if(report.current&&bytes()>60000){
   // The fatal chain has its own copy. Drop repeated historical stacks first.
   report.current={...report.current,errors:report.current.errors.map(({stage,name,message,frameId})=>
    ({stage,name,message:message.slice(0,400),frameId}))};
   report.errorsTruncated=true;
  }
  if(bytes()>60000){report.events=[];report.eventsTruncated=true;}
  return report;
 }
}
