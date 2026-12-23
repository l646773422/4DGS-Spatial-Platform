import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {WindowTrack,loopFrames} from '../../ar/xr/premiere/window-track.js';
import {RangeFile,RangeSource,localEntry} from '../../ar/xr/premiere/remote-sequence.js';
import R from '../../ar/vendor/objects/rapier.js';
import {Group} from '../../ar/vendor/three/build/three.module.min.js';
import {loadCatalog,loadObject} from '../../ar/objects/assets.js';
import {TABLE_ENTRY,loadDisplayTable} from '../../ar/xr/objects/table.js';
import {translated} from '../../ar/spatial/math.js';
import {PremiereScene} from '../../ar/xr/premiere/scene.js';
import {nearestProp} from '../../ar/xr/premiere/input.js';
import {createSpectacle} from '../../ar/xr/premiere/spectacle.js';
import {deriveBlueprint,evaluateBlueprintAtTime} from '../../ar/xr/show-blueprint.js';
import {AdaptiveQuality} from '../../ar/xr/objects/stage/quality.js';
import {ShowClock} from '../../ar/xr/objects/stage/show-clock.js';

const hz=48000;
function music(seconds,options={}){
 const size=Math.round(seconds*hz),read=[];
 const reader={
  size:size*4,epoch:new AbortController(),
  abort(){this.epoch.abort();this.epoch=new AbortController();},
  async read(start,n){
   assert.ok(start>=0&&n>0&&n<=8*hz*4&&start+n<=size*4);
   read.push([start,n]);
   const samples=new Int16Array(n/2);
   for(let i=0;i<samples.length;i+=2){
    samples[i]=16384;
    samples[i+1]=-(start/4+i/2)%32767;
   }
   return new Uint8Array(samples.buffer);
  }
 };
 const ctx={createBuffer(channels,length){
  const data=Array.from({length:channels},()=>new Float32Array(length));
  return {length,duration:length/hz,getChannelData:i=>data[i]};
 }};
 const audio={ctx,checkBudget(){assert.ok(track.bytes<=2*8*hz*8);}};
 const track=new WindowTrack(audio,reader,{duration:20,...options});
 return {track,read};
}
const signal=new AbortController().signal;
assert.equal(loopFrames(5*hz,120),4*hz);
assert.equal(loopFrames(5*hz,120,.5),4.5*hz);
{
 const {track,read}=music(5,{fit:'loop',offsetSec:-.5});
 await track.prime(signal);
 const a=track.blocks.get(0);
 assert.equal(a.getChannelData(0)[0],0);
 assert.equal(a.getChannelData(0)[hz],.5);
 assert.equal(a.getChannelData(1)[4.5*hz+10],-10/32768);
 assert.equal(track.blocks.get(1).getChannelData(1)[.5*hz+123],-123/32768);
 assert.equal(track.bytes,6144000);
 assert.equal(read.length,3);
 track.retime(6,120);
 assert.equal(track.bytes,0);
 await track.prime(signal);
 assert.equal(track.bytes,6*hz*8);
 track.dispose();assert.equal(track.bytes,0);
}
{
 const {track}=music(40,{fit:'trim',duration:6,offsetSec:1});
 await track.prime(signal);
 const a=track.blocks.get(0);
 assert.equal(a.getChannelData(0)[5*hz],.5);
 assert.equal(a.getChannelData(0)[5.6*hz],.25);
 assert.ok(a.getChannelData(0).at(-1)<.0001);
 assert.equal(a.getChannelData(1)[0],-(hz%32767)/32768);
 track.dispose();
}
{
 const {track}=music(2,{fit:'pad'});
 await track.prime(signal);
 assert.equal(track.bytes,2*hz*8);
 const clock=new ShowClock({audio:{syncTrack:t=>track.sync(t,1,t)}});
 clock.seek(2);clock.tick({time:0});
 const rest=clock.tick({time:400});
 assert.equal(rest.source,'bpm');
 assert.equal(rest.time,2.4);
 track.dispose();
}
{
 // Encoders may drop one AAC frame. A v5 choreography still owns the last
 // instant of its score, with no wrap to sample zero or premature voice stop.
 const {track}=music(9-1024/hz,{duration:9,fillToEnd:true});
 await track.prime(signal);
 assert.equal(track.length,9*hz);
 const tail=track.blocks.get(1).getChannelData(0);
 assert.equal(tail.length,hz);
 assert.equal(tail.at(-1025),.5);
 assert.ok(tail.slice(-1024).every(v=>v===0));
 track.dispose();
}
{
 const {track}=music(.002,{fit:'loop',duration:180});
 await track.prime(signal);
 for(let time=16;time<180;time+=8){
  assert.equal(track.sync(time,1,0),null);
  await track.pending;
  assert.ok(track.blocks.has(time/8)&&track.blocks.size<=2);
 }
 track.dispose();
}
const root=new URL('../../ar/content/local-media/',import.meta.url);
for(const path of ['audio/foo/not.pcm','sequences/foo/track.pcm','sequences/default/actor.gsseq',
 'sequences/foo/actor.gsseq?mirror=test','audio/new/track.pcm','../objects/yes_hand/test.ply']){
 assert.throws(()=>new RangeSource(new URL(path,root),16));
}
new RangeSource(new URL('audio/track-123/track.pcm',root),8);
for(const [i,codec] of ['ply','sog-quantized','i3dv-anchor','chunk-4dv'].entries()){
 const version=i+1,metadata={id:'clip',version,codec,bytes:2304};
 const source=Buffer.alloc(metadata.bytes);
 const header=Buffer.from(JSON.stringify({version,codec,fps:25,frames:[
  {offset:1024,byteLength:128,sourceFrame:1},{offset:2048,byteLength:256,sourceFrame:3}]}));
 source.write('GSEQ');source.writeUInt32LE(header.length,4);header.copy(source,8);source.fill(42,2048);
 const reads=[];
 globalThis.fetch=async (url,{headers})=>{
  if(url.href===new URL('/api/local-media',root).href){
   const json=JSON.stringify({sequences:[metadata]});
   return new Response(json,{headers:{'Content-Length':String(json.length)}});
  }
  assert.equal(url.href,new URL('sequences/clip/actor.gsseq',root).href);
  if(reads.length)assert.equal(headers['If-Range'],'"strong"');
  const [,a,b]=/^bytes=(\d+)-(\d+)$/.exec(headers.Range);
  reads.push([+a,+b]);
  return new Response(source.subarray(+a,+b+1),{status:206,headers:{
   'Content-Range':'bytes '+a+'-'+b+'/'+source.length,ETag:'"strong"'}});
 };
 const {localSequence:index}=await localEntry('clip',signal);
 assert.equal(index.codec,codec);
 assert.ok(index.reader instanceof RangeFile);
 assert.equal(reads.length,2);
 assert.equal(index.frames[0].file,undefined);
 const payload=await index.reader.frame(1);
 assert.equal(payload.byteLength,256);
 assert.equal(new Uint8Array(payload)[0],42);
 assert.deepEqual(reads,[[0,7],[8,7+header.length],[2048,2303]]);
}
globalThis.fetch=async url=>new Response(await readFile(url));
console.log('PASS · v1–4 ranged index and frames, seek, trim, offset, loop on bar, pad fallback and 2×8s PCM');

