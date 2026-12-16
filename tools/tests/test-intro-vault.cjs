const assert=require('node:assert/strict');
const {run}=require('../stages/studio-test.cjs');
const {spawn}=require('node:child_process');
const path=require('node:path');
const {once}=require('node:events');

// Optional recording of just the vault component using production timing.
// Each JPEG is a readback of the resolved HDR/WebGL canvas, without overlays.
async function record({page,root,file,save}){
 const executable=process.env.FFMPEG||path.join(root,'dist/stage-tools/ffmpeg-9.1-essentials_build/bin/ffmpeg.exe');
 const rate=30,frames=rate*6;
 await page.evaluate(async()=>{
  const {sampleIntro,loadIntro}=await import('/ar/xr/objects/stage/opening.js');
  const config=await loadIntro();
  const {frame,width,height}=inspectVault;
  let previous=null;
  window.filmFrame=time=>{
   const state=sampleIntro(config,'wormhole-full',time);
   const data=frame({...state,...state.config});
   let luma=0,change=0;
   for(let i=0;i<data.length;i+=16){
    luma+=.2126*data[i]+.7152*data[i+1]+.0722*data[i+2];
    if(previous)change+=Math.abs(data[i]-previous[i])+Math.abs(data[i+1]-previous[i+1])+Math.abs(data[i+2]-previous[i+2]);
   }
   previous=data;
   const k=4/(width*height);
   return {time,luma:luma*k,change:change*k/3,jpeg:document.querySelector('canvas').toDataURL('image/jpeg',.97).split(',')[1]};
  };
 });
 const video=spawn(executable,['-hide_banner','-loglevel','error','-y','-f','image2pipe','-framerate',String(rate),
  '-vcodec','mjpeg','-i','pipe:0','-c:v','libx264','-crf','14','-pix_fmt','yuv420p','-movflags','+faststart',file('passage.mp4')],
  {windowsHide:true,stdio:['pipe','ignore','inherit']});
 const completed=once(video,'close');
 const measurements=[];
 try{
  for(let i=0;i<frames;i++){
   const {jpeg,...stats}=await page.evaluate(t=>filmFrame(t),i/rate);
   measurements.push(stats);
   if(!video.stdin.write(Buffer.from(jpeg,'base64')))await once(video.stdin,'drain');
  }
  video.stdin.end();
  const [code]=await completed;
  assert.equal(code,0);
  const peak=Math.max(...measurements.map(m=>m.change));
  save('motion',{rate,frames,peak,measurements});
  assert.ok(peak>1&&peak<32,'Unexpected adjacent-frame brightness change');
 }finally{if(video.exitCode===null)video.kill();}
}

