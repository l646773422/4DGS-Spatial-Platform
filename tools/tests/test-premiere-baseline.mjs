import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import R from '../../ar/vendor/objects/rapier.js';
import {actorWorldTransform,StageRoot} from '../../ar/xr/objects/stage/stage-root.js';
import {ShowTransport,shortForm} from '../../ar/xr/premiere/transport.js';
import {Group} from '../../ar/vendor/three/build/three.module.min.js';
import {PremiereScene} from '../../ar/xr/premiere/scene.js';
import {createSpectacle} from '../../ar/xr/premiere/spectacle.js';
import {translated} from '../../ar/spatial/math.js';

await R.init();
globalThis.fetch=async url=>new Response(await readFile(url));
const catalog=await (await fetch(new URL('../../ar/content/catalog.json',import.meta.url))).json();
const actor={...catalog.items[0],kind:'motion'};
const root=new StageRoot().update({spaceId:'xr',viewerMatrix:translated(1,1.6,4.2)},{layoutId:'show:stage'});
const cast={position:[1,0,2],yaw:Math.PI/2,height:1.8};
const pose=actorWorldTransform(root,cast,actor);
assert.ok(Math.abs(pose.anchor.x-2)<1e-6&&Math.abs(pose.anchor.z-1.77)<1e-6);
assert.equal(pose.height,1.8);
assert.equal(root.center[0],1);

const clock=new ShowTransport();
clock.seek(17);
clock.preview(26.9);
clock.retime({...shortForm,duration:26.7,bpm:96});
assert.equal(clock.time,17);assert.equal(clock.playing,false);
assert.equal(clock.previewSeekTime,26.7);
clock.commitPreview(24);
assert.equal(clock.playing,true);
clock.retime({...shortForm,releaseAtSec:18.5});
assert.equal(clock.time,24);assert.equal(clock.playing,true);
clock.pause();
clock.retime({...shortForm,dissolveAtSec:21,duration:23});
assert.equal(clock.time,23);assert.equal(clock.playing,false);
assert.throws(()=>clock.retime({...shortForm,releaseAtSec:16.1}));
assert.equal(clock.line.duration,23);
clock.dispose();

const media={loadStage(){},loadMotion(){return 1;},readMotion(){return {duration:10};},releaseMotion(){}};
const audio={loadVenue(){},releaseVenue(){},setSpace(){},updateListener(){},updateSnapCharge(){},stopCharge(){}};
const times=[0,.4,2,3.44,3.45,3.95,4.3,5.99,6,6.1,9,10.5,11.99,12,12.2,12.39,15.6,16,17.9,18,20,26.2,27,28];
// The old 12–16 s invitation and its glow have been removed in all four
// venues. Pose, clip, grade and all other draw states retain the prior timing.
const expected={
 'celestial-pavilion':'7f2773c83a4a4fc4300ae8fd731f6ebceb7c813f6ba933ac71f54f2de0b4e619',
 'prism-nova':'fa93ca04e629c56fd287ab41890861e42cf8f97680b5f2b86727d2d05ab0ce7f',
 'abyssal-aurora':'9c5967714920962c67bd066091f8946099a021dd6c803494743d82ee1ba8bed5',
 'cyber-observatory':'a75f2d285d4824d5a204966ed0a2730b68fe4b3e451268d1be3bc3a84a350022'
};
for(const [id,hash] of Object.entries(expected)){
 const scene=new PremiereScene(R,[actor],{media,audio,preview:true});
 scene.reset('desktop');
 await scene.selectStage(id);
 await scene.previewPerformer(actor);
 const groups={A:new Group(),C:new Group(),front:new Group(),back:new Group()};
 const spectacle=createSpectacle(groups,scene.director.show.programme);
 const rows=times.map(t=>{
  scene.director.clock.preview(t);
  const state=scene.frame({time:t*1000,spaceId:'desktop',inputs:[],planes:[],viewerMatrix:translated(0,1.6,4.2)});
  spectacle.update(state,'alpha-blend');
  const {grade,light,opening,climax,hold,festivalTime}=state.stageState;
  const {actorClipTime,actorFx,fxProgress,act}=state.clock;
  const {origin,core,petal}=state.interaction;
  assert.ok(!petal);
  const visible=[];
  for(const group of Object.values(groups))group.traverseVisible(mesh=>{
   if(!mesh.isMesh)return;
   const {alpha,intensity}=mesh.material.uniforms;
   visible.push([mesh.renderOrder,alpha?.value,intensity?.value,mesh.geometry.instanceCount]);
  });
  return [t,state.stageRoot.center,state.motions[0].transform.anchor,actorClipTime,actorFx,fxProgress,act,
   grade,light,opening,climax,hold,festivalTime,origin,core,petal,visible];
 });
 const data=JSON.stringify(rows,(_,v)=>typeof v==='number'?+v.toFixed(6):v);
 const actual=createHash('sha256').update(data).digest('hex');
 console.log(id,actual);
 assert.equal(actual,hash,id);
 scene.dispose();
}
console.log('PASS · four Premiere shows × '+times.length+' cue, pose, lighting and spectacle states');
