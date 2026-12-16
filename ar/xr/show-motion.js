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
  curves[name]=points;
 }
 return curves;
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
 if(t<line.awakenAtSec||t>=line.dissolveAtSec||t>=line.freezeAtSec&&t<line.releaseAtSec)return actions;
 const take=t<line.freezeAtSec?'first':'second';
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
