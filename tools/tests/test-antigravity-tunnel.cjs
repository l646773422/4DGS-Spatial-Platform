'use strict';
const assert=require('node:assert/strict');
const {run}=require('../stages/studio-test.cjs');

run('antigravity-tunnel',async({page,origin,save})=>{
 await page.route('**/tunnel.html',route=>route.fulfill({contentType:'text/html',body:'<canvas></canvas>'}));
 await page.goto(origin+'/tunnel.html');
 const result=await page.evaluate(async()=>{
  const T=await import('/ar/vendor/three/build/three.module.min.js');
  const {TheatreCamera}=await import('/ar/xr/premiere/camera.js');
  const {createOpeningVariant}=await import('/ar/xr/objects/stage/openings/antigravity/index.js');
  const canvas=document.querySelector('canvas'),rig=new TheatreCamera(canvas,()=>{});
  const renderer=new T.WebGLRenderer({canvas,antialias:false});
  const gl=renderer.getContext(),size=384;
  renderer.setSize(size,size);
  const scene=new T.Scene(),root=new T.Group(),opening=createOpeningVariant(root,{THREE:T});
  const camera=new T.PerspectiveCamera(82,1,.05,rig.camera.far);
  const slices=root.getObjectByName('Antigravity hyperspace tunnel').children.find(o=>o.geometry.attributes.aSlice);
  // Isolate the fog. Star cores and the passing streaks can legitimately saturate.
  scene.add(slices);
  function frame(near,far){
   camera.near=near;camera.far=far;camera.updateProjectionMatrix();
   renderer.render(scene,camera);
   const data=new Uint8Array(size*size*4);
   gl.readPixels(0,0,size,size,gl.RGBA,gl.UNSIGNED_BYTE,data);
   return data;
  }
  const rows=[];
  for(const [z,...rotation] of [[4.2,0,0,0],[4.2,.15,-.22,.08],[2.8,.12,.25,.12],[2.5,-.3,.38,-.2]]){
   camera.position.set(0,1.55,z);camera.rotation.set(...rotation);
   for(const time of [4.1,5.5])for(const quality of ['high','lite']){
    opening.update({time,quality,config:{}});
    const data=frame(.05,rig.camera.far);
    // Moving the clipping planes into the fully faded zones must remove no visible fog.
    const tight=frame(2.5,210);
    const center=new T.Vector3(0,1.55,-78).project(camera);
    let r=0,g=0,b=0,n=0,hot=0,changed=0;
    for(let i=0;i<data.length;i+=4){
     for(let k=i;k<i+3;k++){
      if(Math.abs(data[k]-tight[k])>3){changed++;break;}
     }
     const x=(i/4%size+.5)-(1+center.x)*size/2;
     const y=(Math.floor(i/4/size)+.5)-(1+center.y)*size/2;
     if(x*x+y*y>30*30)continue;
     n++;r+=data[i];g+=data[i+1];b+=data[i+2];
     if(data[i+2]===255)hot++;
    }
    rows.push({z,rotation,time,quality,count:slices.geometry.instanceCount,r:r/n,g:g/n,b:b/n,hot:hot/n,changed});
   }
  }
  // Force otherwise bright slices across each limit. Check the adjacent
  // band too, so a missing mesh cannot make both zero-light checks pass.
  const lit=(near,far)=>frame(near,far).some((v,i)=>i%4===2&&v>0);
  slices.position.z=20;
  const front=[lit(.05,2.5),lit(2.5,12)];
  slices.position.z=-125;
  const back=[lit(170,200),lit(210,220)];
  opening.dispose();rig.dispose();renderer.dispose();
  return {near:rig.camera.near,far:rig.camera.far,rows,front,back,error:gl.getError()};
 });
 save('metrics',result);
 assert.deepEqual([result.near,result.far,result.error],[.04,220,0]);
 assert.deepEqual(result.front,[false,true]);
 assert.deepEqual(result.back,[true,false]);
 for(const [i,row] of result.rows.entries()){
  const {quality,count,r,g,b,hot,changed}=row,label=JSON.stringify(row);
  assert.equal(count,quality==='high'?42:14);
  assert.ok(changed<8,label);
  assert.ok(b>115&&b>r+30&&r>g+12&&hot<.05,label);
  if(quality==='lite')assert.ok(Math.abs(b-result.rows[i-1].b)<25,label);
 }
 console.log('PASS theatre camera, tilted and forward views, high/lite SDR tunnel');
}).catch(error=>{console.error(error);process.exitCode=1;});
