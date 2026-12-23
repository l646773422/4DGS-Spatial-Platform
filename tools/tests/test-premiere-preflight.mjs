import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {deriveBlueprint} from '../../ar/xr/show-blueprint.js';
import {sequencePlan} from '../../ar/sequence-layout.js';
import {inspectLocalPlySequence} from '../../ar/ply-sequence-source.js';
import {probeLocalSequence,probeServerSequence,runPremierePreflight} from '../../ar/xr/premiere/preflight.js';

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

function ranges(t,buf,{range,etag=()=>'"revision-1"',status=206,onCancel,onRead}={}){
 const calls=[];
 t.mock.method(globalThis,'fetch',async(url,{headers})=>{
  if(url.pathname.endsWith('/cast-ext/catalog.json')){
   const body=JSON.stringify({schemaVersion:1,items:[{id:'solo',files:[{name:'actor.gsseq',bytes:buf.length}]}]});
   return new Response(body,{headers:{'Content-Length':String(body.length)}});
  }
  const [,first,last]=headers.Range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
  assert.equal(url.search,'');
  onRead?.(last-first+1);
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

test('a packed 32-byte header is not an Anchor frame',async()=>{
 await assert.rejects(probe(pack(3,[anchor().subarray(0,32)])),/越界/);
});
test('PLY precision, speed texture and buffer sizes use the selected path',async()=>{
 const data=pack(1,[ply({rest:9})]);
 const fp32=await probe(data,'x.gsseq',{forceFloat32:true});
 assert.equal(fp32.metrics.plan.textureBytes,2*1024*(16+48+16));
 assert.equal(fp32.metrics.plan.sharedBytes,2*1024*16);
 const fp16=sequencePlan({codec:'ply',frames:[{}]},{peakPoints:1,shCoeffs:3},{halfFloat:true});
 assert.equal(fp16.textureBytes,2*1024*(16+24+8));
 assert.equal(fp16.poolSize,1);
});
test('device pool and texture limits apply independently of the slot hint',async()=>{
 const seq={frames:Array(50).fill({}),codec:'sog-quantized',maxSlots:50};
 const peaks={peakPoints:272706,shCoeffs:0,shNCount:0};
 const pico=sequencePlan(seq,peaks,{constrained:true,phone:false});
 assert.equal(pico.poolSize,14);
 assert.equal(pico.slotBytes,6311940+2*272706*4);
 assert.equal(pico.budgetBytes,140*1048576);
 const phone=sequencePlan(seq,peaks,{phone:true});
 assert.equal(phone.budgetBytes,72*1048576);
 assert.equal(phone.poolSize,8);
 const over=sequencePlan(seq,{...peaks,peakPoints:4000000},{phone:true});
 assert.equal(over.poolSize,2);assert.equal(over.overBudget,true);
 const result=await probe(pack(4,[chunk()]),'x.gsseq',{maxTextureSize:1024});
 assert.equal(result.status,'error');
});
test('headset Anchor budgets use the candidate count and reserve only small complete loops',()=>{
 const frames=Array(40).fill({anchors:36000,points:8});
 const seq={codec:'i3dv-anchor',maxSlots:10,frames};
 const peaks={firstAnchors:36000,peakAnchors:36000,peakPoints:8};
 const options={premiere:true,headset:true,phone:false};
 const plan=sequencePlan(seq,peaks,options);
 assert.equal(plan.budgetBytes,120*1048576);
 assert.equal(plan.poolSize,4);
 assert.deepEqual(plan.rows,{position:42,features:648,crop:405});
 assert.equal(plan.sharedBytes,832*648*32+1024*405*36+16+360000*8);
 const tight=sequencePlan({...seq,frames:frames.slice(0,10)},peaks,options);
 assert.equal(tight.poolSize,10);
 assert.deepEqual(tight.rows,{position:36,features:563,crop:352});
});
function v5(previousWeights='a'){
 const first=anchor(1,1),second=first.subarray(0,212);
 const row={anchors:1,points:1,weights:'a'.repeat(64),sha256:'b'.repeat(64)};
 return pack(5,[first,second],{blockBytes:8388608,frames:[
  {...row,sourceFrame:0,offset:0,byteLength:first.length,previous:false},
  {...row,sourceFrame:1,offset:first.length,byteLength:second.length,previous:true,weights:previousWeights.repeat(64)},
 ]});
}
test('v5 validates previous weight references and defers hash checks',async t=>{
 const buf=v5();ranges(t,buf);
 const result=await server(buf,5);
 assert.notEqual(result.status,'error',result.summary);
 assert.equal(result.metrics.checkedFrames,2);
 assert.ok(result.issues.some(issue=>issue.text.includes('SHA-256')));
});
test('reject mismatched v5 weight references',async t=>{
 const buf=v5('c');ranges(t,buf);
 assert.equal((await server(buf,5)).status,'error');
});
test('reject corrupt last frame even when other frames are larger',async()=>{
 const buf=pack(2,[sog(10),sog(),sog(),sog(),sog(1,3)]);
 assert.equal((await probe(buf)).status,'error');
});

const base=new URL('../../ar/content/',import.meta.url);
const json=async path=>JSON.parse(await readFile(new URL(path,base)));
const originalShow=deriveBlueprint(await json('stages/celestial-pavilion/show.json'));
const item={id:'id01',type:'4dgs',configUrl:new URL('id01/config.json',base).href};
function check(show,options={}){
 return runPremierePreflight({showRow:show,library:{dynamic:true,get:async()=>({show,etag:'"original"'})},
  catalog:{actors:[item],objects:[],images:[],audio:[],sequences:[]},catalogItems:[item],...options});
}
function librarySequence(buf,version=2){
 const show=structuredClone(originalShow);
 show.cast[0].source={kind:'local-media',mediaId:'dance-01'};
 const meta={id:'dance-01',version,bytes:buf.length,codec:codecs[version]};
 const catalog={objects:[],images:[],audio:[],sequences:[meta]};
 return {show,meta,catalog};
}
test('only slow remote XR playback needs a local copy, without a browser location',async t=>{
 assert.equal(typeof location,'undefined');
 const buf=pack(2,[sog(220000),sog(220000)]),{show,catalog,meta}=librarySequence(buf);
 let now=0,mbps=80;
 t.mock.method(performance,'now',()=>now);
 const calls=ranges(t,buf,{onRead:n=>{now+=n*8/1000/mbps;}});
 const slow=await check(show,{catalog});
 assert.equal(slow.status,'needs-local-file');
 assert.equal(slow.modes.xr.status,slow.status);
 assert.equal(slow.modes.desktop.status,'warn');
 assert.equal(slow.selection.actor.localSequence.reader.url.search,'');
 assert.equal(slow.mediaId,'dance-01');
 assert.equal(slow.filename,'dance-01.gsseq');
 assert.equal(slow.totalBytes,buf.length);
 assert.match(slow.downloadUrl,/\/ar\/content\/local-media\/sequences\/dance-01\/actor\.gsseq\?download=1$/);
 assert.equal(slow.requiredMbps,buf.length*25/2*8/1e6);
 assert.ok(Math.abs(slow.measuredMbps-mbps)<1e-6);
 const probe=calls.at(-1),size=probe.last-probe.first+1;
 assert.ok(size>=2*1048576&&size<=4*1048576&&probe.last<buf.length);
 assert.equal(probe.ifRange,'"revision-1"');
 const overrides={catalog,actorOverride:show.cast[0].source};
 mbps=slow.requiredMbps/0.71;
 assert.equal((await check(originalShow,overrides)).status,'needs-local-file');
 mbps=2000;
 assert.equal((await check(originalShow,overrides)).status,'warn');
 mbps=80;
 assert.equal((await probeServerSequence(meta.id,meta,{isXr:true})).status,'needs-local-file');
 calls.length=0;
 for(const options of [{isXr:false},{allowRemoteSequence:true}])
  assert.equal((await check(show,{catalog,...options})).status,'warn');
 assert.ok(calls.every(c=>c.last-c.first<2048));
});
test('v5 streaming and cast-ext do not require a whole-frame bandwidth probe',async t=>{
 const buf=v5(),{show,catalog}=librarySequence(buf,5),calls=ranges(t,buf);
 const result=await check(show,{catalog});
 assert.equal(result.status,'ok',result.summary);
 assert.equal(result.metrics.version,5);
 const cast=await check(originalShow,{castId:'solo'});
 assert.equal(cast.status,'ok',cast.summary);
 assert.equal(cast.selection.source,'cast');
 assert.ok(calls.every(c=>c.last-c.first<2048));
});
for(const [version,frame] of [[1,ply()],[2,sog()],[3,anchor(1,1)],[4,chunk()]]){
 test('v'+version+' probe failure suggests download but a superseded selection aborts',async t=>{
  const buf=pack(version,[frame]),{show,catalog}=librarySequence(buf,version);
  const controller=new AbortController();let abort=false;
  ranges(t,buf,{onRead:n=>{
   if(n!==buf.length)return;
   if(abort)controller.abort();
   throw new DOMException('probe timed out','TimeoutError');
  }});
  const result=await check(show,{catalog});
  assert.equal(result.status,'needs-local-file');
  assert.equal(result.measuredMbps,0);
  assert.equal(result.modes.desktop.status,'ok');
  abort=true;
  await assert.rejects(check(show,{catalog,signal:controller.signal}),{name:'AbortError'});
 });
}
test('unknown URL values cannot silently select the default dancer',async()=>{
 for(const opts of [{content:'missing'},{castId:'!bad'},{actorOverride:{kind:'other'}}])
  assert.equal((await check(originalShow,opts)).status,'error');
});
test('validate FTC configuration and check that its asset exists',async t=>{
 const config=await json('id01/config.json');
 let valid=false,model=false;
 t.mock.method(globalThis,'fetch',async url=>{
  if(String(url).includes('config.json'))return Response.json(valid?config:{...config,referenceHeight:0});
  return new Response(null,{status:model?200:404,headers:{'Content-Length':'4096'}});
 });
 assert.equal((await check(originalShow)).status,'error');
 valid=true;
 assert.equal((await check(originalShow)).status,'error');
 model=true;
 const result=await check(originalShow);
 assert.equal(result.status,'ok');
 assert.equal(result.selection.etag,'"original"');
 assert.equal(result.selection.actor.sha256,config.sha256);
});
test('a downloaded SOG file keeps the same floor fit as Range playback after preflight',async()=>{
 const localSequence=await inspectLocalPlySequence([new File([pack(2,[sog(),sog()])],'download.gsseq')]);
 localSequence.filterIsolated=false;
 const result=await check(originalShow,{actorOverride:{localSequence}});
 const checked=result.selection.actor.localSequence;
 assert.equal(checked.fitSogFloor,true);
 assert.equal(checked.filterIsolated,false);
 assert.equal(localSequence.fitSogFloor,undefined);
});
test('catalog failure is distinct from a missing clip or soundtrack',async()=>{
 const show=structuredClone(originalShow);
 show.cast[0].source={kind:'local-media',mediaId:'clip'};
 const catalog={actors:[item],objects:[],images:[],audio:[],sequences:[]};
 assert.equal((await check(show,{catalog})).status,'error');
 assert.equal((await check(show,{catalog:{...catalog,mediaError:'offline'}})).status,'unknown');
 show.audio.source={kind:'local-media',mediaId:'missing'};
 const actorOverride={localSequence:await inspectLocalPlySequence([new File([pack(2,[sog()])],'file.gsseq')])};
 const audio=await check(show,{catalog,actorOverride});
 assert.equal(audio.status,'error');assert.match(audio.summary,/audio/);
 catalog.audio.push({id:'missing',bytes:384000});
 assert.equal((await check(show,{catalog,actorOverride})).status,'ok');
 show.opening={enabled:true,logo:'absent'};
 assert.match((await check(show,{catalog,actorOverride})).summary,/logo/);
});
test('a headset prop limit cannot block the desktop copy',async()=>{
 const show=structuredClone(originalShow);
 show.props=[{id:'prop',assetId:'shiba',scale:1,appear:0,dissolve:'end',behavior:'decor',tableId:null,position:[1,0,0],yaw:0}];
 const catalog={objects:[{id:'shiba',splats:22000}],audio:[],images:[],sequences:[]};
 const actorOverride={localSequence:await inspectLocalPlySequence([new File([pack(2,[sog()])],'file.gsseq')])};
 const result=await check(show,{catalog,actorOverride,isXr:true});
 assert.equal(result.status,'error');
 assert.notEqual(result.modes.desktop.status,'error');
});
