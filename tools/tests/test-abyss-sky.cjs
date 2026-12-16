const assert=require('node:assert/strict');
const {run}=require('../stages/studio-test.cjs');
run('abyss-sky',async({page,origin,pixels,save})=>{
 await page.route('**/aurora.html',route=>route.fulfill({contentType:'text/html',
  body:'<canvas id="output" width="1152" height="648"></canvas>'}));
 await page.goto(origin+'/aurora.html');
 await page.evaluate(async()=>{
  const T=await import('/ar/vendor/three/build/three.module.min.js');
  const {createAbyssSky}=await import('/ar/xr/objects/stage/abyss-sky.js');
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
  const sky=createAbyssSky(group,u);
  const initMs=performance.now()-start;
  const camera=new T.PerspectiveCamera(44,width/height,.04,60);
  const frame=({time=3,reveal=1,gain=1,reducedMotion=false,eye=[0,1.1,4.2],look=[0,1.45,0],hdr=true,fov=44,quality='high',offset=false}={})=>{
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
  window.inspectAurora={frame,renderer,target,rt,u,initial,group,width,height,initMs};
 });
 const shots={
  front:{},wide:{fov:78,look:[0,2.66,0]},reverse:{eye:[-1,1.3,-3.1],look:[.1,2.6,0],fov:62},
  up:{eye:[-1,.25,3.5],look:[0,1.69,0],fov:46},side:{eye:[-2.1,2.7,-.1],look:[1,3.06,0],fov:69},
  zenith:{eye:[0,1.4,0],look:[0,3,.1],fov:74},wideReverse:{eye:[0,.9,-4.2],look:[0,2.5,0],fov:85},
  display:{hdr:false},lite:{quality:'lite'},later:{time:24},low:{eye:[0,.3,4.2],look:[0,1.35,0]},
  shoulder:{eye:[1.1,1.18,3],look:[0,1.6,0]},sideLeft:{eye:[2.1,.5,.4],look:[-1,1.35,0],fov:60}
 };
 const results={};
 for(const [name,state] of Object.entries(shots)){
  results[name]=await page.evaluate(state=>{
   const {frame,renderer,target,width,height}=inspectAurora;
   const data=frame(state);
   let rgb=0,alpha=0,clipped=0,face=0,n=0;
   let emerald=0,blue=0,bright=0;
   for(let i=0;i<data.length;i+=4){
    const max=Math.max(data[i],data[i+1],data[i+2]);
    const luma=.2126*data[i]+.7152*data[i+1]+.0722*data[i+2];
    rgb+=luma;
    const x=(i/4%width)/width,y=1-Math.floor(i/4/width)/height;
    if(Math.abs(x-.5)<.049&&Math.abs(y-.34)<.079){face+=luma;n++;}
    if(max===255)clipped++;
    if(luma>142)bright++;
    if(data[i+1]>70&&data[i+1]>data[i+2]*1.02&&data[i+1]>data[i]*1.63)emerald++;
    if(data[i+2]>65&&data[i+2]>data[i+1]*1.2)blue++;
    alpha+=data[i+3];
   }
   const area=width*height;
   const {calls,triangles}=renderer.info.render;
   return {hdr:target.hdr,calls,triangles,luma:rgb/area,face:face/n,clipped:clipped/area,
    emerald:emerald/area,blue:blue/area,bright:bright/area,alpha:alpha/area};
  },state);
  await pixels(name);
 }
 const checks=await page.evaluate(()=>{
  const {frame,renderer,target,rt,u,initial,group,width,height,initMs}=inspectAurora;
  const diff=(a,b)=>a.reduce((s,v,i)=>s+(Math.abs(v-b[i])>3?1:0),0);
  const front=frame(),repeat=diff(front,frame());
  const left=frame({eye:[-.032,1.1,4.2],look:[-.032,1.45,0]});
  const right=frame({eye:[.032,1.1,4.2],look:[.032,1.45,0]});
  const stereo=diff(left,right);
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
  return {initMs,repeat,stereo,rootDiff,moving,additiveRatio,animated,still,mr,fade,initial,loaded,released};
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
 assert.ok(checks.rootDiff<5000);
 assert.ok(checks.moving<checks.animated*.08);
 assert.ok(checks.additiveRatio<.5);
 for(const [name,result] of Object.entries(results)){
  assert.ok(result.clipped<.015, name+' clipping');
  if(name!=='zenith')assert.ok(result.emerald>.035&&result.blue>.015, name+' spectrum');
  assert.ok(result.calls<=4&&result.triangles<=4000);
  assert.equal(result.alpha,255);
 }
 for(const result of [results.front,results.low,results.display,results.later]){
  assert.ok(result.face<42);
  assert.ok(result.bright>.001&&result.bright<.09);
 }
 assert.ok(results.front.hdr&&!results.display.hdr);
 assert.ok(results.lite.triangles<results.front.triangles);
 console.log('PASS abyss sky, stereo, animation, reduced motion and disposal');
}).catch(error=>{console.error(error);process.exitCode=1;});
