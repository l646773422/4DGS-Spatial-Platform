// 8th Wall estimates a single world ground plane at Y=0. Its public hitTest
// may expose only FEATURE_POINT results; those are not a plane-detection gate.
// This is a ray intersection with the engine's estimated floor, not a new
// sensor measurement or an arbitrary camera-relative distance placement.
export function inverse4(matrix){
  if(matrix?.length!==16||!Array.from(matrix).every(Number.isFinite))return null;
  const rows=Array.from({length:4},(_,r)=>Array.from({length:8},(_,c)=>c<4?matrix[c*4+r]:(c-4===r?1:0)));
  for(let c=0;c<4;c++){
    let pivot=c;for(let r=c+1;r<4;r++)if(Math.abs(rows[r][c])>Math.abs(rows[pivot][c]))pivot=r;
    if(Math.abs(rows[pivot][c])<1e-12)return null;
    [rows[c],rows[pivot]]=[rows[pivot],rows[c]];
    const divisor=rows[c][c];for(let k=0;k<8;k++)rows[c][k]/=divisor;
    for(let r=0;r<4;r++)if(r!==c){const factor=rows[r][c];for(let k=0;k<8;k++)rows[r][k]-=factor*rows[c][k];}
  }
  return Float64Array.from({length:16},(_,i)=>rows[i%4][4+Math.floor(i/4)]);
}
export function screenRay(projection,rotation,x=.5,y=.6){
  const inverse=inverse4(projection);if(!inverse)return null;
  const clip=[2*x-1,1-2*y,-1,1],v=[0,0,0,0];
  for(let r=0;r<4;r++)for(let c=0;c<4;c++)v[r]+=inverse[c*4+r]*clip[c];
  if(Math.abs(v[3])<1e-12)return null;
  let d=v.slice(0,3).map(a=>a/v[3]);const length=Math.hypot(...d);
  if(!Number.isFinite(length)||length<1e-9)return null;d=d.map(a=>a/length);
  const q=[rotation?.x,rotation?.y,rotation?.z,rotation?.w];const qLength=Math.hypot(...q);
  if(!Number.isFinite(qLength)||qLength<1e-9)return null;
  const [qx,qy,qz,qw]=q.map(a=>a/qLength),[dx,dy,dz]=d;
  const t=[2*(qy*dz-qz*dy),2*(qz*dx-qx*dz),2*(qx*dy-qy*dx)];
  return {x:dx+qw*t[0]+qy*t[2]-qz*t[1],y:dy+qw*t[1]+qz*t[0]-qx*t[2],z:dz+qw*t[2]+qx*t[1]-qy*t[0]};
}
export function worldRay(reality,x=.5,y=.6){
  if(!reality?.view)return screenRay(reality?.intrinsics,reality?.rotation,x,y);
  const camera=inverse4(reality.view),ray=screenRay(reality.intrinsics,{x:0,y:0,z:0,w:1},x,y);
  if(!camera||!ray)return null;
  return Object.fromEntries(['x','y','z'].map((key,r)=>[key,camera[r]*ray.x+camera[4+r]*ray.y+camera[8+r]*ray.z]));
}
export function estimateGroundHit(reality,{height=0,x=.5,y=.6,maxDistance=6,minDistance=.15}={}){
  if(!reality?.position)return {hit:null,reason:'no-camera'};
  const eye=reality.position,ray=worldRay(reality,x,y);
  if(!ray||![eye.x,eye.y,eye.z,height].every(Number.isFinite))return {hit:null,reason:'invalid-camera'};
  if(eye.y<=height+.05)return {hit:null,reason:'camera-below-floor'};
  if(ray.y>=-.03)return {hit:null,reason:'look-down'};
  const distance=(height-eye.y)/ray.y;
  if(distance>maxDistance)return {hit:null,reason:'too-far'};
  if(distance<minDistance)return {hit:null,reason:'too-close'};
  return {reason:null,hit:{type:'ENGINE_ESTIMATED_GROUND',position:{x:eye.x+ray.x*distance,y:height,z:eye.z+ray.z*distance},
    rotation:{x:0,y:0,z:0,w:1},distance,source:'8th-wall-world-y0',manuallyAdjusted:height!==0}};
}
