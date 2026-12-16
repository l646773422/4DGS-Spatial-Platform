const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createHash}=require('node:crypto'),{gzipSync}=require('node:zlib');
const root=path.resolve(__dirname, '../..');
const source=fs.readFileSync(path.join(root,'src/worker.js'),'utf8');
const context=vm.createContext({performance,setTimeout,clearTimeout,TextEncoder,TextDecoder,
 Uint8Array,Uint16Array,Uint32Array,Float32Array,DataView,ArrayBuffer});
const codec=source
 .replace('return {isCompressed,decompressModel,inspectFtcSequence};',
 'return {isCompressed,decompressModel,inspectFtcSequence,unpackCodes,chunkDequant,gunzip};');
vm.runInContext(codec+';globalThis.codec=modules.decompress;globalThis.decoder=modules.decoder;',context);
const {unpackCodes,chunkDequant,gunzip,inspectFtcSequence,decompressModel}=context.codec;
// Frozen FTP2 hashes from the pre-optimization decoder, including all fields.
const reference={
 'menggu-dance':[
  'b954d3a4e7bf8560ffb5ccffa8cc1ed7c1ae47b89a8a03b21f98abf0ea8ce1ac',
  'a08b784e5a7cbc8e6d830f6a651ffc922c071c26c1cdd78ae6d7376af239040c',
  'd13b0be995a1cf8a602be0f4f2eeebb86517ae76d8ee2e161d64b417ef1842b2',
  '749c2e0908bb20b0df40ab0906faeefc9e59bb7709a4b60b585009b893a03e0a'],
 id01:[
  '5aa16284b1ee58a5b5b1d7bf61455f6d35919e3ec2797584f68df2798066c266',
  '9108c94b6c113c5d12573663738754d2ae483c76959838c06377ab653bc8fc1b',
  '7186ee906af13078bad6a7c310335c6524c8473e98fbd4cea9abf7947c14a455',
  '7d3c0e8990dbba37f20ce0a164f1dafca9f3c6bbcd95490dd390136a5068c24e',
  'c0f9d32ab69ec6ff5787b88dfb511ccbe3a577e2db287e7306cd0ea94945e443'],
};
const renderReference={
 'menggu-dance':['6770e996bfacc77255e0402c4d407499993130ee3d458c3bca031f12c7a9f5be','3b65c551b729774a58933b228fe6c430853d37ac61a79f5943f1758a5909d64c','a216c72605f2722206215e6bbc1acfe8d6377dae8e1548ab67a617d3597cf536','05ea5490492741366f909c88994a885cb56b2b1349220bccc818a80701bdd264'],
 id01:['c0550c75a5ac244d6d72112cd2fc4d12ef42f58f6232f7024fa512d3ea271cc7','d1041a1479f14fb8fe67a7dae3489861de8b3f3d6b551914bbaf7b06d24e5b66','00c7e0a6970bef75135fdc2d416c62351dd06ff7f099330e4340569cae92c449','afdc6ff230ce3493632d0ada4874b8c67c66b3d31c5c9e42273a5f852fa835eb','204c0d20c091507a3bcbabc37dd5d6c78be71683945d56cafd14d631bef34d08']
};
function fixture(bits,count,byteOffset=0){
 const bytes=new Uint8Array(byteOffset+Math.ceil(count*bits.reduce((a,b)=>a+b,0)/8)).subarray(byteOffset),values=[];
 let cursor=0;
 for(let i=0;i<count;i++)for(let ch=0;ch<bits.length;ch++){
  const width=bits[ch],value=(i*997+ch*73)&((1<<width)-1);values.push(value);
  for(let b=0;b<width;b++,cursor++)if(value&(1<<b))bytes[cursor>>3]|=1<<(cursor&7);
 }
 return {bytes,values};
}
(async()=>{
 for(const bits of [[16],[16,16,16],[8,8,8],[1,3,12],[16,1,15],[5,7,13],...Array.from({length:16},(_,i)=>[i+1])]){
  for(const offset of [0,1]){
   const {bytes,values}=fixture(bits,513,offset);
   assert.deepEqual([...unpackCodes(bytes,bits,513)],values,`Widths ${bits}, offset ${offset}`);
   assert.throws(()=>unpackCodes(bytes.subarray(0,-1),bits,513),/Truncated/);
  }
 }
 // Crossing the 256-point boundary must use the next chunk's endpoints.
 const {bytes,values}=fixture([16,8,3],257),metaBytes=2*3*4,payload=new Uint8Array(metaBytes+bytes.length);
 const meta=new Uint16Array(payload.buffer,0,metaBytes/2);
 for(let chunk=0;chunk<2;chunk++)for(let ch=0;ch<3;ch++)meta.set(chunk?[0x3c00,0x4000]:[0,0x3c00],(chunk*3+ch)*2);
 payload.set(bytes,metaBytes);
 const decoded=chunkDequant(payload,[16,8,3],257,3);
 for(let i=0;i<257;i++)for(let ch=0;ch<3;ch++)assert.equal(decoded[i*3+ch],Math.fround((i>=256?1:0)+values[i*3+ch]/((1<<[16,8,3][ch])-1)));
 const raw=Uint8Array.from({length:200000},(_,i)=>i%251),compressed=gzipSync(raw),updates=[];
 assert.deepEqual([...await gunzip(compressed,raw.length,(done,total)=>updates.push([done,total]))],[...raw]);
 assert.deepEqual(updates[0],[0,raw.length]);assert.deepEqual(updates.at(-1),[raw.length,raw.length]);
 assert.ok(updates.every((p,i)=>p[0]>=0&&p[0]<=raw.length&&(!i||p[0]>=updates[i-1][0])));
 await assert.rejects(gunzip(compressed,raw.length+1),/Truncated/);
 await assert.rejects(gunzip(compressed,raw.length-1),/exceeds/);
 const corrupt=Buffer.from(compressed);corrupt[corrupt.length-8]^=1;
 await assert.rejects(gunzip(corrupt,raw.length),/invalid/);
 const results={};
 for(const [id,hashes] of Object.entries(reference)){
  const file=fs.readFileSync(path.join(root,`ar/content/${id}/model.ftc`));
  const buffer=file.buffer.slice(file.byteOffset,file.byteOffset+file.byteLength),sequence=inspectFtcSequence(buffer);
  assert.equal(sequence.segments.length,hashes.length);results[id]=[];
  for(const [i,part] of sequence.segments.entries()){
   const started=performance.now(),progress=[];
   const output=await decompressModel(buffer.slice(part.byteStart,part.byteEnd),p=>progress.push(p));
   assert.equal(createHash('sha256').update(new Uint8Array(output)).digest('hex'),hashes[i],`${id} segment ${i}: decoded bytes changed`);
   assert.ok(progress.some(p=>p.field==='times'&&p.phase==='inflate'&&p.processed===p.size));
   assert.ok(progress.some(p=>p.field==='times'&&p.phase==='convert'));
   assert.equal(progress.at(-1).phase,'serialize');
   const direct=await decompressModel(buffer.slice(part.byteStart,part.byteEnd),()=>{},true);
   assert.equal(direct.ftcFields,true);
   const packed=await context.decoder.parseFTCFields(direct),hash=createHash('sha256');
   for(const name of ['points','radii','posOpa','velGate','quat','scaleSigma','colorCenter','shData'])if(packed[name])hash.update(new Uint8Array(packed[name].buffer));
   assert.equal(hash.digest('hex'),renderReference[id][i],`${id} segment ${i}: render data changed`);
   results[id].push({ms:Math.round(performance.now()-started),bytes:output.byteLength});
  }
 }
 fs.mkdirSync(path.join(root,'test-results'),{recursive:true});
 fs.writeFileSync(path.join(root,'test-results/decode-optimized.json'),JSON.stringify(results,null,2));
 console.log(JSON.stringify({result:'PASS',checks:'No native Blob/Streams APIs; 1–16-bit codes, gzip CRC/size/progress; all 9 FTP2 and direct-render hashes match pre-change baselines',environment:'Node on desktop; not phone timings',results},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
