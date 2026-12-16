const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const context=vm.createContext({performance});
vm.runInContext('const modules={};\n'+fs.readFileSync('src/frame-sort.js','utf8')+'\nglobalThis.testSort=modules["frame-sort"];',context);
const {sortPositiveDepths,FTFrameSorter}=context.testSort;
let seed=123;
const random=()=>{seed=(1664525*seed+1013904223)>>>0;return seed/2**32;};
const depths=Float32Array.from({length:10000},()=>random()*200-100);
depths[0]=0;depths[1]=-0;depths[2]=1e-30;depths[3]=-1e-30;
const ids=Uint32Array.from({length:depths.length},(_,i)=>i),scratch={};
const sorted=sortPositiveDepths(ids,depths,ids.length,scratch);
assert.equal(new Set(sorted.ids).size,ids.length);
for(let i=1;i<sorted.depths.length;i++)assert.ok(sorted.depths[i-1]>=sorted.depths[i]);
const allocated=scratch.a;sortPositiveDepths(ids,depths,100,scratch);assert.equal(scratch.a,allocated);

// Mixture of short-lived moving tracks and stationary points. Every point
// visible within the GPU lookahead must be included in the asynchronous order.
const n=500,points=new Float32Array(n*10),scale=[1,1,1],camera={back:[0,0,1],eye:[0,0,3]};
for(let i=0;i<n;i++){
 const d=i*10;
 points.set([random(),random(),random()*4-2,i%5?random()-.5:0,0,0,random()*2,.003+random()*.08,.05+random()*.9,i%7?0:1],d);
}
const sorter=new FTFrameSorter(points,camera,scale,null,[0,2],.25),bins=sorter.bins;
for(let j=0;j<=40;j++){
 const time=j*.05,order=sorter.sort(time),included=new Set(order);
 let prior=Infinity;
 for(const id of order){
  const d=id*10,z=-(points[d+2]+points[d+5]*(time-points[d+6]));
  assert.ok(z<=prior+1e-6);prior=z;
 }
 for(let k=0;k<=10;k++){
  const display=time-.25+k*.05;
  for(let id=0;id<n;id++){
   const d=id*10,dt=(display-points[d+6])/points[d+7],alpha=points[d+8]*(points[d+9]+(1-points[d+9])*Math.exp(-.5*dt*dt));
   if(alpha>=1/255)assert.ok(included.has(id),`Missing visible point ${id} at ${display}`);
  }
 }
}
const builds=sorter.stats.cameraBuilds;
sorter.updateCamera({...camera,eye:[100,5,-10]});assert.equal(sorter.stats.cameraBuilds,builds);
sorter.updateCamera({...camera,back:[1,0,0]});assert.equal(sorter.stats.cameraBuilds,builds+1);assert.equal(sorter.bins,bins);
assert.equal(sorter.sort(1,true).length,n);
console.log('PASS: signed float radix order, scratch reuse, temporal lookahead, arbitrary seek coverage, camera cache');
