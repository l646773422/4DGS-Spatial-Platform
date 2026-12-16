// Bounded, 0.01 ms buckets. Keep the raw sum and maximum
// so late callbacks, including visibility gaps, never disappear from the report.
class Intervals{
 constructor(){this.bins=new Uint32Array(25001);this.count=this.ms=this.max=this.late=0;}
 add(ms){
  this.bins[Math.min(25000,Math.round(ms*100))]++;
  this.count++;this.ms+=ms;this.max=Math.max(this.max,ms);
  if(ms>13.89)this.late++;
 }
 percentile(q){
  if(!this.count)return null;
  let left=Math.ceil(q*this.count);
  for(let i=0;i<this.bins.length;i++)if((left-=this.bins[i])<=0)return i===25000?'>=250':i/100;
 }
 report(){
  return {count:this.count,p95:this.percentile(.95),p99:this.percentile(.99),max:this.max,
   meanHz:this.ms?1000*this.count/this.ms:null,over13_89:this.late};
 }
}

export class XRMeasurement{
 constructor(){
  this.full=new Intervals();this.steady=new Intervals();
  this.previous=null;this.wasSteady=false;
  this.frames=this.stereo=this.peakGpu=this.peakLoad=this.peakPcm=0;
  this.venues=new Map();
 }
 tick(time,rendered,scene,renderer){
  const clock=scene?.snapshot?.clock,id=scene?.stageConfig?.id;
  const stable=rendered===2&&scene&&!scene.venueChange&&clock?.playing&&clock.time>10.5&&clock.time<scene.director.clock.line.dissolveAtSec;
  if(this.previous!==null&&time>this.previous){
   this.full.add(time-this.previous);
   if(stable&&this.wasSteady&&this.last===id)this.steady.add(time-this.previous);
  }
  this.previous=time;this.wasSteady=stable;this.last=id;this.frames++;
  if(rendered===2)this.stereo++;
  if(!id||!rendered||scene.venueChange||(!stable&&scene.stageStatus!=='ready'))return;
  if(this.frames%36&&this.venues.has(id))return;
  const {ledger}=renderer.diagnosticsSnapshot(),pcm=scene.audio.ledger;
  this.peakGpu=Math.max(this.peakGpu,ledger.trackedBytes);
  this.peakLoad=Math.max(this.peakLoad,ledger.loadPeakEstimate);
  this.peakPcm=Math.max(this.peakPcm,pcm.peak);
  const quality=scene.director.adaptive;
  this.venues.set(id,{ledger,pcm,optics:quality.opticsV2,level:quality.level});
 }
 report(session){
  return {mode:session.sessionMode,blend:session.environmentBlendMode,framebuffer:session.framebuffer,
   startedAt:session.startedAt,eyes:session.eyes,invalidTimestamps:session.invalidTimestamps??0,
   errors:session.errors.map(({name,stage})=>({name,stage})),
   frames:this.frames,stereo:this.stereo,full:this.full.report(),steady:this.steady.report(),
   peakGpu:this.peakGpu,peakLoadEstimate:this.peakLoad,peakPcm:this.peakPcm,venues:Object.fromEntries(this.venues)};
 }
}
