// Run from the repository root with Node and local Playwright + Chromium.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process');

async function pixels(){
 const path='/ar/xr/objects/stage/';
 const [T,{createObservatoryLift},{createObservatorySky},{ThreeStageHost},{DesktopTarget}]=await Promise.all([
  import('/ar/vendor/three/build/three.module.min.js'),import(path+'observatory-lift.js'),import(path+'observatory-sky.js'),
  import(path+'three-stage-host.js'),import(path+'desktop-target.js')
 ]);
 const check=(v,s)=>{if(!v)throw Error(s);};
 const w=1280,h=720;
 const canvas=document.createElement('canvas');
 canvas.width=w;canvas.height=h;
 const gl=canvas.getContext('webgl2',{alpha:true,preserveDrawingBuffer:true,antialias:false});
 check(gl,'WebGL2 unavailable');
 const gpu=gl.getExtension('WEBGL_debug_renderer_info');
 const host=new ThreeStageHost(gl,{production:true,desktop:true});
 const target=new DesktopTarget(gl);
 const A=new T.Scene(),back=new T.Group();
 A.add(back);
 const uniforms={stageInverse:{value:new T.Matrix4()},viewport:{value:new T.Vector4(0,0,w,h)},
  gain:{value:1},clock:{value:0},music:{value:new T.Vector4()},beat:{value:.4},impact:{value:0}};
 const sky=createObservatorySky(back,uniforms);
 const light=createObservatoryLift(back,uniforms);
 const images={},frames={};
 const screen=new T.Mesh(new T.BoxGeometry(1.98,22,.32),new T.MeshBasicMaterial({color:0}));
 screen.position.set(5.18,2,-8.11);back.add(screen);
 const metal=back.getObjectByName('Transfer stations and car');
 const tube=back.getObjectByName('Transit column');
 const signals=back.getObjectByName('Lift energy and signals');
 const travel=metal.material.uniforms.travel.value;
 metal.parent.updateMatrix();
 const {attributes}=metal.geometry;
 const {position,moving,finish}=attributes;
 let apex=0,bottom=0,widest=0,radius=0,jaws=0;
 const bearings=[];
 for(let i=0;i<position.count;i++){
  const v=new T.Vector3().fromBufferAttribute(position,i);
  if(moving.getX(i)){
   apex=Math.max(apex,v.y);bottom=Math.min(bottom,v.y);
   widest=Math.max(widest,Math.hypot(v.x,v.z));
   if(Math.abs(Math.abs(v.x)-.575)<.105&&Math.abs(v.z-.087)<.154&&Math.abs(Math.abs(v.y)-.726)<.173){
    jaws++;bearings.push(v);
   }
  }
  radius=Math.max(radius,v.applyMatrix4(metal.parent.matrix).length());
 }
 const cycle=[];
 for(let frame=0;frame<=132;frame++){
  uniforms.clock.value=frame*.1;
  light.update({quality:'high',reveal:1},{clock:{time:frame*.1}});
  cycle.push(travel.y);
 }
 const maxY=Math.max(...cycle),minY=Math.min(...cycle);
 const docking={maxY,minY,topGap:6.52-maxY-apex,bottomGap:minY+bottom+6.41,
  widest,innerMargin:1.18*Math.cos(Math.PI/12)-widest,jaws,radius,
  speed:Math.max(...cycle.slice(1).map((v,i)=>Math.abs(v-cycle[i])*10))};
 const camera=new T.PerspectiveCamera(44,w/h,.05,60);
 const result={docking,gpu:gpu?gl.getParameter(gpu.UNMASKED_RENDERER_WEBGL):'unknown',frames};
 const before={...host.renderer.info.memory};
 host.box={A,C:new T.Scene(),punch:new T.Scene(),update(){},eye(){},dispose(){
  const owned=new Set();
  A.traverse(o=>{
   if(!o.geometry)return;
   owned.add(o.geometry);owned.add(o.material);
   for(const u of Object.values(o.material.uniforms||{}))if(u.value?.isTexture)owned.add(u.value);
  });
  for(const o of owned)o.dispose();
 }};
 async function draw(name,options={}){
  const {hdr=false,eye=0,time=.01,position=[0,1.35,4.35],aim=[0,1.32,0],fov=45,
   reveal=1,props=false,mask=false,still=false,turn=0,origin=[0,0,0],pulse=.4,
   quality='high',alpha=1}=options;
  back.position.fromArray(origin);back.rotation.y=turn;back.updateMatrixWorld();
  uniforms.stageInverse.value.copy(back.matrixWorld).invert();
  uniforms.clock.value=still?0:time;uniforms.music.value.set(.61,.36,.25,.16);
  const frame={clock:{time},intro:{reducedMotion:still}};
  sky.update({reveal:props?reveal:0,quality},frame);
  light.update({reveal,quality,pulse},frame);
  screen.visible=mask;
  tube.visible=signals.visible=options.glow!==false;
  target.resize(w,h,{hdr});
  if(hdr)check(target.hdr,'HDR unavailable');
  const fb=target.stageFramebuffer;
  camera.fov=fov;camera.updateProjectionMatrix();
  camera.position.fromArray(position).applyMatrix4(back.matrixWorld);
  camera.lookAt(new T.Vector3(...aim).applyMatrix4(back.matrixWorld));
  camera.translateX(eye);
  camera.updateMatrixWorld();
  const view={viewport:{x:0,y:0,width:w,height:h},matrix:camera.matrixWorld.elements,
   viewMatrix:camera.matrixWorldInverse.elements,projection:camera.projectionMatrix.elements};
  for(let i=0;i<100;i++){
   host.update({framebufferWidth:w,framebufferHeight:h,time},{stageRoot:{}},'opaque');
   gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
   gl.disable(gl.SCISSOR_TEST);
   gl.clearColor(0,0,0,alpha);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
   host.draw('A',view,fb,hdr);host.draw('C',view,fb,hdr);
   if(host.warmed)break;
   await new Promise(resolve=>requestAnimationFrame(resolve));
  }
  check(host.warmed&&!host.error,'shader not ready');
  if(hdr)target.finishStage();
  target.resolve({fxaa:hdr});
  const px=new Uint8Array(w*h*4);
  gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,px);
  const info=host.renderer.info;
  const error=gl.getError();
  let opaque=0,total=0,spark=0,xWeighted=0,luma=0,cool=0;
  for(let i=0;i<px.length;i+=4){
   const light=(px[i]+2*px[i+1]+px[i+2])*.25;
   if(px[i+3]===255)opaque++;
   if(px[i+3]>0){total++;luma+=light;}
   if(px[i+1]>px[i]+24&&px[i+1]>72){cool++;xWeighted+=i/4%w;}
   if(light>155)spark++;
  }
  const out=frames[name]={points:info.render.points,mean:+(luma/Math.max(1,total)).toFixed(2),cool,
   center:+(xWeighted/Math.max(1,cool)).toFixed(2),opaque,total,spark,
   draws:info.render.calls,triangles:info.render.triangles,error,...info.memory};
  check(error===gl.NO_ERROR,'GL regression '+name);
  if(!props)check(out.draws<=4&&out.triangles<=4500,'lift budget exceeded '+JSON.stringify(out));
  if(options.capture!==false)images[name]=canvas.toDataURL().split(',')[1];
  return px;
 }
 function diff(a,b){
  let total=0,alpha=0,significant=0;
  for(let i=0;i<a.length;i+=4){
   if(a[i+3]!==b[i+3])alpha++;
   const d=Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]));
   total+=d;if(d>8)significant++;
  }
  return {mean:total/(w*h),alpha,significant};
 }
 await draw('assembling',{reveal:.646});
 const direct=await draw('isolated');
 const covered=await draw('blocked',{mask:true});
 result.occlusion=diff(direct,covered);
 await draw('lite',{quality:'lite',capture:false});
 const moved=await draw('moved',{turn:.73,origin:[1.5,.81,-2],capture:false});
 result.local=diff(direct,moved);
 const left=await draw('left',{eye:-.032,capture:false});
 const right=await draw('right',{eye:.032,capture:false});
 result.stereo=diff(left,right);
 const frozen=await draw('frozen',{still:true,time:.01,capture:false});
 const still=await draw('still',{still:true,time:388,pulse:.86,capture:false});
 result.frozen=diff(frozen,still);
 const pulse=await draw('pulse',{time:4.77,pulse:.89,capture:false});
 result.motion=diff(direct,pulse);
 await draw('hidden',{reveal:0,alpha:.35,capture:false});
 const metalOnly=await draw('metal',{glow:false,alpha:.35,capture:false});
 const additive=await draw('additive',{alpha:.35,capture:false});
 result.alpha=diff(metalOnly,additive);
 await draw('front',{props:true});
 await draw('hdr',{props:true,hdr:true});
 await draw('reverse',{props:true,position:[14.46,4.6,-31.7],aim:[10.16,1.89,-20],hdr:true,fov:65});
 await draw('side',{props:true,position:[14.86,2.69,-15.12],aim:[10.16,4.63,-20],hdr:true,fov:67});
 await draw('top',{props:true,position:[8.85,8.72,-13.98],aim:[10.16,6.48,-20],hdr:true,fov:46,time:2.68});
 await draw('bottom',{props:true,position:[7.87,-7.43,-14.1],aim:[10.16,-6.03,-20],hdr:true,fov:51,time:9.25});
 await draw('cab',{props:true,position:[10.53,2.88,-16.73],aim:[10.16,2.33,-20],hdr:true,fov:66});
 await draw('shaft',{props:true,position:[8.98,.05,-19.1],aim:[10.16,6.52,-20],hdr:true,fov:81});
 host.dispose();target.dispose();
 result.after={...host.renderer.info.memory};
 check(result.after.textures===before.textures&&result.after.geometries===before.geometries,'dispose leaked');
 result.error=gl.getError();
 return {images,result};
}

