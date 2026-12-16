import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compileCueSheet,deriveBlueprint,evaluateBlueprintAtTime} from '../../ar/xr/show-blueprint.js';
import {sampleCue} from '../../ar/xr/premiere/transport.js';

import {XRVirtualHands} from '../../ar/xr/objects/virtual-hand.js';
import {XRMeasurement,measureSegment} from '../../ar/xr/premiere/measurement.js';
import {AdaptiveQuality} from '../../ar/xr/objects/stage/quality.js';

const doc=id=>JSON.parse(readFileSync(new URL('../../ar/content/stages/'+id+'/show.json',import.meta.url)));
const show=deriveBlueprint(doc('celestial-pavilion'));
const sheet=compileCueSheet(show);
const at=(t,ignitedAt)=>evaluateBlueprintAtTime(show,sheet,t,{ignitedAt});
assert.equal(sheet.line.coreUntilSec,3.45);
assert.equal(at(3.45).effects['star-core'].intensity,1);
for(const start of [undefined,2,3.4,3.45]){
 const launch=start??3.45,end=Math.min(4.5,launch+1.2);
 for(let k=0;k<=100;k++){
  const t=launch+(end-launch)*k/100,view=at(t,start);
  assert.ok(view.effects['star-core'].intensity>.99);
  assert.ok(Math.abs(view.flight.progress-k/100)<1e-6);
  assert.equal(view.flight.interactive,false);
  assert.equal(view.flight.landing,end);
 }
 assert.ok(at(end+.1,start).flight.ripple>0);
 assert.equal(at(6,start).flight,null);
 assert.equal(sampleCue(sheet.line,6).actorFx,'awaken');
}
assert.equal(at(4.5).statueSweep,0);
assert.equal(at(5.25).statueSweep,.5);
assert.equal(at(6).statueSweep,1);
assert.ok(at(3.449).flight.interactive);
assert.equal(at(1).flight.progress,0);
const silent=structuredClone(show);
silent.effects.find(f=>f.type==='star-core').enabled=false;
const off=compileCueSheet(silent);
assert.equal(off.interactions.allowIgnite,false);
assert.equal(evaluateBlueprintAtTime(silent,off,5).statueSweep,1);
for(const t of [1,3.45,4,4.5,5])assert.equal(evaluateBlueprintAtTime(silent,off,t).flight,null);
console.log('PASS · uninterrupted star flight, input cutoff, ripple and disabled effect');

const hands=new XRVirtualHands(null);
hands.active.push({});
hands.setSkin('ghost');
assert.equal(hands.draw({}),false,'never issue an opaque depth pass for a ghost');
hands.setSkin('frosted');
assert.equal(hands.draw({},true),false,'never duplicate the legacy pass');

const adaptive=new AdaptiveQuality('?reflection=auto');
const optics=()=>adaptive.updateOptics({enabled:true}).reflection;
assert.equal(optics(),false);
adaptive.window={gpuSamples:4,gpuP95Ms:9,meanHz:72,p95Ms:13.89,callbackHz:72};
assert.equal(optics(),true);
for(const [k,value] of Object.entries({gpuSamples:0,gpuP95Ms:11,p95Ms:17,callbackHz:90})){
 const before=adaptive.window[k];adaptive.window[k]=value;
 assert.equal(optics(),false);adaptive.window[k]=before;
}
adaptive.lockThermal();assert.equal(optics(),false);

const measurement=new XRMeasurement(),session={errors:[],refreshHz:90};
const scene={snapshot:{clock:{time:0,playing:true}},stageConfig:{id:'celestial-pavilion'},
 stageStatus:'ready',director:{adaptive:{}},audio:{ledger:{peak:0}}};
const renderer={qualityTimer:{supported:true},diagnosticsSnapshot:()=>({ledger:{trackedBytes:0,loadPeakEstimate:0}})};
let stamp=0;
for(const [key,time] of [['prepare',0],['intro',2],['opening',.3],['awaken',6],['release',16],['finale',26.2]]){
 const clock=scene.snapshot.clock={time,playing:true,openingTime:key==='intro'?time:null};
 scene.stageStatus=key==='prepare'?'loading':'ready';
 assert.equal(measureSegment(clock,key==='prepare'),key);
 for(const eyes of [2,2,1]){
  if(eyes===1)session.errors.push({name:'diagnostic',stage:key});
  measurement.tick(stamp+=12,eyes,scene,renderer,true,session);
 }
 renderer.qualityTimer.sample={ms:5,epoch:1,segment:key};
}
scene.snapshot.clock={time:28,ended:true,playing:false};
measurement.tick(stamp+200,2,scene,renderer,true,session);
const report=measurement.report(session);
assert.equal(report.refreshHz,90);
for(const part of Object.values(report.segments)){
 assert.equal(part.frames,3);
 assert.equal(part.stereo,2);
 assert.equal(part.incompleteEyes,1);
 assert.equal(part.max,12);
 assert.equal(part.p95,12);
 assert.equal(part.p99,12);
 assert.equal(part.errors,1);
 assert.equal(part.gpu.samples,1);
 assert.equal(part.gpu.p95Ms,5);
}
const warm=new XRMeasurement();
scene.stageStatus='loading';
for(const t of [0,490.7,501.81,513.81,764.12])warm.tick(t,2,scene,renderer);
const prep=warm.report({errors:[]}).segments.prepare;
assert.equal(prep.p95,490.7);
assert.equal(prep.p99,490.7);
assert.equal(prep.over11_11,3);
assert.equal(prep.over13_89,2);
for(let i=1;i<=4100;i++)warm.tick(764.12+300*i,2,scene,renderer);
const long=warm.report({errors:[]});
assert.equal(long.segments.prepare.p99,'>=250');
assert.equal(long.segments.prepare.max,490.7);
console.log('PASS · hands, opt-in mirror, segment tails, delayed GPU and errors');
