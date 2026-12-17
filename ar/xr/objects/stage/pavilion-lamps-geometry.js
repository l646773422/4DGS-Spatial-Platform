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
 const gold=0,bronze=1,enamel=2,flame=3,cord=4,jade=5;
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
 spin(16,[
  [.192,0],[.192,.157,bronze],[.204,.163,gold],[.192,.202,enamel,.019,.026],
  [.202,.204,gold,.019,.026],[.215,.182,bronze,.014,.02],
  [.264,.067,enamel,.003,.008],[.269,.064,gold],[.269,0,bronze]
 ]);
 spin(8,[
  [.26,.057],[.281,.037,bronze],[.287,.045,gold],[.291,.022,bronze],
  [.312,.028,jade],[.33,.017,jade],[.351,0,gold]
 ]);
 const eyelet=(i,r)=>[r*Math.cos(around(i)),.351+r*Math.sin(around(i)),0];
 for(let i=0;i<8;i++){
  const a=eyelet(i,.023),b=eyelet(i+1,.023),c=eyelet(i+1,.017),d=eyelet(i,.017);
  quad(a,b,c,d,gold);quad(d,c,b,a,gold);
 }
 spin(8,[
  [-.249,0],[-.246,.087,bronze],[-.234,.113,gold],[-.217,.172,enamel],
  [-.202,.174,gold],[-.194,.157,bronze],[-.192,0,gold]
 ]);
 // Raised, bent metal ribs follow the true curvature of the glass.
 for(let i=0;i<8;i++){
  const a=around(i);
  const rib=([y,r])=>[polar(a-.044,r-.001,y),polar(a,r+.011,y),polar(a+.044,r-.001,y)];
  for(let j=1;j<envelope.length;j++){
   const lo=rib(envelope[j-1]),hi=rib(envelope[j]);
   quad(lo[0],lo[1],hi[1],hi[0],bronze);
   quad(lo[1],lo[2],hi[2],hi[1],gold);
  }
 }
 // Oil reservoir, wick and faceted flame are visible through the panes.
 spin(6,[[-.193,.043],[-.147,.046,bronze],[-.104,.087,gold],[-.085,.078,bronze],[-.085,0,gold]]);
 spin(6,[[-.085,.012],[-.073,.013,bronze],[-.054,.029,flame],[-.028,.038,flame],[.012,.023,flame],[.081,0,flame]]);
 // Interleaved golden collar, jade bead, knot and red silk tuft.
 spin(8,[
  [-.508,0],[-.498,.027,cord],[-.384,.014,cord],[-.38,.018,gold],[-.369,.018,bronze],
  [-.35,.026,cord],[-.332,.011,cord],[-.312,.023,jade],[-.291,.024,jade],
  [-.283,.009,gold],[-.245,.006,bronze]
 ]);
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
