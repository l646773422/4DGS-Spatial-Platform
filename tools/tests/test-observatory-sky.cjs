const assert=require('node:assert/strict');
const {run}=require('../stages/studio-test.cjs');
run('observatory-sky',async({page,origin,pixels,save})=>{
 await page.route('**/orbit.html',route=>route.fulfill({contentType:'text/html',
  body:'<canvas id="output" width="1152" height="648"></canvas>'}));
 await page.goto(origin+'/orbit.html');
 await page.evaluate(async()=>{
  const T=await import('/ar/vendor/three/build/three.module.min.js');
  const {createObservatorySky}=await import('/ar/xr/objects/stage/observatory-sky.js');
  const {DesktopTarget}=await import('/ar/xr/objects/stage/desktop-target.js');
  const canvas=document.querySelector('canvas'),{width,height}=canvas;
  const gl=canvas.getContext('webgl2',{alpha:true,antialias:false,preserveDrawingBuffer:true});
  const renderer=new T.WebGLRenderer({canvas,context:gl,alpha:true,antialias:false});
  renderer.autoClear=false;
  const target=new DesktopTarget(gl);
  target.resize(width,height);
  const rt=new T.WebGLRenderTarget(width,height,{depthBuffer:false,generateMipmaps:false});
  rt.isXRRenderTarget=true;
  const A=new T.Scene(),group=new T.Group();
  A.add(group);
  const initial={...renderer.info.memory};
  const u={stageInverse:{value:new T.Matrix4()},gain:{value:1},viewport:{value:new T.Vector4(0,0,width,height)}};
  const start=performance.now();
  const sky=createObservatorySky(group,u);
  const initMs=performance.now()-start;
  const camera=new T.PerspectiveCamera(45,width/height,.04,60);
  const frame=({time=3,reveal=1,gain=1,reducedMotion=false,eye=[0,1.35,4.35],look=[0,1.32,0],hdr=true,fov=45,quality='high',offset=false}={})=>{
   target.resize(width,height,{hdr});
   renderer.resetState();
   group.rotation.y=offset ? .73 : 0;
   group.position.set(offset?1.6:0,offset ? .41 : 0,offset?-1.3:0);
   group.updateMatrixWorld(true);
   u.stageInverse.value.copy(group.matrixWorld).invert();
   camera.position.fromArray(eye).applyMatrix4(group.matrixWorld);
   camera.lookAt(new T.Vector3(...look).applyMatrix4(group.matrixWorld));
   camera.fov=fov;
   camera.updateMatrixWorld(true);camera.updateProjectionMatrix();
   const before=camera.matrixWorld.clone();
   u.gain.value=gain;
   sky.update({reveal,quality},{clock:{time},intro:{reducedMotion}},'opaque');
   rt.texture.colorSpace=target.hdr?T.LinearSRGBColorSpace:T.SRGBColorSpace;
   renderer.setRenderTargetFramebuffer(rt,target.stageFramebuffer);
   renderer.setRenderTarget(rt);
   gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
   renderer.clear(true,true,false);
   renderer.render(A,camera);
   renderer.setRenderTargetFramebuffer(rt,undefined);
   renderer.resetState();
   target.finishStage();target.resolve();
   const data=new Uint8Array(width*height*4);
   gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,data);
   if(!camera.matrixWorld.equals(before))throw Error('Camera was modified');
   if(gl.getError())throw Error('WebGL error');
   return data;
  };
  window.inspectOrbit={frame,renderer,target,rt,u,initial,group,width,height,initMs};
 });
 const shots={
  front:{},planet:{eye:[0,1.35,4.35],look:[-10,6.4,-24.8],fov:26},
  distant:{eye:[-3,1.1,3.6],look:[-3,1.07,0]},
  horizon:{eye:[0,1.35,4.35],look:[0,.1,0],fov:39},wide:{fov:78,look:[0,2.66,0]},reverse:{eye:[-1,1.3,-3.1],look:[.1,2.6,0],fov:62},
  up:{eye:[-1,.25,3.5],look:[0,1.69,0],fov:46},side:{eye:[-2.1,2.7,-.1],look:[1,3.06,0],fov:69},
  zenith:{eye:[0,1.4,0],look:[0,3,.1],fov:74},wideReverse:{eye:[0,.9,-4.2],look:[0,2.5,0],fov:85},
  display:{hdr:false},lite:{quality:'lite'},later:{time:24},low:{eye:[0,.3,4.2],look:[0,1.35,0]},
  shoulder:{eye:[1.1,1.18,3],look:[0,1.6,0]},sideLeft:{eye:[2.1,.5,.4],look:[-1,1.35,0],fov:60}
 };
 const results={};
 for(const [name,state] of Object.entries(shots)){
  results[name]=await page.evaluate(state=>{
   const {frame,renderer,target,width,height}=inspectOrbit;
   const data=frame(state);
   let rgb=0,alpha=0,clipped=0,face=0,n=0;
   let amber=0,blue=0,bright=0;
   for(let i=0;i<data.length;i+=4){
    const max=Math.max(data[i],data[i+1],data[i+2]);
    const luma=.2126*data[i]+.7152*data[i+1]+.0722*data[i+2];
    rgb+=luma;
    const x=(i/4%width)/width,y=1-Math.floor(i/4/width)/height;
    if(Math.abs(x-.5)<.049&&Math.abs(y-.405)<.079){face+=luma;n++;}
    if(max===255)clipped++;
    if(luma>142)bright++;
    if(data[i]>80&&data[i]>data[i+1]*1.08&&data[i]>data[i+2]*1.42)amber++;
    if(data[i+2]>65&&data[i+2]>data[i+1]*1.2)blue++;
    alpha+=data[i+3];
   }
   const area=width*height;
   const {calls,triangles}=renderer.info.render;
   return {hdr:target.hdr,calls,triangles,luma:rgb/area,face:face/n,clipped:clipped/area,
    amber:amber/area,blue:blue/area,bright:bright/area,alpha:alpha/area};
  },state);
  await pixels(name);
 }
 const checks=await page.evaluate(()=>{
  const {frame,renderer,target,rt,u,initial,group,width,height,initMs}=inspectOrbit;
  const diff=(a,b)=>a.reduce((s,v,i)=>s+(Math.abs(v-b[i])>3?1:0),0);
  const front=frame(),repeat=diff(front,frame());
  const left=frame({eye:[-.032,1.35,4.35],look:[-.032,1.32,0]});
  const right=frame({eye:[.032,1.35,4.35],look:[.032,1.32,0]});
  const stereo=diff(left,right);
  // Locate the warm atmospheric limb, independent of the moving satellites.
  function rim(a){
   let sum=0,n=0;
   for(let y=65;y<157;y++){
    for(let x=280;x<455;x++){
     const k=((height-1-y)*width+x)*4;
     if(a[k]>100&&a[k]>1.11*a[k+1]&&a[k]>1.19*a[k+2]){sum+=x;n++;}
    }
   }
   return sum/n;
  }
  const limbDisparity=rim(left)-rim(right);
  const planet=group.getObjectByName('Crescent world').material.uniforms.planet.value.toArray();
  // In the front shot, the lower edge of the astrolabe crosses the warm
  // crescent's quadrant near y=.38*x-103 at 1152x648. Keep a clear gap.
  let ringClearance=height;
  for(let y=10;y<138;y++){
   for(let x=258;x<431;x++){
    const k=((height-1-y)*width+x)*4;
    if(front[k]>158&&front[k+1]>100&&front[k]>1.07*front[k+2]){
     ringClearance=Math.min(ringClearance,y-.38*x+103);
    }
   }
  }
  const shifted=frame({eye:[.5,1.35,4.35],look:[.5,1.32,0]});
  const tracking=rim(front)-rim(shifted);
  const orbitTests=[];
  for(const label of ['Outer routes','Inner routes']){
   const route=group.getObjectByName(label);
   route.visible=false;
   const without=frame();
   route.visible=true;
   const flow=route.geometry.attributes.flow;
   const radius=route.geometry.attributes.position.getZ(0);
   orbitTests.push({label,period:1/flow.getX(0),radius:Math.abs(radius),visible:diff(front,without)});
  }
  const rootDiff=diff(front,frame({offset:true}));
  const moving=diff(front,frame({time:3+1/72}));
  const faded=frame({gain:.12});
  const energy=p=>p.reduce((s,v,i)=>s+(i%4!==3?v:0),0);
  const additiveRatio=energy(faded)/energy(front);
  const animated=diff(front,frame({time:8}));
  const still=diff(frame({reducedMotion:true}),frame({time:8,reducedMotion:true}));
  const mr=frame({reveal:0}).some(Boolean);
  const fade=frame({reveal:.5})[3];
  const loaded={...renderer.info.memory};
  const textures=new Set();
  group.traverse(o=>{
   if(!o.material)return;
   if(o.material.depthWrite)throw Error('Background writes depth');
   for(const {value} of Object.values(o.material.uniforms))if(value?.isTexture)textures.add(value);
   o.geometry.dispose();o.material.dispose();
  });
  for(const tex of textures)tex.dispose();
  const released={...renderer.info.memory};
  renderer.properties.remove(rt);target.dispose();renderer.dispose();
  return {initMs,repeat,stereo,planet,ringClearance,limbDisparity,tracking,orbitTests,rootDiff,moving,additiveRatio,animated,still,mr,fade,initial,loaded,released};
 });
 console.log(JSON.stringify({front:results.front,checks}));
 save('metrics',{shots,results,checks});
 assert.equal(checks.repeat,0);
 assert.equal(checks.still,0);
 assert.equal(checks.mr,false);
 assert.ok(checks.fade>80&&checks.fade<160);
 assert.deepEqual(checks.released,checks.initial);
 assert.equal(checks.loaded.textures,1);
 assert.ok(checks.stereo>500&&checks.animated>500);
 // At 45 degrees vertical FOV the focal length is 782px, the planet
 // centre is 29.15m ahead of the observer on the view axis.
 assert.deepEqual(checks.planet,[-10,6.4,-24.8,4.51]);
 assert.ok(checks.ringClearance>20&&checks.ringClearance<60);
 assert.ok(checks.limbDisparity>1.2&&checks.limbDisparity<2.25);
 assert.ok(checks.tracking>11&&checks.tracking<16);
 const [far,near]=checks.orbitTests;
 assert.ok(far.period<0&&near.period>0&&-far.period>near.period);
 assert.ok(far.radius>near.radius&&near.visible>250&&far.visible>250);
 assert.ok(checks.rootDiff<5000);
 assert.ok(checks.moving<checks.animated*.08);
 assert.ok(checks.additiveRatio<.5);
 for(const [name,result] of Object.entries(results)){
  assert.ok(result.clipped<.015, name+' clipping');
  assert.ok(result.calls<=4&&result.triangles<=4500);
  assert.equal(result.alpha,255);
 }
 for(const result of [results.front,results.low,results.display,results.later]){
  assert.ok(result.face<42);
  assert.ok(result.blue>.045&&result.bright>.002);
 }
 assert.ok(results.front.hdr&&!results.display.hdr);
 assert.ok(results.planet.amber>.002&&results.planet.bright>.03);
 assert.ok(results.lite.triangles<results.front.triangles);
 console.log('PASS observatory sky, stereo, animation, reduced motion and disposal');
}).catch(error=>{console.error(error);process.exitCode=1;});
