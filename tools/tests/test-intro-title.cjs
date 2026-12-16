// Run from the repository root with Node and local Playwright + Chromium.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process');

async function pixels(){
 const path='/ar/xr/objects/stage/';
 const [T,{createTitle,prepareFont},{sampleTitle},{ThreeStageHost},{DesktopTarget}]=await Promise.all([
  import('/ar/vendor/three/build/three.module.min.js'),import(path+'intro-title.js'),import(path+'intro-type.js'),
  import(path+'three-stage-host.js'),import(path+'desktop-target.js')
 ]);
 const check=(v,s)=>{if(!v)throw Error(s);};
 const config={title:'星穹幻境',subtitle:'LUMINA 4D STAGE',colors:['#89edff','#bd9aff','#ffe3ac'],particles:1};
 const stale=new AbortController();stale.abort();
 const reason=await prepareFont(stale.signal,config).then(()=>null,e=>e.name);
 check(reason==='AbortError','stale title was installed');
 const start=performance.now();
 await prepareFont(new AbortController().signal,config);
 const prep=performance.now()-start;
 const font=document.fonts.check('600 60px "LuminaSC"','星穹幻境');
 const glyphs=sampleTitle(config);
 check(font&&sampleTitle()===glyphs&&sampleTitle({...config})===glyphs,'preparation or cache miss');
 check(glyphs.count>30000&&glyphs.data.length===1536*448,'invalid distance field');
 const masks=new Set();
 for(let character=0;character<4;character++){
  // Distinct, nonempty stroke masks exclude a repeated missing-glyph box.
  let hash=2166136261,ink=0;
  for(let y=28;y<304;y++)for(let x=182+293*character;x<436+293*character;x++){
   const bit=Number(glyphs.data[1536*y+x]>128);
   hash=Math.imul(hash^bit,16777619);ink+=bit;
  }
  masks.add(hash);check(ink>6000,'missing stroke mask');
 }
 check(masks.size===4,'repeated glyph box');
 let edgeCount=0;
 for(let i=0;i<glyphs.particles.length;i+=3){
  const x=Math.floor(glyphs.particles[i]*1536),y=Math.floor((1-glyphs.particles[i+1])*448);
  const value=glyphs.data[x+1536*y];
  check(value>=128,'particle fell outside its stroke');
  if(glyphs.particles[i+2]*6%1<.036){
   check(value<=139,'sweep spark missed the bevel');edgeCount++;
  }
 }
 check(edgeCount>160,'too few edge sparks');
 const w=1280,h=720;
 const canvas=document.createElement('canvas');
 canvas.width=w;canvas.height=h;
 const gl=canvas.getContext('webgl2',{alpha:true,preserveDrawingBuffer:true,antialias:false});
 check(gl,'WebGL2 unavailable');
 const gpu=gl.getExtension('WEBGL_debug_renderer_info');
 const host=new ThreeStageHost(gl,{production:true,desktop:true});
 const target=new DesktopTarget(gl);
 const scene=new T.Scene(),title=createTitle(scene);
 const camera=new T.PerspectiveCamera(34,w/h,.05,60);
 const result={font,edgeCount,distinctMasks:masks.size,preparationMs:prep,solidSamples:glyphs.count,
  gpu:gpu?gl.getParameter(gpu.UNMASKED_RENDERER_WEBGL):'unknown',
  atlasBytes:glyphs.data.length,positionsBytes:glyphs.particles.byteLength,frames:{}};
 const images={};
 let state,vault,story;
 host.box={A:scene,C:new T.Scene(),punch:new T.Scene(),update(){title.update(state);vault?.update(story);},eye(){},dispose(){title.dispose();}};
 const before={...host.renderer.info.memory};
 async function render(name,progress,options={}){
  const {hdr=false,lite=false,eye=0,angle=0,alpha=1,gain=1,reduced=false,time=10*progress,fov=34}=options;
  state={time,title:progress,titleAlpha:alpha,gain,config,quality:lite?'lite':'high',reducedMotion:reduced};
  if(vault){
   story=options.story;state=story;
  }
  target.resize(w,h,{hdr});
  if(hdr)check(target.hdr,'HDR unavailable');
  const fb=target.stageFramebuffer;
  camera.fov=fov;
  camera.updateProjectionMatrix();
  camera.position.set(4.2*Math.sin(angle),1.55,4.2*Math.cos(angle));
  camera.lookAt(0,1.117,0);
  camera.position.x+=eye;
  camera.updateMatrixWorld();
  const view={viewport:{x:0,y:0,width:w,height:h},matrix:camera.matrixWorld.elements,
   viewMatrix:camera.matrixWorldInverse.elements,projection:camera.projectionMatrix.elements};
  for(let i=0;i<100;i++){
   host.update({framebufferWidth:w,framebufferHeight:h,time},{stageRoot:{}},'opaque');
   gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
   gl.disable(gl.SCISSOR_TEST);
   gl.clearColor(...(hdr?[.0015,.0026,.009,1]:[.016,.028,.070,1]));
   gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
   host.draw('A',view,fb,hdr);host.draw('C',view,fb,hdr);
   if(host.warmed)break;
   await new Promise(resolve=>requestAnimationFrame(resolve));
  }
  check(host.warmed&&!host.error,'failed to warm shaders');
  if(hdr)target.finishStage();
  target.resolve({fxaa:hdr});
  const px=new Uint8Array(w*h*4);
  gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,px);
  const info=host.renderer.info;
  const error=gl.getError();
  let colored=0,bright=0,white=0,alphaMin=255,center=0,xmin=w,xmax=-1,ymin=h,ymax=-1;
  for(let i=0;i<px.length;i+=4){
   const l=(px[i]+2*px[i+1]+px[i+2])*.25;
   alphaMin=Math.min(alphaMin,px[i+3]);
   if(l<45)continue;
   const x=(i/4)%w,y=h-1-Math.floor(i/4/w);
   colored++;
   if(l>160){bright++;center+=x;}
   if(l>=254)white++;
   xmin=Math.min(xmin,x);xmax=Math.max(xmax,x);
   ymin=Math.min(ymin,y);ymax=Math.max(ymax,y);
  }
  const out=result.frames[name]={colored,bright,white,center:bright?center/bright:0,
   alphaMin,bounds:[xmin,ymin,xmax,ymax],draws:info.render.calls,
   points:info.render.points,error,...info.memory};
  check(error===gl.NO_ERROR&&alphaMin===255&&(vault||out.draws<=4),'GL, alpha or draw regression '+name);
  check(vault||out.textures<=before.textures+1&&out.geometries<=before.geometries+3,'GPU objects leaked '+name);
  const png=canvas.toDataURL().split(',')[1];
  if(options.capture!==false)images[name]=png;
  return png;
 }
 await render('gather',.275);
 await render('spark',.472);
 await render('sweep',.632);
 const hold=await render('hold',1);
 await render('hdr',1,{hdr:true});
 await render('angle',.704,{angle:.61,hdr:true});
 await render('lite',.386,{lite:true,fov:75});
 await render('headset',1,{lite:true,fov:75});
 const left=await render('left',1,{eye:-.032,capture:false});
 const right=await render('right',1,{eye:.032,capture:false});
 check(left!==right,'duplicated eye');
 check(await render('still',.2,{reduced:true,capture:false})===hold,'still frame differs');
 check(await render('frozen',.35,{reduced:true,time:311,capture:false})===hold,'still frame moved with time');
 config.title='天宫镜水·流金浮台';config.subtitle='GOLDEN PAVILION';
 config.particles=0;
 const custom=await render('custom',.832);
 check(custom!==hold,'title did not change');
 config.title='星海之约';config.subtitle='LUMINA 4D STAGE';
 const edit=await render('edited',1);
 check(edit!==hold&&edit!==custom,'Chinese-only edit did not update the R8 atlas');
 check(sampleTitle({title:'星穹幻境',subtitle:config.subtitle})===glyphs,'3-slot cache evicted early');
 config.title='山岚相逢';config.subtitle=''; // outside the subset, uses system font
 const extra=await render('fallback',1);
 check(extra!==custom&&extra!==hold,'system fallback did not refresh');
 config.title='星穹幻境';config.subtitle='LUMINA 4D STAGE';config.particles=1;
 check(sampleTitle(config)===glyphs,'recently viewed title was evicted');
 check(await render('restored',1,{capture:false})===hold,'restored atlas differs');
 await render('hidden',.52,{alpha:0,capture:false});
 // Check the default title against the actual vault at matching cue times.
 const [{createVault},{sampleIntro,loadIntro}]=await Promise.all([import(path+'intro-vault.js'),import(path+'opening.js')]);
 vault=createVault(scene);
 host.warmups.clear();host.warmed=false;
 const live=await loadIntro(new AbortController().signal);
 const {title:at,impact}=live.presets['wormhole-full'];
 for(const [name,p,hdr] of [['dome-gather',.34,true],['dome-spark',.483,true],['dome',.815,true],['dome-display',.815,false]]){
  const cue=sampleIntro(live,'wormhole-full',at+(impact-at)*p);
  await render(name,p,{hdr,story:{...cue,gain:1,quality:'high'}});
 }
 vault.dispose();
 title.dispose();title.dispose();
 result.after={...host.renderer.info.memory};
 check(scene.children.length===0&&result.after.textures===before.textures&&result.after.geometries===before.geometries,'dispose leaked');
 host.dispose();target.dispose();
 result.error=gl.getError();
 return {images,result};
}

