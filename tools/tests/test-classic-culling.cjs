'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');

run('classic-culling',async({page,origin})=>{
 const T=await import('../../ar/vendor/three/build/three.module.min.js');
 const {createAbyssLight}=await import('../../ar/xr/objects/stage/abyss-light.js');
 const {reconstruction}=await import('../../ar/xr/objects/stage/reconstruction.js');
 for(const side of [T.FrontSide,T.BackSide,T.DoubleSide]){
  const mesh=new T.Mesh(new T.BoxGeometry(),new T.ShaderMaterial({side}));
  const apply=reconstruction(mesh,{value:new T.Matrix4()},[1,0,0],0,0xfedabc,true);
  for(const p of [1,.5,1,.01,1]){
   apply(p);
   assert.equal(mesh.material.side,p===1&&side===T.DoubleSide?T.FrontSide:side);
   assert.equal(mesh.children[0].material.side,side);
  }
 }
 const back=new T.Group(),u={clock:{value:6},music:{value:new T.Vector4()},stageInverse:{value:new T.Matrix4()},
  gain:{value:1},viewport:{value:new T.Vector4(0,0,720,720)}};
 const light=createAbyssLight(back,u,true),well=back.getObjectByName('Sunken fog');
 const camera=new T.PerspectiveCamera(73,1,.05,80);
 const clip=new T.Matrix4(),v=new T.Vector3(),positions=well.geometry.attributes.position;
 const stage=new T.Matrix4().makeRotationY(.83).setPosition(11,5,-4);
 const scene={stageRoot:{matrix:stage.elements},clock:{time:6},intro:{}};
 light.update({reveal:1,quality:'high'},scene);
 let culled=0,drawn=0,vertices=0;
 for(const y of [1.6,-3.2,26])for(let k=0;k<81;k++)for(const eye of [-.032,.032]){
  const pitch=(k-40)*.038,yaw=k*.18;
  camera.position.set(eye,y,4.2);camera.rotation.set(pitch,yaw,0,'YXZ');
  camera.updateMatrix();
  const view=new T.Matrix4().multiplyMatrices(stage,camera.matrix).invert();
  camera.projectionMatrix.elements[8]=eye;
  light.eye({viewMatrix:view.elements,projection:camera.projectionMatrix.elements});
  if(well.visible){drawn++;continue;}
  culled++;
  clip.multiplyMatrices(camera.projectionMatrix,view).multiply(stage);
  for(let i=0;i<positions.count;i++){
   v.fromBufferAttribute(positions,i).applyMatrix4(clip);
   assert.ok(Math.max(Math.abs(v.x),Math.abs(v.y),Math.abs(v.z))>1,'visible fog vertex rejected');
   vertices++;
  }
 }
 assert.ok(culled>20&&drawn>100);
 for(const state of [{quality:'lite'},{effects:{beams:false}},{reveal:0}]){
  light.update({reveal:1,...state},scene);
  light.eye({});
  assert.equal(well.visible,false);
 }

 await page.goto(origin+'/ar/content/catalog.json');
 const sides=await page.evaluate(async()=>{
  const {ThreeStageHost}=await import('/ar/xr/objects/stage/three-stage-host.js');
  const gl=document.createElement('canvas').getContext('webgl2');
  const result=[];
  for(const enabled of [0,1,0]){
   history.replaceState(null,'','?classicOpt='+enabled);
   const host=new ThreeStageHost(gl,{production:true});
   try{
    await host.load('prism-nova',new AbortController().signal,{profile:'premiere-v2'});
    const iris=host.box.A.getObjectByName('Iris');
    const variant=iris.children.find(o=>o.isMesh&&o.material.customProgramCacheKey().endsWith('-rebuild'));
    result.push([iris.material.side,variant.material.side,host.box.A.getObjectByName('NovaWell').material.side]);
   }finally{host.dispose();}
   if(gl.getError()||gl.isContextLost())throw Error('iris load or release');
  }
  return result;
 });
 assert.deepEqual(sides,[[2,2,2],[0,2,2],[2,2,2]]);
 return {culled,drawn,vertices,sides};
});
