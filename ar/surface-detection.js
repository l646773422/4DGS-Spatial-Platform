import {estimateGroundHit} from './ground.js';
import {intersectSurface,surfaceFrame} from './surfaces.js';

const dot=(a,b)=>a.reduce((sum,v,k)=>sum+v*b[k],0);
const sub=(a,b)=>a.map((v,k)=>v-b[k]);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=v=>{const n=Math.hypot(...v);return n>1e-8?v.map(x=>x/n):null;};
const xyz=p=>[p.x,p.y,p.z];
const point=v=>({x:v[0],y:v[1],z:v[2]});
const quantile=(values,q)=>values.slice().sort((a,b)=>a-b)[Math.floor((values.length-1)*q)];

// Refine a RANSAC consensus with the least-variance axis of its covariance.
function fittedNormal(points,center){
 const a=Array.from({length:3},()=>[0,0,0]),v=[[1,0,0],[0,1,0],[0,0,1]];
 for(const p of points){const d=sub(p,center);for(let r=0;r<3;r++)for(let c=0;c<3;c++)a[r][c]+=d[r]*d[c];}
 for(let step=0;step<18;step++){
  let p=0,q=1;for(const [r,c] of [[0,2],[1,2]])if(Math.abs(a[r][c])>Math.abs(a[p][q])){p=r;q=c;}
  if(Math.abs(a[p][q])<1e-9)break;
  const angle=.5*Math.atan2(2*a[p][q],a[q][q]-a[p][p]),c=Math.cos(angle),s=Math.sin(angle);
  const app=a[p][p],aqq=a[q][q],apq=a[p][q];
  for(let k=0;k<3;k++)if(k!==p&&k!==q){const kp=a[k][p],kq=a[k][q];a[k][p]=a[p][k]=c*kp-s*kq;a[k][q]=a[q][k]=s*kp+c*kq;}
  a[p][p]=c*c*app-2*s*c*apq+s*s*aqq;a[q][q]=s*s*app+2*s*c*apq+c*c*aqq;a[p][q]=a[q][p]=0;
  for(let k=0;k<3;k++){const kp=v[k][p],kq=v[k][q];v[k][p]=c*kp-s*kq;v[k][q]=s*kp+c*kq;}
 }
 const k=[0,1,2].sort((i,j)=>a[i][i]-a[j][j])[0];return unit(v.map(row=>row[k]));
}

export function fitSurfacePlanes(worldPoints,eye){
 // Bound both work and memory on mobile. A single point is never a plane.
 const valid=(Array.isArray(worldPoints)?worldPoints:[]).filter(p=>p?.position&&xyz(p.position).every(Number.isFinite)
  &&(!Number.isFinite(p.confidence)||p.confidence>=.2)&&Math.hypot(...sub(xyz(p.position),xyz(eye)))<6);
 let points=valid.filter((_,i)=>i%Math.max(1,Math.ceil(valid.length/240))===0).map(p=>xyz(p.position));
 const planes=[];let seed=17;
 const random=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
 for(let part=0;part<4&&points.length>=12;part++){
  let best=[];
  for(let attempt=0;attempt<100;attempt++){
   const a=points[random(points.length)],b=points[random(points.length)],c=points[random(points.length)];
   const normal=unit(cross(sub(b,a),sub(c,a)));if(!normal)continue;
   const inliers=points.filter(p=>Math.abs(dot(sub(p,a),normal))<.025);
   if(inliers.length>best.length)best=inliers;
  }
  if(best.length<Math.max(12,Math.ceil(points.length*.18)))break;
  const center=[0,1,2].map(k=>best.reduce((sum,p)=>sum+p[k],0)/best.length);
  let normal=fittedNormal(best,center);if(!normal)break;
  if(Math.abs(normal[1])>.25?normal[1]<0:dot(normal,sub(xyz(eye),center))<0)normal=normal.map(v=>-v);
  const right=unit(Math.abs(normal[1])>.9?cross(normal,[0,0,1]):cross([0,1,0],normal));
  if(!right)break;const front=cross(right,normal),offsets=best.map(p=>sub(p,center));
  const xs=offsets.map(p=>dot(p,right)),zs=offsets.map(p=>dot(p,front));
  const bounds=[quantile(xs,.03),quantile(xs,.97),quantile(zs,.03),quantile(zs,.97)];
  const width=bounds[1]-bounds[0],depth=bounds[3]-bounds[2];
  const used=new Set(best);points=points.filter(p=>!used.has(p));
  if(width<.18||depth<.18||width>5||depth>5)continue;
  const origin=center.map((v,k)=>v+right[k]*(bounds[0]+bounds[1])/2+front[k]*(bounds[2]+bounds[3])/2);
  const rms=Math.sqrt(best.reduce((sum,p)=>sum+dot(sub(p,origin),normal)**2,0)/best.length);
  if(rms>.018)continue;
  const kind=Math.abs(normal[1])>.9?(Math.abs(origin[1])<.18?'floor':'table'):Math.abs(normal[1])<.2?'wall':'slope';
  planes.push({origin:point(origin),right,normal,front,kind,halfWidth:width/2,halfDepth:depth/2,
   source:'FEATURE_ESTIMATED_PLANE',support:best.length,rms});
 }
 return planes;
}

export function pickSurface(reality,planes,screen={}){
 const hits=[];
 for(const plane of planes){
  const result=intersectSurface(reality,plane,screen);if(!result.hit)continue;
  const local=sub(xyz(result.hit.position),xyz(plane.origin));
  if(Math.abs(dot(local,plane.right))>plane.halfWidth+.025||Math.abs(dot(local,plane.front))>plane.halfDepth+.025)continue;
  hits.push({plane,hit:result.hit});
 }
 // The closer supported surface occludes the fallback ground behind it.
 return hits.sort((a,b)=>a.hit.distance-b.hit.distance)[0]||null;
}

export class SurfaceDiscovery{
 constructor(){this.reset();}
 reset(){this.tracks=[];this.planes=[];this.serial=0;this.lastFit=-Infinity;}
 update(reality,now){
  if(!reality?.position)return [];
  if(now-this.lastFit>=300){
   this.lastFit=now;
   const unmatched=new Set(this.tracks);
   for(const fitted of fitSurfacePlanes(reality.worldPoints,reality.position)){
    if(fitted.kind==='floor'&&Math.abs(fitted.origin.y)<.08)continue;
    const previous=[...unmatched].find(t=>{
     const delta=sub(xyz(t.origin),xyz(fitted.origin));
     return dot(t.normal,fitted.normal)>.96&&Math.abs(dot(delta,t.normal))<.06&&Math.hypot(...delta)<.6;
    });
    if(previous){unmatched.delete(previous);Object.assign(previous,fitted,{seen:previous.seen+1,updated:now});}
    else this.tracks.push({...fitted,id:'plane-'+(++this.serial),seen:1,updated:now});
   }
   this.tracks=this.tracks.filter(t=>now-t.updated<1200);
  }
  const floor=estimateGroundHit(reality,{y:.65});
  this.planes=this.tracks.filter(t=>t.seen>=3).map(t=>({...t}));
  if(floor.hit)this.planes.push({id:'ground',kind:'floor',origin:floor.hit.position,...surfaceFrame(),
   halfWidth:1.25,halfDepth:1.25,source:'ENGINE_ESTIMATED_GROUND'});
  return this.planes;
 }
 pick(reality,screen){return pickSurface(reality,this.planes,screen);}
}
