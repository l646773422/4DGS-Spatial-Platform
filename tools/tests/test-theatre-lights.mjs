import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {deriveBlueprint,validateShowBlueprint,compileCueSheet,evaluateBlueprintAtTime} from '../../ar/xr/show-blueprint.js';
import {ShowTransport,sampleCue} from '../../ar/xr/premiere/transport.js';
import {entryLighting,arrivalOpacity} from '../../ar/xr/premiere/entrance.js';
import {lighting,directStage} from '../../ar/xr/premiere/score.js';
import {ProgrammeReader} from '../../ar/xr/premiere/programme-track.js';
import {WindowTrack} from '../../ar/xr/premiere/window-track.js';
import {actionsAt} from '../../ar/xr/show-motion.js';
import {viewingZone} from '../../ar/xr/premiere/viewing-zone.js';

// Exercise a translated and rotated StageRoot, including the direction of
// the return marker after turning away from the performer.
const root={center:[5,.1,-2],yaw:Math.PI/2};
function position(x=0,y=1.55,z=4.2,yaw=0){
 const m=new Float32Array(16);
 m[8]=Math.sin(root.yaw+yaw);m[10]=Math.cos(root.yaw+yaw);
 m[12]=5+z;m[13]=.1+y;m[14]=-2-x;
 return viewingZone(root,m);
}
assert.ok(!position().outside&&!position(1.35).outside&&!position(-1.35).outside);
assert.ok(!position(0,.85).outside&&!position(0,2.2).outside);
assert.ok(position(1.36).outside&&position(0,.84).outside&&position(0,2.21).outside);
assert.ok(position(0,1.55,2.2).outside&&position(0,1.55,5.56).outside);
assert.ok(Math.cos(position(1.6).arrow)<-.999&&Math.cos(position(1.6,1.55,4.2,Math.PI).arrow)>.999);
assert.ok(Math.sin(position(0,1.55,5.8).arrow)>.999&&Math.sin(position(0,1.55,2.6).arrow)<-.999);
assert.equal(viewingZone(null,null),null);

const base=deriveBlueprint(JSON.parse(readFileSync(new URL('../../ar/content/stages/celestial-pavilion/show.json',import.meta.url))));
const show={...base,opening:{enabled:true,startMode:'interactive',variant:'antigravity'},
 entryMode:'theatre-lights',timeline:{...base.timeline,continuous:true},audio:{...base.audio,fit:'loop'}};
assert.deepEqual(validateShowBlueprint(show).errors,[]);
assert.ok(!validateShowBlueprint({...show,timeline:{...show.timeline,continuous:1}}).ok);
const compiled=compileCueSheet(show),{line}=compiled;
assert.deepEqual([line.awakenAtSec,line.transitionSec,line.duration],[18,16.75,40]);
assert.equal(line.introVariant,'antigravity');
for(const [variant,duration] of [['default',20],['codex',24],['codebuddy',24]]){
 const other=compileCueSheet({...show,opening:{...show.opening,variant}}).line;
 assert.deepEqual([other.introVariant,other.introDuration],[variant,duration]);
}
assert.equal(compiled.interactions.allowPetalPick,false);
assert.equal(compiled.interactions.allowIgnite,false);
const action={...show.actionCues[0],actorClipTime:0,duration:.4};
for(const take of ['first','second']){
 const cues={...compiled,actionCues:[{...action,take}]};
 for(let i=0;i<6;i++){
  const hit=actionsAt(cues,line.awakenAtSec+i*7.5+.1,{clipLength:7.5});
  assert.equal(!!hit[action.kind],i%2===0?take==='first':take==='second');
 }
}
const scene={blueprint:show,intro:{reducedMotion:false}};
function stage(t){
 const clock={time:t,...sampleCue(line,t)};
 const lit=entryLighting(lighting(clock,{line},scene),line,clock,null);
 return directStage({...lit,house:1},evaluateBlueprintAtTime(show,compiled,t),clock,null,false);
}
assert.equal(arrivalOpacity(line,17.99),0);
assert.equal(arrivalOpacity(line,18),1);
assert.deepEqual(stage(18).theatreCues,[0,0,0,0]);
assert.equal(stage(18).light,0);
assert.equal(stage(18).grade.exposure,0);
for(const [age,group] of [[.8,0],[1.7,1],[2.4,2],[3.4,3]]){
 const {theatreCues:weights,built,grade}=stage(18+age);
 assert.equal(built,1);assert.ok(grade.exposure>0);
 assert.ok(weights[group]>0&&weights[group]<1);
 assert.ok(weights.slice(0,group).every(v=>v===1));
 assert.ok(weights.slice(group+1).every(v=>v===0));
}
for(const t of [21.8,28,29.7,38.5,40,55,75,36001.2]){
 const s=stage(t);
 assert.deepEqual(s.theatreCues,[1,1,1,1]);
 assert.equal(s.hold,0);assert.equal(s.grade.exposure,.92);
 assert.equal(s.built,1);
 const cue=sampleCue(line,t,7.5);
 assert.equal(cue.actorClipTime,(t-line.awakenAtSec)%7.5);
 assert.equal(cue.ended,false);assert.equal(cue.actorFx,null);assert.equal(cue.hold,false);
 assert.equal(cue.openingTime,null);
 assert.ok(evaluateBlueprintAtTime(show,compiled,t).effects['follow-shaft'].intensity>0);
}
const transport=new ShowTransport(null,line);
const tick=t=>transport.tick({time:t*1000});
tick(0);assert.equal(tick(75).time,75);
assert.equal(transport.ended,false);
assert.equal(tick(76).actorClipTime,8);
assert.ok(transport.trigger({kind:'wave',side:'left'}));
assert.equal(tick(76.5).events.length,1);
transport.pause();assert.equal(tick(90).time,76.5);
transport.resume();tick(91);assert.equal(tick(92).time,77.5);
transport.seek(175);assert.equal(tick(93).actorClipTime,7);
transport.preview(10);assert.equal(tick(94).openingTime,10);
transport.commitPreview(55);assert.equal(tick(95).actorClipTime,7);
transport.replay();assert.equal(tick(96).openingTime,0);
const short=compileCueSheet(base).line;
transport.select(short);
assert.equal(tick(97).actorFx,'gather');
assert.equal(tick(124).actorFx,'dissolve');
assert.equal(tick(127).ended,true);
transport.dispose();

