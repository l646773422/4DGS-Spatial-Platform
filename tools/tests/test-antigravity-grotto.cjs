'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {run}=require('../stages/studio-test.cjs');

run('antigravity-grotto',async({page,origin,save,file})=>{
 await page.route('**/grotto.html',route=>route.fulfill({contentType:'text/html',body:'<!doctype html>'}));
 await page.goto(origin+'/grotto.html');
 for(const mode of ['hdr','direct']){
  const result=await page.evaluate(async hdr=>{
   const T=await import('/ar/vendor/three/build/three.module.min.js');
   const {createOpeningVariant}=await import('/ar/xr/objects/stage/openings/antigravity/index.js');
   const {DesktopTarget}=await import('/ar/xr/objects/stage/desktop-target.js');
   const canvas=document.createElement('canvas'),renderer=new T.WebGLRenderer({canvas});
   const width=1280,height=720,gl=renderer.getContext();
   renderer.setSize(width,height);
   const scene=new T.Scene(),camera=new T.PerspectiveCamera(60,width/height,.04,220);
   camera.position.set(0,1.55,4.2);
   const target=hdr?new DesktopTarget(gl):null;
   target?.resize(width,height);
   // Match the stage host's borrowed linear framebuffer. Direct draws to the sRGB canvas.
   const rt=hdr?new T.WebGLRenderTarget(width,height,{depthBuffer:false}):null;
   if(rt){
    rt.isXRRenderTarget=true;
    rt.texture.colorSpace=T.LinearSRGBColorSpace;
   }
   const opening=createOpeningVariant(scene,{THREE:T}),frames=[];
   for(const time of [10.5,11.5,12.8,14.2,15.5,16.15,16.6]){
    opening.update({time,quality:'high',config:{}});
    renderer.resetState();
    if(rt)renderer.setRenderTargetFramebuffer(rt,target.stageFramebuffer);
    renderer.setRenderTarget(rt);
    renderer.render(scene,camera);
    if(rt){
     renderer.setRenderTargetFramebuffer(rt,undefined);
     renderer.resetState();
     target.finishStage();
     target.resolve();
    }
    const pixels=new Uint8Array(width*height*4);
    gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    let lit=0;
    for(let i=0;i<pixels.length;i+=4)if(pixels[i]||pixels[i+1]||pixels[i+2])lit++;
    const materials=[];
    scene.traverseVisible(o=>{if(o.material)materials.push(o.material.name);});
    frames.push({time,lit,materials,error:gl.getError(),png:canvas.toDataURL().split(',')[1]});
   }
   const linear=!!target?.hdr;
   opening.dispose();
   rt?.dispose();
   target?.dispose();
   const remaining={...renderer.info.memory,programs:renderer.info.programs.length,roots:scene.children.length,
    targetBytes:target?.ledger.totalAllocatedBytes??0};
   renderer.dispose();
   return {linear,frames,remaining,error:gl.getError()};
  },mode==='hdr');
  for(const frame of result.frames){
   fs.writeFileSync(file(mode+'-'+frame.time+'.png'),Buffer.from(frame.png,'base64'));
   delete frame.png;
  }
  save(mode,result);
  assert.equal(result.linear,mode==='hdr');
  assert.deepEqual(result.remaining,{geometries:0,textures:0,programs:0,roots:0,targetBytes:0});
  assert.equal(result.error,0);
  for(const {time,lit,materials,error} of result.frames){
   assert.equal(error,0);
   assert.equal(lit===0,time>=16.15,mode+' at '+time);
   assert.doesNotMatch(materials.join(' '),/bound|book|cover|prism flare/i);
   if(time>=16.15)continue;
   assert.equal(materials.filter(m=>m==='Antigravity volumetric sunbeam').length,2);
   for(const name of ['overhead skylight rim','skylight aperture','violet floor mist','sunbeam dust motes'])
    assert.ok(materials.includes('Antigravity '+name),name);
   assert.equal(materials.includes('Antigravity iridescent crystal shards'),time<12.75);
   assert.equal(materials.includes('Antigravity skylight inscription'),time>12.15);
  }
  console.log('PASS',mode,'grotto, inscription, blackout and disposal');
 }
}).catch(error=>{console.error(error);process.exitCode=1;});
