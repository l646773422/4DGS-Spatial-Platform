import {sha256} from '../premiere/remote-sequence.js';

export const IMAGE_TYPES='image/png,image/jpeg,image/webp';
const SIZE=1024,MAX_BYTES=2*1024*1024;

export async function prepareImage(file){
 if(!crypto.subtle)throw Error('请从本机 localhost 或 HTTPS 打开编排台以校验图片');
 if(!IMAGE_TYPES.split(',').includes(file.type))throw Error('请选择 PNG、JPEG 或 WebP 图片');
 const image=await createImageBitmap(file);
 const canvas=document.createElement('canvas');
 const ctx=canvas.getContext('2d');
 try{
  // Rasterize once at each candidate size, preserving transparent lettering.
  let scale=Math.min(1,SIZE/Math.max(image.width,image.height));
  for(;;){
   const width=canvas.width=Math.max(1,Math.round(image.width*scale));
   const height=canvas.height=Math.max(1,Math.round(image.height*scale));
   ctx.imageSmoothingQuality='high';
   ctx.drawImage(image,0,0,width,height);
   const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
   if(!blob)throw Error('无法压缩图片');
   if(blob.size<=MAX_BYTES){
    const data=await blob.arrayBuffer();
    const meta={bytes:data.byteLength,width,height,sha256:await sha256(data),
     originalName:Array.from(file.name||'image.png').slice(0,255).join('')};
    return {data,meta};
   }
   scale*=.8;
  }
 }finally{
  image.close();
  canvas.width=canvas.height=1;
 }
}
