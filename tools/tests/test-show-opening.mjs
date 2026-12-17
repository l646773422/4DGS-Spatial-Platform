import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compileCueSheet,deriveBlueprint,evaluateBlueprintAtTime,validateShowBlueprint,classifyChange} from '../../ar/xr/show-blueprint.js';
import {sampleCue,ShowTransport} from '../../ar/xr/premiere/transport.js';

import {ProgrammeReader} from '../../ar/xr/premiere/programme-track.js';
import {WindowTrack} from '../../ar/xr/premiere/window-track.js';

const base=deriveBlueprint(JSON.parse(readFileSync(new URL('../../ar/content/stages/celestial-pavilion/show.json',import.meta.url))));
const show={...base,opening:{enabled:true,pages:[{title:'水月',body:'长袖映月'}]}};
const short=compileCueSheet(base),sheet=compileCueSheet(show);
assert.equal(short.line.duration,28);
assert.equal(sheet.line.duration,42);
assert.equal(sheet.line.awakenAtSec,20);
assert.equal(sheet.line.firstDownbeatSec,20);
assert.equal(sheet.line.releaseAtSec,32);
assert.equal(sheet.line.freezeAtSec,30);
assert.ok(!sheet.interactions.allowIgnite);
assert.equal(classifyChange(base,show),'stage');
assert.ok(validateShowBlueprint(show).ok);
for(let i=0;i<20*60;i++){
 const t=i/60,frame=evaluateBlueprintAtTime(show,sheet,t);
 assert.equal(frame.flight,null);assert.equal(frame.effects['star-core'].intensity,0);
 assert.ok(!Object.values(frame.effects).some(e=>e.intensity));
 assert.equal(sampleCue(sheet.line,t).actorClipTime,0);
}
for(const t of [20,20.7,22.3,30,31.9,32,32.7,34.3,40.2,42]){
 const a=evaluateBlueprintAtTime(show,sheet,t),b=evaluateBlueprintAtTime(base,short,t-14);
 assert.ok(Math.abs(a.lightIntensity-b.lightIntensity)<1e-12);
 assert.ok(Math.abs(a.effects['particle-swarm'].density-b.effects['particle-swarm'].density)<1e-12);
 assert.ok(Math.abs(sampleCue(sheet.line,t).actorClipTime-sampleCue(short.line,t-14).actorClipTime)<1e-12);
}
const clock=new ShowTransport(null,sheet.line);
const tick=t=>clock.tick({time:t*1000});
tick(0);assert.equal(tick(10).openingTime,10);
assert.equal(tick(20).openingTime,null);assert.equal(tick(20).scoreTimeMain,6);
clock.preview(3.8);assert.equal(tick(21).openingTime,3.8);
clock.commitPreview(20);assert.equal(tick(22).actorClipTime,0);
for(const [field,value] of [['logo','../bad'],['artist',{radar:[1,2]}],['artist',{tags:['A'.repeat(123)]}],['pages',[{image:'x.png'}]]]){
 const opening={...show.opening,[field]:value};
 assert.ok(!validateShowBlueprint({...show,opening}).ok);
}
for(const mode of ['blackout-drop','spotlight-reveal','wormhole-arrive']){
 const alt={...base,entryMode:mode};
 const cut=compileCueSheet(alt);
 assert.equal(cut.line.entryMode,mode);
 assert.ok(!cut.interactions.allowIgnite);
 assert.equal(evaluateBlueprintAtTime(alt,cut,1).flight,null);
}
console.log('PASS · optional 20 s prologue, skip and seek, no repeated star, preserved main cue offsets');

const frames=48000;
function signalTrack(hz,seconds){
 return {meta:{firstDownbeatSec:0},reader:{size:frames*seconds*4,abort(){},async read(start,n){
  assert.ok(n<=frames*2);assert.ok(start+n<=this.size);
  const bytes=new Uint8Array(n),view=new DataView(bytes.buffer);
  for(let i=0;i<n;i+=4){
   const v=Math.round(8000*Math.sin(2*Math.PI*hz*(start+i)/(4*frames)));
   view.setInt16(i,v,true);view.setInt16(i+2,-v,true);
  }
  return bytes;
 }}};
}
const tracks={intro:signalTrack(150,20),cue:signalTrack(750,2),main:signalTrack(310,28)};
const reader=new ProgrammeReader(tracks,sheet.line,base.audio);
const ctx={createBuffer(ch,length){
 const data=[new Float32Array(length),new Float32Array(length)];
 return {length,duration:length/frames,getChannelData:i=>data[i]};
}};
const stream=new WindowTrack({ctx,checkBudget(){}},reader,{duration:42,fillToEnd:true});
await stream.prime(new AbortController().signal);
assert.equal(stream.bytes,6144000);
function frequency(t){
 const i=Math.floor(t/8),k=Math.round((t-i*8)*frames);
 const block=stream.blocks.get(i),left=block.getChannelData(0),right=block.getChannelData(1);
 let n=0;
 for(let j=k+1;j<k+frames/5;j++){
  if(left[j-1]<=0&&left[j]>0)n++;
  assert.ok(Math.abs(left[j]+right[j])<1e-6);
 }
 return n*5;
}
assert.ok(Math.abs(frequency(1)-150)<=5,1);
await stream.fill(2);
for(const [t,hz] of [[18.2,150],[19.0,750],[20,310]])assert.ok(Math.abs(frequency(t)-hz)<=5,t);
stream.dispose();
assert.equal(stream.bytes,0);
const silence=new ProgrammeReader({},sheet.line,{...base.audio,introTrack:{kind:'none'}});
const block=ctx.createBuffer(2,frames);
await silence.render(block,0,new AbortController().signal);
assert.ok(!block.getChannelData(0).some(Boolean));
const synth=new ProgrammeReader({},sheet.line,base.audio);
await synth.render(block,frames,new AbortController().signal);
assert.ok(block.getChannelData(0).some(Boolean));
console.log('PASS · one shared pair of stereo windows, three frequencies, explicit silence and fallback');