run('intro-vault',async({page,origin,pixels,save,root,file})=>{
 await page.route('**/vault.html',route=>route.fulfill({contentType:'text/html',
  body:'<canvas id="output" width="1152" height="648"></canvas>'}));
 await page.goto(origin+'/vault.html');
 await page.evaluate(async()=>{
  const T=await import('/ar/vendor/three/build/three.module.min.js');
  const {createVault}=await import('/ar/xr/objects/stage/intro-vault.js');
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
  const vault=createVault(group);
  const camera=new T.PerspectiveCamera(39,width/height,.04,60);
  const frame=({time=2,tunnel=.56,tunnelAlpha=1,vaultAlpha=0,burst=0,reducedMotion=false,particles=1,
   quality='high',gain=1,colors,preset,eye=[0,1.55,4.2],look=[0,1.117,0],hdr=true,fov=39}={})=>{
   target.resize(width,height,{hdr});
   renderer.resetState();
   camera.position.fromArray(eye);camera.lookAt(...look);camera.fov=fov;
   camera.updateMatrixWorld(true);camera.updateProjectionMatrix();
   const before=camera.matrixWorld.clone();
   vault.update({preset,time,tunnel,tunnelAlpha,vaultAlpha,burst,reducedMotion,config:{particles,colors},quality,gain});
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
  window.inspectVault={frame,renderer,target,rt,vault,initial,group,width,height};
 });
 const shots={
  accretion:{tunnel:.08,time:.32},
  transit:{},
  opening:{tunnel:.88,time:3.22},
  crossing:{tunnel:.91,time:3.57,tunnelAlpha:.42,vaultAlpha:.72},
  sanctuary:{tunnelAlpha:0,vaultAlpha:1,time:6},
  chime:{tunnelAlpha:0,vaultAlpha:1,time:11,burst:.56},
  sidelong:{eye:[1.06,1.5,3.62],fov:52},
  oblique:{eye:[-1.33,1.13,3.52],fov:50,tunnelAlpha:0,vaultAlpha:1,time:8.12},
  close:{eye:[.27,1.75,2.23],fov:65,tunnelAlpha:0,vaultAlpha:1,time:7},
  sdr:{hdr:false},
  'sdr-sanctuary':{tunnelAlpha:0,vaultAlpha:1,time:6,hdr:false}
 };
 const results={};
 for(const [name,state] of Object.entries(shots)){
  results[name]=await page.evaluate(state=>{
   const {frame,renderer,target,width,height}=inspectVault;
   const data=frame(state);
   let rgb=0,clipped=0,hot=0,a=0,inner=0,n=0;
   for(let i=0;i<data.length;i+=4){
    const max=Math.max(data[i],data[i+1],data[i+2]);
    const luma=.2126*data[i]+.7152*data[i+1]+.0722*data[i+2];
    rgb+=luma;
    const x=(i/4%width)/width,y=Math.floor(i/4/width)/height;
    if(Math.abs(x-.5)<.2&&Math.abs(y-.5)<.14){inner+=luma;n++;}
    if(max===255)clipped++;
    if(luma>200)hot++;
    a+=data[i+3];
   }
   const area=width*height;
   const {calls,triangles,points}=renderer.info.render;
   return {hdr:target.hdr,calls,triangles,points,luma:rgb/area,center:inner/n,clipped:clipped/area,hot:hot/area,alpha:a/area};
  },state);
  await pixels(name);
 }
 if(process.argv.includes('--film'))await record({page,root,file,save});
 const checks=await page.evaluate(()=>{
  const {frame,renderer,target,rt,vault,initial,group,width,height}=inspectVault;
  const diff=(a,b)=>a.reduce((s,v,i)=>s+(Math.abs(v-b[i])>4?1:0),0);
  const transit=frame();
  const replay=diff(transit,frame());
  const left=frame({eye:[-.032,1.55,4.2],look:[-.032,1.117,0]});
  const right=frame({eye:[.032,1.55,4.2],look:[.032,1.117,0]});
  const stereo=diff(left,right);
  const motion=diff(transit,frame({time:2.14,tunnel:.61}));
  const reduced=diff(frame({reducedMotion:true}),frame({time:3,reducedMotion:true}));
  const door=diff(frame({reducedMotion:true,tunnel:.1}),frame({reducedMotion:true,tunnel:.88}));
  const color=diff(transit,frame({colors:['#ff8837','#eed941','#98aafe']}));
  const particles=diff(transit,frame({particles:0}));
  const full=frame({tunnelAlpha:0,vaultAlpha:1});
  const light=frame({quality:'lite',tunnelAlpha:0,vaultAlpha:1});
  const tier=diff(full,light);
  const foot=frame({preset:'stage-materialize',tunnelAlpha:0,vaultAlpha:0,burst:.61,hdr:false});
  const floor={lit:0,above:0,alpha:0,calls:renderer.info.render.calls};
  for(let i=0;i<foot.length;i+=4){
   if(foot[i+2]>3){
    floor.lit++;
    if(i>=width*height*2)floor.above++;
   }
   floor.alpha+=foot[i+3];
  }
  const footHDR=frame({preset:'stage-materialize',tunnelAlpha:0,vaultAlpha:0,burst:.61});
  floor.hdrAlpha=footHDR.reduce((s,v,i)=>s+(i%4===3?v:0),0);
  floor.hdrLit=footHDR.reduce((s,v,i)=>s+(i%4===2&&v>3?1:0),0);
  const hidden=frame({tunnelAlpha:0,vaultAlpha:0}).some(Boolean);
  const loaded={...renderer.info.memory};
  vault.dispose();vault.dispose();
  const released={...renderer.info.memory};
  renderer.properties.remove(rt);target.dispose();renderer.dispose();
  return {replay,stereo,motion,reduced,door,color,particles,tier,floor,hidden,initial,loaded,released,children:group.children.length};
 });
 console.log(JSON.stringify({transit:results.transit,sanctuary:results.sanctuary,checks}));
 save('metrics',{shots,results,checks});
 assert.equal(checks.replay,0);
 assert.equal(checks.reduced,0);
 assert.ok(checks.door>10000);
 assert.equal(checks.hidden,false);
 assert.equal(checks.floor.calls,1);
 assert.equal(checks.floor.alpha,0);
 assert.equal(checks.floor.above,0);
 assert.ok(checks.floor.lit>200&&checks.floor.hdrLit>200);
 assert.equal(checks.floor.hdrAlpha,0);
 assert.equal(checks.children,0);
 assert.deepEqual(checks.released,checks.initial);
 assert.equal(checks.loaded.textures,1);
 assert.ok(checks.motion>10000&&checks.stereo>10000&&checks.particles>500&&checks.color>10000&&checks.tier>100);
 assert.ok(results.transit.hdr&&!results.sdr.hdr);
 assert.ok(results.sanctuary.center<85);
 for(const result of Object.values(results)){
  assert.ok(result.calls<=9&&result.triangles<26000);
  assert.ok(result.luma>2&&result.luma<175&&result.clipped<.08&&result.alpha===255);
 }
 console.log('PASS vault HDR/Display, stereo, motion controls, palette, handoff and disposal');
}).catch(error=>{console.error(error);process.exitCode=1;});
