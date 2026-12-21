import * as T from '../../../vendor/three/build/three.module.min.js';

// T.DataTexture in r170 expects mipmaps[0] to include the base image.
// Downsample in linear space, with one complete period per power-of-two tile.
export function linearMips(data,size){
 const levels=[{data,width:size,height:size}];
 while(size>1){
  const half=size/2,next=new Uint8Array(half*half*4);
  for(let y=0;y<half;y++)for(let x=0;x<half;x++){
   const i=8*(y*size+x),j=4*(y*half+x);
   for(let c=0;c<4;c++){
    const a=i+c,b=a+4*size;
    next[j+c]=(data[a]+data[a+4]+data[b]+data[b+4]+2)>>2;
   }
  }
  levels.push({data:next,width:half,height:half});
  data=next;size=half;
 }
 return levels;
}

export function linearTile(mips,name){
 const {data,width,height}=mips[0];
 const texture=new T.DataTexture(data,width,height,T.RGBAFormat,T.UnsignedByteType);
 texture.name=name;
 texture.colorSpace=T.NoColorSpace;
 texture.wrapS=texture.wrapT=T.RepeatWrapping;
 texture.magFilter=T.LinearFilter;
 texture.minFilter=T.LinearMipmapLinearFilter;
 texture.mipmaps=mips;
 texture.generateMipmaps=false;
 texture.needsUpdate=true;
 return texture;
}
