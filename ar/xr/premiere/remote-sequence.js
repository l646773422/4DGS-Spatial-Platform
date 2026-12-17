import {isShowId} from '../show-blueprint.js';
import {apiURL} from '../offline/api.js';
import {ANCHOR_WEIGHT_BYTES as WEIGHTS} from '../../sequence-format.js';
const BLOCK=8*1024*1024;
const ID=/^[a-z][a-z0-9-]{0,47}$/;
const HASH=/^[a-f0-9]{64}$/;
const int=Number.isSafeInteger;
const text=buffer=>new TextDecoder('utf-8',{fatal:true}).decode(buffer);
const origin=new URL('../../content/cast-ext/',import.meta.url);
const local=new URL('../local-media/',origin);
function allowedPath(url){
 const {pathname}=url;
 if(pathname.startsWith(origin.pathname))
  return /^[a-z][a-z0-9-]{0,47}\/(?:actor\.gsseq|score\.pcm)$/.test(pathname.slice(origin.pathname.length));
 if(!pathname.startsWith(local.pathname))return false;
 const parts=pathname.slice(local.pathname.length).split('/');
 const [kind,id,name]=parts;
 return parts.length===3&&isShowId(id)&&(kind==='sequences'&&name==='actor.gsseq'||kind==='audio'&&name==='track.pcm');
}
export const sha256=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
 n=>n.toString(16).padStart(2,'0')).join('');

async function rejectBody(response,message){
 try{await response.body?.cancel();}catch{}
 throw Error(message);
}

async function exact(response,n,signal){
 const length=response.headers.get('Content-Length');
 if(!response.body||length!=null&&(!/^\d+$/.test(length)||Number(length)!==n))
  return rejectBody(response,'Unexpected media length');
 const reader=response.body.getReader(),bytes=new Uint8Array(n);
 let at=0;
 try{
  for(;;){
   const {done,value}=await reader.read();
   signal.throwIfAborted();
   if(done)break;
   if(value.length>n-at)throw Error('Overlong media block');
   bytes.set(value,at);at+=value.length;
  }
  if(at!==n)throw Error('Short media block');
  return bytes;
 }finally{
  try{await reader.cancel();}catch{}
  reader.releaseLock();
 }
}

export class RangeSource{
 constructor(url,size){
  this.url=new URL(url,origin);
  if(this.url.origin!==origin.origin||!allowedPath(this.url)||
     this.url.search||this.url.hash||this.url.username||this.url.password||
     !int(size)||size<8)throw Error('Invalid cast URL or extent');
  this.size=size;
  this.epoch=new AbortController();
  this.stats={reads:0,bytes:0,largest:0,cancelled:0};
 }
 abort(){
  this.epoch.abort();this.epoch=new AbortController();
 }
 async read(start,n,signal=this.epoch.signal){
  if(!int(start)||!int(n)||n<=0||start<0||n>BLOCK||start>this.size-n)throw RangeError('Invalid media range');
  signal=AbortSignal.any([signal,this.epoch.signal,AbortSignal.timeout(20000)]);
  signal.throwIfAborted();
  const end=start+n-1,headers={Range:'bytes='+start+'-'+end};
  if(this.etag)headers['If-Range']=this.etag;
  try{
   const response=await fetch(this.url,{signal,headers,mode:'same-origin',redirect:'error',cache:'no-store'});
   if(response.status!==206)return rejectBody(response,response.status===416?'Unsatisfiable Range 416':
    response.status===200?'Range ignored or programme changed (200)':'Media HTTP '+response.status);
   const etag=response.headers.get('ETag');
   if(response.headers.get('Content-Range')!=='bytes '+start+'-'+end+'/'+this.size||
      !/^"[^"\x00-\x20\x7f]*"$/.test(etag)||this.etag&&this.etag!==etag||
      !['identity',null].includes(response.headers.get('Content-Encoding')))
    return rejectBody(response,'Invalid Content-Range or ETag');
   this.etag=etag;
   const bytes=await exact(response,n,signal);
   this.stats.reads++;this.stats.bytes+=n;this.stats.largest=Math.max(this.stats.largest,n);
   return bytes;
  }catch(err){
   if(signal.aborted)this.stats.cancelled++;
   throw err;
  }
 }
}

