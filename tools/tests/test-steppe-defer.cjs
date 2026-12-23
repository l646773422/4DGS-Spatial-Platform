'use strict';
// Isolate the shipped sky (including its real clouds, landscape and tents)
// from the actor and moving UI. Compare the two shaders at identical poses.
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');
run('steppe-defer',async({page,origin,save})=>{
 await page.goto(origin+'/ar/content/catalog.json?stageOpt=0');
 const rows=await page.evaluate(async()=>{
  const T=await import('/ar/vendor/three/build/three.module.min.js');
  const {ThreeStageHost}=await import('/ar/xr/objects/stage/three-stage-host.js');
  const gl=document.createElement('canvas').getContext('webgl2');
  const host=new ThreeStageHost(gl,{production:true}),r=host.renderer;
  await host.load('steppe-horizon',new AbortController().signal,{profile:'premiere-v2'});
  const sky=host.box.A.getObjectByName('Horizon'),normal=sky.material;
  const deferred=new T.ShaderMaterial({vertexShader:normal.vertexShader,fragmentShader:normal.fragmentShader,
   uniforms:normal.uniforms,depthWrite:false,defines:{STEPPE_DEFER:1}});
  const scene=new T.Scene(),mesh=new T.Mesh(sky.geometry,normal);
  mesh.frustumCulled=false;scene.add(mesh);
  const width=768,height=384,camera=new T.PerspectiveCamera(50,2,.05,600);
  const target=new T.WebGLRenderTarget(width,height);
  function pixels(material){
   mesh.material=material;
   r.setRenderTarget(target);r.clear();r.render(scene,camera);
   if(host.error)throw host.error;
   const data=new Uint8Array(width*height*4);
   r.readRenderTargetPixels(target,0,0,width,height,data);
   return data;
  }
  const result=[];
  try{
   // Exercise absolute seeks and both sides of the moving shaft, including
   // a rewind from full daylight to the middle of the dancer's first lift.
   const {entryLighting}=await import('/ar/xr/premiere/entrance.js');
   const u=normal.uniforms,back=host.box.A.getObjectByName('Sun shaft · back');
   const front=host.box.C.getObjectByName('Sun shaft · front');
   function cue(age,prologue=true,lift=0){
    const wake=prologue?18:6,clock={time:wake+age,stageTime:wake+age,pulse:0};
    const line={entryMode:'first-light',introDuration:prologue?18:0,awakenAtSec:wake};
    const light=entryLighting({grade:{exposure:1}},line,clock,null,{predawn:.14});
    const stageState={...light,reveal:1,pulse:0,actions:{lift:{weight:lift}}};
    const root={matrix:new T.Matrix4().elements,center:[0,0,0],yaw:0};
    host.box.update(root,'opaque',{},0,{stageRoot:root,motions:[],intro:{},stageState,clock});
    if(front.visible!==back.visible)throw Error('shaft halves diverged');
    return {sweep:u.sunSweep.value.toArray(),gap:u.passage.value.toArray().slice(0,2),shaft:front.visible,
     start:back.material.uniforms.beamStart.value.x,sky:u.drift.value.w};
   }
   // The actor writes a packed wake after the venue reset. Exercise
   // both eye passes, including an idle frame after an active contact.
   camera.position.set(0,1.55,4.2);
   camera.updateMatrixWorld();
   const view={matrix:camera.matrixWorld.elements,projection:camera.projectionMatrix.elements,
    viewport:{x:0,y:0,width,height}};
   for(const [power,low,visible] of [[0,0,false],[.005,0,false],[.7,0,true],[0,.5,true],[0,0,false]]){
    cue(9);
    u.uFootWake.value[3]=power;
    u.gesture.value.w=low;
    host.box.eye(view,null,camera.projectionMatrixInverse);
    for(const [group,side] of [[host.box.A,'back'],[host.box.C,'front']]){
     const mesh=name=>group.getObjectByName(name+' · '+side);
     if(mesh('Loess').visible!==visible||mesh('Thistledown').geometry.instanceCount!==24)
      throw Error('steppe particle gate '+side);
    }
   }
   const arrival=cue(0),lift=cue(1),land=cue(1.5),flood=cue(3.2),camp=cue(4.5),peaks=cue(6.2);
   if(arrival.sky!==0||arrival.gap[0]>.05||!lift.shaft||lift.gap[1]>1.2||
    !(arrival.start<lift.start&&lift.start<land.start)||land.gap[0]!==1||land.sweep[3]<.9||
    cue(3.2,true,1).gap[1]<=flood.gap[1]||cue(4.8).shaft||peaks.gap[1]!==48||peaks.sky!==1)
    throw Error('sunbreak missed the lift');
   if(!(flood.sweep[0]>22&&flood.sweep[0]<46&&camp.sweep[0]>76&&camp.sweep[0]<150&&
    peaks.sweep[0]>300&&peaks.sweep[0]<400&&cue(7.6).sweep[1]===0&&cue(7.7).sweep[2]===1))
    throw Error('horizon wave out of sequence');
   for(const [age,long] of [[8,true],[9,true],[7.2,false],[7.5,false],[54,false]]){
    const end=cue(age,long);
    if(end.shaft||end.sweep.join()!=='460,0,0,0')throw Error('sunrise still active at '+age);
   }
   if(JSON.stringify(cue(1))!==JSON.stringify(lift))throw Error('sunrise depends on seek order');
   for(const [name,yaw,pitch,fov] of [['camp',-.516,.022,13],['seam',Math.PI,0,31],
    ['grazing',.37,-.084,17],['kite',-.14,.21,34],['zenith',-.5,1.4,86]]){
    for(const t of [1.3,6.5,13.5,21.2,22.5,24.2,60])for(const eye of [-.032,.032]){
     camera.position.set(eye+Math.sin(t)*.72,name==='grazing'?.24:1.55,4.2);
     camera.rotation.set(pitch,-yaw,0,'YXZ');
     camera.fov=fov;camera.updateProjectionMatrix();
     const u=normal.uniforms;
     u.inverseProjection.value.copy(camera.projectionMatrixInverse);
     u.viewport.value.set(0,0,width,height);
     const state={stageRoot:{matrix:new T.Matrix4().elements,center:[0,0,0],yaw:0},motions:[],
      intro:{},stageState:{light:1,reveal:1,pulse:0,solarAge:t-6},
      clock:{time:t,stageTime:t,bass:0,mid:0,high:0,pulse:0,onset:0}};
     if(t>18&&t<26)cue(t-18);
     else host.box.update(state.stageRoot,'opaque',{},0,state);
     const a=pixels(normal),b=pixels(deferred);
     let peak=0,sum=0,over2=0,range=0;
     for(let i=0;i<a.length;i+=4){
      let worst=0;
      for(let c=0;c<3;c++){
       const delta=Math.abs(a[i+c]-b[i+c]);
       worst=Math.max(worst,delta);sum+=delta;range=Math.max(range,a[i+c]);
      }
      if(a[i+3]!==255||b[i+3]!==255)throw Error('sky must be opaque');
      if(worst>2)over2++;
      peak=Math.max(peak,worst);
     }
     result.push({name,t,eye,range,peak,mae:sum/(width*height*3),over2});
    }
   }
  }finally{
   r.setRenderTarget(null);
   target.dispose();deferred.dispose();host.dispose();
  }
  if(gl.getError())throw Error('sky readback failed');
  return result;
 });
 save('diff',rows);
 assert.equal(rows.length,70);
 for(const row of rows)assert.ok(row.range>30&&row.mae<.001&&row.peak<=2,JSON.stringify(row));
 const max=key=>Math.max(...rows.map(row=>row[key]));
 return {views:rows.length,maxMAE:max('mae'),maxDelta:max('peak'),maxOver2:max('over2')};
});
