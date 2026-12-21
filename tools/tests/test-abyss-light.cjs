// Run from the repository root with Node and local Playwright + Chromium.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process');

async function pixels(classic){
 const path='/ar/xr/objects/stage/';
 const [T,{createAbyssLight},{createAbyssSky},{ThreeStageHost},{DesktopTarget}]=await Promise.all([
  import('/ar/vendor/three/build/three.module.min.js'),import(path+'abyss-light.js'),import(path+'abyss-sky.js'),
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
 const sky=createAbyssSky(back,uniforms);
 const light=createAbyssLight(back,uniforms,classic);
 const images={},frames={};
 const deck=new T.Mesh(new T.CylinderGeometry(2.45,2.23,.4,12),new T.MeshBasicMaterial({color:0x061322}));
 deck.position.y=-.2;
 const altar=new T.Mesh(new T.CylinderGeometry(1.6,1.2,.35,12),new T.MeshBasicMaterial({color:0x10252b}));
 altar.position.set(0,-1.525,-7.15);
 const screen=new T.Mesh(new T.BoxGeometry(1.08,8,.21),new T.MeshBasicMaterial({color:0}));
 screen.position.set(0,2,-4.08);
 back.add(deck,altar,screen);
 const camera=new T.PerspectiveCamera(44,w/h,.05,60);
 const result={gpu:gpu?gl.getParameter(gpu.UNMASKED_RENDERER_WEBGL):'unknown',frames};
 const before={...host.renderer.info.memory};
 host.box={A,C:new T.Scene(),punch:new T.Scene(),update(){},eye(view){light.eye?.(view);},dispose(){
  const owned=new Set();
  A.traverse(o=>{
   if(!o.geometry)return;
   owned.add(o.geometry);owned.add(o.material);
   for(const u of Object.values(o.material.uniforms||{}))if(u.value?.isTexture)owned.add(u.value);
  });
  for(const o of owned)o.dispose();
 }};
 async function draw(name,options={}){
  const {hdr=false,eye=0,time=2.21,position=[0,1.1,4.4],aim=[0,1.45,0],fov=44,
   reveal=1,props=false,mask=false,still=false,turn=0,origin=[0,0,0],pulse=.4,
   quality='high',alpha=1}=options;
  back.position.fromArray(origin);back.rotation.y=turn;back.updateMatrixWorld();
  uniforms.stageInverse.value.copy(back.matrixWorld).invert();
  uniforms.clock.value=still?0:time;uniforms.music.value.set(.61,.36,.25,.16);
  const frame={clock:{time},intro:{reducedMotion:still},stageRoot:{matrix:back.matrixWorld.elements}};
  sky.update({reveal:props?reveal:0,quality},frame);
  light.update({reveal,quality,pulse},frame);
  screen.visible=mask;deck.visible=altar.visible=props;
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
  let opaque=0,total=0,spark=0,xWeighted=0,luma=0,mint=0;
  for(let i=0;i<px.length;i+=4){
   const light=(px[i]+2*px[i+1]+px[i+2])*.25;
   if(px[i+3]===255)opaque++;
   if(px[i+3]>0){total++;luma+=light;}
   if(px[i+1]>px[i]+24&&px[i+1]>72){mint++;xWeighted+=i/4%w;}
   if(light>155)spark++;
  }
  const out=frames[name]={points:info.render.points,mean:+(luma/Math.max(1,total)).toFixed(2),mint,
   center:+(xWeighted/Math.max(1,mint)).toFixed(2),opaque,total,spark,
   draws:info.render.calls,triangles:info.render.triangles,error,...info.memory};
  check(error===gl.NO_ERROR,'GL regression '+name);
  if(!props)check(out.draws<=5&&out.triangles<3800,'light budget exceeded');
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
 const direct=await draw('isolated');
 function luminance(px,x,y,z=-7.15){
  const v=new T.Vector3(x,y,z).project(camera);
  const cx=Math.round((v.x+1)*w*.5),cy=Math.round((v.y+1)*h*.5);
  let sum=0;
  for(let i=-4;i<=4;i++)for(let j=-4;j<=4;j++){
   const q=((cy+i)*w+cx+j)*4;
   sum+=(px[q]+2*px[q+1]+px[q+2])*.25;
  }
  return +(sum/81).toFixed(2);
 }
 result.profile={};
 for(const [key,x,y] of [['altar',0,-.54],['face',0,2.43],['upper',0,5],['edge',.53,5],['outer',1.24,5],['off',2.84,5]]){
  result.profile[key]=luminance(direct,x,y);
 }
 await draw('opening',{reveal:.28,capture:false});
 const covered=await draw('blocked',{mask:true});
 result.profile.blocked=luminance(covered,0,5);
 await draw('lite',{quality:'lite'});
 const moved=await draw('moved',{turn:.73,origin:[1.5,.81,-2],capture:false});
 result.local=diff(direct,moved);
 const left=await draw('left',{eye:-.032,capture:false});
 const right=await draw('right',{eye:.032,capture:false});
 result.stereo=diff(left,right);
 const frozen=await draw('frozen',{still:true,time:.01,capture:false});
 const still=await draw('still',{still:true,time:388,pulse:.86,capture:false});
 result.frozen=diff(frozen,still);
 const pulse=await draw('pulse',{time:3.77,pulse:.89,capture:false});
 result.motion=diff(direct,pulse);
 const hidden=await draw('hidden',{reveal:0,alpha:.35,capture:false});
 const additive=await draw('additive',{alpha:.35,capture:false});
 result.alpha=diff(hidden,additive);
 await draw('front',{props:true});
 await draw('hdr',{props:true,hdr:true});
 await draw('reverse',{props:true,position:[.22,1.91,-14.87],aim:[0,1.89,-6.95],hdr:true,fov:65});
 await draw('side',{props:true,position:[5.31,.73,-7.56],aim:[0,1.91,-7.15],hdr:true,fov:74});
 await draw('under',{props:true,position:[.12,4.7,-1.71],aim:[.2,-6.41,-6.43],hdr:true,fov:78});
 const lower={position:[-2.66,-3.65,3.8],aim:[0,-6.5,-4.25],fov:66};
 await draw('depths',{...lower,props:true,hdr:true});
 const mist=await draw('fog',{...lower,capture:false});
 const bare=await draw('no-fog',{...lower,quality:'lite',capture:false});
 result.fog=diff(mist,bare);
 await draw('inside',{props:true,position:[-.412,1.21,-7.11],aim:[.12,12.9,-7.31],hdr:true,fov:72});
 await draw('axial',{props:true,position:[0,.41,-7.15],aim:[0,12.9,-7.15],hdr:true,fov:72});
 check(back.getObjectByName('Sunken fog').visible===!classic,'upward fog culling');
 await draw('restored-fog',{...lower,capture:false});
 check(back.getObjectByName('Sunken fog').visible,'fog not restored below deck');
 host.dispose();target.dispose();
 result.after={...host.renderer.info.memory};
 check(result.after.textures===before.textures&&result.after.geometries===before.geometries,'dispose leaked');
 result.error=gl.getError();
 return {images,result};
}

(async()=>{
 const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
 const root=path.resolve(__dirname, '../..');
 const dir=path.resolve(root,process.env.STUDIO_OUT||'test-results/stage-upgrade/abyss-light',process.argv.includes('--software')?'software':'');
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
  const url=prefix+'/light-test.html';
  await page.route(url,route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Abyss light probe</title>'}));
  page.on('request',r=>requests.push(r.url()));
  await page.goto(url);
  const {images,result}=await page.evaluate(pixels,process.argv.includes('--classic'));
  fs.mkdirSync(dir,{recursive:true});
  for(const [name,png] of Object.entries(images))fs.writeFileSync(path.join(dir,name+'.png'),Buffer.from(png,'base64'));
  fs.writeFileSync(path.join(dir,'metrics.json'),JSON.stringify(result,null,2)+'\n');
  console.log(result.gpu,result.profile,result.motion,result.stereo,result.local,result.alpha);
  console.table(result.frames);
  assert.deepEqual(errors,[]);
  assert.ok(requests.every(r=>r.startsWith(prefix+'/')));
  assert.equal(result.error,0);
  assert.equal(result.frames.isolated.draws,4);
  assert.equal(result.frames.hidden.draws,0);
  assert.equal(result.frames.lite.draws,3);
  assert.equal(result.frames.isolated.points,832);
  assert.equal(result.frames.lite.points,304);
  assert.ok(result.frames.opening.spark<result.frames.isolated.spark);
  assert.ok(result.fog.significant>50000);
  for(const frame of [result.frames.axial,result.frames.inside]){
   assert.ok(frame.mean>8&&frame.mean<148,'near-eye exposure escaped');
   assert.ok(frame.spark<frame.total*.35,'large saturated area inside light');
  }
  assert.equal(result.alpha.alpha,0);
  assert.ok(result.stereo.significant>1200);
  assert.ok(result.local.mean<.25);
  assert.equal(result.frozen.mean,0);
  assert.ok(result.motion.significant>500);
  assert.ok(result.profile.altar>180&&result.profile.upper>180&&result.profile.face<112);
  assert.ok(result.profile.edge>result.profile.outer&&result.profile.outer>result.profile.off);
  assert.equal(result.profile.blocked,0);
  console.log('PASS volumetric shaft, low fog, stereo, frame transform, additive alpha, depth occlusion, disposal');
 }finally{await browser?.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
