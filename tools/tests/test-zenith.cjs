'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');

// The offending arc is below the pole. At 60 degrees the lower part of
// a 92 degree view crosses the upper limit of the mountain atlas.
run('zenith',async({page,origin})=>{
 await page.goto(origin+'/ar/content/catalog.json');
 const rows=await page.evaluate(async()=>{
  const T=await import('/ar/vendor/three/build/three.module.min.js');
  const {ThreeStageHost}=await import('/ar/xr/objects/stage/three-stage-host.js');
  const {TheatreCamera}=await import('/ar/xr/premiere/camera.js');
  const rig=new TheatreCamera(document.createElement('canvas'),()=>{},false,true);
  rig.cut();rig.lookAround(0,1000);
  if(rig.pitch<89.5*Math.PI/180)throw Error('Zenith unreachable');
  const results=[],w=1102,h=1020,scale=h/2/Math.tan(46*Math.PI/180);
  for(const [id,limit] of [['snowfield-sunrise',.36],['steppe-horizon',.45]]){
   const gl=document.createElement('canvas').getContext('webgl2');
   const host=new ThreeStageHost(gl,{production:true}),r=host.renderer;
   const target=new T.WebGLRenderTarget(w,h,{samples:4,colorSpace:T.SRGBColorSpace});
   try{
    await host.load(id,new AbortController().signal,{profile:'premiere-v2'});
    const root={matrix:new T.Matrix4().elements,center:[0,0,0],yaw:0};
    host.box.update(root,'opaque',{},0,{stageRoot:root,motions:[],intro:{},
     stageState:{id,light:1,reveal:1,solarAge:7.5,age:13.5},
     clock:{time:13.5,stageTime:13.5,pulse:0}});
    const scene=new T.Scene(),sky=host.box.A.getObjectByName('Horizon');
    scene.add(sky.clone(false));
    const data=new Uint8Array(w*h*4);
    for(const side of [-1,1])for(const degrees of [60,75,85,89.5]){
     const pitch=degrees*Math.PI/180,camera=new T.PerspectiveCamera(92,w/h,.06,220);
     camera.position.set(.032*side,1.55,4.2);
     camera.rotation.set(pitch,side<0?0:Math.PI,0,'YXZ');
     camera.projectionMatrix.elements[8]=side*.065;
     camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
     sky.material.uniforms.viewport.value.set(0,0,w,h);
     sky.material.uniforms.inverseProjection.value.copy(camera.projectionMatrixInverse);
     r.setRenderTarget(target);r.clear();r.render(scene,camera);r.setRenderTarget(null);
     r.readRenderTargetPixels(target,0,0,w,h,data);
     if(host.error)throw host.error;
     let spikes=0,samples=0;
     for(let x=0;x<w;x++){
      const u=(x+.5-w/2+side*.065*w/2)/scale;
      const s=Math.sin(pitch),c=Math.cos(pitch);
      // Solve (s + v*c) / length(u,v,1) = limit on the lower arc.
      const v=degrees===60?(-s*c+limit*Math.sqrt(s*s+(c*c-limit*limit)*(1+u*u)))/(c*c-limit*limit):c/s;
      const row=Math.round(h/2-.5+scale*v);
      for(let y=row-2;y<=row+2;y++){
       if(y<1||y>=h-1)continue;
       const k=(y*w+x)*4;
       if(data[k+3]!==255||!(data[k]+data[k+1]+data[k+2]))throw Error('Uncovered sky pixel');
       let peak=0;
       for(let i=k;i<k+3;i++)peak=Math.max(peak,Math.abs(2*data[i]-data[i-4*w]-data[i+4*w]));
       if(peak>24)spikes++;
       samples++;
      }
     }
     results.push({id,side,degrees,spikes,samples});
    }
   }finally{target.dispose();host.dispose();}
   if(gl.getError())throw Error('Sky GL error');
  }
  return results;
 });
 for(const row of rows)assert.ok(row.samples>4000&&row.spikes<row.samples*.035,JSON.stringify(row));
 return rows;
});
