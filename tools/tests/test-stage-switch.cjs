// Headless WebXRSessionHost + the real /ar/xr/ app, studio, and ID01 asset.
// The layer belongs to mockXR. No device timing or passthrough is inferred.
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {mockXR}=require('./test-xr-check-ui.cjs');
const root=path.resolve(__dirname, '../..');
const stageId=process.argv.find(arg=>arg.startsWith('--stage='))?.slice(8)??'studio';
const out=path.resolve(root,process.env.STAGE_SWITCH_OUT||'test-results/stage-upgrade/switch');
if(require.main===module)fs.mkdirSync(out,{recursive:true});

function inspectFrame(){
 const {host}=window.premiere??window.xrAssets,r=host.renderer,scene=r.renderScene,gl=host.gl,layer=host.layer;
 const {framebufferWidth:w,framebufferHeight:h}=layer;
 const previous=gl.getParameter(gl.FRAMEBUFFER_BINDING),pixels=new Uint8Array(w*h*4);
 gl.bindFramebuffer(gl.FRAMEBUFFER,layer.framebuffer);
 gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
 gl.bindFramebuffer(gl.FRAMEBUFFER,previous);
 const canvas=document.createElement('canvas');
 canvas.width=w;canvas.height=h;
 const ctx=canvas.getContext('2d'),image=ctx.createImageData(w,h);
 for(let j=0;j<h;j++)image.data.set(pixels.subarray(j*w*4,(j+1)*w*4),(h-j-1)*w*4);
 ctx.putImageData(image,0,0);
 const eyes=host.state.current.views.map(({eye,viewport:v})=>{
  let opaque=0,clear=0,colored=0;
  for(let y=v.y;y<v.y+v.height;y++)for(let x=v.x;x<v.x+v.width;x++){
   const k=4*(y*w+x);
   if(pixels[k+3]===255)opaque++;
   if(pixels[k+3]===0)clear++;
   if(pixels[k+3]>10&&pixels[k]+pixels[k+1]+pixels[k+2]>15)colored++;
  }
  return {eye,width:v.width,pixels:v.width*v.height,opaque,clear,colored};
 });
 return {png:canvas.toDataURL().split(',')[1],eyes,scene:scene.stageState,center:scene.stageRoot.center,
  rootSpace:scene.stageRoot.spaceId,spaceId:host.state.current.spaceId,clock:scene.actorTime,
  position:window.premiere?scene.motions[0].transform.anchor:xrAssets.report().scene.motions[0].position,renderer:r.diagnosticsSnapshot(),
  borrowed:r.stage.renderer.properties.get(r.stage.xrRT).__webglFramebuffer!=null||r.stage.renderer.getRenderTarget()!=null,
  glError:gl.getError(),sessionErrors:host.state.current.errors};
}

// Feed an actual pair of tracked hands through the session input path. Observe
// the continuous reveal, with no direct calls to scene methods or target edits.
function sweepHands(){
 const {session}=fakeXR;
 const right=session.inputSources.find(s=>s.handedness==='right');
 const left={handedness:'left',targetRayMode:'tracked-pointer',targetRaySpace:{kind:'ray'}};
 session.inputSources.push(left);
 function palm(x){
  const hand=new Map([['wrist',[x,1.335,-.42]],['thumb-tip',[x,1.43,-.365]]]);
  ['index','middle','ring','pinky'].forEach((name,i)=>{
   const z=-.42+(1.5-i)*.022;
   ['phalanx-proximal','phalanx-intermediate','phalanx-distal','tip'].forEach((part,j)=>{
    hand.set(name+'-finger-'+part,[x,1.42+[0,.03,.055,.078][j],z]);
   });
  });
  return hand;
 }
 let start,opened=0;
 fakeXR.reveals=[];
 fakeXR.beforeFrame=now=>{
  start??=now;
  const s=xrAssets.host.renderer.renderScene;
  fakeXR.reveals.push(s.stageState.reveal);
  if(opened>=2){
   if(opened===2){
    session.inputSources.splice(session.inputSources.indexOf(left),1);
    delete right.hand;
    opened++;
   }
   if(fakeXR.reveals.some(v=>v>0&&v<1)&&[0,1].includes(s.stageState.reveal))delete fakeXR.beforeFrame;
   return now;
  }
  const half=now-start<230?.06:now-start<310?.15:.26;
  if(half===.26)opened++;
  left.hand=palm(-half);right.hand=palm(half);
  return now;
 };
}

