const assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin=process.env.TEST_ORIGIN||'http://localhost:18765';

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 try{
  const page=await browser.newPage({ignoreHTTPSErrors:true});await page.goto(`${origin}/ar/content/id01/config.json`);
  const result=await page.evaluate(async()=>{
   const {ARGaussianRenderer}=await import('/ar/gaussian-renderer.js');
   const {FX_MODE_SPREAD}=await import('/ar/gaussian-effects.js');
   const {ObjectRenderer}=await import('/ar/objects/renderer.js');
   const {identity}=await import('/ar/gl-renderer.js');
   const {XRVirtualHands,loadHandProfile}=await import('/ar/xr/objects/virtual-hand.js');
   const {multiply,inverseRigid}=await import('/ar/spatial/math.js');
   const canvas=document.createElement('canvas');canvas.width=192;canvas.height=128;
   const gl=canvas.getContext('webgl2'),renderer=new ARGaussianRenderer(gl),near=.05,far=30,f=1.4;
   const p=new Float32Array([f,0,0,0,0,f,0,0,0,0,(far+near)/(near-far),-1,0,0,2*near*far/(near-far),0]);
   const splats=[
    {pos:[0,0,-.6],size:.025},
    {pos:[.16,0,-.025],size:.023},
    {pos:[.33,0,-.08],size:.024},
    {pos:[2.05/f,0,-2],size:.05},
    {pos:[0,0,-31],size:.5},
    {pos:[0,0,.1],size:.025},
    {pos:[0,-.2,-1],size:.025},
    {pos:[0,.2,-1],size:.025},
    {pos:[.25,0,-1],size:.12}
   ];
   const packed=field=>{const data=new Float32Array(4096);for(const [i,s] of splats.entries())data.set(field(s),i*4);return data;};
   const r=await renderer.prepareResident({mode:'ftgs',count:splats.length,shSize:0,
    posOpa:packed(s=>[...s.pos,.9]),velGate:packed(()=>[0,0,0,1]),quat:packed(()=>[1,0,0,0]),
    scaleSigma:packed(s=>[s.size,s.size,s.size,1]),colorCenter:packed(()=>[0,0,1,0]),shData:null});
   renderer.useResident(r);
   const pixels=new Uint8Array(canvas.width*canvas.height*4);
   const hands=new XRVirtualHands(gl);
   hands.prepare(true,[]);
   await hands.loading;
   const profiles=Object.fromEntries(await Promise.all(['left','right'].map(async side=>[side,await loadHandProfile(side)])));
   const viewport={x:0,y:0,width:canvas.width,height:canvas.height};
   gl.viewport(0,0,viewport.width,viewport.height);
   function sampleHand(point,y,draw,{side='right',enabled=true,tracked=true}={}){
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.disable(gl.SCISSOR_TEST);gl.depthMask(true);
    gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    const {jointOrder,inverseBindings}=profiles[side],jointMatrices=[];
    const [x,py,z]=point,sign=side==='right'?1:-1;
    const model=new Float32Array([0,0,-1,0,0,1,0,0,1,0,0,0,x-.008,py-.025,z+sign*.034,1]);
    for(const [i,joint] of jointOrder.entries())jointMatrices[joint]=multiply(model,inverseRigid(inverseBindings[i]));
    if(!tracked)jointMatrices[0]=null;
    hands.prepare(enabled,[{kind:'hand',handedness:side,jointMatrices}]);
    const depthTest=hands.draw({projection:p,viewMatrix:identity(),matrix:identity()});
    draw({framebuffer:null,viewport,depthTest});
    const rgba=new Uint8Array(4);
    gl.readPixels(96,y,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    return {rgba:Array.from(rgba),depthTest,error:gl.getError()};
   }
   const draw=async (indices,reveal=null,ash=null,fx=null)=>{
    await renderer.setResidentOrder(r,Uint32Array.from(indices));
    gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);renderer.draw(p,identity(),identity(),[0,0,0],0,1,null,reveal,ash,fx);
    gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    let tinted=0;for(let i=3;i<pixels.length;i+=4)if(pixels[i])tinted++;
    return {tinted,active:r.active,error:gl.getError()};
   };
   const reveal={progress:.5,up:[0,1,0],pivot:[0,-.3,0],height:.6};
   const output={inside:await draw([0]),empty:await draw([]),tooNear:await draw([1]),offscreen:await draw([2]),
    edge:await draw([3]),tooFar:await draw([4]),behind:await draw([5]),reentered:await draw([0]),
    revealBottom:await draw([6],reveal),revealTop:await draw([7],reveal),
    revealHidden:await draw([6,7],{...reveal,progress:0}),revealFull:await draw([6,7])};
   const ash={progress:.18,origin:[0,.2,-1],wind:[1,0,0],up:[0,1,0],height:.6};
   async function drawAsh(index,effect){
    const stats=await draw([index],null,effect);
    let weight=0,x=0,red=0,blue=0;
    for(let i=0;i<pixels.length;i+=4){
     weight+=pixels[i+3];x+=pixels[i+3]*(i/4%canvas.width);red+=pixels[i];blue+=pixels[i+2];
    }
    return {...stats,x:weight?x/weight:null,red,blue};
   }
   output.ashTipBefore=await drawAsh(7,null);output.ashTip=await drawAsh(7,ash);
   output.ashTorsoBefore=await drawAsh(6,null);output.ashTorso=await drawAsh(6,ash);
   output.ashEnd=await drawAsh(6,{...ash,progress:1});
   output.ashTipRestart=await drawAsh(7,{...ash,progress:0});
   const fxBasis={pivot:[0,-.2,-1],up:[0,1,0],right:[1,0,0],front:[0,0,1],height:.4};
   async function drawEffect(mode,progress){
    const stats=await draw([6,7],null,null,{...fxBasis,mode,progress});
    let hash=2166136261;
    for(const byte of pixels)hash=Math.imul(hash^byte,16777619);
    return {...stats,hash};
   }
   output.fxBase=await drawEffect(0,1);
   for(let mode=1;mode<=8;mode++){
    output[`fx${mode}Start`]=await drawEffect(mode,0);
    output[`fx${mode}Middle`]=await drawEffect(mode,.45);
    output[`fx${mode}End`]=await drawEffect(mode,1);
   }
   output.fxSpreadStart=await drawEffect(FX_MODE_SPREAD,0);
   output.fxSpreadPhase1=await drawEffect(FX_MODE_SPREAD,.45);
   output.fxSpreadEnd=await drawEffect(FX_MODE_SPREAD,1);
   const drawLargeSpread=async progress=>{
    const stats=await draw([8],null,null,progress==null?null:{...fxBasis,mode:FX_MODE_SPREAD,progress});
    let hash=2166136261;
    for(const byte of pixels)hash=Math.imul(hash^byte,16777619);
    return {...stats,hash};
   };
   output.fxSpreadLargeBase=await drawLargeSpread(null);
   output.fxSpreadLargePhase1=await drawLargeSpread(.45);
   output.fxSpreadLargePhase2=await drawLargeSpread(.84);
   output.fxSpreadLargeEnd=await drawLargeSpread(1);
   await renderer.setResidentOrder(r,Uint32Array.of(0));
   const drawMotion=target=>renderer.draw(p,identity(),identity(),[0,0,0],0,1,target);
   output.motionHandOnly=sampleHand([0,0,-.4],64,()=>{});
   output.motionHandInFront=sampleHand([0,0,-.4],64,drawMotion);
   output.motionHandBehind=sampleHand([0,0,-.8],64,drawMotion);
   output.motionHandDisabled=sampleHand([0,0,-.4],64,drawMotion,{enabled:false});
   output.motionHandLost=sampleHand([0,0,-.4],64,drawMotion,{tracked:false});
   renderer.releaseResidents([r]);renderer.dispose();
   const objects=new ObjectRenderer(gl);
   const asset={sourceRight:[1,0,0],sourceUp:[0,1,0],sourceFront:[0,0,1],pivot:[0,0,0],scale:1,
    gaussians:{count:2,position:Float32Array.from([0,-.2,-1,.9,0,.2,-1,.9]),rotation:Float32Array.from([1,0,0,0,1,0,0,0]),
     size:Float32Array.from([.025,.025,.025,0,.025,.025,.025,0]),color:Float32Array.from([0,0,1,0,0,0,1,0]),sh:new Float32Array(96)}};
   objects.add(asset);
   const body={translation:()=>({x:0,y:0,z:0}),rotation:()=>({x:0,y:0,z:0,w:1})};
   function drawStatic(progress,spread=null){
    gl.clear(gl.COLOR_BUFFER_BIT);objects.draw(p,identity(),[{asset,body}],null,null,progress,null,spread);
    gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    const tinted=[0,0];
    for(let i=0;i<pixels.length/4;i++)if(pixels[i*4+3])tinted[Number(i>=pixels.length/8)]++;
    return {tinted,error:gl.getError()};
   }
   output.staticHidden=drawStatic(0);output.staticPartial=drawStatic(.5);output.staticVisible=drawStatic(1);
   const spreadSpec={center:[0,0,-1],up:[0,1,0],radius:.45};
   output.staticSpreadStart=drawStatic(1,{...spreadSpec,progress:0});
   output.staticSpreadMid=drawStatic(1,{...spreadSpec,progress:.45});
   output.staticSpreadEnd=drawStatic(1,{...spreadSpec,progress:1});
   const drawObject=target=>objects.draw(p,identity(),[{asset,body}],null,target);
   output.staticHandOnly=sampleHand([0,-.14,-.7],46,()=>{},{side:'left'});
   output.staticHandInFront=sampleHand([0,-.14,-.7],46,drawObject,{side:'left'});
   output.staticHandBehind=sampleHand([0,-.26,-1.3],46,drawObject,{side:'left'});
   output.staticHandDisabled=sampleHand([0,-.14,-.7],46,drawObject,{enabled:false});
   output.staticHandLost=sampleHand([0,-.14,-.7],46,drawObject,{tracked:false});
   hands.setSkin('frosted');
   output.frostedHand=sampleHand([0,0,-.4],64,()=>{});
   hands.setSkin('titanium');
   objects.dispose();hands.dispose();return output;
  });
  for(const [name,sample] of Object.entries(result))assert.equal(sample.error,0,name);
  assert.ok(result.inside.tinted>0,JSON.stringify(result));
  assert.deepEqual(result.reentered,result.inside,'The same visible order draws the same pixels after an empty view');
  assert.deepEqual(result.empty,{active:0,tinted:0,error:0},'A zero-element order must not reuse previous pixels');
  for(const name of ['tooNear','offscreen','tooFar','behind'])assert.equal(result[name].tinted,0,`${name}: ${JSON.stringify(result)}`);
  assert.ok(result.edge.tinted>0,'A splat intersecting the viewport edge remains visible');
  assert.ok(result.revealBottom.tinted>0&&result.revealTop.tinted===0,'Halfway through reveal, the lower splat appears while the upper splat stays hidden');
  assert.equal(result.revealHidden.tinted,0);
  assert.ok(result.revealFull.tinted>result.revealBottom.tinted,'The ordinary draw restores both splats after a reveal draw');
  assert.ok(result.ashTip.tinted>0&&result.ashTip.x>result.ashTipBefore.x+2,'The first ash grain moves with the wind');
  assert.ok(Math.abs(result.ashTip.red-result.ashTip.blue)<4,'The released splat becomes gray');
  assert.deepEqual(result.ashTorso,result.ashTorsoBefore,'The ash wave starts at the tip and has not reached the torso');
  assert.equal(result.ashEnd.tinted,0);
  assert.deepEqual(result.ashTipRestart,result.ashTipBefore,'An inactive ash effect restores the original pixels');
  for(let mode=1;mode<=8;mode++){
   const start=result[`fx${mode}Start`],middle=result[`fx${mode}Middle`],end=result[`fx${mode}End`];
   const [hidden,visible]=mode<=6?[start,end]:[end,start];
   assert.equal(hidden.tinted,0,`Effect ${mode} has an empty hidden endpoint`);
   assert.equal(visible.hash,result.fxBase.hash,`Effect ${mode} preserves the original visible endpoint`);
   assert.notEqual(middle.hash,result.fxBase.hash,`Effect ${mode} changes the picture mid-transition`);
  }
  assert.equal(result.fxSpreadStart.tinted,0,'Spread has an empty hidden endpoint');
  assert.equal(result.fxSpreadEnd.hash,result.fxBase.hash,'Spread preserves the original visible endpoint');
  assert.ok(result.fxSpreadPhase1.tinted>0&&result.fxSpreadPhase1.hash!==result.fxBase.hash,'Spread phase 1 renders sparse points');
  assert.ok(result.fxSpreadLargePhase1.tinted>0&&result.fxSpreadLargePhase1.tinted<result.fxSpreadLargeBase.tinted,'Spread phase 1 compresses large Gaussians into sparse screen-space dots');
  assert.ok(result.fxSpreadLargePhase2.tinted>result.fxSpreadLargePhase1.tinted&&result.fxSpreadLargePhase2.tinted<result.fxSpreadLargeBase.tinted,'Spread phase 2 progressively expands points back into Gaussians');
  assert.equal(result.fxSpreadLargeEnd.hash,result.fxSpreadLargeBase.hash,'Spread phase 2 finishes at the exact original large Gaussian');
  assert.deepEqual(result.staticHidden.tinted,[0,0]);
  assert.ok(result.staticPartial.tinted[0]>0&&result.staticPartial.tinted[1]===0,'A static prop also reveals from its lower edge');
  assert.ok(result.staticVisible.tinted.every(count=>count>0));
  assert.deepEqual(result.staticSpreadStart.tinted,[0,0],'Static spread starts completely hidden');
  assert.ok(result.staticSpreadMid.tinted.every(count=>count>0),'Static spread reveals structure across both vertical halves');
  assert.deepEqual(result.staticSpreadEnd.tinted,result.staticVisible.tinted,'Static spread restores full prop visibility at completion');
  for(const kind of ['static','motion']){
   const hand=result[`${kind}HandOnly`],inFront=result[`${kind}HandInFront`],behind=result[`${kind}HandBehind`];
   const disabled=result[`${kind}HandDisabled`],lost=result[`${kind}HandLost`];
   assert.ok(hand.depthTest&&hand.rgba[3]===255&&hand.rgba[0]>15&&hand.rgba[2]<180,'The default titanium virtual hand is opaque and titanium-toned');
   assert.deepEqual(inFront,hand,`The hand occludes ${kind} splats farther away`);
   assert.ok(behind.rgba[2]-behind.rgba[0]>hand.rgba[2]-hand.rgba[0]+40,`${kind} splats occlude the part of the hand behind them`);
   assert.ok(!disabled.depthTest&&disabled.rgba[2]>0,'Turning off the virtual hand disables its depth writes');
   assert.deepEqual(lost,disabled,'Lost tracking leaves no stale hand or depth');
  }
  assert.ok(result.frostedHand.depthTest&&result.frostedHand.rgba[3]>60&&result.frostedHand.rgba[3]<250,'The frosted hand skin renders translucent');
  console.log('PASS: actual WebGL2 pixels for clipping, static/dynamic reveal, ash and virtual hand depth');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
