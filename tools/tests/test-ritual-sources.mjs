import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Vector4} from '../../ar/vendor/three/build/three.module.min.js';
import {openLibrary,readLibrary,isOriginalShow} from '../../ar/xr/show-library.js';
import {STAGES,compileCueSheet} from '../../ar/xr/show-blueprint.js';
import {ritualStage,writeRitual} from '../../ar/xr/objects/stage/opening-rituals.js';

const originalFetch=globalThis.fetch;
try{
 globalThis.fetch=async(url,opts)=>new Response(opts.method==='HEAD'?null:await readFile(url));
 const lib=await openLibrary();
 assert.equal(lib.dynamic,false);
 const output=new Vector4(),zero=[0,0,0,0];
 for(const id of Object.keys(STAGES)){
  const {show}=await lib.get(id),{line}=compileCueSheet(show);
  assert.equal(isOriginalShow(lib,show),true);
  assert.equal(isOriginalShow(lib,structuredClone(show)),false,'clone or import');
  if(show.opening?.enabled){
   assert.equal(ritualStage(show,line),null);
   continue;
  }
  assert.equal(ritualStage(show,line),id);
  for(const edit of [{long:true},{entryMode:'wormhole-arrive'},{entryMode:'blackout-drop'},
   {introDuration:18},{introDuration:20},{introDuration:24},{duration:60},{awakenAtSec:7},{continuous:!line.continuous}])
   assert.equal(ritualStage(show,{...line,...edit}),null);
  for(const edit of [{id:id+'-copy'},{stage:{...show.stage,id:'other'}},{stage:{...show.stage,reducedMotion:true}},
   {opening:{enabled:true}},{opening:{enabled:true,variant:'codex'}}])
   assert.equal(ritualStage({...show,...edit},line),null);

  const state=Object.freeze({id,effects:Object.freeze({beams:true})});
  const sample=(t,stage=id,s=state)=>{
   output.set(7,8,9,10);
   assert.equal(writeRitual(output,stage,t,s),output);
   return output.toArray();
  };
  const times=[0,1.3,2,3.4,4.8,5.75,6,6.5,8.6,8.999,9,9.001,10.4,13.5,60];
  const frames=times.map(t=>sample(t));
  assert.ok(frames.some(a=>a.some(Boolean)));
  for(let j=times.length-1;j>=0;j--){
   const t=times[j];
   assert.deepEqual(sample(t),frames[j],'absolute seek '+id+' '+t);
   if(!t||t>=8.999)assert.deepEqual(frames[j],zero);
   assert.deepEqual(sample(t,null),zero);
   assert.deepEqual(sample(t,'other'),zero);
  }
  let previous=zero;
  for(let ms=0;ms<=9001;ms++){
   const next=sample(ms/1000);
   assert.ok(next.every((v,i)=>Number.isFinite(v)&&Math.abs(v-previous[i])<.02),'step at '+id+' '+ms);
   previous=next;
  }
  if(id==='prism-nova'||id==='steppe-horizon'){
   const off=sample(3.5,id,{id,effects:{beams:false}});
   assert.ok(off[0]>0&&off[3]===0&&sample(3.5)[3]>0);
   if(id==='prism-nova')assert.equal(sample(3.5,id,{id,hold:1})[0],0);
  }
  if(id==='snowfield-sunrise')for(const t of [2,5.75,6,6.5])assert.deepEqual(sample(t),zero);
  if(id==='dunhuang-grotto'){
   for(const t of [0,1.3,1.999,2])assert.deepEqual(sample(t),zero);
   for(const t of [5.3,6,6.6,7.2,8.1])assert.equal(sample(t)[0],1);
  }
  show.atmosphere.lightIntensity=.93;
  assert.equal(isOriginalShow(lib,show),false,'in-place edit');
 }

 const id='dunhuang-grotto',{show}=await lib.get(id);
 const row={id,stageId:id,builtin:true,overridden:false,revision:7,etag:'"listed"'};
 // The server's ETag identifies the fetch, including a possible save
 // that races against a previous library listing. Revision alone does not.
 for(const [change,etag,ok] of [[{},row.etag,true],[{overridden:true},row.etag,false],
  [{builtin:false},row.etag,false],[{stageId:'neon-arena'},row.etag,false],[{},'"replaced"',false],
  [{etag:null},null,false]]){
  globalThis.fetch=async url=>url==='/api/shows'?
   Response.json({items:[{...row,...change}],defaultShowId:id}):
   Response.json({...show,revision:ok?7:0},{headers:etag?{ETag:etag}:{}});
  const library=await readLibrary();
  const loaded=await library.get(id);
  assert.equal(isOriginalShow(library,loaded.show),ok);
  assert.equal(isOriginalShow(lib,loaded.show),false);
  library.items[0].overridden=true;
  assert.equal(isOriginalShow(library,loaded.show),false);
 }
 console.log('PASS · eight short scores, static and dynamic sources, overrides, clock, effects, continuity and exact reset');
}finally{globalThis.fetch=originalFetch;}
