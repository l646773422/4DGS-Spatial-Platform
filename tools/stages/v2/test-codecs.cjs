'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const ply=require('../../../ar/ply-sequence-worker.js'),anchor=require('../../../ar/anchor-sequence-worker.js');
const cases=[
 ['latin_250_259.gsseq','ply',ply.parsePlyFrame],
 ['Latin_SOG_690_50_v2.gsseq','sog-quantized',ply.parseSogQuantizedFrame],
 ['I3DV_Anchor_690_v3.gsseq','i3dv-anchor',anchor.parseAnchorFrame],
 ['Latin_Solo_Person4D_GOP00-07_SH3_v4.gsseq','chunk-4dv',ply.parseChunk4dvFrame]
];
(async()=>{
 const {inspectGsseqFile}=await import('../../../ar/ply-sequence-source.js');
 const output=[];
 for(const [i,[name,codec,decode]] of cases.entries()){
  const file=await fs.openAsBlob('dist/'+name);
  const {frames,fps,version,codec:actual}=await inspectGsseqFile(file);
  assert.equal(version,i+1);assert.equal(codec,actual);
  const samples=[];
  const indices=version===3?frames.map(f=>f.index):[0,Math.floor(frames.length/2),frames.length-1];
  for(const n of indices){
   const f=frames[n],data=await file.slice(f.offset,f.offset+f.byteLength).arrayBuffer();
   const d=decode(data,[.11,-.1,.97],true);
   assert.ok(d.calibration&&d.order.length>100&&d.order.length===(d.survivingSplats??d.visibleCount));
   const row={index:n,active:d.order.length,bytes:data.byteLength};
   if(version===3){
    assert.equal(d.weights.byteLength,87040);
    row.mlpSHA256=createHash('sha256').update(d.weights).digest('hex');
   }
   samples.push(row);
  }
  if(version===3)assert.equal(new Set(samples.map(x=>x.mlpSHA256)).size,10);
  output.push({version,codec,bytes:file.size,frames:frames.length,fps,duration:frames.length/fps,samples});
 }
 console.log(JSON.stringify(output,null,2));
})().catch(e=>{console.error(e);process.exitCode=1});
