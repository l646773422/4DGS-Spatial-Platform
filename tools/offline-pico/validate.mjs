import {closeSync,fstatSync,openSync,readFileSync,readSync,statSync} from 'node:fs';
import {createRequire} from 'node:module';
import {validateShowBlueprint,compileCueSheet} from '../../ar/xr/show-blueprint.js';
import {runPremierePreflight} from '../../ar/xr/premiere/preflight.js';
import {RangeFile,RemoteSequence} from '../../ar/xr/premiere/remote-sequence.js';
import {inspectGsseqFile} from '../../ar/ply-sequence-source.js';
import {parseFrameHeader} from '../../ar/sequence-format.js';
import {sequencePeaks,sequencePlan} from '../../ar/sequence-layout.js';

const require=createRequire(import.meta.url);
const ply=require('../../ar/ply-sequence-worker.js');
const decode={
 'ply':ply.parsePlyFrame,
 'sog-quantized':ply.parseSogQuantizedFrame,
 'chunk-4dv':ply.parseChunk4dvFrame,
 'i3dv-anchor':require('../../ar/anchor-sequence-worker.js').parseI3a1Frame
};
const {shows,catalog,paths,target}=JSON.parse(readFileSync(process.argv[2],'utf8'));
// Preflight reads the same FTC config and model as the site, with no network access.
const content=new URL('../../ar/content/',import.meta.url);
globalThis.fetch=async(url,{method='GET',signal}={})=>{
 signal?.throwIfAborted();
 if(!(url instanceof URL)||!url.href.startsWith(content.href))throw Error('Non-local preflight request');
 if(method==='HEAD'&&url.pathname.endsWith('.ftc'))
  return new Response(null,{headers:{'Content-Length':String(statSync(url).size)}});
 if(method==='GET'&&url.pathname.endsWith('/config.json'))return new Response(readFileSync(url));
 throw Error('Unexpected preflight request');
};
const planOptions={premiere:true,headset:true,phone:false,constrained:true,halfFloat:target.halfFloat};

// On Windows Node 24, fs.openAsBlob reports file size modulo 4 GiB. Keep the
// production RangeFile slicing contract and use positioned reads for each block.
const handles=[];
function localReader(meta){
 const fd=openSync(paths[meta.id],'r');
 handles.push(fd);
 const {size}=fstatSync(fd);
 if(size!==meta.bytes)throw Error('Sequence size changed during validation');
 const url=new URL('../../ar/content/local-media/sequences/'+meta.id+'/actor.gsseq',import.meta.url);
 const Reader=meta.version===5?RemoteSequence:RangeFile;
 const file=new Reader(url,size);
 file.read=async(start,n,signal=file.epoch.signal)=>{
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(n)||start<0||n<=0||n>8388608||start>size-n)
   throw RangeError('Invalid local media range');
  const bytes=new Uint8Array(n);
  for(let done=0;done<n;){
   signal.throwIfAborted();
   const count=readSync(fd,bytes,done,n-done,start+done);
   if(!count)throw Error('Sequence truncated during validation');
   done+=count;
  }
  return bytes;
 };
 return file;
}

async function inspect(meta){
 const file=localReader(meta);
 const seq=meta.version===5?await file.open(new AbortController().signal):await inspectGsseqFile(file);
 const samples=[];
 let largest=0;
 for(const [i,frame] of seq.frames.entries()){
  try{
   if(frame.byteLength>256*1048576)throw Error('Frame exceeds the PICO reconstruction limit');
   const buffer=seq.reader?await seq.reader.frame(i):
    await file.slice(frame.offset,frame.offset+frame.byteLength).arrayBuffer();
   const header=parseFrameHeader(seq.codec,buffer,buffer.byteLength);
   if(frame.anchors!=null&&frame.anchors!==header.anchorCount||
      frame.points!=null&&frame.points!==(header.count??header.expectedSurviving))
    throw Error('Frame index does not match payload');
   const {count,anchorCount,expectedSurviving,shCoeffs,shNCount}=header;
   const sample={count,anchorCount,expectedSurviving,shCoeffs,shNCount};
   const plan=sequencePlan(seq,sequencePeaks({...seq,frames:[frame]},[sample]),planOptions);
   if(plan.overBudget||plan.maxDimension>target.maxTextureSize)throw Error('PICO texture or memory budget exceeded');
   const decoded=decode[seq.codec](buffer);
   if(decoded.anchorCount!=null&&decoded.survivingSplats!==header.expectedSurviving)
    throw Error('Incorrect surviving anchor count');
   for(const values of [decoded.chunks,decoded.lut,decoded.meansMin,decoded.meansMax,decoded.weights,decoded.anchorPos]){
    if(values?.some(v=>!Number.isFinite(v)))throw Error('Non-finite frame data');
   }
   if(decoded.anchorFeat?.some(v=>(v&0x7c00)===0x7c00))throw Error('Non-finite Anchor feature');
   if(decoded.shNCount){
    for(let p=3;p<decoded.count*4;p+=4){
     if(decoded.meansLabel[p]>=decoded.shNCount)throw Error('SOG codebook index out of bounds');
    }
   }
   samples.push(sample);
   largest=Math.max(largest,buffer.byteLength);
  }catch(e){throw Error('frame '+i+': '+e.message);}
 }
 const layout=sequencePeaks(seq,samples);
 const plan=sequencePlan(seq,layout,planOptions);
 if(plan.overBudget||plan.maxDimension>target.maxTextureSize)throw Error('PICO peak allocation exceeds budget');
 return {seq,sha256:meta.sha256,report:{id:meta.id,version:seq.version,frames:samples.length,largest,layout,plan,
  highLoad:layout.peakPoints>180000||layout.shCoeffs>=8&&layout.peakPoints>120000}};
}

async function validate(){
 const sequences=new Map(),reports=[];
 for(const meta of catalog.sequences){
  try{sequences.set(meta.id,await inspect(meta));}
  catch(e){throw Error('/cast/0/source/mediaId '+meta.id+' '+e.message);}
 }
 for(const show of shows){
  const {errors,budget,warnings}=validateShowBlueprint(show,catalog);
  if(errors.length||budget.picoVerdict==='block')throw Error(show.id+' '+JSON.stringify(errors.length?errors:budget.reasons));
  compileCueSheet(show);
  const actor=sequences.get(show.cast[0].source.mediaId);
  const result=await runPremierePreflight({showRow:show,library:{dynamic:true,get:async()=>({show})},
   actorOverride:actor?{localSequence:actor.seq,sha256:actor.sha256}:null,
   catalog,isXr:true,maxTextureSize:target.maxTextureSize,forceFloat32:!target.halfFloat,signal:new AbortController().signal});
  if(!['ok','warn'].includes(result.status))throw Error(show.id+' '+result.summary);
  const fx=catalog.soundBytes[show.stage.id];
  const extra=show.opening?.enabled||show.entryMode==='blackout-drop'?Math.round(.89*192000):0;
  const stingers=fx.stingers+extra,pcmPeak=budget.audioPcmBytes+stingers+fx.impulse+Math.round(1.2*192000);
  if(stingers>5*1048576||pcmPeak>24*1048576)throw Error(show.id+' /audio: PCM budget exceeded');
  reports.push({id:show.id,preflight:result.status,warnings,budget:{...budget,pcmPeak}});
 }
 console.log(JSON.stringify({shows:reports,sequences:[...sequences.values()].map(value=>value.report)}));
}

validate().finally(()=>handles.forEach(fd=>closeSync(fd)))
 .catch(error=>{console.error(error.message);process.exitCode=1;});
