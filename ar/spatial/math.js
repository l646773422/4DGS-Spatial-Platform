// Spatial contracts: column-major, right-handed, metres, Y-up. No SDK types.
export const identity=()=>new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
export function multiply(a,b){const out=new Float32Array(16);for(let c=0;c<4;c++)for(let r=0;r<4;r++)for(let k=0;k<4;k++)out[c*4+r]+=a[k*4+r]*b[c*4+k];return out;}
export function translated(x,y,z){const m=identity();m[12]=x;m[13]=y;m[14]=z;return m;}
export function scaled(m,x,y=x,z=x){const out=new Float32Array(m);for(let r=0;r<3;r++){out[r]*=x;out[4+r]*=y;out[8+r]*=z;}return out;}
export function inverseRigid(m){const out=identity();for(let r=0;r<3;r++)for(let c=0;c<3;c++)out[c*4+r]=m[r*4+c];for(let r=0;r<3;r++)out[12+r]=-(out[r]*m[12]+out[4+r]*m[13]+out[8+r]*m[14]);return out;}
export function invert4(m){
 const a00=m[0],a01=m[1],a02=m[2],a03=m[3],a10=m[4],a11=m[5],a12=m[6],a13=m[7];
 const a20=m[8],a21=m[9],a22=m[10],a23=m[11],a30=m[12],a31=m[13],a32=m[14],a33=m[15];
 const b00=a00*a11-a01*a10,b01=a00*a12-a02*a10,b02=a00*a13-a03*a10,b03=a01*a12-a02*a11,b04=a01*a13-a03*a11,b05=a02*a13-a03*a12;
 const b06=a20*a31-a21*a30,b07=a20*a32-a22*a30,b08=a20*a33-a23*a30,b09=a21*a32-a22*a31,b10=a21*a33-a23*a31,b11=a22*a33-a23*a32;
 const det=b00*b11-b01*b10+b02*b09+b03*b08-b04*b07+b05*b06;
 if(!Number.isFinite(det)||Math.abs(det)<1e-12)return null;
 const inv=1/det;
 return new Float32Array([
  (a11*b11-a12*b10+a13*b09)*inv,(a02*b10-a01*b11-a03*b09)*inv,(a31*b05-a32*b04+a33*b03)*inv,(a22*b04-a21*b05-a23*b03)*inv,
  (a12*b08-a10*b11-a13*b07)*inv,(a00*b11-a02*b08+a03*b07)*inv,(a32*b02-a30*b05-a33*b01)*inv,(a20*b05-a22*b02+a23*b01)*inv,
  (a10*b10-a11*b08+a13*b06)*inv,(a01*b08-a00*b10-a03*b06)*inv,(a30*b04-a31*b02+a33*b00)*inv,(a21*b02-a20*b04-a23*b00)*inv,
  (a11*b07-a10*b09-a12*b06)*inv,(a00*b09-a01*b07+a02*b06)*inv,(a31*b01-a30*b03-a32*b00)*inv,(a20*b03-a21*b01+a22*b00)*inv
 ]);
}
export const point=(m,p)=>[0,1,2].map(r=>m[r]*p[0]+m[4+r]*p[1]+m[8+r]*p[2]+m[12+r]);
export const direction=(m,p)=>[0,1,2].map(r=>m[r]*p[0]+m[4+r]*p[1]+m[8+r]*p[2]);
export const distance=(a,b)=>Math.hypot(...a.map((v,k)=>v-b[k]));
export function rayFromMatrix(m){const d=direction(m,[0,0,-1]),n=Math.hypot(...d);return{origin:[m[12],m[13],m[14]],direction:d.map(v=>v/n)};}
export function insidePolygon(p,polygon){
 let inside=false;for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){
  const a=polygon[j],b=polygon[i],cross=(p[0]-a[0])*(b[2]-a[2])-(p[2]-a[2])*(b[0]-a[0]);
  if(Math.abs(cross)<1e-7&&p[0]>=Math.min(a[0],b[0])-1e-7&&p[0]<=Math.max(a[0],b[0])+1e-7&&p[2]>=Math.min(a[2],b[2])-1e-7&&p[2]<=Math.max(a[2],b[2])+1e-7)return true;
  if((a[2]>p[2])!==(b[2]>p[2])&&p[0]<(b[0]-a[0])*(p[2]-a[2])/(b[2]-a[2])+a[0])inside=!inside;
 }return inside;
}
export function hitPlane(ray,plane,maxDistance=12){
 if(!ray||!plane?.matrix||plane.polygon.length<3)return null;
 const inv=inverseRigid(plane.matrix),o=point(inv,ray.origin),d=direction(inv,ray.direction);
 if(Math.abs(d[1])<1e-6)return null;const t=-o[1]/d[1];if(t<.05||t>maxDistance)return null;
 const local=o.map((v,k)=>v+d[k]*t);if(!insidePolygon(local,plane.polygon))return null;
 const position=point(plane.matrix,local),matrix=new Float32Array(plane.matrix);matrix.set(position,12);
 return{planeId:plane.id,position,matrix,distance:t};
}
export function pickPlane(ray,planes){return planes.map(p=>hitPlane(ray,p)).filter(Boolean).sort((a,b)=>a.distance-b.distance)[0]||null;}
export function hitPanel(ray,matrix,width,height){
 if(!ray)return null;const inv=inverseRigid(matrix),o=point(inv,ray.origin),d=direction(inv,ray.direction);
 if(Math.abs(d[2])<1e-6)return null;const t=-o[2]/d[2];if(t<.05||t>12)return null;
 const x=o[0]+d[0]*t,y=o[1]+d[1]*t;
 if(Math.abs(x)>width/2||Math.abs(y)>height/2)return null;
 return{u:x/width+.5,v:.5-y/height,distance:t,position:point(matrix,[x,y,0])};
}
export function planeLines(polygon){
 const lines=[];for(let i=0;i<polygon.length;i++)lines.push(...polygon[i],...polygon[(i+1)%polygon.length]);
 // Clip each grid line against the polygon; supports concave boundaries.
 for(const axis of [0,2]){
  const other=axis===0?2:0,values=polygon.map(p=>p[axis]);
  const lo=Math.max(-10,Math.min(...values)),hi=Math.min(10,Math.max(...values));
  for(let v=Math.ceil(lo/.2)*.2;v<hi;v+=.2){
   const hits=[];for(let i=0;i<polygon.length;i++){
    const a=polygon[i],b=polygon[(i+1)%polygon.length];if((a[axis]<=v&&b[axis]>v)||(b[axis]<=v&&a[axis]>v))hits.push(a[other]+(v-a[axis])/(b[axis]-a[axis])*(b[other]-a[other]));
   }hits.sort((a,b)=>a-b);for(let i=0;i+1<hits.length;i+=2){const a=[0,0,0],b=[0,0,0];a[axis]=b[axis]=v;a[other]=hits[i];b[other]=hits[i+1];lines.push(...a,...b);}
  }
 }return new Float32Array(lines);
}
