import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {inspectLocalPlySequence} from '../../ar/ply-sequence-source.js';
import {probeLocalSequence,probeServerSequence} from '../../ar/xr/premiere/preflight.js';

const load=createRequire(import.meta.url);
const plyWorker=load('../../ar/ply-sequence-worker.js');
const anchorWorker=load('../../ar/anchor-sequence-worker.js');
const codecs=['','ply','sog-quantized','i3dv-anchor','chunk-4dv','i3dv-anchor'];
const decode=[null,plyWorker.parsePlyFrame,plyWorker.parseSogQuantizedFrame,anchorWorker.parseAnchorFrame,plyWorker.parseChunk4dvFrame];
const bytes=b=>b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength);
function ply({missing=false,comment=0,rest=0}={}){
 const properties=missing?['x']:['x','y','z','rot_0','rot_1','rot_2','rot_3','scale_0','scale_1','scale_2',
  'f_dc_0','f_dc_1','f_dc_2','opacity',...Array.from({length:rest},(_,i)=>'f_rest_'+i)];
 const header=['ply','format binary_little_endian 1.0','comment '+'p'.repeat(comment),'element vertex 1',
  ...properties.map(key=>'property float '+key),'end_header\n'].join('\n');
 return Buffer.concat([Buffer.from(header),Buffer.alloc(properties.length*4)]);
}
function sog(count=1,band=0,book=0,quat=0){
 const buf=Buffer.alloc(4144+20*count+[0,12,24,48][band]*book);
 buf.write('SOG2');buf.writeUInt32LE(count,4);buf.writeUInt32LE(book,8);buf[12]=band;buf[13]=quat;
 buf.writeFloatLE(1,60);
 return buf;
}
function chunk(count=1,band=3){
 const chunks=Math.ceil(count/256),buf=Buffer.alloc(32+80*chunks+count*(16+[0,9,24,45][band]));
 buf.write('4DV1');buf.writeUInt32LE(count,4);buf.writeUInt32LE(chunks,8);buf[12]=band;buf[14]=20;
 return buf;
}
function anchor(anchors=1,points=0){
 const buf=Buffer.alloc(32+180*anchors+87040);
 buf.write('I3A1');buf.writeUInt32LE(anchors,4);buf.writeUInt32LE(points,8);
 buf.writeUInt32LE(50,12);buf.writeUInt32LE(10,16);buf[32+anchors*140]=255;
 return buf;
}
function original(anchors){
 const buf=Buffer.alloc(16+4*(99*anchors+17640));
 buf.write('I3V1');buf.writeUInt32LE(anchors,4);buf.writeUInt32LE(50,8);buf.writeUInt32LE(10,12);
 buf.writeFloatLE(1,16+anchors*59*4);
 return buf;
}
function pack(version,payloads,extra={}){
 let offset=version===5?0:2048;
 const frames=payloads.map((frame,i)=>{
  const entry={offset,byteLength:frame.length,sourceFrame:i};
  offset+=frame.length;
  return entry;
 });
 const header=Buffer.alloc(2048,32);
 header.write('GSEQ');header.writeUInt32LE(2040,4);
 header.write(JSON.stringify({version,codec:codecs[version],fps:25,frames,...extra}),8);
 return Buffer.concat([header,...payloads]);
}
const probe=async(buf,name='actor.gsseq',opts={})=>probeLocalSequence(await inspectLocalPlySequence([new File([buf],name)]),opts);

