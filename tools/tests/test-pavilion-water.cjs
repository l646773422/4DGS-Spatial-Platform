// Run from the repository root with Node and local Playwright + Chromium.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process');

async function pixels(){
 const path='/ar/xr/objects/stage/';
 const [T,{createPavilionWater},{createPavilionSky},{createPavilionLamps,PAVILION_LAMPS,lampField},
  {ThreeStageHost},{DesktopTarget},{createPavilionLife}]=await Promise.all([
  import('/ar/vendor/three/build/three.module.min.js'),import(path+'pavilion-water.js'),import(path+'pavilion-sky.js'),
  import(path+'pavilion-lamps.js'),import(path+'three-stage-host.js'),import(path+'desktop-target.js'),
  import(path+'pavilion-life.js')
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
 const uniforms={stageDetail:{value:1},stageInverse:{value:new T.Matrix4()},viewport:{value:new T.Vector4(0,0,w,h)},
  gain:{value:1},clock:{value:0},music:{value:new T.Vector4()},beat:{value:.4},impact:{value:0}};
 const sky=createPavilionSky(back,uniforms);
 const field=lampField(uniforms);
 const lamps=createPavilionLamps(back,uniforms,field);
 const water=createPavilionWater(back,uniforms,field);
 const life=createPavilionLife(back,uniforms);
 const surface=back.getObjectByName('Mirror pool'),images={},frames={};
 const model=back.getObjectByName('Pavilion reflection bounds');
 const plinth=new T.Mesh(new T.CylinderGeometry(2.46,2.93,.39,96),new T.MeshBasicMaterial({color:0x10252b}));
 plinth.position.y=-.195;back.add(plinth);
 const camera=new T.PerspectiveCamera(39,w/h,.05,60);
 const result={gpu:gpu?gl.getParameter(gpu.UNMASKED_RENDERER_WEBGL):'unknown',frames};
 // Validate each projected contact against a vertex of the actual GLB.
 // Stage mesh quantization and the Blender-to-glTF axis change are included.
 const {loadSetAssets}=await import(path+'assets.js');
 const assets=await loadSetAssets('celestial-pavilion',host.renderer);
 const hooks=assets.scene.getObjectByName('Gilt_joinery')??assets.scene.getObjectByName('Gilt joinery');
 hooks.updateWorldMatrix(true,false);
 const verts=hooks.geometry.attributes.position;
 const positions=Array.from({length:verts.count},(_,i)=>
  new T.Vector3().fromBufferAttribute(verts,i).applyMatrix4(hooks.matrixWorld));
 // A suspension point is the axis of the 9 mm hanger just above the lamp.
 const errors=PAVILION_LAMPS.map(([x,y,z])=>{
  const p=new T.Vector3(x,y+.263,z);
  return Math.min(...positions.map(q=>Math.abs(q.distanceTo(p)-.009)))*1000;
 });
 result.contacts={matched:errors.length,worstMM:Math.max(...errors)};
 const trail=new T.Mesh(hooks.geometry.clone(),new T.MeshBasicMaterial({color:0x88613f}));
 trail.applyMatrix4(hooks.matrixWorld);back.add(trail);
 assets.dispose();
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
  const {hdr=false,eye=0,time=2.21,position=[0,1.6,4.2],aim=[0,1.117,0],fov=39,
   reveal=1,props=true,reflect=true,still=false,turn=0,origin=[0,0,0],bpm=120,quality='high'}=options;
  back.position.fromArray(origin);
  back.rotation.y=turn;
  back.updateMatrixWorld();
  uniforms.stageInverse.value.copy(back.matrixWorld).invert();
  uniforms.clock.value=still?0:time;
  const frame={clock:{time,bpm},intro:{reducedMotion:still}};
  sky.update({reveal:props?reveal:0},frame);
  lamps.update({reveal:props?reveal:0},frame);
  water.update({reveal:options.lifeOnly?0:reveal,quality},frame);
  life.update({reveal:props||options.lifeOnly?reveal:0,quality,effects:options.effects},frame);
  if(props&&reveal>.1){
   const {wick,tilt}=back.getObjectByName('Gilt ribs and silk').material.uniforms;
   wick.value.forEach((v,i)=>{
    const [x,y,z]=PAVILION_LAMPS[i];
    const {x:sx,y:cx,z:sz,w:cz}=tilt.value[i];
    const pivot=new T.Vector3(-sz*cx,cz*cx,sx).multiplyScalar(.267).add(v);
    const anchor=new T.Vector3(x,y+.267,z);
    check(pivot.distanceTo(anchor)<1e-6,'displaced lantern eyelet');
    check(v.distanceTo(model.material.uniforms.wick.value[i])<1e-6,'reflection off lamp');
    if(!still&&Math.abs(v.x-x)>.008)result.swing=true;
   });
  }
  plinth.visible=trail.visible=props;
  if(!reflect)model.visible=false;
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
   gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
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
  let opaque=0,total=0,spark=0,xWeighted=0,luma=0,warm=0;
  for(let i=0;i<px.length;i+=4){
   const light=(px[i]+2*px[i+1]+px[i+2])*.25;
   if(px[i+3]===255)opaque++;
   if(px[i+3]>0){total++;luma+=light;}
   if(px[i]>px[i+2]+20&&px[i]>76){warm++;xWeighted+=i/4%w;}
   if(light>155)spark++;
  }
  const out=frames[name]={mean:+(luma/Math.max(1,total)).toFixed(2),warm,
   center:+(xWeighted/Math.max(1,warm)).toFixed(2),opaque,total,spark,
   draws:info.render.calls,triangles:info.render.triangles,error,...info.memory};
  check(error===gl.NO_ERROR,'GL regression '+name);
  if(!props&&!options.lifeOnly)check(out.draws<=2&&out.triangles<1000,'water budget exceeded');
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
 const front=await draw('front');
 uniforms.stageDetail.value=.5;
 const trim=await draw('trim');
 uniforms.stageDetail.value=1;
 result.trim=diff(front,trim);
 await draw('hdr',{hdr:true});
 await draw('reverse',{position:[0,1.42,-5.8],aim:[0,.55,0],hdr:true});
 await draw('side',{position:[4.8,1.66,.2],aim:[0,.45,0],hdr:true});
 const high={position:[.1,5.21,8.76],aim:[0,.05,0],fov:54};
 await draw('high',{...high,hdr:true});
 await draw('overhead',{position:[0,10.25,.38],aim:[0,0,0],fov:56,hdr:true});
 await draw('skim',{position:[-2.8,.57,3.82],aim:[-3,.22,-3.5],hdr:true});
 const pool=await draw('pool',{...high,props:false});
 const bare=await draw('bare',{...high,props:false,reflect:false});
 result.lampChecks=[];
 for(let i=0;i<PAVILION_LAMPS.length;i++){
  const {x:wx,y:wy,z:wz}=model.material.uniforms.wick.value[i];
  const virtual=new T.Vector3(wx,-.76-wy,wz).project(camera);
  const x=Math.round((virtual.x+1)*w*.5),y=Math.round((virtual.y+1)*h*.5);
  if(x<10||x>=w-10||y<10||y>=h-10)continue;
  let peak=0;
  for(let j=y-9;j<=y+9;j++)for(let k=x-9;k<=x+9;k++){
   const q=(j*w+k)*4;
   peak=Math.max(peak,pool[q]-bare[q]);
  }
  result.lampChecks.push({i,x,y,peak});
 }
 await draw('lite',{...high,props:false,quality:'lite'});
 result.proxy=diff(pool,bare);
 const moved=await draw('moved',{...high,props:false,turn:.73,origin:[1.5,.81,-2],capture:false});
 result.local=diff(pool,moved);
 await draw('partial',{...high,reveal:.295,props:false});
 await draw('hidden',{...high,reveal:0,props:false,capture:false});
 const left=await draw('left',{...high,props:false,eye:-.032,capture:false});
 const right=await draw('right',{...high,props:false,eye:.032,capture:false});
 result.stereo=diff(left,right);
 const frozen=await draw('frozen',{...high,props:false,still:true,time:.01,capture:false});
 const still=await draw('still',{...high,props:false,still:true,time:388,capture:false});
 result.frozen=diff(frozen,still);
 const beat=await draw('beat',{...high,props:false,bpm:87,capture:false});
 result.beat=diff(pool,beat);
 const bank={props:false,lifeOnly:true,position:[.1,1.45,6.8],aim:[0,.04,0],fov:44,capture:false};
 const bankA=await draw('bank',bank);
 const bankB=await draw('breeze',{...bank,time:3.71});
 result.breeze=diff(bankA,bankB);
 const quiet=await draw('quiet',{...bank,time:10,still:true});
 result.rest=diff(quiet,await draw('rest',{...bank,time:30,still:true}));
 await draw('bankLite',{...bank,quality:'lite'});
 await draw('bankLow',{...bank,effects:{particles:false,beams:false}});
 await draw('bankHidden',{...bank,reveal:0});
 host.dispose();target.dispose();
 result.after={...host.renderer.info.memory};
 check(result.after.textures===before.textures&&result.after.geometries===before.geometries,'dispose leaked');
 result.error=gl.getError();
 return {images,result};
}

(async()=>{
 const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
 const root=path.resolve(__dirname, '../..');
 const dir=path.resolve(root,process.env.STUDIO_OUT||'test-results/stage-upgrade/pavilion-water',process.argv.includes('--software')?'software':'');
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
  page.on('console',m=>{if(m.type()==='error'||/GL_INVALID/.test(m.text()))errors.push(m.text());});
  const prefix='http://127.0.0.1:'+port;
  const url=prefix+'/water-test.html';
  await page.route(url,route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Pavilion water test</title>'}));
  page.on('request',r=>requests.push(r.url()));
  await page.goto(url);
  const {images,result}=await page.evaluate(pixels);
  fs.mkdirSync(dir,{recursive:true});
  for(const [name,png] of Object.entries(images))fs.writeFileSync(path.join(dir,name+'.png'),Buffer.from(png,'base64'));
  fs.writeFileSync(path.join(dir,'metrics.json'),JSON.stringify(result,null,2)+'\n');
  console.log(result.gpu,result.proxy,result.stereo,result.beat,result.local,result.frozen);
  console.log('Hanger alignment errors',result.contacts,'Projected wicks',result.lampChecks);
  console.table(result.frames);
  assert.deepEqual(errors,[]);
  assert.ok(requests.every(r=>r.startsWith(prefix+'/')));
  assert.equal(result.error,0);
  assert.ok(result.trim.significant>0);
  assert.equal(result.frames.trim.triangles,result.frames.front.triangles);
  assert.equal(result.frames.pool.draws,2);
  assert.equal(result.contacts.matched,18);
  assert.ok(result.contacts.worstMM<2);
  assert.equal(result.lampChecks.length,18);
  assert.ok(result.lampChecks.every(s=>s.peak>50));
  assert.equal(result.frames.lite.triangles,96+12*12);
  assert.equal(result.frames.pool.triangles,312);
  assert.equal(result.frames.hidden.draws,0);
  assert.equal(result.frames.hidden.total,0);
  assert.equal(result.proxy.alpha,0);
  assert.ok(result.proxy.significant>5000);
  assert.ok(result.stereo.significant>5000);
  assert.ok(result.local.mean<.2);
  assert.equal(result.frozen.mean,0);
  assert.equal(result.beat.significant,0);
  assert.ok(result.breeze.significant>500);
  assert.equal(result.rest.mean,0);
  assert.equal(result.frames.bankHidden.draws,0);
  assert.equal(result.swing,true);
  assert.equal(result.frames.bankLow.draws,2);
  assert.ok(result.frames.bank.draws<=3&&result.frames.bank.triangles<6000);
  assert.ok(result.frames.bankLite.triangles<result.frames.bank.triangles*.7);
  console.log('PASS physical water, stage transform, eyes, steady water, breeze, motion reduction, depth and disposal');
 }finally{await browser?.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
