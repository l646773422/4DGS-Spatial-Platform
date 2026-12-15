// Analyze raw probe traces independently of pixel/GL assertions. Valid timing
// does not attest to the device type, XR layer, compositor or GPU execution.
const fs=require('node:fs');
const path=require('node:path');
const rounded=n=>Number(n.toFixed(3));
const pct=(sorted,q)=>sorted.length?rounded(sorted[Math.ceil(q*sorted.length)-1]):null;
const meanHz=a=>a.length?Number((1000*a.length/a.reduce((x,y)=>x+y,0)).toFixed(2)):null;

function timingIssues(run){
 const {trace,intervals}=run;
 const issues=[];
 if(run.interruptions>0||trace?.interruptions?.length>0)issues.push('interrupted');
 if(run.max>=1000)issues.push('suspension-or-stall');
 if(run.visibility!=='visible')issues.push('not-visible');
 if(!run.done||run.samples!==360)issues.push('incomplete');
 if(trace?.version!==1||!Array.isArray(trace.rows)||!Array.isArray(intervals))return [...issues,'no-frame-trace'];
 const rows=trace.rows;
 if(intervals.length!==360||rows.length!==360)return [...issues,'incomplete-trace'];
 if(run.interruptions!==trace.interruptions?.length||!Array.isArray(trace.events)||!trace.events.length||trace.events.some(e=>
  e.at>=trace.startedAt&&e.at<=trace.endedAt&&e.visibility!=='visible'))issues.push('visibility-change');
 if(!Number.isFinite(trace.startedAt)||!Number.isFinite(trace.startedRaf)||
    !(rows[0].at>=trace.startedAt)||!(rows[0].time-trace.startedRaf>=2000))issues.push('warmup');
 if(rows.some((r,i)=>{
  const dt=intervals[i],next=rows[i+1];
  return !Number.isFinite(dt)||dt<=0||dt>=1000||r.visibility!=='visible'||!(r.wallMs>=0&&r.wallMs<1000)||
   !(r.end>=r.at&&r.end-r.at<1000)||r.end!==(next?.at??trace.endedAt)||
   !(Math.abs(r.time+dt-(next?.time??trace.endedRaf))<1e-5)||
   !Number.isFinite(r.submitMs)||r.submitMs<0||!Number.isInteger(r.mlp)||r.mlp<0||
   !Number.isInteger(r.sourceFrame)||(r.mlp>0&&(!Number.isFinite(r.mlpSubmitMs)||r.mlpSubmitMs<0));
 }))issues.push('invalid-frame');
 const sorted=[...intervals].sort((a,b)=>a-b);
 if(!sorted.every(Number.isFinite)||run.p50!==pct(sorted,.5)||run.p95!==pct(sorted,.95)||
  run.p99!==pct(sorted,.99)||run.max!==pct(sorted,1)||run.meanHz!==meanHz(sorted))issues.push('summary-mismatch');
 return issues;
}

function analyze(run){
 const issues=timingIssues(run);
 const summary={source:run.source??run.provider??'unspecified',stage:run.stage,mode:run.mode,issues,
  samples:run.samples,p50:run.p50,p95:run.p95,p99:run.p99,max:run.max,meanHz:run.meanHz};
 // Nearest-rank lower bound. Historical PICO files only contain percentiles.
 if(run.samples>0&&run.meanHz>0){
  const bounds=[[.5,run.p50],[.95,run.p95],[.99,run.p99],[1,run.max]];
  summary.minimumOverBudget=Math.max(0,...bounds.filter(([,ms])=>ms>13.9)
   .map(([q])=>run.samples-Math.ceil(q*run.samples)+1));
  if(run.provider?.startsWith('PICO browser')){
   const duration=1000*run.samples/run.meanHz;
   summary.excessVs90HzMs=rounded(duration-1000*run.samples/90);
   summary.excessWithoutMaxVs90HzMs=rounded(duration-run.max-1000*(run.samples-1)/90);
  }
 }
 if(!run.trace?.rows?.length||!Array.isArray(run.intervals)||run.intervals.length!==run.trace.rows.length||
    !run.intervals.every(Number.isFinite)||!Number.isFinite(run.p50))return summary;
 summary.overBudget=run.intervals.filter(ms=>ms>13.9).length;
 const {rows,longTasks}=run.trace;
 const slow=run.p50*1.5;
 const overlap=r=>longTasks?.some(t=>t.at<r.end&&t.at+t.ms>r.at);
 const sample=(test)=>{
  const selected=rows.flatMap((r,i)=>test(r)?[run.intervals[i]]:[]).sort((a,b)=>a-b);
  return {n:selected.length,p95:pct(selected,.95),spikes:selected.filter(ms=>ms>=slow).length};
 };
 const cpu=rows.map(r=>r.submitMs).filter(Number.isFinite).sort((a,b)=>a-b);
 return {...summary,spikeThresholdMs:rounded(slow),submitP95:pct(cpu,.95),total:sample(()=>true),
  withExpand:sample(r=>r.mlp>0),withoutExpand:sample(r=>r.mlp===0),
  longTaskOverlap:longTasks?sample(overlap):null};
}

if(require.main===module){
 const inputs=process.argv.slice(2);
 if(!inputs.length)throw Error('Provide probe JSON files, an archive with runs, or a probe directory');
 const reports={};
 for(const input of inputs){
  const files=fs.statSync(input).isDirectory()?fs.readdirSync(input).filter(s=>s.endsWith('.json')).map(s=>path.join(input,s)):[input];
  for(const file of files){
   const data=JSON.parse(fs.readFileSync(file,'utf8'));
   for(const [name,run] of Object.entries(data.runs??{[path.basename(file,'.json')]:data})){
    if(run.mode&&run.samples!==undefined){
     const key=Object.hasOwn(reports,name)?file+'#'+name:name;
     reports[key]=analyze(run);
    }
   }
  }
 }
 console.log(JSON.stringify(reports,null,2));
}
module.exports={timingIssues,analyze};
