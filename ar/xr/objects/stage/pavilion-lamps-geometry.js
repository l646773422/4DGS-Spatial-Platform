import * as T from '../../../vendor/three/build/three.module.min.js';

const TAU=Math.PI*2;
function body(){
 const vertices=[],parts=[],coords=[];
 function face(a,b,c,k,u=[0,0],v=[0,0],w=[0,0]){
  vertices.push(...a,...b,...c);parts.push(k,k,k);coords.push(...u,...v,...w);
 }
 function quad(a,b,c,d,k,lo,hi){
  if(lo===undefined){
   face(a,b,c,k);face(a,c,d,k);
  }else{
   face(a,b,c,k,[0,lo],[1,lo],[1,hi]);face(a,c,d,k,[0,lo],[1,hi],[0,hi]);
  }
 }
 function finish(){
  const g=new T.InstancedBufferGeometry();
  g.setAttribute('position',new T.Float32BufferAttribute(vertices,3));
  g.setAttribute('part',new T.Float32BufferAttribute(parts,1));
  g.setAttribute('uv',new T.Float32BufferAttribute(coords,2));
  g.computeVertexNormals();
  return g;
 }
 return {face,quad,finish};
}

const around=(i,n=8)=>TAU*i/n;
const polar=(a,r,y)=>[Math.sin(a)*r,y,Math.cos(a)*r];
const envelope=[[-.198,.141],[-.145,.169],[.015,.182],[.143,.167],[.196,.141]];

export function lampPanes(){
 const {quad,finish}=body();
 for(let j=1;j<envelope.length;j++){
  const [lo,r0]=envelope[j-1],[hi,r1]=envelope[j];
  for(let i=0;i<8;i++){
   const a=around(i),b=around(i+1);
   quad(polar(a,r0,lo),polar(b,r0,lo),polar(b,r1,hi),polar(a,r1,hi),0,(lo+.198)/.394,(hi+.198)/.394);
  }
 }
 return finish();
}

export function lampHousing(){
 const {face,quad,finish}=body();
 const gold=0,bronze=1,enamel=2,cord=4,jade=5;
 // Each row gives height, radius, finish on the strip below it, then
 // corner flare and rise for the upturned octagonal eaves.
 function spin(n,rows){
  function p([y,r,,flare=0,rise=0],i){
   const corner=i%2===0?1:0;
   return polar(around(i,n),r+corner*flare,y+corner*rise);
  }
  for(let j=1;j<rows.length;j++)for(let i=0;i<n;i++){
   const a=rows[j-1],b=rows[j],k=b[2];
   if(a[1])face(p(a,i),p(a,i+1),p(b,i+1),k);
   if(b[1])face(p(a,i),p(b,i+1),p(b,i),k);
  }
 }
 spin(8,[
  [.192,0],[.192,.157,bronze],[.2,.211,gold,.011,.014],
  [.216,.199,enamel,.011,.014],[.265,.061,enamel],[.27,.057,gold]
 ]);
 spin(6,[[.26,.062],[.284,.027,bronze],[.31,.032,jade],[.335,.014,jade],[.351,0,gold]]);
 spin(8,[[-.249,0],[-.24,.1,bronze],[-.217,.172,enamel],[-.2,.174,gold],[-.192,.131,bronze],[-.192,0,gold]]);
 // Silk is diffusion-opaque. The wick is shaded into it and the bent
 // external ribs still cast a silhouette at the edge of the hanging lamp.
 for(let i=0;i<8;i++){
  const a=around(i);
  const rib=([y,r])=>[polar(a-.043,r+.004,y),polar(a+.043,r+.004,y)];
  for(let j=1;j<envelope.length;j++){
   const lo=rib(envelope[j-1]),hi=rib(envelope[j]);
   quad(lo[0],lo[1],hi[1],hi[0],bronze);
  }
 }
 spin(6,[[-.508,0],[-.498,.026,cord],[-.356,.014,cord],[-.348,.027,gold],
  [-.33,.011,cord],[-.306,.023,jade],[-.286,.009,jade],[-.245,.006,bronze]]);
 return finish();
}

export function driftingGold(count){
 const {face,finish}=body();
 // Curled, creased petals have real area even in a grazing view.
 const keel=[0,.013,.036];
 const rim=[
  [0,-.47,.039],[.19,-.09,.013],[.196,.284,.068],[.116,.491,.143],
  [-.048,.397,.206],[-.127,.472,.182],[-.203,.164,.066],[-.149,-.235,0]
 ];
 for(let i=0;i<rim.length;i++)face(rim[i],rim[(i+1)%rim.length],keel,0);
 const g=finish();
 let seed=0x90ac3;
 const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
 const field=new Float32Array(4*count);
 for(let i=0;i<field.length;i++)field[i]=random();
 g.setAttribute('seed',new T.InstancedBufferAttribute(field,4));
 g.instanceCount=count;
 return g;
}