(async()=>{
 const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
 const root=path.resolve(__dirname, '../..');
 const dir=path.join(root,'test-results/stage-upgrade/observatory-lift',process.argv.includes('--software')?'software':'');
 const server=spawn(process.env.PYTHON||'python',['-u','tools/stages/serve-probe.py','--port','0'],
  {cwd:root,windowsHide:true,stdio:['ignore','pipe','ignore']});
 let browser;
 try{
  const port=await new Promise((resolve,reject)=>{
   server.stdout.once('data',d=>resolve(Number(d.toString().trim())));
   server.once('error',reject);server.once('exit',code=>reject(Error('probe server exited '+code)));
  });
  const executablePath=process.env.CHROME_EXECUTABLE||(
   process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined);
  const flags=process.argv.includes('--software')?['--use-angle=swiftshader','--enable-unsafe-swiftshader']:[];
  browser=await chromium.launch({headless:true,executablePath,args:flags});
  const page=await browser.newPage(),errors=[],requests=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',m=>{if(m.type()==='error'||/GL_INVALID|X3595/.test(m.text()))errors.push(m.text());});
  const prefix='http://127.0.0.1:'+port;
  const url=prefix+'/lift-test.html';
  await page.route(url,route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Quantum lift probe</title>'}));
  page.on('request',r=>requests.push(r.url()));
  await page.goto(url);
  const {images,result}=await page.evaluate(pixels);
  fs.mkdirSync(dir,{recursive:true});
  for(const [name,png] of Object.entries(images))fs.writeFileSync(path.join(dir,name+'.png'),Buffer.from(png,'base64'));
  fs.writeFileSync(path.join(dir,'metrics.json'),JSON.stringify(result,null,2)+'\n');
  console.log(result.gpu,result.docking,result.occlusion,result.stereo,result.local,result.alpha);
  console.table(result.frames);
  assert.deepEqual(errors,[]);
  assert.ok(requests.every(r=>r.startsWith(prefix+'/')));
  assert.equal(result.error,0);
  assert.equal(result.frames.isolated.draws,3);
  assert.equal(result.frames.hidden.draws,0);
  assert.equal(result.alpha.alpha,0);
  assert.ok(result.alpha.significant>900);
  assert.ok(result.docking.topGap>.08&&result.docking.bottomGap>.08);
  assert.ok(result.docking.innerMargin>.014&&result.docking.radius<40);
  assert.ok(result.docking.jaws>72);
  assert.ok(result.stereo.significant>1200);
  assert.ok(result.local.mean<.25);
  assert.equal(result.frozen.mean,0);
  assert.ok(result.motion.significant>500);
  assert.ok(result.occlusion.significant>1600);
  console.log('PASS orbital lift, rigid cabin, bearings, stereo, additive alpha, depth and disposal');
 }finally{await browser?.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
