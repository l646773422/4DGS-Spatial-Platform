const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname, '../..'),out=path.join(root,'test-results/xr-check');fs.mkdirSync(out,{recursive:true});
function mockXR(){
 const I=()=>[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],T=(x,y,z)=>{const m=I();m[12]=x;m[13]=y;m[14]=z;return m;};
 window.fakeXR={requests:[],sessions:[],planes:[],denyPlane:false,denyAll:false,noPlaneApi:false,noFloor:false,delay:0,viewerX:0,lostPose:false,captureCalls:0,noCapture:false};
 const f=window.fakeXR,plane={planeSpace:{kind:'plane'},polygon:[{x:-2,y:0,z:-2},{x:2,y:0,z:-2},{x:2,y:0,z:2},{x:-2,y:0,z:2}],orientation:'horizontal',lastChangedTime:1,semanticLabel:'floor'};
 const yaw=(angle,x,y,z)=>{const m=T(x,y,z),c=Math.cos(angle),s=Math.sin(angle);m[0]=c;m[2]=-s;m[8]=s;m[10]=c;return m;};
 // The mocked anchor and floor are axis-aligned. Offset references translate all poses together.
 const relative=(matrix,ref)=>{const m=[...matrix];for(const i of [12,13,14])m[i]-=(ref?.origin?.[i-12]??0)+(ref?.offset?.[i]??0);return m;};
 window.XRRigidTransform??=class{constructor({x,y,z}){this.matrix=T(x,y,z);}};
 const mockAnchor=(matrix,handle=crypto.randomUUID())=>({anchorSpace:{kind:'anchor',matrix},
  async requestPersistentHandle(){localStorage.setItem('mock-anchor-'+handle,JSON.stringify(matrix));return handle;},delete(){}});
 f.viewerYaw=0;
 f.planes=[plane];const ray=T(-.3,1.1,-.2);ray[5]=ray[10]=Math.SQRT1_2;ray[6]=-Math.SQRT1_2;ray[9]=Math.SQRT1_2;
 const input={targetRayMode:'tracked-pointer',handedness:'right',targetRaySpace:{kind:'ray'},gripSpace:{kind:'grip'},gamepad:{buttons:[{pressed:false,value:0}]}};
 f.setHand=joints=>{input.hand=joints?new Map(Object.entries(joints)):undefined;};
 f.aimAt=target=>{const origin=ray.slice(12,15),delta=target.map((v,k)=>v-origin[k]),n=Math.hypot(...delta),back=delta.map(v=>-v/n),r=Math.hypot(back[0],back[2]),right=[back[2]/r,0,-back[0]/r],up=[back[1]*right[2]-back[2]*right[1],back[2]*right[0]-back[0]*right[2],back[0]*right[1]-back[1]*right[0]];ray.splice(0,3,...right);ray.splice(4,3,...up);ray.splice(8,3,...back);};
 f.pressPanel=(u,v)=>{f.aimAt([f.viewerX+.5+(u-.5)*.82,1.62+(.5-v)*.58,-1.6]);f.session.select();};
 class Frame{
  constructor(session,animation=false){this.session=session;this.animation=animation;}
  get detectedPlanes(){return f.noPlaneApi?undefined:new Set(f.planes);}
  get detectedMeshes(){return f.meshes?new Set(f.meshes):undefined;}
  async createAnchor(transform,ref){
   const matrix=Array.from(transform.matrix);
   for(const i of [12,13,14])matrix[i]+=(ref?.origin?.[i-12]??0)+(ref?.offset?.[i]??0);
   return mockAnchor(matrix);
  }
  getJointPose(space,ref){return space?{transform:{matrix:relative(T(...space),ref)}}:null;}
  getPose(space,ref){if(space.kind==='plane'&&f.unlocatedPlanes||space.kind==='anchor'&&f.anchorLost)return null;const matrix=space.matrix||(space.kind==='viewer'?yaw(f.viewerYaw,f.viewerX,1.6,0):space.kind==='plane'?T(0,0,-1.5):space.kind==='ray'?ray:T(-.3,1.1,-.2));return{transform:{matrix:relative(matrix,ref)}};}
  getViewerPose(ref){
   if(!this.animation)throw new DOMException('getViewerPose requires an animation frame','InvalidStateError');if(f.lostPose)return null;
   const angle=f.viewerYaw,c=Math.cos(angle),s=Math.sin(angle),matrix=relative(yaw(angle,f.viewerX,1.6,0),ref),fv=1/Math.tan(Math.PI/5);
   const views=['left','right'].map((eye,k)=>{
    const offset=k?.032:-.032,x=matrix[12]+c*offset,z=matrix[14]-s*offset;
    const m=yaw(angle,x,matrix[13],z),inv=yaw(-angle,-c*x+s*z,-matrix[13],-s*x-c*z);
    const projection=[fv,0,0,0,0,fv,0,0,k?-.04:.03,.01,-1.003,-1,0,0,-.10015,0];
    return{eye,projectionMatrix:projection,transform:{matrix:m,inverse:{matrix:inv}}};
   });
   return{emulatedPosition:false,transform:{matrix,position:{x:matrix[12],y:matrix[13],z:matrix[14]}},views};
  }
 }
 class Session extends EventTarget{
  constructor(options){super();this.options=options;this.inputSources=[input];this.environmentBlendMode='alpha-blend';this.visibilityState='visible';this.frameRate=90;this.supportedFrameRates=new Float32Array([72,90]);this.enabledFeatures=[...options.requiredFeatures,...options.optionalFeatures.filter(v=>v!=='dom-overlay'&&!(f.noFloor&&v==='local-floor'))];this.ref=new EventTarget();this.ended=false;if(f.noCapture)this.initiateRoomCapture=undefined;}
  async requestHitTestSource(){return {cancel(){}};}
  initiateRoomCapture(){if(this.captureCalled)throw new DOMException('Already requested','InvalidStateError');this.captureCalled=true;f.captureCalls++;f.captureActivated=navigator.userActivation.isActive;return new Promise((resolve,reject)=>{f.captureResolve=resolve;f.captureReject=reject;});}
  async restorePersistentAnchor(handle){
   const matrix=JSON.parse(localStorage.getItem('mock-anchor-'+handle));
   if(!matrix)throw new Error('Missing anchor');
   return mockAnchor(matrix,handle);
  }
  async deletePersistentAnchor(handle){localStorage.removeItem('mock-anchor-'+handle);}
  async requestReferenceSpace(type){
   if(type==='local-floor'&&f.noFloor)throw new DOMException('No local-floor','NotSupportedError');
   this.ref.origin=f.localOrigin;
   this.ref.getOffsetReferenceSpace=t=>({origin:this.ref.origin,offset:t.matrix});
   return type==='viewer'?{kind:'viewer'}:this.ref;
  }
  updateRenderState(value){this.renderState=value;}
  requestAnimationFrame(callback){if(this.ended)return;this.timer=setTimeout(()=>{
   if(!this.ended){const time=performance.now();callback(f.beforeFrame?.(time)??time,new Frame(this,true));}
  },20);}
  async end(){this.ended=true;clearTimeout(this.timer);this.dispatchEvent(new Event('end'));}
  select(){const event=new Event('select');Object.defineProperties(event,{frame:{value:new Frame(this)},inputSource:{value:input}});this.dispatchEvent(event);}
  press(){input.gamepad.buttons[0].pressed=true;const event=new Event('selectstart');Object.defineProperties(event,{frame:{value:new Frame(this)},inputSource:{value:input}});this.dispatchEvent(event);}
  release(selectFirst=false){input.gamepad.buttons[0].pressed=false;const event=new Event('selectend');Object.defineProperties(event,{frame:{value:new Frame(this)},inputSource:{value:input}});if(selectFirst)this.select();this.dispatchEvent(event);if(!selectFirst)this.select();}
 }
 Object.defineProperty(navigator,'xr',{configurable:true,value:{isSessionSupported:async()=>true,async requestSession(mode,options){f.requests.push({mode,required:options.requiredFeatures,optional:options.optionalFeatures,activated:navigator.userActivation.isActive});if(f.delay)await new Promise(r=>setTimeout(r,f.delay));if(f.denyAll)throw new DOMException('User denied','NotAllowedError');if(f.denyPlane&&options.requiredFeatures.includes('plane-detection'))throw new DOMException('Plane detection unavailable','NotSupportedError');const s=new Session(options);f.sessions.push(s);f.session=s;return s;}}});
 WebGL2RenderingContext.prototype.makeXRCompatible=async function(){};
 window.XRWebGLLayer=class{
  static getNativeFramebufferScaleFactor(){return f.nativeScale??1.5;}
  constructor(session,gl,options){
   this.antialias=options.antialias;this.fixedFoveation=0;
   this.gl=gl;const scale=f.scaleFramebuffer?options.framebufferScaleFactor:1;
   this.framebufferWidth=Math.round(1024*scale);this.framebufferHeight=Math.round(512*scale);
   this.framebuffer=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,this.framebuffer);const texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,texture);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,this.framebufferWidth,this.framebufferHeight,0,gl.RGBA,gl.UNSIGNED_BYTE,null);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);const depth=gl.createRenderbuffer();gl.bindRenderbuffer(gl.RENDERBUFFER,depth);gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT16,this.framebufferWidth,this.framebufferHeight);gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,depth);f.layer=this;
  }
  getViewport(view){
   const left=Math.round(this.framebufferWidth*500/1024),height=this.framebufferHeight;
   return view.eye==='left'?{x:0,y:0,width:left,height}:{x:left,y:0,width:this.framebufferWidth-left,height};
  }
 };
}
// Sample the XR attachment immediately after each whole-frame clear, before the first eye draws.
async function checkFrameClears(page,cases){
 const results=await page.evaluate(patches=>new Promise((resolve,reject)=>{
  const {gl,renderer,layer}=(window.premiere??window.xrAssets).host;
  const render=renderer.render,clear=gl.clear,results=[];
  renderer.render=function(frame,scene,fb){
   const patch=patches[results.length],next={...scene,...patch},colors=[];
   if(patch.stageState)next.stageState={...scene.stageState,...patch.stageState};
   if(patch.lens)next.lens={mode:1,clock:0,center:[0,1.6,-1],normal:[0,0,1],right:[1,0,0],up:[0,1,0],radius:.17,...patch.lens};
   gl.clear=function(mask){
    clear.call(gl,mask);
    if(!(mask&gl.COLOR_BUFFER_BIT)||gl.isEnabled(gl.SCISSOR_TEST)||gl.getParameter(gl.FRAMEBUFFER_BINDING)!==layer.framebuffer)return;
    const pixel=new Uint8Array(4);
    gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
    colors.push([...pixel]);
   };
   try{
    const eyes=render.call(this,frame,next,fb);
    results.push(colors);
    if(results.length===patches.length){this.render=render;resolve(results);}
    return eyes;
   }catch(error){this.render=render;reject(error);throw error;}
   finally{gl.clear=clear;}
  };
 }),cases.map(([,patch])=>patch));
 for(const [i,[name,,alpha]] of cases.entries())assert.deepEqual(results[i],[[0,0,0,255*alpha]],name);
}
module.exports={mockXR,checkFrameClears};
if(require.main===module)(async()=>{
 let server,browser;const errors=[];let origin=process.env.TEST_ORIGIN;
 try{
  if(!origin){server=spawn(process.env.PYTHON||'python',['-u','-c',"import serve; s=serve.ThreadingHTTPServer(('127.0.0.1',0),serve.Handler); print(s.server_address[1],flush=True); s.serve_forever()"],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});const port=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Test server startup timeout')),10000);server.once('error',reject);server.stdout.once('data',data=>{clearTimeout(timer);resolve(Number(data.toString().trim()));});server.once('exit',code=>reject(new Error('Test server exited '+code)));});origin=`http://127.0.0.1:${port}`;}
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE,args:['--use-angle=swiftshader','--enable-webgl']});
  const page=await browser.newPage({viewport:{width:1280,height:1000},ignoreHTTPSErrors:true});page.on('pageerror',e=>errors.push(e.message));const requests=[];page.on('request',r=>requests.push(r.url()));await page.addInitScript(mockXR);
  await page.route('**/report',route=>route.continue({postData:JSON.stringify({...route.request().postDataJSON(),testRun:'simulated-webxr-real-webgl'})}));
  await page.goto(origin+'/ar/xr/');
  await page.locator('#space-pro-check').waitFor();
  const entryBox=await page.locator('#space-pro-check').boundingBox();
  assert.ok(entryBox&&entryBox.y+entryBox.height<160,'Main XR webpage shows Space Pro diagnostic entry above the fold');
  for(const width of [320,430]){await page.setViewportSize({width,height:850});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,`Main XR page has no horizontal overflow at ${width}`);}
  await page.setViewportSize({width:1280,height:1000});
  requests.length=0;
  await Promise.all([page.waitForURL('**/ar/xr-check/'),page.click('#space-pro-check')]);
  await page.waitForFunction(()=>window.xrProbe?.state.available.ar);await page.screenshot({path:path.join(out,'01-desktop.png'),fullPage:true});
  for(const width of [320,430,844]){await page.setViewportSize({width,height:850});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,`No horizontal overflow at ${width}`);}
  await page.screenshot({path:path.join(out,'02-narrow.png'),fullPage:true});await page.setViewportSize({width:1280,height:1000});
  await page.evaluate(()=>{fakeXR.meshes=[{meshSpace:{kind:'mesh'}}];});
  await page.click('#start');await page.waitForFunction(()=>xrProbe.state.current.renderedViews>8&&xrProbe.state.current.spacePro?.anchors.liveTest.status==='passed');
  let r=await page.evaluate(()=>xrProbe.report());assert.equal(r.current.mode,'full');assert.equal(r.current.planeCount,1);assert.equal(r.current.locatedPlanes,1);assert.equal(r.current.ipdMm,64);assert.deepEqual(r.current.eyes,['left','right']);assert.equal(r.current.lastRenderedViews,2);assert.equal(r.current.views[0].viewport.width,500);assert.equal(r.current.views[1].viewport.width,524);assert.equal(r.current.manual.stereo,false);assert.equal(r.current.manual.passthrough,false);assert.equal(await page.evaluate(()=>fakeXR.requests[0].activated),true);
  assert.equal(r.current.spacePro.display.nativeScaleFactor,1.5);
  assert.deepEqual(r.current.spacePro.display.nativeEstimatedFramebuffer,{width:1536,height:768});
  assert.equal(r.current.spacePro.display.frameRate,90);
  assert.deepEqual(r.current.spacePro.display.supportedFrameRates,[72,90]);
  assert.deepEqual(r.current.spacePro.anchors.liveTest,{status:'passed',createOk:true,persistOk:true,restoreOk:true,deleteOk:true,error:null});
  assert.equal(await page.locator('#anchorBadge').textContent(),'持久化可用');
  assert.deepEqual(r.current.spacePro.environment.planeLabels,['floor']);
  assert.equal(r.current.spacePro.environment.meshDetection.apiAvailable,true);
  assert.equal(r.current.spacePro.environment.meshDetection.maxCount,1);
  assert.equal(r.current.spacePro.environment.hitTest.enabled,true);
  // Verify hand joint tracking, ray-vs-finger angle detection (eye-hand check) and system blur counter.
  await page.evaluate(()=>{
   fakeXR.setHand({
    wrist:[.2,1.2,-.4],'thumb-tip':[.18,1.27,-.46],
    'index-finger-phalanx-proximal':[.22,1.25,-.45],'index-finger-tip':[.22,1.25,-.54],
    'middle-finger-phalanx-proximal':[.20,1.28,-.45],'middle-finger-tip':[.20,1.28,-.54]
   });
   fakeXR.session.visibilityState='visible-blurred';
   fakeXR.session.dispatchEvent(new Event('visibilitychange'));
   fakeXR.session.visibilityState='visible';
   fakeXR.session.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForFunction(()=>xrProbe.state.current.spacePro.hands.rayFingerAngleDeg.samples>0);
  const handDiag=await page.evaluate(()=>xrProbe.state.current.spacePro.hands);
  assert.equal(handDiag.seen.right,true);
  assert.ok(handDiag.maxJointsTracked.right>=6);
  assert.ok(handDiag.rayFingerAngleDeg.median>35,'Angled ray vs finger is flagged for eye-hand check');
  assert.ok(handDiag.palmLengthMm>70&&handDiag.palmLengthMm<120);
  assert.ok(handDiag.minThumbIndexMm>0);
  assert.equal(handDiag.visibilityBlurredCount,1);
  await page.waitForFunction(()=>document.getElementById('handBadge').textContent==='射线偏移/眼手');
  await page.evaluate(()=>fakeXR.setHand(null));
  const pixels=await page.evaluate(()=>{const gl=fakeXR.layer.gl,data=new Uint8Array(1024*512*4);gl.bindFramebuffer(gl.FRAMEBUFFER,fakeXR.layer.framebuffer);gl.readPixels(0,0,1024,512,gl.RGBA,gl.UNSIGNED_BYTE,data);const count=[0,0];for(let y=0;y<512;y++)for(let x=0;x<1024;x++)if(data[(y*1024+x)*4+3])count[x<500?0:1]++;const c=document.createElement('canvas');c.width=1024;c.height=512;const ctx=c.getContext('2d'),im=ctx.createImageData(1024,512);for(let y=0;y<512;y++)im.data.set(data.subarray(y*4096,(y+1)*4096),(511-y)*4096);ctx.putImageData(im,0,0);return{count,error:gl.getError(),corner:Array.from(data.slice(0,4)),png:c.toDataURL('image/png').split(',')[1]};});assert.equal(pixels.error,0);assert.deepEqual(pixels.corner,[0,0,0,0],'Background stays transparent');assert.ok(pixels.count.every(n=>n>1000),'Actual WebGL draws reach both XR viewports');fs.writeFileSync(path.join(out,'04-stereo-framebuffer.png'),Buffer.from(pixels.png,'base64'));
  await page.evaluate(()=>fakeXR.session.select());await page.waitForFunction(()=>xrProbe.state.current.placements===1);r=await page.evaluate(()=>xrProbe.report());assert.equal(r.current.placement.planeId,r.current.planes[0].id);assert.equal(r.current.placement.sourceKind,'controller');const fixed=r.current.placement.position;
  await page.evaluate(()=>{fakeXR.viewerX=.8;});await page.waitForTimeout(80);assert.deepEqual(await page.evaluate(()=>xrProbe.state.current.placement.position),fixed,'Walking does not move placement');
  await page.evaluate(()=>{fakeXR.unlocatedPlanes=true;});await page.waitForFunction(()=>document.getElementById('planeBadge').textContent==='平面暂不可绘制');assert.equal(await page.evaluate(()=>xrProbe.state.current.planeCount),1);assert.equal(await page.evaluate(()=>xrProbe.state.current.locatedPlanes),0);await page.evaluate(()=>{fakeXR.unlocatedPlanes=false;});await page.waitForFunction(()=>xrProbe.state.current.locatedPlanes===1);
  await page.evaluate(()=>{fakeXR.pressPanel(.26,.71);fakeXR.pressPanel(.74,.71);});assert.deepEqual(await page.evaluate(()=>xrProbe.state.current.manual),{passthrough:true,stereo:true},'Spatial buttons work without DOM Overlay');
  await page.evaluate(()=>fakeXR.pressPanel(.26,.87));assert.equal(await page.evaluate(()=>xrProbe.state.current.placement),null,'Spatial clear button');
  await page.evaluate(()=>{fakeXR.planes=[];});await page.waitForFunction(()=>xrProbe.state.current.planeCount===0&&document.getElementById('planeBadge').textContent==='等待平面数据');assert.equal(await page.evaluate(()=>xrProbe.state.current.planeApi),true);
  await page.evaluate(()=>{fakeXR.session.ref.dispatchEvent(new Event('reset'));});assert.equal(await page.evaluate(()=>xrProbe.state.current.placement),null,'Reference reset invalidates placement');
  await page.evaluate(()=>{fakeXR.lostPose=true;});await page.waitForFunction(()=>xrProbe.state.current.tracking===false);assert.equal(await page.evaluate(()=>xrProbe.state.current.lastRenderedViews),0);await page.evaluate(()=>{fakeXR.lostPose=false;});
  await page.click('#stop');await page.waitForFunction(()=>xrProbe.host.phase==='idle');assert.equal(await page.evaluate(()=>xrProbe.host.renderer),null);assert.equal(await page.evaluate(()=>fakeXR.session.ended),true);
  await page.click('#save');await page.waitForFunction(()=>document.getElementById('saveStatus').textContent.includes('已保存到电脑'));r=await page.evaluate(()=>xrProbe.report());fs.writeFileSync(path.join(out,'mock-report.json'),JSON.stringify(r,null,2));
  // A rejected required feature never silently becomes a successful basic session.
  await page.evaluate(()=>{fakeXR.denyPlane=true;});await page.click('#start');await page.waitForFunction(()=>xrProbe.host.phase==='idle'&&xrProbe.state.current.errors.length>0);assert.equal(await page.evaluate(()=>fakeXR.requests.length),2);assert.equal(await page.evaluate(()=>xrProbe.state.current.mode),'full');assert.equal(await page.locator('#arBadge').textContent(),'申请失败');
  await page.evaluate(()=>{fakeXR.noFloor=true;fakeXR.noPlaneApi=true;});await page.click('#basicStart');await page.waitForFunction(()=>xrProbe.state.current.renderedViews>4);assert.equal(await page.evaluate(()=>xrProbe.state.current.referenceSpace),'local');assert.equal(await page.evaluate(()=>xrProbe.state.current.planeApi),false);assert.equal(await page.evaluate(()=>xrProbe.state.current.placements),0);assert.equal(await page.locator('#planeBadge').textContent(),'未观测到接口');await page.click('#stop');
  // Cancel during an unresolved session request: close the late session and permit retry.
  await page.evaluate(()=>{fakeXR.delay=150;});await page.click('#basicStart');await page.click('#stop');await page.waitForFunction(()=>xrProbe.host.phase==='idle');assert.equal(await page.evaluate(()=>fakeXR.session.ended),true);assert.equal(await page.evaluate(()=>xrProbe.host.renderer),null);
  await page.evaluate(()=>{fakeXR.delay=0;fakeXR.denyAll=true;});await page.click('#basicStart');await page.waitForFunction(()=>xrProbe.host.phase==='idle');assert.equal(await page.evaluate(()=>xrProbe.state.current.errors.at(-1).name),'NotAllowedError');
  await page.evaluate(()=>{fakeXR.denyAll=false;fakeXR.noPlaneApi=false;fakeXR.noFloor=false;});await page.click('#basicStart');await page.waitForFunction(()=>xrProbe.state.current.renderedViews>4);await page.evaluate(()=>fakeXR.pressPanel(.74,.87));await page.waitForFunction(()=>xrProbe.host.phase==='idle'&&document.getElementById('saveStatus').textContent.includes('已保存到电脑'));
  const reportBytes=await page.evaluate(()=>{for(let i=0;i<100;i++)xrProbe.state.error('test',new Error('长错误'.repeat(200)));return new TextEncoder().encode(JSON.stringify(xrProbe.report())).length;});assert.ok(reportBytes<65536,'Diagnostic report respects server size limit');
  assert.deepEqual(errors,[]);assert.ok(requests.every(url=>!url.includes('.ftc')&&!url.includes('/vendor/')&&!url.includes('/generated/')),'Probe is independent of 4DGS and XR8');
  const plain=await browser.newPage({viewport:{width:430,height:850},ignoreHTTPSErrors:true});await plain.addInitScript(()=>Object.defineProperty(navigator,'xr',{value:undefined}));await plain.goto(origin+'/ar/?experience=ar');await plain.locator('#openXrCheck').waitFor();assert.equal(await plain.locator('#openXrCheck').getAttribute('href'),'./xr-check/');await plain.goto(origin+'/4dgs/xr-check/');await plain.waitForFunction(()=>window.xrProbe);assert.equal(await plain.locator('#start').isDisabled(),true);assert.ok((await plain.locator('#availability').textContent()).includes('未暴露 WebXR'));await plain.screenshot({path:path.join(out,'03-no-xr.png'),fullPage:true});
  console.log('PASS: standalone routes, responsive UI, required-feature rejection, explicit basic mode, real WebGL stereo/framebuffer/alpha, controller placement, coordinate reset, pose loss, cancellation, cleanup, report saving and no-4DGS dependency');
 }finally{await browser?.close();server?.kill();}
})().catch(error=>{console.error(error);process.exitCode=1;});
