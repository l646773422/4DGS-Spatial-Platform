'use strict';
const {run}=require('./show-browser.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');
const fs=require('node:fs');
const assert=require('node:assert/strict');

run('upgrade-space',async({page,origin,file})=>{
 await page.addInitScript(mockXR);
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&show=celestial-pavilion&xrQuality=clear');
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.time>.12,null,{timeout:50000});
 const result=await page.evaluate(async()=>{
  const {keyCenter,rows}=await import('/ar/xr/premiere/dock.js');
  const {loadHandProfile}=await import('/ar/xr/objects/virtual-hand.js');
  const {multiply,inverseRigid}=await import('/ar/spatial/math.js');
  const scene=premiere.scene,d=scene.director,f=fakeXR,source=f.session.inputSources[0];
  const hands=premiere.host.renderer.virtualHands;
  const step=async(n=3)=>{
   const goal=premiere.diagnostics.current.frames+n;
   const deadline=performance.now()+6000;
   while(premiere.diagnostics.current.frames<goal){
    if(performance.now()>deadline)throw Error('XR frame timeout');
    await new Promise(requestAnimationFrame);
   }
  };
  const {gl,framebuffer,framebufferWidth:w,framebufferHeight:h}=f.layer,images={};
  const capture=id=>{
   gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
   const bytes=new Uint8Array(w*h*4);gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
   const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
   const ctx=canvas.getContext('2d'),img=ctx.createImageData(w,h);
   for(let i=0;i<h;i++)img.data.set(bytes.subarray(i*w*4,(i+1)*w*4),(h-1-i)*w*4);
   ctx.putImageData(img,0,0);
   images[id]=canvas.toDataURL().split(',')[1];return bytes;
  };
  source.gripSpace=undefined;
  f.aimAt([2,2,-1]);await step();
  const defaultSkin=scene.handSkin;
  const start=performance.now();
  while(scene.snapshot.pill.opacity>0&&performance.now()-start<5000)await step();
  const opacity=scene.snapshot.pill.opacity;
  capture('hidden');
  const seek=keyCenter(d.pill.pose,'seek'),width=rows[0].cells.find(c=>c.id==='seek').width*.89;
  const aim=fraction=>f.aimAt(seek.map((x,i)=>x+d.pill.pose.right[i]*(fraction-.5)*width));
  aim(.2);await step(18);
  capture('focused');
  const focus=scene.snapshot.pill.focus;
  const press=down=>source.gamepad.buttons[0]={pressed:down,value:+down};
  press(true);await step();
  const from=d.clock.previewSeekTime;
  aim(.66);await step();
  const to=d.clock.previewSeekTime;
  press(false);await step();
  const committed=d.clock.time;
  f.aimAt([2,2,-1]);d.playing=false;d.clock.seek(8.3);await step(16);
  const {jointOrder,inverseBindings}=await loadHandProfile('right'),jointMatrices=[];
  const model=new Float32Array([0,0,-1,0,0,1,0,0,1,0,0,0,.069,1.499,-.416,1]);
  for(const [i,joint] of jointOrder.entries())jointMatrices[joint]=multiply(model,inverseRigid(inverseBindings[i]));
  const prepare=hands.prepare.bind(hands),draw=hands.draw.bind(hands);
  const input={kind:'hand',handedness:'right',jointMatrices};
  let tracked=false;
  const passes={};
  hands.prepare=()=>prepare(true,tracked?[input]:[]);
  hands.draw=(view,overlay=false)=>{
   const painted=draw(view,overlay);
   if(painted){
    const slot=passes[hands.skin]??={depth:0,overlay:0};
    slot[overlay?'overlay':'depth']++;
   }
   return painted;
  };
  await step();await hands.loading;await step(5);
  const empty=capture('no-hand');
  tracked=true;await step(6);
  const ghost=capture('ghost');
  scene.handSkin='titanium';await step(6);
  const metal=capture('titanium');
  scene.handSkin='frosted';await step(6);capture('frosted');
  const eyes=[{coverage:0,retained:0,edge:0,silk:0},{coverage:0,retained:0,edge:0,silk:0}];
  for(let i=0;i<empty.length;i+=4){
   const eye=eyes[+(i/4%w>=500)];
   const diff=target=>Math.max(...[0,1,2].map(k=>Math.abs(target[i+k]-empty[i+k])));
   if(diff(metal)<50)continue;
   eye.coverage++;
   if(diff(ghost)<26){
    eye.retained++;
    if(empty[i+1]>empty[i]+45&&empty[i+2]>empty[i]+50)eye.silk++;
   }
   if(diff(ghost)>45)eye.edge++;
  }
  tracked=false;
  const transition=[],root=scene.snapshot.stageRoot;
  for(const target of [0,1]){
   scene.command({action:'reality'});
   for(let k=0;k<300;k++){
    await step(1);
    const {clock,stageState:state,stageRoot}=scene.snapshot;
    if(stageRoot!==root||Math.abs(clock.time-8.3)>1e-4||Math.abs(clock.actorClipTime-2.3)>1e-4)
     throw Error('Transport or anchor moved during the paused transition');
    transition.push({target,...state.zones});
    if(Math.abs(state.house-target)<1e-6)break;
   }
   capture(target?'vr-return':'mr');
  }
  return {images,eyes,passes,transition,defaultSkin,opacity,focus,from,to,committed,err:gl.getError(),
   lost:gl.isContextLost(),errors:premiere.diagnostics.current.errors};
 });
 for(const [id,image] of Object.entries(result.images))fs.writeFileSync(file(id+'.png'),Buffer.from(image,'base64'));
 delete result.images;
 for(const target of [0,1]){
  const samples=result.transition.filter(row=>row.target===target);
  assert.ok(samples.some(row=>row.edge>.9&&row.far<.1&&row.wings>0&&row.wings<1));
  assert.ok(samples.every(row=>row.far<=row.wings&&row.wings<=row.edge));
  assert.equal(samples.at(-1).far,target);assert.equal(samples.at(-1).edge,target);
 }
 assert.equal(result.defaultSkin,'ghost');assert.equal(result.err,0);assert.ok(!result.lost);
 assert.deepEqual(result.errors,[]);
 assert.equal(result.opacity,0);assert.equal(result.focus,'seek');
 assert.ok(Math.abs(result.from-5.6)<.05&&Math.abs(result.to-18.48)<.05&&Math.abs(result.committed-result.to)<1);
 assert.ok(result.passes.ghost.overlay>=2&&result.passes.ghost.depth===0);
 for(const skin of ['titanium','frosted'])assert.ok(result.passes[skin].depth>=2&&result.passes[skin].overlay===0);
 for(const eye of result.eyes)assert.ok(eye.coverage>500&&eye.retained>eye.coverage*.5&&eye.edge>25&&eye.silk>40);
 await page.evaluate(()=>fakeXR.session.end());
 return result;
}).catch(e=>{console.error(e);process.exitCode=1;});
