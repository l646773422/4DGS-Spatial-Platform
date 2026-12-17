import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fitSogFloor,contactPatches} from '../../ar/sog-floor.js';
import {actorTransform} from '../../ar/actor.js';
import {createGrounding} from '../../ar/xr/objects/stage/grounding.js';
import {classifyChange} from '../../ar/xr/show-blueprint.js';

const {parseSogQuantizedFrame}=createRequire(import.meta.url)('../../ar/ply-sequence-worker.js');
function crop(body){
 const count=body+3,offset=48+4096,buffer=new ArrayBuffer(offset+count*20);
 new Uint32Array(buffer,0,2).set([0x32474f53,count]);
 new Float32Array(buffer,28,3).fill(1);
 new Float32Array(buffer,48,4)[3]=.8;
 const labels=new Uint16Array(buffer,offset,count*4);
 labels.set([4096,4096,4096,0,65535,65535,65535,0,65535,0,0,0],body*4);
 return buffer;
}
const source=crop(1024),bytes=source.slice(0);
const original=parseSogQuantizedFrame(source);
const clean=parseSogQuantizedFrame(source,undefined,false,true);
assert.equal(original.visibleCount,1027);
assert.equal(clean.count,original.count);
assert.equal(clean.visibleCount,1025);
assert.equal(clean.visibleIds.at(-1),1024);
assert.equal(clean.sortPositions.length,clean.visibleCount*3);
assert.equal(clean.order.length,clean.visibleCount);
assert.equal(Math.max(...clean.order),1024);
assert.deepEqual(source,bytes);
assert.equal(parseSogQuantizedFrame(crop(30),undefined,false,true).visibleCount,33);
const cast={'cast':[{id:'solo'}],effects:[],props:[],tables:[]};
const cleaned=structuredClone(cast);
cleaned.cast[0]['x-filter-isolated-splats']=true;
assert.equal(classifyChange(cast,cleaned),'actor');

const sequence={codec:'sog-quantized'};
function sample(sign,sole=.01,count=240){
 const xyz=[],ids=[],sh0=[];
 function add(x,y,z,solid=true){
  ids.push(ids.length);
  xyz.push(x,y*sign,z);
  sh0.push(0,0,0,solid?1:0);
 }
 for(let i=0;i<20000;i++)add(.04,.15+i/13334,.02);
 for(let i=0;i<count;i++){
  const x=(i%17-8)*.003;
  add(-.15+x,sole+(i%23)*.0003,.08);
  add(.08+x,sole+(i%21)*.0003,-.2);
  add(.17+x,-.009,.19,false);
 }
 add(.02,-.47,.1);
 return {calibration:{pivot:[0,sign*.044,0],referenceHeight:1.6,
  sourceUp:[0,sign,0],sourceRight:[1,0,0],sourceFront:[0,0,sign]},
  visibleIds:Uint32Array.from(ids),sortPositions:Float32Array.from(xyz),sh0:Uint8Array.from(sh0),
  lut:Float32Array.of(0,0,0,0,0,0,0,.9)};
}
const near=(x,y,e=.001)=>assert.ok(Math.abs(x-y)<e,x+' vs '+y);
for(const sign of [-1,1]){
 const frames=[sample(sign),sample(sign,.0107)];
 const config=fitSogFloor(sequence,frames);
 near(config.pivot[1],sign*.01);
 near(config.referenceHeight,1.634);
 near(frames[0].calibration.pivot[1],sign*.044);
 const patches=contactPatches(frames[0],config);
 assert.equal(patches.length,2);
 const sorted=patches.slice().sort((a,b)=>a.x-b.x);
 near(sorted[0].x,-.15,.009);near(sorted[0].z,.08);
 near(sorted[1].x,.08,.009);near(sorted[1].z,-.2);
 assert.deepEqual(contactPatches(sample(sign,.1),config),[]);
 const ground=createGrounding({id:'neon-arena'});
 const pose={anchor:{x:.9,y:.1,z:-1.3},height:config.referenceHeight,yaw:.42};
 const scene={stageRoot:{center:[.9,.1,-1.3],yaw:.42},stageState:{id:'neon-arena',light:1,reveal:1},
  display:{phase:'visible',progress:1}};
 const model=actorTransform(config,pose.anchor,pose.height,pose.yaw);
 ground.apply(scene,{config},{model,local:0,time:0,contactPatches:sorted},{transform:pose});
 const {uContactLeft:l,uContactRight:r}=ground.uniforms;
 near(l.value[0],-.15,.009);near(l.value[1],sign*.08);
 near(r.value[0],.08,.009);near(r.value[1],-sign*.2);
 assert.ok(l.value[2]>.4&&r.value[2]>.4);
 ground.reset();near(l.value[2],0);near(r.value[2],0);
 assert.equal(fitSogFloor(sequence,[frames[0]]),null);
 assert.equal(fitSogFloor(sequence,[frames[0],sample(sign,.03)]),null);
 assert.equal(fitSogFloor(sequence,[frames[0],sample(sign,.01,2)]),null);
 assert.equal(fitSogFloor({...sequence,actorCalibration:config},frames),null);
 assert.equal(fitSogFloor({codec:'ply'},frames),null);
}
console.log('PASS · SOG floor consensus, both Y axes, outliers, airborne frames, overrides and stage-local contact shadows');