export class RangeFile extends RangeSource{
 constructor(url,size){
  super(url,size);
  this.name='actor.gsseq';
 }
 slice(start=0,end=this.size){
  if(!int(start)||!int(end)||start<0||end<start||end>this.size)throw RangeError('Invalid file slice');
  return {size:end-start,arrayBuffer:async()=>{
   const signal=this.epoch.signal;
   if(end-start<=BLOCK&&end>start)return (await this.read(start,end-start,signal)).buffer;
   const bytes=new Uint8Array(end-start);
   for(let at=start;at<end;at+=BLOCK){
    const part=await this.read(at,Math.min(BLOCK,end-at),signal);
    signal.throwIfAborted();
    bytes.set(part,at-start);
   }
   return bytes.buffer;
  }};
 }
 frame(index){
  const {offset,byteLength}=this.frames[index];
  return this.slice(offset,offset+byteLength).arrayBuffer();
 }
}

export async function localEntry(id,signal,meta){
 if(!isShowId(id))throw Error('Invalid sequence id');
 if(!meta){
  const listing=await documentAt(new URL(apiURL('local-media'),local),signal);
  meta=listing.sequences.find(row=>row.id===id);
 }
 if(!meta)throw Error('找不到序列 '+id+'，请检查文件或等待索引完成');
 const url=new URL('sequences/'+id+'/actor.gsseq',local);
 const entry={id:'local-'+id,sha256:meta.sha256,name:id,type:'4dgs',kind:'motion',defaultHeight:1.6};
 if(meta.version===5){
  const reader=new RemoteSequence(url,meta.bytes);
  return {...entry,remoteSequence:{open:signal=>reader.open(signal)}};
 }
 const {inspectGsseqFile}=await import('../../ply-sequence-source.js');
 const file=new RangeFile(url,meta.bytes);
 const abort=()=>file.abort();
 signal.throwIfAborted();
 signal.addEventListener('abort',abort,{once:true});
 try{
  const index=await inspectGsseqFile(file,{signal});
  signal.throwIfAborted();
  if(index.version!==meta.version||index.codec!==meta.codec)throw Error('序列已变更，请刷新');
  // Workers receive transferable frame buffers. A structured clone would lose slice().
  file.frames=index.frames.map(({file,...frame})=>frame);
  return {...entry,localSequence:{...index,frames:file.frames,reader:file}};
 }finally{signal.removeEventListener('abort',abort);}
}

export async function pcmReader(id,signal){
 if(!isShowId(id))throw Error('Invalid audio id');
 const meta=await documentAt(new URL('audio/'+id+'/track.json',local),signal,8192);
 if(meta.sampleRate!==48000||meta.channels!==2||meta.bytes%4||meta.bytes>180*48000*4||
   !Number.isFinite(meta.durationSec)||Math.abs(meta.durationSec-meta.bytes/192000)>1/48000||
   !HASH.test(meta.sha256))throw Error('无效的 48 kHz 双声道 PCM');
 const reader=new RangeSource(new URL('audio/'+id+'/track.pcm',local),meta.bytes);
 return {reader,meta};
}

export function indexFrames(header,start,total){
 const {version,codec,fps,frames}=header;
 if(version!==5||codec!=='i3dv-anchor'||!Number.isFinite(fps)||fps<=0||fps>120||
    header.blockBytes!==BLOCK||!Array.isArray(frames)||!frames.length||frames.length>10800)
  throw Error('Invalid v5 index');
 let pos=0;
 return frames.map((f,i)=>{
  const {anchors,points,offset,byteLength,previous,weights,sourceFrame}=f;
  const cut=32+anchors*180;
  if(!int(anchors)||anchors<1||anchors>180000||!int(points)||points<1||points>anchors*10||
     !int(sourceFrame)||sourceFrame<0||!int(offset)||offset!==pos||!int(byteLength)||
     byteLength<cut+(previous?0:WEIGHTS)||byteLength>4*BLOCK-(previous?WEIGHTS:0)||
     !HASH.test(weights)||!HASH.test(f.sha256)||typeof previous!=='boolean'||
     previous&&(i===0||frames[i-1].weights!==weights))throw Error('Invalid v5 frame or adjacent weight reference');
  pos+=byteLength;
  if(start+pos>total||i===frames.length-1&&start+pos!==total)throw Error('Invalid v5 extent');
  return {...f,cut,offset:start+offset};
 });
}

