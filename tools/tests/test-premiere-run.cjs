'use strict';
const assert=require('node:assert/strict');
const {summarize}=require('../stages/v2/read-premiere-run.cjs');

const packet=(runId,seq,wallMs,extra={})=>({app:'premiere',schemaVersion:2,kind:'xr-crash-log',runId,seq,wallMs,
 context:{started:{wallMs:runId==='old'?10:20},showId:'test'},
 frameRing:{columns:['frameId','targetFrame','drawnFrame'],rows:[[110,48,17],[111,49,17]]},...extra});
const marker=packet('old',4,70,{trigger:'survival',context:undefined,point:{delaySec:5,wallMs:70}});
const released=packet('old',3,30,{trigger:'released',stopReason:'frame-errors',firstFatal:{message:'first',frameId:110},
 released:{wallMs:30},survival:[{delaySec:1}],checkpoints:[{tag:'actor-stall',frameId:109}]});
const rows=[marker,packet('new',1,20),released,marker,packet('old',2,24),
 packet('other',1,90,{app:'objects'}),{kind:'xr-crash-log',schemaVersion:1}];
const latest=summarize(rows);
assert.equal(latest.runId,'new','a late survival marker cannot select an older run');
assert.equal(latest.stopReason,null);
assert.equal(latest.status,'incomplete');
assert.equal(latest.firstFatal,null);
const result=summarize(rows,{run:'old',frames:true});
assert.equal(result.status,'fatal');
assert.deepEqual(result.survival.map(p=>p.delaySec),[1,5]);
assert.equal(result.firstFatal.message,'first');
assert.deepEqual(result.firstFailedFrame,{frameId:110,targetFrame:48,drawnFrame:17});
assert.equal(result.frames.length,2);
assert.equal(result.checkpoints[0].tag,'actor-stall');
const marked=summarize([packet('mark',1,50,{breadcrumbs:[{tag:'playback-action',data:{action:'plaque-ignite'}}],
 snapshot:{renderer:{modelQuality:'high',actorScale:1,adaptive:{level:0},motions:[{float:false}]}}})]);
assert.deepEqual(marked.quality,{modelQuality:'high',actorScale:1,adaptiveLevel:0,floatAccum:false});
const layer={layerAntialias:false,fixedFoveation:{supported:true,actual:.5}};
const xr=summarize([packet('xr',1,80,{snapshot:{...layer,renderer:{floatAccum:true}}})]);
assert.equal(xr.quality.floatAccum,true);
assert.equal(xr.quality.layerAntialias,false);
assert.deepEqual(xr.quality.fixedFoveation,layer.fixedFoveation);
assert.equal(marked.actions[0].data.action,'plaque-ignite');
assert.throws(()=>summarize(rows,{show:'missing'}),/没有匹配/);
assert.throws(()=>summarize([marker]),/没有匹配/);
assert.equal(summarize([packet('new',2,30,{stopReason:'native-end',released:{wallMs:30}})]).status,'native-end');
assert.equal(summarize([packet('new',2,30,{stopReason:'user-exit',released:{wallMs:30}})]).status,'released');
console.log('PASS: run isolation, unconfirmed stops, stereo frame decoding, survival deduplication');
