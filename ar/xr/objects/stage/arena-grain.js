import * as T from '../../../vendor/three/build/three.module.min.js';

// One seamless mip chain, with separate channels for wood fibres, machining,
// broad haze and small-scale variation. All samples are in stage coordinates.
export function arenaGrain(){
 const size=256,data=new Uint8ClampedArray(size*size*4);
 let seed=7212;
 const values=Float32Array.from({length:size*size},()=>
  (seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
 const at=(x,y)=>values[(y&255)*size+(x&255)];
 const mix=(a,b,t)=>a+(b-a)*t*t*(3-2*t);
 function noise(u,v,n){
  const x=u*n,y=v*n,i=Math.floor(x),j=Math.floor(y);
  const a=(i+1)%n,b=(j+1)%n;
  return mix(mix(at(i,j),at(a,j),x-i),mix(at(i,b),at(a,b),x-i),y-j);
 }
 for(let j=0;j<size;j++)for(let i=0;i<size;i++){
  const u=i/size,v=j/size,k=(j*size+i)*4;
  const waves=noise(u,v,4),wide=noise(u,v,8),fine=noise(u,v,32);
  const cut=v*19+waves*2.3+wide*.76+fine*.17;
  const fibre=Math.sin(cut*Math.PI*2);
  const line=at(i>>4,j);
  data[k]=116+fibre*27+31*Math.sin(cut*4*Math.PI)+61*(line-.5)+51*(wide-.5);
  data[k+1]=255*(.57*at(i,j)+.43*line);
  data[k+2]=255*(.47*waves+.29*wide+.15*noise(u,v,16)+.09*fine);
  data[k+3]=255*(.74*fine+.26*noise(u,v,64));
 }
 const texture=new T.DataTexture(new Uint8Array(data.buffer),size,size);
 texture.name='Walnut, brushed metal and haze';
 texture.wrapS=texture.wrapT=T.RepeatWrapping;
 texture.minFilter=T.LinearMipmapLinearFilter;texture.magFilter=T.LinearFilter;
 texture.generateMipmaps=true;texture.needsUpdate=true;
 return texture;
}
