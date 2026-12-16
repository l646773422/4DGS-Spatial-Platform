'use strict';

function clickTrack(){
 const rate=44100,size=rate*5,buf=Buffer.alloc(44+size*2);
 buf.write('RIFF');buf.writeUInt32LE(buf.length-8,4);
 buf.write('WAVEfmt ',8);buf.writeUInt32LE(16,16);buf.writeUInt16LE(1,20);
 buf.writeUInt16LE(1,22);buf.writeUInt32LE(rate,24);buf.writeUInt32LE(rate*2,28);
 buf.writeUInt16LE(2,32);buf.writeUInt16LE(16,34);buf.write('data',36);buf.writeUInt32LE(size*2,40);
 for(let n=rate/4;n<size;n+=rate/2)for(let j=0;j<2000;j++){
  buf.writeInt16LE(Math.round(9000*Math.sin(.13*j)*Math.exp(-j/600)),44+(n+j)*2);
 }
 return {name:'节拍 样本.wav',mimeType:'audio/wav',buffer:buf};
}

// A synthetic alpha mask, deliberately wider than the upload cap.
async function artwork(page){
 const b64=await page.evaluate(()=>{
  const c=document.createElement('canvas');
  c.width=2048;c.height=1024;
  const ctx=c.getContext('2d');
  ctx.fillStyle='#ffd891';ctx.beginPath();ctx.arc(500,512,390,0,Math.PI*2);ctx.fill();
  ctx.globalCompositeOperation='destination-out';
  ctx.beginPath();ctx.arc(653,426,390,0,Math.PI*2);ctx.fill();
  ctx.globalCompositeOperation='source-over';ctx.font='bold 620px KaiTi,serif';
  ctx.fillText('流光',777,700,1176);
  return c.toDataURL().split(',')[1];
 });
 return {name:'流光.png',mimeType:'image/png',buffer:Buffer.from(b64,'base64')};
}

module.exports={clickTrack,artwork};