await R.init();
const get=file=>readFile(new URL('../../ar/'+file,import.meta.url),'utf8').then(JSON.parse);
const actor={...(await get('content/catalog.json')).items[0],kind:'motion'};
const programme=await get('content/stages/celestial-pavilion/show.json');
const show=deriveBlueprint(programme);
show.tables.push({id:'table',position:[1,0,1],yaw:0,appear:0,dissolve:'end'});
const pet={id:'a',assetId:'shiba',behavior:'grabbable',tableId:'table',slot:{x:.1,z:.1,yaw:0},scale:1,appear:0,dissolve:'end'};
show.props.push(pet,{...pet,id:'b',behavior:'decor',slot:{x:-.14,z:.1,yaw:0},decorMotion:{floatAmp:.05,spinSpeed:.5}});
show.effects.forEach(f=>{f.enabled=f.type!=='lotus-relic';});
const counts={stage:0,cast:0,props:0,objects:0,audio:0};
const media={loadStage(){counts.stage++;},loadMotion(){return ++counts.cast;},readMotion(){return {duration:10};},
 releaseMotion(){},installShowAssets(){counts.props++;}};
const audio={loadMain(){counts.audio++;},loadStingers(){},setMix(){},releaseVenue(){},setSpace(){},pulse(){},
 updateListener(){},updateSnapCharge(){},stopCharge(){}};
const scene=new PremiereScene(R,[actor],{media,audio,preview:true,objects:await loadCatalog(),editor:true,
 load(...args){counts.objects++;return loadObject(...args);},loadTableAsset:loadDisplayTable,tableEntry:TABLE_ENTRY});