export class RemoteSequence extends RangeSource{
 async open(signal){
  const pre=await this.read(0,8,signal);
  const size=new DataView(pre.buffer).getUint32(4,true);
  if(text(pre.subarray(0,4))!=='GSEQ'||size>BLOCK||size<4)throw Error('Invalid v5 prefix');
  const header=JSON.parse(text(await this.read(8,size,signal)));
  this.frames=indexFrames(header,8+size,this.size);
  let owner;
  for(const f of this.frames){
   if(!f.previous)owner=f.offset+f.cut;
   f.weightOffset=owner;
  }
  return {version:5,kind:'remote-sequence',name:'Anchor v5',codec:header.codec,fps:header.fps,
   frames:this.frames,maxSlots:4,totalBytes:this.size,reader:this};
 }
 async frame(index){
  const signal=this.epoch.signal;
  const f=this.frames[index];
  if(!f)throw RangeError('Invalid remote frame');
  const size=f.byteLength+(f.previous?WEIGHTS:0),bytes=new Uint8Array(size);
  const segment=async(offset,length,destination)=>{
   for(let pos=0;pos<length;pos+=BLOCK){
    const part=await this.read(offset+pos,Math.min(BLOCK,length-pos),signal);
    signal.throwIfAborted();bytes.set(part,destination+pos);
   }
  };
  if(f.previous){
   await segment(f.offset,f.cut,0);
   const weights=this.cached?.hash===f.weights?this.cached.data:await this.read(f.weightOffset,WEIGHTS,signal);
   bytes.set(weights,f.cut);
   await segment(f.offset+f.cut,f.byteLength-f.cut,f.cut+WEIGHTS);
  }else await segment(f.offset,f.byteLength,0);
  const view=new DataView(bytes.buffer),word=offset=>view.getUint32(offset,true);
  const weights=bytes.subarray(f.cut,f.cut+WEIGHTS);
  if(word(0)!==0x31413349||word(4)!==f.anchors||word(8)!==f.points||
     word(12)!==50||word(16)!==10||await sha256(weights)!==f.weights||await sha256(bytes)!==f.sha256)
   throw Error('Invalid Anchor data or weights');
  signal.throwIfAborted();
  this.cached={hash:f.weights,data:weights.slice()};
  return bytes.buffer;
 }
}

export async function documentAt(url,signal,limit=262144){
 const r=await fetch(url,{mode:'same-origin',redirect:'error',signal,cache:'no-store'});
 const n=Number(r.headers.get('Content-Length'));
 if(!r.ok||!int(n)||n<2||n>limit)return rejectBody(r,'Missing or oversize cast metadata');
 return JSON.parse(text(await exact(r,n,signal)));
}

export async function castEntry(id,signal){
 if(typeof id!=='string'||!ID.test(id))throw Error('Invalid cast id');
 const catalog=await documentAt(new URL('catalog.json',origin),signal);
 const row=catalog.items?.find(e=>e.id===id);
 if(catalog.schemaVersion!==1||!Array.isArray(row?.files))throw Error('Unknown cast');
 const files=new Map(row.files.map(f=>[f.name,f]));
 const file=files.get('actor.gsseq'),url=new URL(id+'/actor.gsseq',origin);
 const reader=new RemoteSequence(url,file?.bytes);
 const index=await reader.open(signal);
 const entry={id:'cast-'+id,name:id,type:'4dgs',kind:'motion',defaultHeight:1.6,
  remoteSequence:{open:async signal=>{
   signal.throwIfAborted();
   return index;
  }}};
 const choreography=files.get('choreography.json');
 if(choreography){
  const {symphony}=await import('./symphony.js');
  const metadata=await documentAt(new URL('choreography.json',url),signal,2*1048576);
  entry.symphony=symphony(metadata,files,index,url);
  index.actorCalibration={footContacts:metadata.footContacts};
 }
 return entry;
}
