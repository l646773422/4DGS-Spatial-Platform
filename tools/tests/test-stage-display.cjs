'use strict';
const assert=require('node:assert/strict');
const {run}=require('../stages/studio-test.cjs');

run('stage-display',async({page,origin,save})=>{
 await page.goto(origin+'/ar/content/catalog.json');
 const values=[.18,1,4];
 const result=await page.evaluate(async rgb=>{
  const T=await import('/ar/vendor/three/build/three.module.min.js');
  const {assembleVenue}=await import('/ar/xr/objects/stage/venue.js');
  const renderer=new T.WebGLRenderer();
  renderer.setSize(2,1,false);
  const gl=renderer.getContext(),scene=new T.Scene();
  const camera=new T.OrthographicCamera(-1,1,.5,-.5,.1,2);
  camera.position.z=1;
  const geometry=new T.PlaneGeometry();
  const porcelain=new T.MeshStandardMaterial({color:0,emissive:new T.Color(...rgb)});
  const painted=new T.Mesh(geometry),standard=new T.Mesh(geometry,porcelain);
  painted.position.x=-.5;standard.position.x=.5;
  painted.userData={zone:0,finish:'Glow'};
  standard.userData={zone:0,finish:'Porcelain'};
  scene.add(painted,standard);
  const uniforms={gain:{value:1},clock:{value:0},beat:{value:0},
   viewport:{value:new T.Vector4(0,0,2,1)},theatreCues:{value:new T.Vector4()}};
  assembleVenue({A:scene,back:scene,uniforms},{scene},{
   id:'display-test',lights:[],windows:[[0,1,[1,0,0],0]],environment:0,edge:0,
   glow:'vec3 surface(){return vec3(.18,1.,4.);}',coat:'',dress(){}
  });
  const raw=new Uint8Array(8),linear=new Uint16Array(8);
  const target=new T.WebGLRenderTarget(2,1,{type:T.HalfFloatType,colorSpace:T.LinearSRGBColorSpace});
  renderer.setRenderTarget(target);
  renderer.render(scene,camera);
  renderer.readRenderTargetPixels(target,0,0,2,1,linear);
  renderer.setRenderTarget(null);
  renderer.render(scene,camera);
  gl.readPixels(0,0,2,1,gl.RGBA,gl.UNSIGNED_BYTE,raw);
  const error=gl.getError();
  target.dispose();geometry.dispose();painted.material.dispose();porcelain.dispose();renderer.dispose();
  return {hdr:Array.from(linear,T.DataUtils.fromHalfFloat),direct:Array.from(raw),error};
 },values);
 save('colors',result);
 assert.equal(result.error,0);
 for(const offset of [0,4]){
  for(const [i,x] of values.entries()){
   const aces=x*(2.51*x+.03)/(x*(2.43*x+.59)+.14);
   const srgb=255*(1.055*Math.pow(aces,1/2.4)-.055);
   // One half-float step, including the material's sub-LSB dither.
   assert.ok(Math.abs(result.hdr[offset+i]-x)<=Math.max(1,x)/1024,'HDR must preserve scene radiance');
   assert.ok(Math.abs(result.direct[offset+i]-srgb)<1.5,'Direct needs one ACES and one sRGB transfer');
  }
  assert.equal(result.direct[offset+3],255);
 }
 console.log('PASS stage display on painted and porcelain surfaces',result);
}).catch(error=>{console.error(error);process.exitCode=1;});