scene.reset('desktop');scene.setBlueprint(show);
await scene.selectStage(show.stage.id);
await scene.stageProps.install(show,signal);
await scene.previewPerformer(actor);
const d=scene.director;
d.playing=false;d.seek(13);
const next=async edit=>{
 const value=structuredClone(scene.blueprint);edit(value);
 await scene.applyBlueprint(value);
};
let now=0;
function render(){
 return scene.frame({time:now+=17,spaceId:'desktop',inputs:[],planes:[],viewerMatrix:translated(0,1.6,4.2)});
}
let state=render();
assert.equal(state.tables.length,1);assert.equal(state.instances.length,2);
assert.equal(scene.stageProps.bodies.size,1);assert.ok(state.instances[1].fixedPose);
assert.equal(scene.physics.instances.length,0);
assert.equal(scene.stageProps.floor.floor.halfExtents().x,6);
assert.deepEqual(scene.practice,[]);
assert.equal(scene.stageProps.floor.tops.size,1);
assert.deepEqual(counts,{stage:1,cast:1,props:1,objects:1,audio:1});
const groups={A:new Group(),C:new Group(),front:new Group(),back:new Group()};
const effects=createSpectacle(groups,programme.programme);
effects.update(state,'alpha-blend');
const mesh=groups.front.children[0];
let released=false;
mesh.geometry.addEventListener('dispose',()=>released=true);
await next(s=>{s.atmosphere.tint=[.88,.76,.9];s.effects[4].density=.7;s.cast[0].position[0]=.35;
 s.timeline.awakenAtSec=7;s.tables[0].yaw=Math.PI/2;s.props[0].scale=1.25;});
state=render();
effects.update(state,'alpha-blend');
assert.equal(scene.lastChange,'hot');assert.equal(state.clock.time,13);assert.equal(d.playing,false);
assert.equal(d.clock.line.firstDownbeatSec,7);
assert.equal(state.stageRoot.center[0],0);assert.equal(state.motions[0].transform.anchor.x,.58);
assert.deepEqual(state.stageState.grade.tint,[.88,.76,.9]);
assert.equal(groups.front.children[0],mesh);assert.equal(released,false);
const held=scene.stageProps.bodies.get('a');
assert.ok(Math.abs(held.home[2]-.9)<1e-5);
scene.command({action:'grab',propId:'a',position:held.home});
scene.command({action:'hold',position:[0,1.6,4.1]});
render();
assert.ok(Math.hypot(...Object.values(held.body.linvel()))<=32.001);
assert.ok(held.body.linvel().z>0);
scene.command({action:'throw'});scene.replay();
assert.ok(held.body.isSleeping());assert.equal(held.body.linvel().z,0);
assert.equal(held.state,'ready');
d.playing=false;d.seek(13);
await next(s=>{s.effects[4].motif='orbit';s.effects[1].enabled=s.effects[2].enabled=false;});
state=render();effects.update(state,'alpha-blend');
assert.ok(released);assert.equal(scene.lastChange,'spectacle');assert.notEqual(groups.front.children[0],mesh);
assert.ok(!scene.petal&&!state.interaction.petal);d.seek(1);render();assert.equal(scene.core,null);
assert.deepEqual(counts,{stage:1,cast:1,props:1,objects:1,audio:1});
d.seek(13);
await next(s=>{s.props[0].behavior='decor';});
assert.equal(scene.stageProps.bodies.size,0);
assert.equal(scene.lastChange,'props');assert.equal(counts.objects,1);
await next(s=>s.audio.offsetSec=-.5);
assert.equal(scene.lastChange,'audio');assert.equal(counts.audio,2);assert.equal(counts.stage,1);
const evaluate=level=>evaluateBlueprintAtTime(scene.blueprint,scene.compiled,13,{pico:true,level});
assert.equal(evaluate(2).effects['ambient-dust'].intensity,0);assert.equal(evaluate(3).props[1].opacity,0);
assert.equal(evaluate(0).props[1].position[1],.75);
effects.dispose();
assert.ok(Object.values(groups).every(group=>!group.children.length));
scene.dispose();
const ray={origin:[0,1,0],direction:[0,0,-1]};
assert.equal(nearestProp({ray},[{id:'far',position:[0,1,-2]},{id:'near',position:[0,1,-1]}]).propId,'near');
const quality=new AdaptiveQuality('?adaptive=on');
const overBudget={objectSplats:65000,overlayDrawCalls:2,objectSortMs:2};
let time=0;
for(;time<5400;time+=14)quality.tick({time,...overBudget});
assert.equal(quality.reason,'objects');
assert.equal(quality.level,1);
assert.equal(quality.effects.beams,true);
for(;time<13000;time+=14)quality.tick({time,...overBudget});
assert.equal(quality.level,2);
assert.equal(quality.effects.beams,false);
for(;time<24000;time+=14)quality.tick({time,...overBudget});
assert.equal(quality.thermalSource,'none');
console.log('PASS · Rapier floor, slots, decor, grip and replay, disabled targets, tier isolation and mesh disposal');