// Sound must continue past the finite authored score. The prelude and transition play once.
const hz=48000;
const buffer=(length,sample=0)=>{
 const channels=Array.from({length:2},()=>new Float32Array(length).fill(sample));
 return {length,duration:length/hz,getChannelData:i=>channels[i]};
};
const main=buffer(28*hz,.25);
const intro=buffer(line.introDuration*hz,-.125);
const reader=new ProgrammeReader({main:{buffer:main},intro:{buffer:intro}},line,show.audio);
const audio={ctx:{createBuffer:(_,n)=>buffer(n)},checkBudget(){}};
const stream=new WindowTrack(audio,reader,{...line,fillToEnd:true});
for(const block of [0,3,5,6,9,45]){
 await stream.fill(block);
 const data=stream.blocks.get(block)?.getChannelData(0);
 assert.equal(data?.length,8*hz);
 assert.equal(data[hz],block===0?Math.fround(-.125*.85):.25);
 if(block===5)assert.equal(data[6*hz],.25);
 stream.blocks.clear();
}
stream.dispose();

// Use distinct musical phrases with a silent freeze bar. A sustained first
// note or a replay of the silent bar would both fail the transition checks.
for(let channel=0;channel<2;channel++){
 const data=main.getChannelData(channel);
 data.fill(0);data.fill(.25,6*hz,16*hz);data.fill(-.375,18*hz);
 data.fill(.25,5.5*hz,6*hz);data.fill(-.375,17.5*hz,18*hz);
}
for(const [t,from,to] of [[28,.25,-.375],[38,-.375,.25],[48,.25,-.375],[358,-.375,.25]]){
 const block=buffer(hz);
 await reader.render(block,(t-.5)*hz,new AbortController().signal);
 const left=block.getChannelData(0);
 assert.equal(left[0],from);assert.equal(left[hz/2],to);
 assert.ok(Math.abs(left[hz/2-1]-left[hz/2])<1e-6);
}
// Both a cached short loop and a streamed local track have arbitrary PCM
// cut points. Test a discontinuity that would click without the seam ramp.
for(const samples of [6000,48000]){
 const pcm=new Int16Array(samples*2);
 for(let i=0;i<samples;i++){
  pcm[i*2]=i<samples/2?8192:-8192;
  pcm[i*2+1]=-pcm[i*2];
 }
 const local={reader:{size:pcm.byteLength,async read(offset,n){
  assert.ok(n<=96000&&offset+n<=pcm.byteLength);
  return new Uint8Array(pcm.buffer,offset,n);
 }}};
 const stream=new ProgrammeReader({main:local},line,show.audio);
 const seam=buffer(2048);
 await stream.render(seam,line.introDuration*hz+samples*128-1024,new AbortController().signal);
 for(let i=0;i<2;i++){
  const data=seam.getChannelData(i);
  assert.equal(data[1023],data[1024]);assert.equal(data[1250],i?-.25:.25);
  for(let j=1024;j<1250;j++)assert.ok(Math.abs(data[j]-data[j-1])<.003);
 }
}
console.log('PASS · four light cues, viewing zone, native takes, stage and PCM loop seams, short finale');