(async()=>{
 const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
 const root=path.resolve(__dirname, '../..');
 const dir=path.resolve(root,process.env.STUDIO_OUT||'test-results/stage-upgrade/intro-title',process.argv.includes('--software')?'software':'');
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
  const url=prefix+'/title-test.html';
  await page.route(url,route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Inscription test</title>'}));
  page.on('request',r=>requests.push(r.url()));
  await page.goto(url);
  const {images,result}=await page.evaluate(pixels);
  fs.mkdirSync(dir,{recursive:true});
  for(const [name,png] of Object.entries(images))fs.writeFileSync(path.join(dir,name+'.png'),Buffer.from(png,'base64'));
  fs.writeFileSync(path.join(dir,'metrics.json'),JSON.stringify(result,null,2)+'\n');
  console.log(result.gpu,result.preparationMs,'ms',result.solidSamples,'solid samples');
  console.table(Object.fromEntries(Object.entries(result.frames).map(([n,f])=>[n,{
   colored:f.colored,bright:f.bright,white:f.white,x:Math.round(f.center),draws:f.draws,points:f.points
  }])));
  assert.deepEqual(errors,[]);
  assert.equal(requests.filter(url=>url.endsWith('.woff2')).length,1);
  assert.ok(requests.every(r=>r.startsWith(prefix+'/')));
  assert.equal(result.error,0);
  const f=result.frames;
  assert.equal(f.gather.points,6200);
  assert.equal(f.lite.points,2400);
  assert.equal(f.hidden.draws,0);
  assert.equal(f.hold.draws,2);
  assert.ok(f.left.center-f.right.center>12);
  assert.ok(f.hold.white/f.hold.bright<.01&&f.sweep.white/f.sweep.bright<.3,'clipped highlights');
  assert.ok(f.hold.bright>10000&&f.hdr.bright>10000&&f.sweep.bright>8000);
  assert.ok(f.edited.bright>10000&&f.headset.bright>1000&&f.custom.bright>1000&&f.fallback.bright>1000);
  assert.equal(f.custom.points,0);
  console.log('PASS local type, cache, real stereo WebGL2, XR display, desktop HDR, reduced motion, dispose');
 }finally{await browser?.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
