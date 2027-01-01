const assert=require('node:assert/strict');
const path=require('node:path');
const { tryLoadPlaywright } = require('./resolve-playwright.cjs');
const pw = tryLoadPlaywright();
if (!pw.ok) {
  console.log(`SKIP: test-desktop-target.cjs (${pw.reason})`);
  process.exit(0);
}
const { chromium } = pw;

(async()=>{
 const browser=await chromium.launch({headless:true,
  executablePath:process.env.CHROME_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args:process.argv.includes('--software')?['--use-angle=swiftshader','--enable-unsafe-swiftshader']:[]});
 try{
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',m=>{if(m.type()==='error'||/GL_INVALID/.test(m.text()))errors.push(m.text());});
  // Route the executable files from the repository. No listening socket or outside CDN.
  await page.route('**/*',route=>{
   const u=new URL(route.request().url());
   if(u.origin!=='http://localhost')return route.abort();
   if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<canvas width="160" height="96"></canvas>'});
   if(!/^\/ar\/[a-z0-9.\-/]+\.js$/i.test(u.pathname))return route.fulfill({status:404});
   return route.fulfill({path:path.resolve(__dirname,'../..',u.pathname.slice(1)),contentType:'text/javascript'});
  });
  await page.goto('http://localhost/');
  const report=await page.evaluate(async()=>{
   const {DesktopTarget,fitDesktopSize}=await import('/ar/xr/objects/stage/desktop-target.js');
   const {program}=await import('/ar/spatial/webgl-scene.js');
   const gl=document.querySelector('canvas').getContext('webgl2',{antialias:false,alpha:true,preserveDrawingBuffer:true});
   const check=(ok,label)=>{if(!ok)throw Error(label);};
   check(gl,'WebGL 2 required');
   const info=gl.getExtension('WEBGL_debug_renderer_info');
   const gpu=info?gl.getParameter(info.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER);
   const live={};
   let created=0;
   for(const key of ['Framebuffer','Renderbuffer','Texture','Program','Shader','VertexArray']){
    const create=gl['create'+key].bind(gl),destroy=gl['delete'+key].bind(gl);
    const objects=live[key]=new Set();
    gl['create'+key]=(...args)=>{const x=create(...args);if(x){objects.add(x);created++;}return x;};
    gl['delete'+key]=x=>{objects.delete(x);destroy(x);};
   }
   let countSync=false,sync=0;
   for(const key of ['getError','getParameter']){
    const fn=gl[key].bind(gl);
    gl[key]=(...args)=>{if(countSync)sync++;return fn(...args);};
   }
   const pixel=(fb,x,y)=>{
    gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
    const bytes=new Uint8Array(4);
    gl.readPixels(x,y,1,1,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
    return [...bytes];
   };
   const region=(fb,x,y,w,h)=>{
    gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
    const bytes=new Uint8Array(w*h*4);
    gl.readPixels(x,y,w,h,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
    return bytes;
   };
   const clear=(x,y,w,h,rgba,z)=>{
    gl.enable(gl.SCISSOR_TEST);gl.scissor(x,y,w,h);
    gl.colorMask(true,true,true,true);gl.depthMask(true);
    gl.clearBufferfv(gl.COLOR,0,new Float32Array(rgba));
    if(z!=null){gl.clearDepth(z);gl.clear(gl.DEPTH_BUFFER_BIT);}
    gl.disable(gl.SCISSOR_TEST);
   };
   const target=new DesktopTarget(gl);
   target.resize(160,96);
   check(target.hdr&&target.stageFramebuffer!==target.framebuffer,'Need working RGBA16F support');
   const ledger=target.ledger;
   check(ledger.totalAllocatedBytes===160*96*16+40*24*16,'Bad desktop ledger');
   const first=target.framebuffer;
   const savedCount=created;
   const depth=fb=>{
    gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
    return gl.getFramebufferAttachmentParameter(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME);
   };
   check(depth(first)&&depth(first)===depth(target.stageFramebuffer)&&target.depthTexture===depth(first),'One shared depth texture attachment required');
   gl.bindFramebuffer(gl.FRAMEBUFFER,target.stageFramebuffer);
   clear(0,0,160,96,[0,0,0,1],1);
   clear(0,0,80,96,[.18,.18,.18,1],.25);
   clear(108,40,12,12,[4,2,.3,1]);
   clear(110,42,4,4,[0,0,0,0]);
   clear(116,54,8,8,[.05,.1,.2,.31]);
   clear(76,20,1,1,[7,0,0,1]);
   const over=new Float32Array(4);
   gl.readPixels(108,40,1,1,gl.RGBA,gl.FLOAT,over);
   check(over[0]===4,'Stage target failed to store super-white radiance');
   gl.enable(gl.STENCIL_TEST);gl.enable(gl.RASTERIZER_DISCARD);
   gl.enable(gl.BLEND);gl.enable(gl.SCISSOR_TEST);gl.scissor(0,0,1,1);
   gl.enable(gl.CULL_FACE);gl.cullFace(gl.FRONT_AND_BACK);
   gl.colorMask(false,false,false,false);
   countSync=true;
   target.resize(160,96);
   target.finishStage({bloom:false});
   target.resolve({fxaa:false});
   countSync=false;
   check(created===savedCount&&target.framebuffer===first,'Unexpected allocation on repeat resize or draw');
   const unlit=pixel(null,124,46);
   const gray=region(null,8,8,32,32);
   const levels=[...new Set(gray.filter((x,i)=>i%4===0))].sort((a,b)=>a-b);
   const expected=255*(1.055*Math.pow((.18*(2.51*.18+.03))/(.18*(2.43*.18+.59)+.14),1/2.4)-.055);
   check(levels.length===2&&levels.every(n=>Math.abs(n-expected)<1.2),'ACES + sRGB + IGN mismatch '+levels);
   const normal=pixel(null,32,20);
   const dimBefore=pixel(null,79,20);
   target.finishStage({bloom:true});
   const halo=pixel(first,124,46),dimAfter=pixel(first,79,20);
   check(unlit[0]===0&&halo[0]>halo[1]&&halo[1]>halo[2],'Missing or achromatic bloom '+halo);
   check(dimAfter[0]>dimBefore[0]&&dimAfter[1]===dimBefore[1],'Single-pixel source lost during bloom reduction');
   check(pixel(first,32,20).join()===normal.join(),'Bloom on diffuse .18 gray');
   check(pixel(first,112,44).join()==='0,0,0,0','Halo filled the punch aperture');
   check(pixel(first,120,57)[3]===79,'Bloom or tone map modified glass alpha');
   target.resolve();
   check(pixel(null,112,44).join()==='0,0,0,0','FXAA contaminated the aperture');
   check(pixel(null,120,57)[3]===79,'FXAA changed alpha');

   // A native depth-tested proxy for the display-referred actor joins after lighting.
   // Its left side must remain behind the stage, its right side must retain exact RGB.
   const paint=program(gl,`#version 300 es
    void main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);}`,`#version 300 es
    precision highp float;
    uniform bool edge;
    out vec4 rgba;
    void main(){rgba=edge?vec4(vec3(step(gl_FragCoord.x*.4+8.,gl_FragCoord.y)),1.):vec4(185./255.,129./255.,104./255.,1.);}`);
   const edge=gl.getUniformLocation(paint,'edge');
   const draw=edgeTest=>{
    gl.bindFramebuffer(gl.FRAMEBUFFER,first);
    gl.viewport(0,0,160,96);gl.useProgram(paint);
    gl.uniform1i(edge,edgeTest);
    gl.drawArrays(gl.TRIANGLES,0,3);
   };
   gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LESS);gl.depthMask(false);
   draw(false);
   target.resolve();
   const skin=pixel(null,136,26);
   check(skin.join()==='185,129,104,255','Display RGB changed '+skin);
   check(pixel(null,32,20).join()===normal.join(),'Lost stage depth in the HDR resolve');
   draw(true);
   const intermediate=rgba=>rgba.reduce((n,v,i)=>n+(i%4===0&&v>0&&v<255?1:0),0);
   target.resolve({fxaa:false});
   const raw=intermediate(region(null,0,0,160,96));
   target.resolve({fxaa:true});
   const softened=intermediate(region(null,0,0,160,96));
   check(raw===0&&softened>30&&softened<500,'FXAA edge coverage '+[raw,softened]);
   gl.deleteProgram(paint);

   // MR uses the camera's true projection and the *final* premultiplied
   // display texture. Opaque samples, additive light and cutouts all differ.
   const {PerspectiveCamera}=await import('/ar/vendor/three/build/three.module.min.js');
   const camera=new PerspectiveCamera(34,160/96,.04,60);
   const room={matrix:camera.matrixWorld.elements,inverseProjection:camera.projectionMatrixInverse.elements};
   camera.position.set(0,1.6,4.2);camera.updateMatrixWorld(true);
   gl.bindFramebuffer(gl.FRAMEBUFFER,first);
   clear(0,0,160,96,[0,0,0,0]);
   check(!target.shaders.room,'MR shader compiled on the VR path');
   target.resolve({room});
   const background=region(null,0,0,160,96);
   const roomCount=created;
   check(background.every((v,i)=>i%4!==3||v===255),'Uncovered room pixels');
   check(pixel(first,25,66).join()==='0,0,0,0','MR modified the source transparency');
   gl.bindFramebuffer(gl.FRAMEBUFFER,first);
   clear(20,60,12,12,[100/255,44/255,14/255,127/255]);
   clear(42,60,12,12,[185/255,129/255,104/255,1]);
   clear(60,60,12,12,[16/255,0,0,0]);
   countSync=true;
   target.resolve({room,fxaa:true});
   countSync=false;
   const mrGlass=pixel(null,25,66),mrLight=pixel(null,66,66);
   const under=x=>background.slice((66*160+x)*4,(66*160+x)*4+4);
   check(mrGlass.slice(0,3).every((v,i)=>Math.abs(v-[100,44,14][i]-under(25)[i]*128/255)<=1),'MR glass over '+mrGlass);
   check(mrLight[0]===Math.min(255,under(66)[0]+16)&&mrLight[1]===under(66)[1],'MR additive light '+mrLight);
   check(pixel(null,48,66).join()===skin.join(),'MR changed opaque display RGB');
   check(pixel(null,80,66).join()===under(80).join(),'MR aperture did not reveal room');
   target.resolve();
   check(pixel(null,80,66).join()==='0,0,0,0','MR remained enabled after switching to VR');
   gl.bindFramebuffer(gl.FRAMEBUFFER,first);clear(0,0,160,96,[0,0,0,0]);
   // Aim straight along -Z. Translate by an exact ten pixels on the back
   // wall z=-12. The floor must shift further due to its shorter distance.
   const focal=96/(2*Math.tan(17*Math.PI/180));
   camera.position.x=10*16.2/focal;camera.updateMatrixWorld(true);
   countSync=true;
   target.resolve({room,fxaa:false});
   countSync=false;
   const shifted=region(null,0,0,160,96);
   function difference(y,shift){
    let sum=0;
    for(let x=0;x<120;x++)sum+=Math.abs(shifted[(y*160+x)*4]-background[(y*160+x+shift)*4]);
    return sum/120;
   }
   const floorShift=Math.round(10*16.2*(47.5-8)/(1.6*focal));
   const parallax={still:difference(48,0),wall:difference(48,10),floor:difference(8,floorShift),flat:difference(8,10)};
   check(parallax.still>20&&parallax.wall<parallax.still*.22,'Wrong wall parallax '+JSON.stringify(parallax));
   check(parallax.floor<parallax.flat*.6,'Wrong floor parallax '+JSON.stringify(parallax));
   check(roomCount===created&&ledger.totalAllocatedBytes===target.ledger.totalAllocatedBytes,'Room recreated its GPU resources');
   const sizes=[[101,57],[320,181],[1,1],[159,95],[160,96]];
   for(const [w,h] of sizes){
    const prev=target.framebuffer;
    target.resize(w,h);
    check(!gl.isFramebuffer(prev)&&target.hdr,'Resize retained old surfaces or lost HDR');
    check(target.ledger.bloomWidth===Math.ceil(w/4)&&target.ledger.bloomHeight===Math.ceil(h/4),'Bloom size error');
    gl.bindFramebuffer(gl.FRAMEBUFFER,target.stageFramebuffer);
    clear(0,0,w,h,[.18,.18,.18,1],1);
    target.finishStage();target.resolve();
    check(Math.abs(pixel(target.framebuffer,w-1,h-1)[0]-expected)<1.2,'Uncovered final texel');
   }
   check(live.Framebuffer.size===4&&live.Renderbuffer.size===0&&live.Texture.size===5,'Resize leaked attachments');
   target.resize(160,96,{hdr:false});
   check(!target.hdr&&target.stageFramebuffer===target.framebuffer,'HDR off mode broken');
   check(live.Framebuffer.size===1&&live.Texture.size===2&&target.ledger.totalAllocatedBytes===160*96*8,'Inactive HDR storage retained');
   gl.bindFramebuffer(gl.FRAMEBUFFER,target.stageFramebuffer);
   clear(0,0,160,96,[64/255,128/255,191/255,1],1);
   target.finishStage();target.resolve();
   const ldr=pixel(null,40,40);
   check(ldr.join()==='64,128,191,255','LDR colors were tone mapped '+ldr+' src '+pixel(target.framebuffer,40,40));
   target.resize(160,96,{hdr:true});
   check(target.hdr,'HDR failed to re-enable');
   const peak=target.ledger.peakAllocatedBytes;
   check(peak===320*181*16+80*46*16,'Unexpected peak storage estimate');
   target.dispose();target.dispose();
   check(!target.framebuffer&&!target.stageFramebuffer&&target.ledger.totalAllocatedBytes===0,'Disposed FBO retained');
   // Force each fallback independently while using actual native WebGL2 storage.
   const extension=gl.getExtension.bind(gl);
   gl.getExtension=id=>id.startsWith('EXT_color_buffer_')?null:extension(id);
   const limited=new DesktopTarget(gl);
   gl.getExtension=extension;
   limited.resize(80,48);
   check(!limited.hdr&&limited.hdrFallback&&limited.framebuffer,'No fallback without half float support');
   limited.dispose();
   const status=gl.checkFramebufferStatus.bind(gl),partial=new DesktopTarget(gl);
   let checks=0;
   gl.checkFramebufferStatus=target=>++checks===4?gl.FRAMEBUFFER_UNSUPPORTED:status(target);
   partial.resize(80,48);
   gl.checkFramebufferStatus=status;
   check(!partial.hdr&&partial.hdrFallback&&live.Framebuffer.size===1&&live.Texture.size===2,'Incomplete post target leaked');
   partial.dispose();
   for(const [name,items] of Object.entries(live))check(!items.size,name+' leak count '+items.size);
   const cap=fitDesktopSize(3840,2160,3);
   check(cap.width*cap.height<=5e6&&cap.width*cap.height>4.95e6,'4K pixel cap mismatch');
   check(fitDesktopSize(640,400,3).pixelRatio===2,'DPR cap missing');
   check(gl.getError()===gl.NO_ERROR&&sync===0,'GL error or synchronous hot queries');
   return {gpu,ledger,peak,levels,halo,skin,ldr,raw,softened,cap,sync,parallax,mrGlass,mrLight,live:Object.values(live).reduce((sum,set)=>sum+set.size,0)};
  });
  // The same r170 material is drawn into the linear stage and display targets.
  // Detect a stale program color-space key or accidental double sRGB conversion.
  report.three=await page.evaluate(async()=>{
   const T=await import('/ar/vendor/three/build/three.module.min.js');
   const {DesktopTarget}=await import('/ar/xr/objects/stage/desktop-target.js');
   const canvas=document.createElement('canvas');
   canvas.width=64;canvas.height=48;
   const gl=canvas.getContext('webgl2',{antialias:false,alpha:true});
   const desktop=new DesktopTarget(gl);
   desktop.resize(64,48);
   const r=new T.WebGLRenderer({canvas,context:gl,antialias:false,alpha:true});
   r.autoClear=false;
   const rt=new T.WebGLRenderTarget(64,48,{depthBuffer:false,generateMipmaps:false});
   rt.isXRRenderTarget=rt.scissorTest=true;
   const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,.1,10);
   camera.position.z=1;
   const material=new T.MeshBasicMaterial({depthTest:false,depthWrite:false});
   const mesh=new T.Mesh(new T.PlaneGeometry(2,2),material);
   scene.add(mesh);
   const draw=(hdr,width)=>{
    r.resetState();
    const fb=hdr?desktop.stageFramebuffer:desktop.framebuffer;
    rt.texture.colorSpace=hdr?T.LinearSRGBColorSpace:T.SRGBColorSpace;
    rt.scissor.set(0,0,width,48);
    r.setRenderTargetFramebuffer(rt,fb);
    r.setRenderTarget(rt);r.setScissorTest(true);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    r.render(scene,camera);
    r.setRenderTargetFramebuffer(rt,undefined);
    r.resetState();
   };
   const read=(fb,x,float=false)=>{
    gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
    const data=float?new Float32Array(4):new Uint8Array(4);
    gl.readPixels(x,24,1,1,gl.RGBA,float?gl.FLOAT:gl.UNSIGNED_BYTE,data);
    return [...data];
   };
   material.color.setRGB(3,.18,.1);draw(true,64);
   const linear=read(desktop.stageFramebuffer,40,true);
   desktop.finishStage({bloom:false});
   material.color.setHex(0xb98168);draw(false,32);
   desktop.resolve({fxaa:false});
   const display=read(null,10),mapped=read(null,40);
   material.color.setRGB(.18,.18,.18);draw(true,64);
   const again=read(desktop.stageFramebuffer,40,true);
   mesh.geometry.dispose();material.dispose();r.properties.remove(rt);r.dispose();
   const owned=gl.isFramebuffer(desktop.stageFramebuffer)&&gl.isFramebuffer(desktop.framebuffer);
   desktop.dispose();
   return {linear,display,mapped,again,owned,error:gl.getError()};
  });
  assert.equal(report.three.linear[0],3);
  assert.ok(Math.abs(report.three.linear[1]-.18)<.001);
  assert.ok(Math.abs(report.three.again[0]-.18)<.001);
  assert.ok(report.levels.includes(report.three.mapped[1]));
  assert.deepEqual(report.three.display,report.skin);
  assert.equal(report.three.owned,true);
  assert.equal(report.three.error,0);
  if(process.argv.includes('--rooms')){
   const fs=require('node:fs');
   const dir=path.resolve(__dirname,'../..',process.env.STUDIO_OUT||'test-results/stage-upgrade/desktop-target');
   fs.mkdirSync(dir,{recursive:true});
   const shots=await page.evaluate(async()=>{
    const {DesktopTarget}=await import('/ar/xr/objects/stage/desktop-target.js');
    const {CameraRig,shots}=await import('/ar/xr/studio/camera.js');
    const canvas=document.createElement('canvas');
    const width=canvas.width=960,height=canvas.height=540;
    const gl=canvas.getContext('webgl2',{antialias:false,alpha:true,preserveDrawingBuffer:true});
    const rig=new CameraRig(canvas,()=>{}),target=new DesktopTarget(gl,{hdr:false});
    target.resize(width,height);
    gl.bindFramebuffer(gl.FRAMEBUFFER,target.framebuffer);
    gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
    const output=shots.map((_,i)=>{
     rig.cut(i);rig.view(width,height,0);
     target.resolve({room:{matrix:rig.camera.matrixWorld.elements,inverseProjection:rig.camera.projectionMatrixInverse.elements}});
     return canvas.toDataURL();
    });
    target.dispose();
    if(gl.getError())throw Error('MR readback failed');
    return output;
   });
   shots.forEach((src,i)=>fs.writeFileSync(path.join(dir,'room-'+(i+1)+'.png'),Buffer.from(src.split(',')[1],'base64')));
   report.rooms=shots.length;
  }
  assert.deepEqual(errors,[]);
  console.log('PASS: desktop HDR, shared depth, bloom, alpha, FXAA, MR parallax, resize, LDR, disposal',JSON.stringify(report));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
