// Font and CPU geometry only. The cache survives context loss but owns no GL
// objects. Rewriting a title updates the existing geometry and R8 texture.
export const WIDTH=1536,HEIGHT=448,COUNT=6200;
const FAMILY='LuminaSC';
const FONT=new URL('../../../content/stages/_shared/lumina-sc.woff2',import.meta.url);
const stack='"LuminaSC","Noto Serif CJK SC","Songti SC","Microsoft YaHei",serif';
const defaultText=['星穹幻境','LUMINA 4D STAGE'];
const cache=new Map();
let installed=null,initial=null;

export async function prepareFont(signal,config={}){
 signal?.throwIfAborted();
 if(!installed){
  const response=await fetch(FONT,{mode:'same-origin',redirect:'error',signal});
  if(!response.ok)throw Error('Title font HTTP '+response.status);
  const bytes=await response.arrayBuffer();
  signal?.throwIfAborted();
  const face=await new FontFace(FAMILY,bytes,{weight:'600'}).load();
  signal?.throwIfAborted();
  if(!installed){
   document.fonts.add(face);
   installed=face;
   cache.clear();
  }
 }
 await document.fonts.ready;
 signal?.throwIfAborted();
 initial=sampleTitle(config);
 return installed;
}

function line(ctx,text,y,maxWidth,em,spacing){
 const glyphs=Array.from(text);
 if(!glyphs.length)return 0;
 ctx.font='600 '+em+'px '+stack;
 const widths=glyphs.map(ch=>ctx.measureText(ch).width);
 const width=widths.reduce((x,y)=>x+y,0)+(glyphs.length-1)*spacing;
 const s=Math.min(1,maxWidth/Math.max(1,width));
 const metrics=ctx.measureText(text);
 const baseline=(metrics.actualBoundingBoxAscent-metrics.actualBoundingBoxDescent)*.5;
 ctx.save();
 ctx.translate(WIDTH*.5,y);
 ctx.scale(s,s);
 for(let i=0,x=-width*.5;i<glyphs.length;i++){
  ctx.fillText(glyphs[i],x,baseline);
  x+=widths[i]+spacing;
 }
 ctx.restore();
 return width*s/WIDTH;
}

// Separable squared Euclidean distance transform. At each site maintain the
// lower envelope of the previous parabolas, then evaluate the covered interval.
// A fractional seed at the raster edge retains subpixel CJK hairlines.
function transform(field){
 const n=Math.max(WIDTH,HEIGHT);
 const input=new Float32Array(n),index=new Int32Array(n),bound=new Float64Array(n+1);
 function scan(start,step,length){
  for(let x=0;x<length;x++)input[x]=field[start+x*step];
  let k=0;
  index[0]=0;bound[0]=-Infinity;bound[1]=Infinity;
  for(let x=1;x<length;x++){
   let crossing;
   for(;;){
    const i=index[k];
    crossing=(input[x]-input[i])/(2*(x-i))+(x+i)*.5;
    if(crossing>bound[k])break;
    k--;
   }
   index[++k]=x;bound[k]=crossing;bound[k+1]=Infinity;
  }
  k=0;
  for(let x=0;x<length;x++){
   while(bound[k+1]<x)k++;
   const i=index[k],d=x-i;
   field[start+x*step]=d*d+input[i];
  }
 }
 for(let y=0;y<HEIGHT;y++)scan(y*WIDTH,1,WIDTH);
 for(let x=0;x<WIDTH;x++)scan(x,WIDTH,HEIGHT);
}

function raster(title,subtitle,logo){
 const canvas=document.createElement('canvas');
 canvas.width=WIDTH;canvas.height=HEIGHT;
 const ctx=canvas.getContext('2d',{willReadFrequently:true});
 ctx.fillStyle='#fff';
 if(logo){
  const scale=Math.min(1180/logo.width,296/logo.height);
  const w=logo.width*scale,h=logo.height*scale;
  ctx.drawImage(logo,(WIDTH-w)*.5,165-h*.5,w,h);
  // An opaque photo would produce a featureless rectangle of stars.
  const mask=ctx.getImageData((WIDTH-w)*.5,165-h*.5,Math.max(1,w),Math.max(1,h)).data;
  let ink=0;
  for(let i=3;i<mask.length;i+=4)if(mask[i]>140)ink++;
  if(!ink||ink>=mask.length*.245)return raster(title,subtitle,null);
 }else line(ctx,title,165,1172,259,40);
 const subtitleWidth=line(ctx,subtitle,358,860,60,19);
 const n=WIDTH*HEIGHT,alpha=ctx.getImageData(0,0,WIDTH,HEIGHT).data;
 canvas.width=canvas.height=1;
 const outside=new Float32Array(n),inside=new Float32Array(n);
 const sites=new Uint32Array(n);
 let count=0;
 for(let i=0;i<n;i++){
  const a=alpha[4*i+3]/255;
  outside[i]=a===0?1e8:a>=.5?0:(a-.5)*(a-.5);
  inside[i]=a===1?1e8:a<=.5?0:(a-.5)*(a-.5);
  if(a>.55)sites[count++]=i;
 }
 transform(outside);transform(inside);
 const sdf=new Uint8ClampedArray(n);
 for(let i=0;i<n;i++)sdf[i]=128+6*(Math.sqrt(inside[i])-Math.sqrt(outside[i]));
 // Normalized UVs with +Y up. Mixed ordering allows the same buffer and
 // drawRange to serve both quality levels. No randomized frame-to-frame seeds.
 // Partition the solid sites so the brightest stars follow only the lip.
 // Use the same lane threshold on the GPU. All other dust fills the strokes.
 let edges=0;
 for(let i=0;i<count;i++){
  const q=sites[i];
  if(sdf[q]>139)continue;
  sites[i]=sites[edges];sites[edges++]=q;
 }
 const particles=new Float32Array(COUNT*3);
 let seed=0x239ff;
 function random(){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;}
 for(let i=0;i<COUNT;i++){
  const seed=Math.fround(random());
  const lip=(seed*6)%1<.036;
  const q=sites[Math.floor(random()*(lip&&edges?edges:count))];
  particles[3*i]=(q%WIDTH+random())/WIDTH;
  particles[3*i+1]=1-(Math.floor(q/WIDTH)+random())/HEIGHT;
  particles[3*i+2]=seed;
 }
 return {data:new Uint8Array(sdf.buffer),particles,subtitleWidth,count};
}

export function sampleTitle(config){
 if(!config&&initial)return initial;
 const title=String(config?.title??defaultText[0]).trim()||defaultText[0];
 const subtitle=String(config?.subtitle??defaultText[1]).trim();
 const logo=config?.artwork?.get(config.logo);
 const key=JSON.stringify([title,subtitle,logo?config.logo:null]);
 let result=cache.get(key);
 if(result)cache.delete(key);
 else result={title,subtitle,...raster(title,subtitle,logo)};
 cache.set(key,result);
 if(cache.size>3)cache.delete(cache.keys().next().value);
 return result;
}