async function stageCapture(page,name,mode,visible){
 if(stageId!=='studio')name=stageId+'-'+name.replace(/-studio$/,'-vr');
 const {png,...data}=await page.evaluate(inspectFrame);
 fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(png,'base64'));
 fs.writeFileSync(path.join(out,name+'.json'),JSON.stringify(data,null,2));
 const {renderer:r,scene:s,eyes}=data;
 assert.deepEqual(data.sessionErrors,[]);
 assert.equal(data.glError,0);
 assert.equal(data.borrowed,false);
 assert.equal(data.rootSpace,data.spaceId);
 assert.deepEqual(data.center,[data.position.x,data.position.y,data.position.z]);
 assert.deepEqual([s.id,s.quality,s.accumulation,s.desktop],[stageId,'lite',mode,false]);
 assert.deepEqual([s.target,s.reveal],visible?[1,1]:[0,0]);
 assert.equal(r.vrEnv.faceSize,0);
 assert.equal(r.stage.id,stageId);
 assert.ok(r.stage.ready&&r.stage.ledger.totalAllocatedBytes>0);
 if(visible)assert.ok(r.stage.calls>=2&&r.stage.geometries>0&&r.stage.triangles>0);
 assert.equal(r.motions.length,1);
 const [motion]=r.motions;
 assert.equal(motion.contentId,'id01');
 assert.ok(motion.ready&&motion.points>1000&&motion.drawnFrames>=4&&!motion.error);
 assert.equal(motion.float,mode==='float');
 if(mode==='float'){
  assert.equal(motion.depthProbe.supported,true);
  assert.equal(motion.depthProbe.attempts,1);
  assert.equal(motion.accumAllocations,1);
 }
 assert.deepEqual(eyes.map(v=>[v.eye,v.width]),[['left',500],['right',524]]);
 for(const eye of eyes){
  assert.ok(eye.colored>500,eye.eye+' should contain visible geometry');
  if(visible)assert.ok(eye.opaque>.8*eye.pixels,eye.eye+' stage should cover the view');
  else assert.ok(eye.clear>.6*eye.pixels,eye.eye+' MR must expose the room');
 }
 console.log(name,r.stage.calls,'calls',motion.drawnFrames,'actor draws',eyes.map(e=>e.opaque+'/'+e.pixels));
 return data;
}

async function stop(page){
 // Inspect release just before the host intentionally loses the old context.
 await page.evaluate(()=>{
  const h=(window.premiere??window.xrAssets).host,r=h.renderer,stage=r.stage,actors=[...r.motions.values()],layer=h.layer;
  const original=h.releaseGlContext;
  window.releaseCheck=null;
  h.releaseGlContext=function(){
   h.releaseGlContext=original;
   window.releaseCheck={disposed:r.disposed,stopped:!r.stage&&!r.loadingStage&&!r.stagePending&&r.motions.size===0,
    actors:actors.every(a=>a.disposed),stage:!stage||stage.disposed&&stage.warmups.size===0&&
     !stage.box.A.children.length&&!stage.box.C.children.length&&stage.renderer.info.memory.geometries===0,
    ownsLayer:h.gl.isFramebuffer(layer.framebuffer),contextHealthy:!h.gl.isContextLost()};
   original.call(this);
  };
 });
 if(await page.evaluate(()=>!!window.premiere))await page.evaluate(()=>fakeXR.session.end());
 else await page.click('#stop');
 await page.waitForFunction(()=>(window.premiere??window.xrAssets).host.phase==='idle'&&fakeXR.session.ended);
 const released=await page.evaluate(()=>{
  const h=(window.premiere??window.xrAssets).host;
  const idle=window.premiere?!premiere.scene:!xrAssets.report().scene&&!document.querySelector('#modelQuality').disabled;
  return {check:window.releaseCheck,errors:h.state.current.errors,
   clean:!h.renderer&&!h.gl&&!h.session&&!h.layer&&idle};
 });
 assert.deepEqual(released.errors,[]);
 assert.equal(released.clean,true);
 assert.deepEqual(released.check,{disposed:true,stopped:true,actors:true,stage:true,ownsLayer:true,contextHealthy:true});
}