for(const [name,version,payload,raw] of [
 ['missing PLY properties',1,ply({missing:true})],
 ['invalid PLY SH',1,ply({rest:1})],
 ['short PLY data',1,ply({comment:13000}).subarray(0,-1)],
 ['no SOG codebook',2,sog(1,3)],
 ['invalid SOG rotation',2,sog(1,0,0,2)],
 ['truncated SOG codebook',2,sog(1,3,2).subarray(0,-1)],
 ['short 4DV1 SH',4,chunk().subarray(0,128)],
 ['truncated original Anchor',3,original(40000).subarray(0,64),true],
 ['truncated packed Anchor',3,anchor(1,1).subarray(0,64)],
 ['truncated Anchor weights',3,anchor(1,1).subarray(0,-1)],
 ['missing sort deltas',3,(()=>{const b=anchor(1,1);b[20]=1;b.writeFloatLE(1,24);return b;})()],
]){
 test('reject '+name,async()=>{
  assert.throws(()=>decode[version](bytes(payload)));
  const result=await(raw?probe(payload,'frame.i3dv'):probe(pack(version,[payload])));
  assert.equal(result.status,'error',name+' accepted as '+result.status);
 });
}
for(const [name,version,payload,band,raw] of [
 ['long-header PLY',1,ply({comment:14000,rest:9}),1],
 ['SOG2',2,sog(1,3,1),3],
 ['I3A1 crop count',3,anchor(),0],
 ['I3V1',3,original(2),0,true],
 ['4DV1',4,chunk(),3],
]){
 test('accept '+name,async()=>{
  const frame=decode[version](bytes(payload));
  const result=await(raw?probe(payload,'frame.i3dv'):probe(pack(version,[payload])));
  assert.notEqual(result.status,'error',result.summary);
  assert.equal(result.metrics.shBands,band);
  if(version===3)assert.equal(result.metrics.peakAnchors,frame.anchorCount);
 });
}

function ranges(t,buf,{range,etag=()=>'"revision-1"',status=206,onCancel}={}){
 const calls=[];
 t.mock.method(globalThis,'fetch',async(url,{headers})=>{
  const [,first,last]=headers.Range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
  const responseHeaders={'Content-Range':range??'bytes '+first+'-'+last+'/'+buf.length};
  const tag=etag(calls.length);if(tag)responseHeaders.ETag=tag;
  calls.push({first,last,ifRange:headers['If-Range']});
  const body=onCancel?new ReadableStream({cancel:onCancel}):buf.subarray(first,last+1);
  return new Response(body,{status,headers:responseHeaders});
 });
 return calls;
}
const server=(buf,version=2)=>probeServerSequence('demo',{version,bytes:buf.length,codec:codecs[version]});
for(const [name,options] of [
 ['wrong Content-Range',{range:'bytes 1-8/5000'}],
 ['no ETag',{etag:()=>null}],
 ['weak ETag',{etag:()=>'W/"v"'}],
 ['changed ETag',{etag:i=>i===0?'"v1"':'"v2"'}],
]){
 test('reject server with '+name,async t=>{
  const buf=pack(2,[sog()]);
  ranges(t,buf,options);
  assert.equal((await server(buf)).status,'error');
 });
}
test('cancel a server response that ignored Range',async t=>{
 const buf=pack(2,[sog()]);let cancelled=false;
 ranges(t,buf,{status:200,onCancel:()=>{cancelled=true;}});
 assert.equal((await server(buf)).status,'error');
 assert.ok(cancelled);
});
test('check first, middle, last and distinct point and byte peaks under one ETag',async t=>{
 const data=[sog(),sog(20),sog(),sog(),sog(1,3,100),sog()];
 let offset=2048;
 const frames=data.map((b,i)=>{
  const entry={offset,byteLength:b.length,points:i===1?20:1};
  offset+=b.length;return entry;
 });
 const buf=pack(2,data,{frames}),calls=ranges(t,buf);
 const result=await server(buf);
 assert.notEqual(result.status,'error',result.summary);
 assert.deepEqual(calls.slice(2).map(r=>r.first).sort((a,b)=>a-b),[0,1,3,4,5].map(i=>frames[i].offset));
 assert.ok(calls.slice(1).every(c=>c.ifRange==='"revision-1"'));
 assert.equal(result.metrics.checkedFrames,5);
 assert.equal(result.metrics.shBands,3);
});
test('a one-slot hint must leave a replacement slot for another frame',async()=>{
 const result=await probe(pack(2,[sog(),sog(),sog()],{maxSlots:1}));
 assert.equal(result.metrics.estimatedPoolSlots,2);
});
test('SH3 textures pad each point to 12 texels',async()=>{
 const {metrics}=await probe(pack(4,[chunk(1024)]));
 assert.equal(metrics.plan.rows.sh,14);
 assert.equal(metrics.plan.textureBytes,2*1024*16+2*1280*16+14*1024*4);
 assert.equal(metrics.plan.indexBytes,8192);
});
