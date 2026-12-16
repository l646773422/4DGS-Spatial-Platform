import * as T from '../../../vendor/three/build/three.module.min.js';
import {WIDGET_TRIANGLES,LIMITS} from '../../show-blueprint.js';
import {widgetGeometry} from './widget-geometry.js';
import {widgetVertex,widgetFragment} from './widget-material.js';

const defines={'halo-ring':'HALO',scoreboard:'SCORE','balloon-cluster':'BALLOONS','crystal-shards':'SHARDS'};

function batch(type,uniforms){
 const g=widgetGeometry(type);
 const triangles=g.index.count/3;
 if(triangles!==WIDGET_TRIANGLES[type])throw Error('Widget triangle count changed for '+type);
 for(const name of ['anchor','controls','ink']){
  const field=new T.InstancedBufferAttribute(new Float32Array(24*4),4);
  field.setUsage(T.DynamicDrawUsage);g.setAttribute(name,field);
 }
 const key=defines[type];
 const m=new T.ShaderMaterial({
  uniforms,defines:key?{[key]:1}:{},vertexShader:widgetVertex,fragmentShader:widgetFragment,
  side:T.DoubleSide,transparent:true,depthWrite:!['halo-ring','basketball-hoop','top-light-rig'].includes(type)
 });
 m.forceSinglePass=true;
 const mesh=new T.Mesh(g,m);
 mesh.name='Widget '+type;mesh.frustumCulled=false;
 mesh.renderOrder=type==='halo-ring'?23:27;
 mesh.visible=false;
 const bytes=[g.index,...Object.values(g.attributes)].reduce((n,a)=>n+a.array.byteLength,0);
 return {mesh,bytes,triangles,dispose(){
  mesh.removeFromParent();m.dispose();g.dispose();
 }};
}

// Backed by a bounded pool of six batches. Pausing, deletion and repeated
// edits never allocate a second geometry of the same type.
export function createWidgets(back){
 const uniforms={seconds:{value:0},pulse:{value:0},still:{value:0}};
 const batches=new Map();
 const stats={draws:0,triangles:0,instances:0,splats:0};
 let bytes=0;
 function ensure(type){
  let group=batches.get(type);
  if(!group){
   group=batch(type,uniforms);bytes+=group.bytes;
   group.mesh.geometry.instanceCount=0;
   batches.set(type,group);back.add(group.mesh);
  }
  return group;
 }
 return {stats,get bytes(){return bytes;},
  update(state){
   const {stageState:s,clock,intro}=state;
   uniforms.seconds.value=clock.scoreTimeMain??clock.time;
   uniforms.still.value=intro.reducedMotion?1:0;
   uniforms.pulse.value=intro.reducedMotion?0:clock.pulse;
   stats.triangles=stats.draws=stats.instances=0;
   // During the prologue evaluation omits all placements. Attach hidden
   // batches before Three compiles the stage so the downbeat only draws them.
   if(!batches.size)for(const w of state.blueprint?.widgets??[])ensure(w.type);
   for(const {mesh} of batches.values())mesh.geometry.instanceCount=0;
   for(const w of state.evaluated?.widgets??[]){
    const group=ensure(w.type);
    const opacity=w.opacity*s.reveal;
    if(opacity<=.001||w.intensity===0)continue;
    const g=group.mesh.geometry,i=g.instanceCount++,a=g.attributes;
    const gain=(w.intensity??1)*(.36+.64*s.light);
    a.anchor.setXYZW(i,...w.position,opacity);
    a.controls.setXYZW(i,w.yaw,w.scale,w.speed??1,w.remaining);
    a.ink.setXYZW(i,w.color[0]*gain,w.color[1]*gain,w.color[2]*gain,1);
    stats.triangles+=group.triangles;
    stats.instances++;
   }
   for(const {mesh} of batches.values()){
    const g=mesh.geometry;
    mesh.visible=g.instanceCount>0;
    if(!mesh.visible)continue;
    stats.draws++;
    for(const name of ['anchor','controls','ink'])g.attributes[name].needsUpdate=true;
   }
   if(stats.draws>LIMITS.widgetDraws||stats.triangles>LIMITS.widgetTriangles)throw Error('Widget budget exceeded');
  },
  dispose(){
   for(const b of batches.values())b.dispose();
   batches.clear();bytes=0;
  }
 };
}
