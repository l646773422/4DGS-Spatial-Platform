import {linearMips,linearTile} from './linear-tile.js';

const size=256;
let bytes;

// One period of the display.js hash lattice, centred on the stage. Keep
// float32 rounding at the dot products as well as at the final fract.
const f=Math.fround,fract=x=>x-Math.floor(x);
function lattice(x,y){
 const a=fract(f(x*f(.1031))),b=fract(f(y*f(.103))),c=fract(f(x*f(.0973)));
 const k=f(33.33),d=f(f(f(a*f(b+k))+f(b*f(c+k)))+f(c*f(a+k)));
 return fract(f(f(f(a+d)+f(b+d))*f(c+d)));
}

function generate(){
 const grid=new Float32Array(size*size),data=new Uint8Array(grid.length*4);
 const signed=x=>x<size/2?x:x-size;
 for(let y=0;y<size;y++)for(let x=0;x<size;x++)grid[y*size+x]=lattice(signed(x),signed(y));
 const at=(x,y)=>grid[(y&255)*size+(x&255)];
 // BA carries the mean *after* folding the field into ridges. Four
 // quarter-cell samples give the mip chain a nonzero distant mean.
 const q=.15625; // smoothstep(0,1,.25)
 for(let y=0;y<size;y++)for(let x=0;x<size;x++){
  const v=at(x,y),i=4*(y*size+x);
  let ridge=0;
  for(let j=-1;j<=1;j+=2)for(let k=-1;k<=1;k+=2){
   const a=v*(1-q)+at(x+k,y)*q,b=at(x,y+j)*(1-q)+at(x+k,y+j)*q;
   ridge+=Math.abs(a*(1-q)+b*q-.5);
  }
  const rg=Math.round(v*65535),ba=Math.round(ridge*.25*65535);
  data[i]=rg>>8;data[i+1]=rg&255;
  data[i+2]=ba>>8;data[i+3]=ba&255;
 }
 return linearMips(data,size);
}

export function noiseTile(){
 bytes??=generate();
 // GL ownership and mip descriptors are local to the set. Only the
 // read-only CPU arrays survive a switch, never a Texture or Source.
 return linearTile(bytes.map(level=>({...level})),'Periodic colour detail');
}

// Streaks also sample at half speed. Both coordinates wrap at 512.
export function streakTravel(clock){
 return clock*.73%(2*size);
}

export const noiseGLSL=`
 #ifdef NOISE_LUT
 uniform highp sampler2D noiseMap;
 uniform highp float streakTravel;
 highp vec2 colourSample(highp vec2 p,highp vec2 dx,highp vec2 dy){
  vec2 i=floor(p),f=p-i;
  f*=f*(3.-2.*f);
  vec4 s=textureGrad(noiseMap,(i+f+.5)/256.,dx/256.,dy/256.);
  return (s.rb*256.+s.ga)/257.;
 }
 float colourNoise(highp vec2 p){return colourSample(p,dFdx(p),dFdy(p)).x;}
 float colourRidge(highp vec2 p){
  vec2 dx=dFdx(p),dy=dFdy(p);
  mat2 m=mat2(1.71,1.19,-1.19,1.71);
  float value=0.;
  for(int i=0;i<4;i++){
   vec2 s=colourSample(p,dx,dy);
   float footprint=max(dot(dx,dx),dot(dy,dy));
   value+=mix(abs(s.x-.5),s.y,smoothstep(.25,2.25,footprint))*exp2(-float(i));
   p=m*p;dx=m*dx;dy=m*dy;
  }
  return value;
 }
 #else
 #define colourNoise rockNoise
 #define colourRidge ridgeNoise
 #endif
`;
