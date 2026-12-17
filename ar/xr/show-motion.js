import {sampleCue} from './premiere/transport.js';

export const CURVES=['particleDensity','lightIntensity'];
export const actionSource=source=>source.kind+':'+(source.assetId??source.mediaId);
export const matchesSource=(cue,sourceId,sha)=>cue.sourceId===sourceId&&(!sha||cue.sourceSha256===sha);

export function compileCurves(show,time){
 const curves={};
 for(const name of CURVES){
  const points=(show.curves?.[name]??[]).map(p=>({...p,time:time(p.at)})).sort((a,b)=>a.time-b.time);
  for(let i=1;i<points.length;i++){
   if(points[i].time-points[i-1].time<1e-6)throw Error('/curves/'+name+' duplicate keyframe time');
  }
  // The hold, release and exit never happen during a continuous take.
  curves[name]=show.timeline.continuous?points.filter(p=>!/^(freeze|release|dissolve|end)\b/.test(p.at)):points;
 }
 return curves;
}

const ease=x=>{const k=Math.min(1,Math.max(0,x));return k*k*(3-2*k);};

// The first bubbles belong to the feet. Resume the distant currents a little
// later, subtracting the full hold so a seek never jumps the particle phases.
export function tideAt(line,t){
 const {freezeAtSec:freeze,releaseAtSec:release,mainOffsetSec:offset=0}=line;
 if(line.continuous)return {flowTime:t-offset,bubbleAge:-1,ring:0};
 const age=t-release;
 const flowTime=Math.min(t,freeze)+Math.max(0,age-.42)-offset;
 return {flowTime,bubbleAge:age,ring:age>=0&&age<1.42?1-ease((age-.46)/.96):0};
}

// A moving ring needs the approach to the lift as well as the actual hit.
// Invert sampleCue's clip-rate transform for the selected take.
function takeAt(line,t,clipLength=line.clipPeriod){
 if(t<line.awakenAtSec)return null;
 if(line.continuous)return Math.floor((t-line.awakenAtSec)/clipLength)%2===0?'first':'second';
 if(t>=line.dissolveAtSec||t>=line.freezeAtSec&&t<line.releaseAtSec)return null;
 return t<line.freezeAtSec?'first':'second';
}

export function alignmentAt(compiled,t,{clipLength=compiled.line.clipPeriod,sourceSha256}={}){
 const {line}=compiled;
 const take=takeAt(line,t,clipLength);
 if(!take)return null;
 const rate=line.continuous||!clipLength?1:clipLength/line.clipPeriod;
 const start=line.continuous?t-(t-line.awakenAtSec)%clipLength:take==='first'?line.awakenAtSec:line.releaseAtSec;
 const limit=line.continuous?start+clipLength:take==='first'?line.freezeAtSec:line.dissolveAtSec;
 let best=null;
 for(const cue of compiled.actionCues){
  if(cue.kind!=='lift'||cue.take!=='both'&&cue.take!==take||!matchesSource(cue,compiled.sourceId,sourceSha256))continue;
  const at=start+cue.actorClipTime/rate,end=at+60/line.bpm;
  if(at>=limit||t<at-.76||t>end+.95)continue;
  const held=t>=at&&t<end;
  const mix=ease(1-(at-t)/Math.min(.76,Math.max(.001,at-start)))*(1-ease((t-end)/.95));
  if(best&&best.mix>=mix)continue;
  best={id:cue.id,take,at,held,mix,rotationTime:(held?at:t+(at-t)*mix)-(line.mainOffsetSec??0)};
 }
 return best;
}

// Each key owns the interpolation leaving it. Hold both endpoints outside the curve.
export function curveValue(points,t){
 if(!points?.length)return 1;
 if(t<=points[0].time)return points[0].value;
 for(let i=1;i<points.length;i++){
  const a=points[i-1],b=points[i];
  if(t>=b.time)continue;
  if(a.interpolation==='step')return a.value;
  const k=(t-a.time)/(b.time-a.time);
  const u=a.interpolation==='smooth'?k*k*(3-2*k):k;
  return a.value+(b.value-a.value)*u;
 }
 return points[points.length-1].value;
}

export function actionsAt(compiled,t,{actorClipTime,clipLength,sourceSha256}={}){
 const actions={},line=compiled.line;
 const take=takeAt(line,t,clipLength);
 if(!take)return actions;
 const clip=actorClipTime??sampleCue(line,t,clipLength).actorClipTime;
 for(const cue of compiled.actionCues){
  if(cue.take!=='both'&&cue.take!==take||!matchesSource(cue,compiled.sourceId,sourceSha256))continue;
  const age=clip-cue.actorClipTime;
  if(age< -1e-6||age>=cue.duration)continue;
  const progress=Math.max(0,age)/cue.duration;
  const weight=1-progress*progress*(3-2*progress);
  if((actions[cue.kind]?.weight??-1)>weight)continue;
  actions[cue.kind]={id:cue.id,side:cue.side,take,age:Math.max(0,age),progress,weight};
 }
 return actions;
}
