'use strict';
// Offline annotation aid. Never marks estimates reviewed. Positions remain in
// the original capture frame for the renderer's sole-height sanity check.
const fs=require('node:fs');
const {parseAnchorFrame}=require('../../../ar/anchor-sequence-worker.js');
const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
function clusters(points,calibration,previous){
 const {pivot,sourceUp,sourceRight,sourceFront,referenceHeight:h}=calibration;
 const soles=[];
 for(let i=0;i<points.length;i+=3){
  const x=points[i]-pivot[0],y=points[i+1]-pivot[1],z=points[i+2]-pivot[2];
  const axis=u=>(u[0]*x+u[1]*y+u[2]*z)/h;
  const up=axis(sourceUp);
  if(up>=-.018&&up<=.042)soles.push([axis(sourceRight),axis(sourceFront),up]);
 }
 if(soles.length<16)return null;
 let centers=previous?.map(p=>p.xy);
 if(!centers){
  soles.sort((a,b)=>a[0]-b[0]);
  centers=[soles[Math.floor(.2*soles.length)],soles[Math.floor(.8*soles.length)]];
 }
 let sets;
 for(let iteration=0;iteration<8;iteration++){
  sets=[[],[]];
  for(const p of soles)sets[+(dist(p,centers[1])<dist(p,centers[0]))].push(p);
  if(sets.some(s=>s.length<8))return null;
  centers=sets.map(s=>[0,1].map(i=>s.reduce((v,p)=>v+p[i],0)/s.length));
 }
 if(dist(...centers)<.057)return null;
 return sets.map((s,index)=>{
  const p=centers[index];
  const spread=Math.sqrt(s.reduce((v,q)=>v+dist(p,q)**2,0)/s.length);
  const near=s.filter(q=>Math.abs(q[2])<.018).length/s.length;
  return {xy:p,spread,near};
 });
}
async function estimate(path){
 const {inspectGsseqFile}=await import('../../../ar/ply-sequence-source.js');
 const file=await fs.openAsBlob(path),seq=await inspectGsseqFile(file);
 if(seq.version!==3)throw Error('Expected v3 Anchor');
 const keys=[];
 let calibration,prior,last=-Infinity;
 for(const [i,f] of seq.frames.entries()){
  const raw=await file.slice(f.offset,f.offset+f.byteLength).arrayBuffer();
  const d=parseAnchorFrame(raw,[0,0,1],!calibration);
  calibration??=seq.actorCalibration??d.calibration;
  const t=i/seq.fps;
  if(t-last>.101)prior=null;
  const pair=clusters(d.sortPositions,calibration,prior);
  if(!pair)continue;
  const key={time:t};
  for(const [k,side] of ['left','right'].entries()){
   const foot=pair[k],prev=prior?.[k];
   if(!prev)continue;
   const velocity=dist(foot.xy,prev.xy)/(t-last);
   if(velocity>.46||foot.spread>.074||foot.near<.24)continue;
   const keep=Math.exp(-24*(t-last));
   foot.xy=foot.xy.map((x,j)=>x+(prev.xy[j]-x)*keep);
   const {sourceRight,sourceFront,pivot,referenceHeight:h}=calibration;
   const position=pivot.map((v,j)=>v+h*(foot.xy[0]*sourceRight[j]+foot.xy[1]*sourceFront[j]));
   key[side]={position,confidence:Math.min(.96,.81+.15*foot.near*(1-velocity/.46))};
  }
  prior=pair;last=t;
  if(key.left||key.right)keys.push(key);
 }
 return {reviewed:false,footContacts:keys};
}
if(require.main===module)estimate(process.argv[2]).then(result=>console.log(JSON.stringify(result,null,2))).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={clusters,estimate};
