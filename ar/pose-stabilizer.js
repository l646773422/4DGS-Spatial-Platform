// Display-only pose filtering. The world anchor and the SDK camera feed are
// never modified. Speed-adaptive cutoff follows Casiez et al.'s 1 Euro filter.
const profiles={
 off:null,
 standard:{positionCutoff:2,beta:10,rotationCutoff:8,rotationBeta:2,maxPositionLag:.02,maxAngleLag:.4*Math.PI/180},
 strong:{positionCutoff:1,beta:8,rotationCutoff:5,rotationBeta:1.5,maxPositionLag:.04,maxAngleLag:.7*Math.PI/180},
};
const alpha=(cutoff,dt)=>1/(1+1/(2*Math.PI*cutoff*dt));
const distance=(a,b)=>Math.hypot(...a.map((v,i)=>v-b[i]));
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const angle=(a,b)=>2*Math.acos(Math.min(1,Math.abs(dot(a,b))));
function slerp(a,b,t){
 let d=dot(a,b),sign=d<0?-1:1;d=Math.abs(d);
 if(d>.9995){const q=a.map((v,i)=>v*(1-t)+sign*b[i]*t),n=Math.hypot(...q);return q.map(v=>v/n);}
 const theta=Math.acos(Math.min(1,d)),s=Math.sin(theta),u=Math.sin((1-t)*theta)/s,v=Math.sin(t*theta)/s;
 return a.map((x,i)=>x*u+sign*b[i]*v);
}
function unpack(pose){
 if(!pose)return null;
 const p=[pose.position?.x,pose.position?.y,pose.position?.z],q=[pose.rotation?.x,pose.rotation?.y,pose.rotation?.z,pose.rotation?.w],n=Math.hypot(...q);
 if(![...p,...q].every(Number.isFinite)||n<1e-6)return null;
 return {p,q:q.map(v=>v/n)};
}
const pack=(p,q)=>({position:{x:p[0],y:p[1],z:p[2]},rotation:{x:q[0],y:q[1],z:q[2],w:q[3]}});
export class PoseStabilizer{
 constructor(mode='standard'){
  this.mode=profiles[mode]===undefined?'standard':mode;
  this.metrics={mode:this.mode,positionCorrectionMm:0,angleCorrectionDegrees:0,rejectedPoses:0,resets:0,status:'waiting'};
 }
 setMode(mode){if(profiles[mode]===undefined)throw new Error('Invalid stabilization mode');this.mode=mode;this.metrics.mode=mode;this.reset('mode-change');}
 reset(reason='reset'){
  this.previous=null;this.filtered=null;this.pending=null;this.lastInputTime=null;this.velocity=[0,0,0];this.angularSpeed=0;
  Object.assign(this.metrics,{status:reason,positionCorrectionMm:0,angleCorrectionDegrees:0});this.metrics.resets++;
 }
 seed(raw,now,reason){
  this.previous={...raw,time:now};this.lastInputTime=now;this.filtered={p:[...raw.p],q:[...raw.q]};this.pending=null;this.velocity=[0,0,0];this.angularSpeed=0;
  Object.assign(this.metrics,{status:reason,positionCorrectionMm:0,angleCorrectionDegrees:0});return pack(raw.p,raw.q);
 }
 update(pose,now){
  const raw=unpack(pose);
  if(!raw||!Number.isFinite(now)){this.metrics.rejectedPoses++;this.metrics.status='invalid';return null;}
  if(this.mode==='off')return this.seed(raw,now,'raw');
  if(!this.previous)return this.seed(raw,now,'initialized');
  const inputDt=(now-this.lastInputTime)/1000;
  if(inputDt<=0)return pack(this.filtered.p,this.filtered.q);
  if(inputDt>.25)return this.seed(raw,now,'frame-gap');
  this.lastInputTime=now;
  const dt=(now-this.previous.time)/1000;
  const delta=distance(raw.p,this.previous.p),turn=angle(raw.q,this.previous.q);
  if(delta>Math.max(.12,5*inputDt)||turn>Math.max(.17,12*inputDt)){
   // Isolated jumps are hidden. A persistent new pose cluster is accepted
   // after 120 ms, without blending across a relocalization discontinuity.
   if(!this.pending||distance(raw.p,this.pending.p)>.08||angle(raw.q,this.pending.q)>.12)this.pending={...raw,time:now};
   else if(now-this.pending.time>=120){this.metrics.resets++;return this.seed(raw,now,'jump-reacquired');}
   this.metrics.rejectedPoses++;this.metrics.status='pose-jump';return null;
  }
  this.pending=null;
  const derivativeAlpha=alpha(1,dt),profile=profiles[this.mode];
  for(let k=0;k<3;k++)this.velocity[k]+=(raw.p[k]-this.previous.p[k])/dt*derivativeAlpha-this.velocity[k]*derivativeAlpha;
  this.angularSpeed+=(turn/dt-this.angularSpeed)*derivativeAlpha;
  const ap=alpha(profile.positionCutoff+profile.beta*Math.hypot(...this.velocity),dt);
  let p=this.filtered.p.map((v,k)=>v+(raw.p[k]-v)*ap);
  const lag=distance(p,raw.p);if(lag>profile.maxPositionLag)p=raw.p.map((v,k)=>v+(p[k]-v)*profile.maxPositionLag/lag);
  let q=slerp(this.filtered.q,raw.q,alpha(profile.rotationCutoff+profile.rotationBeta*this.angularSpeed,dt));
  const angularLag=angle(q,raw.q);if(angularLag>profile.maxAngleLag)q=slerp(raw.q,q,profile.maxAngleLag/angularLag);
  this.previous={...raw,time:now};this.filtered={p,q};
  Object.assign(this.metrics,{status:'filtered',positionCorrectionMm:+(distance(p,raw.p)*1000).toFixed(2),angleCorrectionDegrees:+(angle(q,raw.q)*180/Math.PI).toFixed(3)});
  return pack(p,q);
 }
}