async function enter(page,studio){
 await page.click('#start-ar');
 await page.waitForFunction(active=>{
  const h=xrAssets.host,r=h.renderer;
  return h.state.current?.errors.length||h.phase==='running'&&h.state.current.lastRenderedViews===2&&
   (active?r.stage?.warmed&&r.motions.values().next().value?.metrics.drawnFrames>=6:h.state.current.frames>=8);
 },studio,{timeout:60000});
 const check=await page.evaluate(()=>{
  const h=xrAssets.host,d=xrAssets.report(),r=h.renderer;
  return {request:fakeXR.requests.at(-1),mode:h.state.current.sessionMode,eyes:h.state.current.eyes,
   stage:d.scene?.stageConfig.id,status:d.scene?.stageStatus,qualityDisabled:document.querySelector('#modelQuality').disabled,
   errors:h.state.current.errors,loaded:!!(r?.stage||r?.stagePending||r?.motions.size)};
 });
 assert.deepEqual(check.errors,[]);
 assert.ok(check.request.activated);
 assert.equal(check.mode,'immersive-ar');
 assert.deepEqual(check.eyes,['left','right']);
 assert.equal(check.qualityDisabled,true);
 assert.deepEqual([check.stage,check.status,check.loaded],studio?[stageId,'ready',true]:['off','off',false]);
}

async function cancelActorDownload(page){
 // A delayed request must die with its owner, even if a fresh session follows.
 const asset='**/content/id01/model.ftc*';
 let resume;
 const blocked=new Promise(resolve=>{resume=resolve;});
 await page.route(asset,async route=>{await blocked;await route.continue();},{times:1});
 try{
  await Promise.all([page.waitForRequest(asset),page.click('#start-ar')]);
  await page.waitForFunction(()=>{
   const r=xrAssets.host.renderer;
   return r?.stage?.warmed&&r.motions.values().next().value?.metrics.loading;
  });
  await stop(page);
  console.log('cancelled pending actor download PASS');
 }finally{resume();}
}

// The classic page no longer exposes the obsolete #show-stage control. Launch
// its real scene through the same selectStage / previewPerformer API as Premiere.
async function attachShowcase({stageId,mode,intro}){
 const {XRObjectScene}=await import('./objects/scene.js');
 const frame=XRObjectScene.prototype.frame;
 XRObjectScene.prototype.frame=function(input){
  const result=frame.call(this,input);
  if(!this.probeLoad){
   this.probeLoad=this.selectStage(stageId).then(()=>{
    if(this.disposed)return;
    this.director.accumulation=mode;
    this.director.quality='lite';
    this.showcase=this.items.find(item=>item.id==='id01');
    if(intro){
     Object.assign(this.intro,intro);
     this.showcaseEntry=this.showcase;
     window.xrObjects.scene=this;
    }
   });
  }
  if(this.showcase&&result.stageRoot&&!input.roomWait){
   const entry=this.showcase;
   this.showcase=null;
   this.previewPerformer(entry).catch(error=>{
    if(!this.disposed&&error.name!=='AbortError')throw error;
   });
  }
  return result;
 };
 window.detachShowcase=()=>{
  XRObjectScene.prototype.frame=frame;
  if(intro)delete window.xrObjects.scene;
 };
}

