const assert=require('node:assert/strict');
const {run}=require('../stages/studio-test.cjs');
run('pavilion-sky',async({page,origin,pixels,save})=>{
 await page.route('**/ink.html',route=>route.fulfill({contentType:'text/html',
  body:'<canvas id="output" width="1152" height="648"></canvas>'}));
 await page.goto(origin+'/ink.html');
 await page.evaluate(async classic=>{
  const T=await import('/ar/vendor/three/build/three.module.min.js');
  const {createPavilionSky,pavilionReflectionGLSL}=await import('/ar/xr/objects/stage/pavilion-sky.js');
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
  const sky=createPavilionSky(group,u,classic);
  const ridges=group.getObjectByName('Ink mountains').children.filter(o=>o.name.startsWith('Ink ridge'));
  if(ridges.length!==3||!ridges.every(o=>!!o.material.defines.CLASSIC_OPT===classic))throw Error('ridge configuration');
  const initMs=performance.now()-start;
  const proxy=new T.Mesh(new T.PlaneGeometry(90,90),new T.ShaderMaterial({
   uniforms:u,vertexShader:'varying vec3 p;void main(){p=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);}',
   fragmentShader:pavilionReflectionGLSL+' varying vec3 p;void main(){vec3 r=reflect(normalize(p-cameraPosition),vec3(0.,1.,0.));gl_FragColor=vec4(samplePavilionSky(p,r),1.);}'
  }));
  proxy.position.y=-.38;proxy.rotation.x=-Math.PI/2;
  A.add(proxy);
  const camera=new T.PerspectiveCamera(49,width/height,.04,220);
  const frame=({time=3,reveal=1,gain=1,reducedMotion=false,eye=[0,1.55,4.2],look=[0,1.25,0],hdr=true,fov=49,mirror=false}={})=>{
   target.resize(width,height,{hdr});
   renderer.resetState();
   camera.position.fromArray(eye);camera.lookAt(...look);camera.fov=fov;
   camera.updateMatrixWorld(true);camera.updateProjectionMatrix();
   const before=camera.matrixWorld.clone();
   proxy.visible=mirror;
   u.gain.value=gain;
   sky.update({reveal},{clock:{time},intro:{reducedMotion}},'opaque');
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
  window.inspectInk={frame,renderer,target,rt,u,initial,group,proxy,width,height,initMs};
 },process.argv.includes('--classic'));
 const shots={
  moon:{},wide:{fov:65,look:[0,1.55,0]},perspective:{eye:[-1,1.5,3.5],look:[-1,1.0975,0]},
  close:{eye:[.8,1.4,1.75],look:[0,1.27,0],fov:34},
  uplook:{eye:[-1,.25,3.5],look:[0,1.01,0],fov:46},
  reverse:{eye:[-3.1,2.51,-3.2],look:[0,.62,0],fov:55},
  display:{hdr:false},mirror:{mirror:true}
 };
 const results={};
 for(const [name,state] of Object.entries(shots)){
  results[name]=await page.evaluate(state=>{
   const {frame,renderer,target,width,height}=inspectInk;
   const data=frame(state);
   let rgb=0,alpha=0,clipped=0,face=0,n=0;
   let moon=0,sumX=0,sumY=0;
   for(let i=0;i<data.length;i+=4){
    const max=Math.max(data[i],data[i+1],data[i+2]);
    const luma=.2126*data[i]+.7152*data[i+1]+.0722*data[i+2];
    rgb+=luma;
    const x=(i/4%width)/width,y=1-Math.floor(i/4/width)/height;
    if(Math.abs(x-.5)<.049&&Math.abs(y-.51)<.045){face+=luma;n++;}
    if(max===255)clipped++;
    if(luma>165){moon++;sumX+=x;sumY+=y;}
    alpha+=data[i+3];
   }
   const area=width*height;
   const {calls,triangles}=renderer.info.render;
   return {hdr:target.hdr,calls,triangles,luma:rgb/area,face:face/n,clipped:clipped/area,
    moon:moon/area,x:sumX/moon,y:sumY/moon,alpha:alpha/area};
  },state);
  await pixels(name);
 }
 const checks=await page.evaluate(()=>{
  const {frame,renderer,target,rt,u,initial,group,proxy,width,height,initMs}=inspectInk;
  const diff=(a,b)=>a.reduce((s,v,i)=>s+(Math.abs(v-b[i])>3?1:0),0);
  const front=frame(),repeat=diff(front,frame());
  const left=frame({eye:[-.032,1.55,4.2],look:[-.032,1.25,0]});
  const right=frame({eye:[.032,1.55,4.2],look:[.032,1.25,0]});
  const stereo=diff(left,right);
  const animated=diff(front,frame({time:8}));
  const still=diff(frame({reducedMotion:true}),frame({time:8,reducedMotion:true}));
  const mr=frame({reveal:0}).some(Boolean);
  const fade=frame({reveal:.5})[3];
  // Isolate the reflected lunar disc from the direct sky by its lower
  // elevation. Ignore its upper edge, beyond the finite test plane.
  const reflection=frame({mirror:true});
  u.stageDetail.value=.5;
  const trim=diff(reflection,frame({mirror:true}));
  u.stageDetail.value=1;
  const restored=frame({mirror:true}).every((value,i)=>value===reflection[i]);
  let reflected=0,mid=0,minimum=width;
  for(let row=Math.round(height*.574);row<height*.648;row++){
   let span=0;
   for(let x=0;x<width;x++){
    const k=((height-1-row)*width+x)*4;
    if(reflection[k+1]>170){span++;mid+=x;reflected++;}
   }
   minimum=Math.min(minimum,span);
  }
  const reflectionX=mid/(reflected*width),reflectionSpan=minimum/width;
  const loaded={...renderer.info.memory};
  group.traverse(o=>{o.geometry?.dispose();o.material?.dispose();});
  proxy.geometry.dispose();proxy.material.dispose();
  u.pavilionAtlas.value.dispose();
  const released={...renderer.info.memory};
  renderer.properties.remove(rt);target.dispose();renderer.dispose();
  return {initMs,repeat,stereo,animated,still,mr,fade,reflectionX,reflectionSpan,trim,restored,initial,loaded,released};
 });
 console.log(JSON.stringify({moon:results.moon,checks}));
 save('metrics',{shots,results,checks});
 assert.equal(checks.repeat,0);
 assert.equal(checks.still,0);
 assert.equal(checks.mr,false);
 assert.ok(checks.fade>80&&checks.fade<160);
 assert.ok(Math.abs(checks.reflectionX-results.moon.x)<.01);
 assert.ok(checks.reflectionSpan>.054);
 assert.ok(checks.trim>0);
 assert.ok(checks.restored);
 assert.deepEqual(checks.released,checks.initial);
 assert.equal(checks.loaded.textures,1);
 assert.ok(checks.stereo>500&&checks.animated>500);
 for(const [name,result] of Object.entries(results)){
  if(name!=='mirror')assert.ok(result.calls<=5&&result.triangles<=5000);
  assert.ok(result.clipped<.02&&result.alpha===255);
 }
 for(const status of [results.moon,results.display]){
  assert.ok(status.moon>.008&&status.moon<.026);
  assert.ok(status.x>.415&&status.x<.45&&status.y>.18&&status.y<.28);
  assert.ok(status.face<65);
 }
 assert.ok(results.moon.hdr&&!results.display.hdr);
 console.log('PASS pavilion sky, moon, stereo, cloud movement, reflection shader and disposal');
}).catch(error=>{console.error(error);process.exitCode=1;});
