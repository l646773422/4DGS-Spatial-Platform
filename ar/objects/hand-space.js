import {inverseRigid, point} from '../spatial/math.js';

export const add = (a,b) => a.map((v,i)=>v+b[i]);
export const sub = (a,b) => a.map((v,i)=>v-b[i]);
export const scale = (a,s) => a.map(v=>v*s);
export const dot = (a,b) => a.reduce((sum,v,i)=>sum+v*b[i],0);
export const cross = (a,b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
export const norm = a => Math.hypot(...a);
export const unit = a => scale(a,1/(norm(a)||1));
const xyz = p => [p.x,p.y,p.z];
const palm = [0,5,9,13,17];

export function project(projection,p) {
  const w=p.reduce((sum,v,i)=>sum+projection[4*i+3]*v,projection[15]);
  if(w<=0)return null;
  const x=p.reduce((sum,v,i)=>sum+projection[4*i]*v,projection[12]);
  const y=p.reduce((sum,v,i)=>sum+projection[4*i+1]*v,projection[13]);
  return [.5+x/(2*w),.5-y/(2*w)];
}

// The camera image is the XR8 viewport after its orientation and crop.
// Solve x/y for a specified forward depth using that frame's projection.
export function cameraPoint(p,uv,depth) {
  const x=2*uv[0]-1,y=1-2*uv[1];
  const a=p[0]-x*p[3],b=p[4]-x*p[7],c=p[1]-y*p[3],d=p[5]-y*p[7];
  const e=(p[8]-x*p[11])*depth-p[12]+x*p[15];
  const f=(p[9]-y*p[11])*depth-p[13]+y*p[15];
  const det=a*d-b*c;
  return [(d*e-b*f)/det,(a*f-c*e)/det,-depth];
}

function rotate(v,r) {
  const angle=norm(r);
  if(angle<1e-8)return add(v,cross(r,v));
  const axis=scale(r,1/angle),c=Math.cos(angle);
  return add(add(scale(v,c),scale(cross(axis,v),Math.sin(angle))),scale(axis,dot(axis,v)*(1-c)));
}

function solve(a,b) {
  const rows=a.map((row,i)=>[...row,b[i]]),n=b.length;
  for(let i=0;i<n;i++){
    let pivot=i;
    for(let j=i+1;j<n;j++)if(Math.abs(rows[j][i])>Math.abs(rows[pivot][i]))pivot=j;
    [rows[pivot],rows[i]]=[rows[i],rows[pivot]];
    if(Math.abs(rows[i][i])<1e-12)return null;
    rows[i]=scale(rows[i],1/rows[i][i]);
    for(let j=0;j<n;j++)if(j!==i)rows[j]=sub(rows[j],scale(rows[i],rows[j][i]));
  }
  return rows.map(row=>row[n]);
}

export function fitHand(image,world,projection,aspect) {
  if(image?.length!==21||world?.length!==21)return null;
  const uv=image.map(p=>[p.x,p.y]);
  const local=world.map(p=>[p.x,-p.y,-p.z]);
  if(![...uv.flat(),...local.flat(),...projection,aspect].every(Number.isFinite))return null;
  const origin=local[0];
  const palmSize=(norm(sub(local[5],local[17]))+norm(sub(local[9],origin)))/2;
  if(palmSize<.025||palmSize>.16)return null;
  const model=local.map(p=>scale(sub(p,origin),.08/palmSize));
  const rays=uv.map(p=>cameraPoint(projection,p,1));
  let modelSpread=0,imageSpread=0;
  for(const i of palm)for(const j of palm){
    modelSpread+=norm(sub(model[i],model[j]).slice(0,2))**2;
    imageSpread+=norm(sub(rays[i],rays[j]).slice(0,2))**2;
  }
  if(imageSpread<.003)return null;
  const initialDepth=Math.max(.12,Math.min(1.6,Math.sqrt(modelSpread/imageSpread)));
  let params=[...cameraPoint(projection,uv[0],initialDepth),0,0,0];
  const at=(p,k)=>add(rotate(model[k],p.slice(3)),p.slice(0,3));
  const residual=p=>[...palm.flatMap(k=>{
    const sample=project(projection,at(p,k));
    return sample?[(sample[0]-uv[k][0])*aspect,sample[1]-uv[k][1]]:[2,2];
  }),...p.slice(3).map(v=>.003*v)];
  // Damped least squares. MediaPipe supplies a camera-oriented initial shape.
  let damping=.0001;
  for(let step=0;step<13;step++){
    const error=residual(params);
    const columns=params.map((_,i)=>{
      const next=[...params];next[i]+=.0001;
      return scale(sub(residual(next),error),10000);
    });
    const update=solve(columns.map((c,i)=>columns.map((d,j)=>dot(c,d)+(i===j?damping:0))),columns.map(c=>-dot(c,error)));
    if(!update||norm(update)<1e-6)break;
    const next=add(params,update);
    if(norm(residual(next))<norm(error)){params=next;damping=Math.max(1e-6,damping/3);}
    else damping*=8;
  }
  const reprojection=norm(residual(params).slice(0,10))/Math.sqrt(5);
  const depths=local.map((_,i)=>-at(params,i)[2]);
  const tipProjection=project(projection,at(params,8));
  const tipError=tipProjection?norm([(tipProjection[0]-uv[8][0])*aspect,tipProjection[1]-uv[8][1]]):Infinity;
  if(reprojection>.014||tipError>.065||depths.some(z=>z<.09||z>2.4)||norm(params.slice(3))>1.15)return null;
  return {uv,depths,reprojection,tipError};
}

export function calibrationSample(fit,projection,view,marker,aspect){
  const target=point(view,marker),uv=project(projection,target);
  if(!uv)return null;
  const screenError=norm([(uv[0]-fit.uv[8][0])*aspect,uv[1]-fit.uv[8][1]]);
  const metricScale=-target[2]/fit.depths[8];
  return screenError<.026&&metricScale>=.6&&metricScale<=1.6 ? metricScale:null;
}

export function handInWorld(fit,projection,view,metricScale,time){
  const camera=inverseRigid(view);
  const landmarks=fit.uv.map((p,i)=>point(camera,cameraPoint(projection,p,fit.depths[i]*metricScale)));
  const x=unit(sub(landmarks[5],landmarks[17]));
  const z=unit(cross(x,sub(landmarks[9],landmarks[0]))),y=cross(z,x);
  return {landmarks,time,axes:[x,y,z],tip:landmarks[8],pinch:scale(add(landmarks[4],landmarks[8]),.5)};
}