async function run(browser,origin,mode){
 const page=await browser.newPage({viewport:{width:1280,height:1000}});
 const errors=[],requests=[];
 page.on('console',msg=>{if(msg.type()==='error'||/GL_INVALID/.test(msg.text()))errors.push(msg.text().slice(0,350));});
 page.on('pageerror',error=>errors.push(error.message));
 page.on('request',req=>requests.push(req.url()));
 await page.addInitScript(mockXR);
 const stageRequest=u=>/\/vendor\/three\/|\/objects\/stage\/|\/stages\/|\.glb(?:\?|$)|model\.ftc/.test(u);
 try{
  const query=mode?'?stage='+stageId+'&showcase=1&preview=1&path='+mode+'&content=id01&tier=lite':'';
  await page.goto(origin+'/ar/xr/'+query);
  await page.waitForFunction(()=>window.xrAssets&&!document.querySelector('#start-ar').disabled);
  assert.deepEqual(requests.filter(stageRequest),[],'No prefetch before activation');
  assert.equal(await page.locator('#entrance-effect option').count(),8);
  if(!mode){
   await enter(page,false);
   await stop(page);
   assert.deepEqual(requests.filter(stageRequest),[],'Default XR path should be stage-free');
   console.log('default off PASS');
  }else{
   await page.evaluate(attachShowcase,{stageId,mode});
   if(mode==='float')await cancelActorDownload(page);
   await enter(page,true);
   const initial=await stageCapture(page,mode+'-studio',mode,true);
   assert.ok(requests.some(u=>u.includes('/vendor/three/')));
   assert.ok(requests.some(u=>u.includes('/content/id01/model.ftc')));
   for(const active of [false,true]){
    await page.evaluate(sweepHands);
    await page.waitForFunction(visible=>!fakeXR.beforeFrame&&xrAssets.host.renderer.renderScene.stageState.reveal===Number(visible),active,{timeout:12000});
    const moving=await page.evaluate(()=>fakeXR.reveals.filter(v=>v>0&&v<1));
    assert.ok(moving.length>=3);
    assert.ok(moving.every((v,i)=>i===0||(active?v>=moving[i-1]:v<=moving[i-1])));
    const snapshot=await stageCapture(page,mode+(active?'-restored':'-mr'),mode,active);
    assert.deepEqual(snapshot.center,initial.center);
    assert.ok(snapshot.clock>initial.clock);
   }
   await stop(page);
   await enter(page,true);
   await stageCapture(page,mode+'-reentry',mode,true);
   await stop(page);
   const previous=requests.length;
   await page.evaluate(()=>detachShowcase());
   await enter(page,false);
   await stop(page);
   assert.deepEqual(requests.slice(previous).filter(stageRequest),[],'Disabled showcase reloaded stage resources');
   console.log(mode,'re-entry and stage off PASS');
  }
  assert.deepEqual(errors,[]);
 }catch(error){
  console.error(mode,errors,await page.evaluate(()=>{
   const h=window.xrAssets?.host;
   return {phase:h?.phase,errors:h?.state.current?.errors,snapshot:h?.renderer?.diagnosticsSnapshot(),
    stage:h?.renderer?.renderScene?.stageState,gesture:h?.renderer?.renderScene?.realityRip?.phase,steps:window.fakeXR?.reveals?.slice(-5)};
  }).catch(()=>null));
  throw error;
 }finally{await page.close();}
}

module.exports={inspectFrame,stop,attachShowcase};
if(require.main===module)(async()=>{
 const {STAGE_IDS}=await import('../../ar/xr/objects/scene-preset.js');
 assert.ok(stageId!=='off'&&STAGE_IDS.includes(stageId),'Unknown studio or production stage');
 const server=spawn(process.env.PYTHON||'python',['-u','tools/stages/serve-probe.py','--port','0'],
  {cwd:root,windowsHide:true,stdio:['ignore','pipe','ignore']});
 let browser;
 try{
  const port=await new Promise((resolve,reject)=>{
   server.stdout.once('data',d=>resolve(Number(d.toString().trim())));
   server.once('error',reject);server.once('exit',code=>reject(Error('probe server exited '+code)));
  });
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  for(const mode of [null,'float','direct'])await run(browser,'http://127.0.0.1:'+port,mode);
 }finally{await browser?.close();server.kill();}
})().catch(error=>{console.error(error);process.exitCode=1;});
