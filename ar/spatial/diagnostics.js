export class SessionDiagnostics{
 constructor(build,kind='webxr-session'){this.build=build;this.kind=kind;this.history=[];this.events=[];this.current=null;this.available={secure:false,xr:false,ar:false};}
 event(type,detail={}){this.events.push({at:new Date().toISOString(),type,...detail});if(this.events.length>80)this.events.shift();}
 begin(mode,request){this.current={mode,requested:request,startedAt:new Date().toISOString(),frames:0,renderedViews:0,viewCount:0,eyes:[],ipdMm:null,planeApi:false,planeCount:0,locatedPlanes:0,planeCountMax:0,planes:[],inputs:[],selects:0,placements:0,placement:null,manual:{passthrough:false,stereo:false},errors:[],visibility:'visible',referenceSpace:null,spaceId:null};this.event('session-request',{mode,request});return this.current;}
 error(stage,error){const detail={stage,name:error?.name||'Error',message:String(error?.message||error).slice(0,500),...(error?.stack?{stack:String(error.stack).slice(0,1200)}:{})};if(this.current){this.current.errors.push(detail);if(this.current.errors.length>12)this.current.errors.shift();}this.event('error',detail);globalThis.__xrRecorder?.recordError?.(stage,error,true);}
 end(){if(!this.current||this.current.endedAt)return;this.current.endedAt=new Date().toISOString();const {views,planes,inputs,...summary}=this.current;this.history.push(JSON.parse(JSON.stringify(summary)));if(this.history.length>6)this.history.shift();this.event('session-ended');}
 report(){
  const report={kind:this.kind,schemaVersion:1,build:this.build,createdAt:new Date().toISOString(),url:location.href,userAgent:navigator.userAgent,available:this.available,current:this.current,previousSessions:this.current?.endedAt?this.history.slice(0,-1):this.history,events:this.events};
  // Existing /report accepts 64 KiB; retain the current sample and newest events.
  const bytes=()=>new TextEncoder().encode(JSON.stringify(report)).length;
  while(bytes()>60000&&report.previousSessions.length){report.previousSessions=report.previousSessions.slice(1);report.historyTruncated=true;}
  while(bytes()>60000&&report.events.length>5){report.events=report.events.slice(5);report.eventsTruncated=true;}
  return report;
 }
}
