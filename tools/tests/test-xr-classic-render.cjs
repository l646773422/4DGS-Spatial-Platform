// Preserve float accumulation in classic XR, including the PICO near-field budget.
// Optionally supply a local .gsseq via XR_CLASSIC_SEQUENCE to repeat with real clips.
const assert=require('node:assert/strict');
const { resolvePlaywright } = require('./resolve-playwright.cjs');
const pwResolved = resolvePlaywright();
if (!pwResolved.ok) {
 console.log(`SKIP: test-xr-classic-render.cjs (${pwResolved.reason})`);
 process.exit(0);
}
process.env.PLAYWRIGHT_MODULE = pwResolved.path;
const {run}=require('../stages/studio-test.cjs');
const {mockXR,checkFrameClears}=require('./test-xr-check-ui.cjs');

run('xr-classic-render',async({page,origin,requests,save})=>{
 const sequence=process.env.XR_CLASSIC_SEQUENCE;
 await page.addInitScript(mockXR);
 await page.addInitScript(asset=>{
  if(new URLSearchParams(location.search).has('mockPico'))Object.defineProperty(navigator,'userAgent',{value:'PicoBrowser/5.0'});
  const pose=(x,z)=>[1,0,0,0,0,1,0,0,0,0,1,0,x,0,z,1];
  const preset={version:1,effects:{entrance:'gather',exit:'ash'},tables:[],objects:[],
   consoles:[{pose:pose(-1.2,-1.6),size:1,onFloor:true}],
   motions:[{asset,pose:pose(0,-2.5),height:1.6,yaw:0,onFloor:true}]};
  localStorage.setItem('4dgs-xr-vr-scene',JSON.stringify(preset));
  localStorage.setItem('mock-anchor-test',JSON.stringify(pose(0,0)));
  localStorage.setItem('4dgs-xr-anchored-room',JSON.stringify({...preset,version:2,anchorHandle:'test'}));
 },sequence?'local-3dgs-sequence':'id01');
 await page.route('**/ar/report',r=>r.fulfill({status:201,json:{saved:true,id:'mock'}}));
 const runs=[];
 for(const [button,query,pico,override] of [
  ['room','',false],['vr','',true],['room','',true],
  ['vr','&xrMsaa=1&foveation=.5',true,'balanced'],['room','?path=direct&xrMsaa=1',false],
  ['vr','&xrMsaa=1&foveation=.5',true],
 ]){
  await page.goto(origin+'/ar/xr/'+(pico?'?mockPico':'')+query);
  await page.waitForSelector('#start-'+button+':enabled');
  assert.equal(await page.inputValue('#quality'),'1','Classic XR defaults to clear 100%');
  if(override)await page.selectOption('#quality',override);
  if(sequence){
   await page.setInputFiles('#local-seq-files',sequence);
   await page.waitForFunction(()=>xrAssets.report().catalog.some(c=>c.id==='local-3dgs-sequence'));
  }
  await page.evaluate(()=>{
   const p=WebGL2RenderingContext.prototype,blit=p.blitFramebuffer;
   window.copies=0;
   p.blitFramebuffer=function(...args){if(args[8]&this.DEPTH_BUFFER_BIT)copies++;return blit.apply(this,args);};
   const request=navigator.xr.requestSession.bind(navigator.xr);
   navigator.xr.requestSession=async(...args)=>{
    const session=await request(...args);
    session.updateTargetFrameRate=async rate=>{session.frameRate=rate};
    session.environmentBlendMode=args[0]==='immersive-ar'?'alpha-blend':'opaque';
    return session;
   };
  });
  await page.click('#start-'+button);
  await page.waitForFunction(()=>xrAssets.host.renderer?.motionFrames?.[0]?.actor.renderer.drawnFrames>4,null,{timeout:45000});
  if(!query&&!override){
   const vr={isInVr:true,environment:{id:'astral-void',kind:'procedural',reveal:1}};
   await checkFrameClears(page,[
    button==='vr'?['immersive VR',{},1]:['MR',{},0],
    ['virtual environment',vr,1],
    ['start closing',{...vr,isInVr:false},0],
    ['entering VR',{...vr,environment:{...vr.environment,reveal:.998}},0],
    ['lens',{...vr,lens:{opacity:1}},0],
    ['fading lens',{...vr,lens:{opacity:.1}},0],
    ['closed lens',{...vr,lens:{opacity:0}},1],
   ]);
  }
  await page.evaluate(()=>{
   const {renderer:r,gl,layer}=xrAssets.host,actor=r.motionFrames[0].actor;
   const render=r.render.bind(r),draw=actor.drawView.bind(actor),instanced=gl.drawArraysInstanced.bind(gl);
   const stats=window.stats={frames:0,mismatched:0,wrongViewport:0,directDraws:0,changed:[],spill:0,scales:[]};
   let left,eyes,expected,views,time=1000;
   if(r.budget){r.budget.last=undefined;r.budget.limitUntil=0;}
   // Read just one pair on the mock FBO. Check the actor itself, before the HUD.
   const pixels=()=>{
    const w=layer.framebufferWidth,h=layer.framebufferHeight,rgba=new Uint8Array(w*h*4);
    gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    return new Uint32Array(rgba.buffer);
   };
   gl.drawArraysInstanced=function(...args){
    if(expected&&gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)===layer.framebuffer){
     const {x,y,width,height}=expected,rect=[x,y,width,height];
     if(!gl.isEnabled(gl.SCISSOR_TEST)||[gl.VIEWPORT,gl.SCISSOR_BOX].some(k=>
      gl.getParameter(k).some((n,i)=>n!==rect[i])))stats.wrongViewport++;
     stats.directDraws++;
    }
    return instanced(...args);
   };
   actor.drawView=(p,v,frame,t)=>{
    expected=views[eyes++].viewport;
    if(eyes===1)left={frame,slot:frame.slot,index:actor.metrics.currentFrame};
    else if(frame!==left.frame||frame.slot!==left.slot||actor.metrics.currentFrame!==left.index)stats.mismatched++;
    const before=stats.frames===20?pixels():null;
    const result=draw(p,v,frame,t);
    const scale=t.actorScale??1;
    if(!stats.scales.includes(scale))stats.scales.push(scale);
    if(actor.renderer.lastDrawStats.floatAccum){
     const {rasterW,rasterH}=actor.renderer.device;
     if(rasterW!==Math.round(expected.width*scale)||rasterH!==Math.round(expected.height*scale))stats.wrongViewport++;
    }
    if(before){
     const after=pixels(),{x,width}=expected;
     let changed=0;
     for(let i=0;i<after.length;i++)if(before[i]!==after[i]){
      const col=i%layer.framebufferWidth;
      if(col>=x&&col<x+width)changed++;
      else stats.spill++;
     }
     stats.changed.push(changed);
    }
    expected=null;
    const sorted=actor.renderer.lastDrawStats.orderMeta?.frameIndex;
    if(sorted!=null&&actor.plySequence&&sorted!==actor.metrics.currentFrame)stats.mismatched++;
    return result;
   };
   r.render=(...args)=>{
    eyes=0;views=args[0].views;
    if(r.budget){
     const z=stats.frames<6?-2.5:stats.frames<12?-.65:stats.frames<20?-1.1:-.65;
     time+=stats.frames>=20?1000/36:1000/72;
     args[0]={...args[0],time};
     args[1]={...args[1],motions:args[1].motions.map(o=>({...o,transform:{...o.transform,anchor:{x:0,y:.8,z}}}))};
    }
    const count=render(...args);
    if(count!==2||eyes!==2)stats.mismatched++;
    stats.frames++;
    fakeXR.viewerYaw=.15*Math.sin(stats.frames*.2);
    return count;
   };
  });
  await page.waitForFunction(()=>stats.frames>=24);
  const sample=await page.evaluate(()=>{
   const {renderer,gl}=xrAssets.host,m=renderer.diagnosticsSnapshot().motions[0];
   return {...stats,blits:copies,float:m.float,allocations:m.accumAllocations,hz:xrAssets.host.session.frameRate,
    layer:xrAssets.host.state.current.layerOptions,contextAA:gl.getContextAttributes().antialias,
    floatAccum:renderer.diagnosticsSnapshot().floatAccum,
    renderScale:xrAssets.host.state.current.layerOptions.renderScale,eyeBytes:m.ledger.accumulationColorBytes+m.ledger.allocatedDepthBytes,
    gl:gl.getError(),timing:window.__xrRecorder.getSnapshot().timing};
  });
  await page.evaluate(()=>xrAssets.host.stop());
  runs.push({button,query,pico,override,...sample});
  console.log(JSON.stringify(runs.at(-1)));
  assert.equal(sample.gl,0);
  assert.equal(sample.mismatched+sample.wrongViewport,0);
  assert.equal(sample.spill,0);
  assert.ok(sample.changed.length===2&&sample.changed.every(n=>n>0));
  const balanced=override==='balanced';
  assert.equal(sample.hz,balanced?72:90);
  assert.equal(sample.renderScale,balanced?0.625:1);
  assert.deepEqual(sample.scales,balanced?[1,.64,.8,.512]:[1]);
  const expectDirect=query.includes('path=direct')||(pico&&!balanced);
  assert.equal(sample.contextAA,false);
  assert.equal(sample.layer.layerAntialias,pico&&expectDirect&&query.includes('xrMsaa=1'));
  assert.equal(sample.layer.fixedFoveation.actual,pico&&query.includes('foveation=')?.5:0);
  assert.equal(sample.floatAccum,sample.float);
  assert.equal(sample.float,!expectDirect);
  if(expectDirect){
   assert.equal(sample.blits+sample.eyeBytes,0);
   assert.equal(sample.directDraws,sample.frames*2);
  }else{
   assert.ok(sample.blits>0&&sample.eyeBytes>0);
   assert.equal(sample.allocations,1);
   assert.equal(sample.directDraws,0);
  }
  assert.ok(sample.timing.intervalCount>0&&sample.timing.p95Ms>0);
  assert.equal(sample.timing.incompleteStereo,0);
  assert.ok(sample.timing.turnIntervals>0);
 }
 assert.ok(!requests.some(u=>u.includes('/vendor/three/')||u.endsWith('.glb')));
 save('classic',runs);
}).catch(e=>{console.error(e);process.exitCode=1;});
