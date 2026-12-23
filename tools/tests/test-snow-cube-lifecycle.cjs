'use strict';
const assert=require('node:assert/strict');
const {monitorGL}=require('../stages/soak-driver.cjs');
const {run}=require('./show-browser.cjs');

run('snow-cube-lifecycle',async({page,origin})=>{
 await page.addInitScript(monitorGL);
 await page.goto(origin+'/ar/content/catalog.json');
 const result=await page.evaluate(async()=>{
  const {ThreeStageHost}=await import('/ar/xr/objects/stage/three-stage-host.js');
  const T=await import('/ar/vendor/three/build/three.module.min.js');
  const camera=new T.PerspectiveCamera(92,2,.06,220);
  camera.position.set(0,1.55,4.2);camera.updateMatrixWorld();
  const gl=document.createElement('canvas').getContext('webgl2');
  const root={center:[0,0,0],yaw:0,matrix:new T.Matrix4().elements};
  let loaded=0,cancelled=0;
  for(let i=0;i<20;i++)for(const cancel of [true,false]){
   const host=new ThreeStageHost(gl,{production:true}),controller=new AbortController();
   const renderer=host.renderer,init=renderer.initTexture.bind(renderer);
   renderer.capabilities.maxCubemapSize=2048;
   renderer.initTexture=texture=>{
    init(texture);
    if(!texture.isCubeTexture)return;
    if(cancel)controller.abort();
    else if(i===0&&texture.image[0].width===2048)throw Error('simulate failed upload');
   };
   try{
    await host.load('snow-sunrise-16k',controller.signal,{profile:'premiere-v2'});
    if(cancel)throw Error('stale cube accepted');
    const map=host.box.A.getObjectByName('Grounded snow').material.uniforms.landscape.value;
    if(map.userData.faceSize!==(i?2048:1024))throw Error('incorrect fallback size');
    if(map.image.some(face=>face.width))throw Error('bitmap retained');
    host.box.update(root,'opaque',{},0,{stageRoot:root,motions:[],intro:{},
     stageState:{light:1,reveal:1},clock:{time:13.5,stageTime:13.5,pulse:0}});
    host.box.eye({viewport:{x:0,y:0,width:300,height:150}},null,camera.projectionMatrixInverse);
    renderer.setRenderTarget(null);renderer.clear();renderer.render(host.box.A,camera);
    if(host.error)throw host.error;
    if(renderer.info.render.calls!==1)throw Error('expected one draw');
    loaded++;
   }catch(error){
    if(!cancel||error.name!=='AbortError')throw error;
    cancelled++;
   }finally{host.dispose();}
   if(gl.isContextLost()||gl.getError())throw Error('GL error');
   for(const [kind,h] of Object.entries(window.__handles(gl)))
    if(h.created!==h.deleted||h.reachable)throw Error(kind+' leak at '+i+': '+JSON.stringify(h));
  }
  return {loaded,cancelled,handles:window.__handles(gl)};
 });
 assert.equal(result.loaded,20);assert.equal(result.cancelled,20);
 return result;
});
