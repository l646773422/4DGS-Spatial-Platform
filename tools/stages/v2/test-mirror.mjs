import assert from 'node:assert/strict';
import {mirrorView,MirrorSort,selectSubset,mirrorHeights,ActorOptics} from '../../../ar/xr/objects/stage/optics-v2.js';
import {modelMatrix,lookAt,multiply} from '../../../ar/gl-renderer.js';
import {point} from '../../../ar/spatial/math.js';
import {AdaptiveQuality} from '../../../ar/xr/objects/stage/quality.js';

let seed=23671;
const random=()=>((seed=(1664525*seed+1013904223)>>>0)/4294967296)*2-1;
const sort=new MirrorSort();
const error=(a,b)=>Math.max(...a.map((x,i)=>Math.abs(x-b[i])));
const cases=[];
for(const n of [1,33,4097,8192,100000,232000,401923]){
 const ids=Uint32Array.from({length:n},(_,i)=>i*3+2);
 const points=Float32Array.from({length:3*n},random);
 const subset=selectSubset(ids,points);
 assert.equal(subset.ids.length,Math.min(n,8192));
 assert.equal(new Set(subset.ids).size,subset.ids.length);
 const stable=new Uint32Array(subset.ids);
 const row={n,maxViewErrorMetres:0,maxBucketError:0};
 for(let i=0;i<16;i++){
  const h=mirrorHeights[i%2?'celestial-pavilion':'prism-nova'];
  const root=modelMatrix({x:random()*5,y:random(),z:random()*3},1,random()*Math.PI);
  const v=lookAt([random(),1.6+random(),3+random()],[0,.6,0]);
  const mirror=mirrorView(v,root,h);
  const mv=multiply(mirror.view,root);
  const p=[random(),random(),random()],expected=point(v,point(root,[p[0],2*h-p[1],p[2]]));
  const difference=error(point(mv,p),expected);
  row.maxViewErrorMetres=Math.max(row.maxViewErrorMetres,difference);
  assert.ok(difference<5e-6);
  const a=sort.sort(subset,mv).slice(0,stable.length);
  const b=sort.sort(subset,mv).slice(0,stable.length);
  assert.deepEqual(a,b);assert.deepEqual(subset.ids,stable);
  assert.deepEqual(a.slice().sort(),stable);
  const span=Math.abs(mv[2])*(subset.x1-subset.x0)+Math.abs(mv[6])*(subset.y1-subset.y0)+Math.abs(mv[10])*(subset.z1-subset.z0);
  const z=id=>points[id-2]*mv[2]+points[id-1]*mv[6]+points[id]*mv[10];
  for(let k=1;k<a.length;k++){
   const delta=z(a[k-1])-z(a[k]);
   assert.ok(delta<=span/4095+1e-7);
   row.maxBucketError=Math.max(row.maxBucketError,delta);
  }
 }
 cases.push(row);
}
// Identical depths must retain visible IDs, not the prior eye's ordering.
const same=selectSubset(new Uint32Array([83,2,45]),new Float32Array(9));
assert.deepEqual([...sort.sort(same,lookAt([0,0,3],[0,0,0])).slice(0,3)],[83,2,45]);
const motion=selectSubset(null,null,{count:2,posOpa:[0,0,-1,1,0,0,1,1],colorCenter:new Float32Array(8),velGate:[0,0,2,1,0,0,-2,1]});
for(const t of [0,1,0])assert.deepEqual([...sort.sort(motion,lookAt([0,0,3],[0,0,0]),t).slice(0,2)],t?[1,0]:[0,1]);
for(const [length,anchors,limit] of [[10,36000,10],[11,36000,4],[7,100000,4],[10,null,4]]){
 const o=new ActorOptics(null,{desktop:false});
 const actual=o.reserveAnchorLoop(Array.from({length},()=>({anchors})),{anchorCount:36000});
 assert.equal(actual,limit);
}
for(const mask of [0,1,2,3,4,5,6,7]){
 const keys=['reflection','coreDepth','detailPbr'];
 const quality=new AdaptiveQuality('?'+keys.map((x,k)=>x+'='+((mask>>k)&1)).join('&'));
 const cfg=quality.updateOptics({enabled:true,desktop:false,accumulation:'float'});
 assert.ok(Object.isFrozen(cfg));
 for(const [k,key] of keys.entries()){
  const on=!!(mask&(1<<k));
  assert.equal(cfg[key],key==='detailPbr'?Number(on):on);
 }
 assert.equal(cfg.normalMaps,!!(mask&4));
 assert.equal(quality.updateOptics({enabled:true,accumulation:'direct'}).coreDepth,false);
 assert.equal(quality.updateOptics({enabled:true,accumulation:'float',gpuMs:10.51}).coreDepth,false);
 quality.lockThermal();
 assert.ok(Object.values(quality.updateOptics({enabled:true,accumulation:'float'})).every(v=>!v));
}
console.log(JSON.stringify({transforms:112,flags:8,cases},null,2));
