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
   for(const [name,yaw,pitch,fov] of [['camp',-.516,.022,13],['seam',Math.PI,0,31],
    ['grazing',.37,-.084,17],['kite',-.14,.21,34],['zenith',-.5,1.4,86]]){
    for(const t of [1.3,6.5,13.5,60])for(const eye of [-.032,.032]){
     camera.position.set(eye+Math.sin(t)*.72,name==='grazing'?.24:1.55,4.2);
     camera.rotation.set(pitch,-yaw,0,'YXZ');
     camera.fov=fov;camera.updateProjectionMatrix();
     const u=normal.uniforms;
     u.inverseProjection.value.copy(camera.projectionMatrixInverse);
     u.viewport.value.set(0,0,width,height);
     const state={stageRoot:{matrix:new T.Matrix4().elements,center:[0,0,0],yaw:0},motions:[],
      intro:{},stageState:{light:1,reveal:1,pulse:0,solarAge:t-6},
      clock:{time:t,stageTime:t,bass:0,mid:0,high:0,pulse:0,onset:0}};
     host.box.update(state.stageRoot,'opaque',{},0,state);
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
 assert.equal(rows.length,40);
 for(const row of rows)assert.ok(row.range>30&&row.mae<.001&&row.peak<=2,JSON.stringify(row));
 const max=key=>Math.max(...rows.map(row=>row[key]));
 return {views:rows.length,maxMAE:max('mae'),maxDelta:max('peak'),maxOver2:max('over2')};
});
