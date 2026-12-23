import {linearMips,linearTile} from './linear-tile.js';

const sea=[.031,.097,.093],iron=[.163,.036,.023],cream=[.47,.298,.121];
const key=[.054,.031,.019],border=[.102,.173,.12],petals=[.386,.142,.061];
const clamp=t=>Math.min(1,Math.max(0,t));
const mix=(a,b,t)=>a+(b-a)*t;
function smooth(a,b,x){
 const t=clamp((x-a)/(b-a));
 return t*t*(3-2*t);
}
const line=(d,w)=>1-smooth(w,w+1/512,Math.abs(d));

// Evaluate paintedSilk before the plaster distortion. Both alternating
// squares share every shape, but have different ground and flower colours.
function sample(x,y,sum){
 const r=Math.hypot(x,y),az=Math.atan2(y,x);
 const diamond=Math.abs(x)+Math.abs(y);
 const edge=smooth(.46,.58,diamond);
 // Blend the two ground pigments over the last two texels of every
 // square. Interior joins and the RepeatWrapping boundary are identical.
 const inset=smooth(1/256,3/256,.5-Math.max(Math.abs(x),Math.abs(y)));
 const fillet=.66*Math.max(line(diamond-.48,.008),line(diamond-.412,.004));
 const petal8=Math.cos(8*az);
 const shape=r-.196-.076*petal8-.021*Math.sin(16*az);
 const fill=1-smooth(-.004,.006,shape),outline=line(shape,.014),trim=.78*line(shape-.012,.005);
 const petal=clamp(line(r-.12-.062*petal8,.011)+line(r-.068,.014));
 const cx=x-Math.sign(x)*.5,cy=y-Math.sign(y)*.5;
 const dr=Math.hypot(cx,cy),angle=Math.atan2(cx,cy);
 const quatrefoil=line(dr-.103-.051*Math.cos(4*angle),.008)+line(dr-.032,.017);
 const anther=line(dr-.211,.006)*smooth(-.38,.08,Math.cos(angle*16));
 const bead=clamp(line(r-.039,.029)+.74*quatrefoil+.57*anther);
 for(let parity=0;parity<2;parity++)for(let c=0;c<3;c++){
  let colour=mix(sea[c],iron[c],mix(.5,parity,inset)*.77);
  colour=mix(colour,border[c],edge);
  colour=mix(colour,cream[c],fillet);
  colour=mix(colour,parity?sea[c]:iron[c],fill);
  colour=mix(colour,key[c],outline);
  colour=mix(colour,cream[c],trim);
  colour=mix(colour,petals[c],petal);
  sum[parity*3+c]+=mix(colour,cream[c],bead);
 }
}

export async function paintedSilk(signal){
 signal.throwIfAborted();
 const pixels=new Uint8Array(512*512*4),sum=new Float64Array(6);
 for(let y=0;y<256;y++){
  // Window rAF can be suspended in XR. Yield between small CPU-only strips.
  if(y%16===0){
   await new Promise(resolve=>setTimeout(resolve,0));
   signal.throwIfAborted();
  }
  for(let x=0;x<256;x++){
   sum.fill(0);
   for(let j=0;j<2;j++)for(let i=0;i<2;i++)
    sample((2*x+i+.5)/512-.5,(2*y+j+.5)/512-.5,sum);
   const offset=(y*512+x)*4;
   for(let row=0;row<2;row++)for(let col=0;col<2;col++){
    const k=offset+4*256*(row*512+col),start=(row^col)*3;
    for(let c=0;c<3;c++)pixels[k+c]=Math.round(sum[start+c]*255/4);
    pixels[k+3]=255;
   }
  }
 }
 return linearTile(linearMips(pixels,512),'Painted silk');
}
