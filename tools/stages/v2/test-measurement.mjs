import assert from 'node:assert/strict';
import {XRMeasurement} from '../../../ar/xr/premiere/measurement.js';

const meter=new XRMeasurement(),session={sessionMode:'immersive-ar',environmentBlendMode:'alpha-blend',
 framebuffer:{width:3000,height:1500},eyes:['left','right'],errors:[]};
const clock={time:0,playing:true};
const scene={stageStatus:'ready',stageConfig:{id:'celestial-pavilion'},snapshot:{clock},
 director:{clock:{line:{dissolveAtSec:26.2}},adaptive:{opticsV2:{reflection:true},level:0}},
 audio:{ledger:{peak:12e6}}};
const renderer={showSplats:14770,overlayDrawCalls:2,propLayer:{sorts:1,sortMs:.7},qualityTimer:{supported:true},
 stage:{box:{widgets:{stats:{draws:6,triangles:1756}}}},
 diagnosticsSnapshot:()=>({ledger:{trackedBytes:99e6,loadPeakEstimate:122e6}})};
let t=0;
for(let i=0;i<=400;i++){
 clock.time=i<100?i*.08:11;
 scene.venueChange=i>=200&&i<220;
 if(i===220)scene.stageConfig.id='prism-nova';
 if(i===300)clock.playing=false;
 if(i===310)clock.playing=true;
 if(i%2===0)renderer.qualityTimer.sample={ms:i===56?16:10,epoch:1};
 renderer.propLayer.sortMs=i===50?2.1:.7;
 meter.tick(t,i<5||i===145?0:2,scene,renderer);
 t+=(i>=185&&i<220)?55:1000/72;
 if(i===203)t+=900;
}
const result=meter.report(session);
assert.equal(result.full.count,400);
assert.equal(result.frames,401);
assert.equal(result.stereo,395);
assert.ok(result.full.max>954);
assert.equal(result.full.p95,55);
assert.equal(result.steady.count,44+53+79+90);
assert.equal(result.steady.p95,55);
assert.equal(result.steady.over13_89,14);
assert.equal(result.peakGpu,99e6);
assert.equal(result.peakPcm,12e6);
assert.equal(Object.keys(result.venues).length,2);
assert.equal(result.gpuTime.samples,201);
assert.equal(result.gpuTime.p95Ms,10);
assert.equal(result.gpuTime.peakMs,16);
assert.equal(result.picoBudget.maxObjectSplats,14770);
assert.equal(result.picoBudget.maxWidgetDrawsPerEye,6);
assert.equal(result.picoBudget.maxWidgetTrianglesPerEye,1756);
assert.equal(result.picoBudget.maxOverlayDrawsPerEye,2);
assert.equal(result.picoBudget.maxSortsPerFrame,1);
assert.equal(result.picoBudget.sortP95Ms,.7);
assert.equal(result.picoBudget.sortSamples,375);
const short=new XRMeasurement();
clock.time=2;
scene.director.clock.line={openingDuration:1,dissolveAtSec:4};
renderer.propLayer.sorts=0;
for(const stamp of [0,13,26])short.tick(stamp,2,scene,renderer);
const reduced=short.report(session);
assert.equal(reduced.steady.count,2);
assert.equal(reduced.picoBudget.sortP95Ms,null);
assert.equal(reduced.gpuTime.samples,1);
console.log(result);

