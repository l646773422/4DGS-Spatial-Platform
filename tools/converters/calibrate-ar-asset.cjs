// Offline calibration of this exact FTC. No point scanning runs on the phone.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const context=vm.createContext({performance,Blob,Response,DecompressionStream,TextDecoder,TextEncoder,console});
const source=fs.readFileSync('src/worker.js','utf8');
vm.runInContext(source.slice(0,source.indexOf('modules["worker"] = '))+'\nglobalThis.decoder=modules.decoder;globalThis.codec=modules.decompress;',context);
(async()=>{
 const [assetPath='ar/content/id01/model.ftc',outputPath='ar/content/id01/config.json']=process.argv.slice(2);
 const bytes=fs.readFileSync(assetPath),buffer=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
 const sequence=context.codec.inspectFtcSequence(buffer),axes=[[],[],[]],floors=[];
 for(const segment of sequence.segments){
  const model=context.decoder.parseModel(await context.codec.decompressModel(buffer.slice(segment.byteStart,segment.byteEnd)));
  for(let time=.1;time<segment.duration;time+=.2){
   const frame=[[],[],[]],p=model.points;
   for(let i=0;i<model.count;i++){
    const d=i*10,dt=time-p[d+6],pulse=Math.exp(-.5*(dt/p[d+7])**2),alpha=p[d+8]*(p[d+9]+(1-p[d+9])*pulse);
    if(alpha<.15)continue;
    for(let k=0;k<3;k++)frame[k].push(p[d+k]+p[d+3+k]*dt);
   }
   for(let k=0;k<3;k++)frame[k].sort((a,b)=>a-b);
   const quant=(k,q)=>frame[k][Math.floor((frame[k].length-1)*q)];
   floors.push(quant(2,.005));for(let k=0;k<3;k++)axes[k].push([quant(k,.005),quant(k,.5),quant(k,.995)]);
  }
 }
 const median=v=>v.sort((a,b)=>a-b)[Math.floor(v.length/2)];
 const bounds=axes.map(v=>[Math.min(...v.map(x=>x[0])),Math.max(...v.map(x=>x[2]))]);
 const pivot=[median(axes[0].map(x=>x[1])),median(axes[1].map(x=>x[1])),median(floors)];
 const asset='./'+path.relative(path.dirname(outputPath),assetPath).replaceAll('\\','/');
 const config={asset,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),
  sourceUp:[0,0,1],sourceRight:[-1,0,0],sourceFront:[0,1,0],pivot,referenceHeight:bounds[2][1]-pivot[2],groundingTime:1,bounds,
  calibration:'Z-up inferred from the supplied viewer and visually checked. Median 0.5% visible-center floor across 50 sampled poses; 99.5% top. Display height is user-selected, not captured metric scale.'};
 fs.writeFileSync(outputPath,JSON.stringify(config,null,2)+'\n');console.log(config);
})().catch(e=>{console.error(e);process.exitCode=1});
