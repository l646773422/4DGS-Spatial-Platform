// Run with --unit for math only or without arguments for Chrome pixel checks
// using the real ID01 and Anchor v3 sources exposed by the local probe server.
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs');
const {spawn}=require('node:child_process');

async function units(){
 const {actorTransform,assetDirection}=await import('../../ar/actor.js');
 const {createGrounding}=await import('../../ar/xr/objects/stage/grounding.js');
 const config={sourceRight:[-1,0,0],sourceUp:[0,0,1],sourceFront:[0,1,0],referenceHeight:2,pivot:[1,-1,.4]};
 const height=1.6,yaw=Math.PI/2,anchor={x:8,y:1.5,z:-2};
 const model=actorTransform(config,anchor,height,yaw);
 const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,a+' vs '+b);
 const vector=(a,b)=>a.forEach((x,i)=>close(x,b[i]));
 vector(assetDirection(model,[1,0,0]),[0,1,0]);
 vector(assetDirection(model,[0,1,0]),[0,0,1]);
 vector(assetDirection(model,[0,0,1]),[1,0,0]);
 const g=createGrounding(),actor={config},motion={transform:{anchor,height,yaw}};
 const frame={time:1.02,local:.02,model};
 const scene={stageRoot:{center:[8,1.5,-2],yaw},stageState:{id:'prism-nova',light:1,reveal:1},
  display:{progress:1,phase:'visible'},clock:{pulse:.5}};
 const {uContactBody:body,uContactLeft:left,uContactRight:right}=g.uniforms;
 const update=()=>{g.reset();g.apply(scene,actor,frame,motion);};
 update();vector(body.value,[0,0,1/height,1]);close(left.value[2],0);close(right.value[2],0);
 const key=frame.stageLight.directionWorld;
 vector(key,[.54,.73,.58]);
 const light=assetDirection(model,key),norm=Math.hypot(...key);
 vector(light,[.58/norm,.54/norm,.73/norm]);
 // Choreography surface labels use absolute asset coordinates, independent
 // of StageRoot and the actor's display scale.
 const foot=(x,y=.4,confidence=1)=>({position:[x,-1,y],confidence});
 config.footContacts=[
  {time:1,left:foot(1.18),right:foot(.82,.4,.52)},
  {time:1.04,left:foot(1.22),right:foot(.78)},
  {time:1.08,left:foot(1.2,.61),right:foot(.8)},
  {time:2,left:foot(1.2),right:foot(-2)}
 ];
 update();vector(left.value,[-.16,0,1]);close(right.value[2],0);
 frame.time=1.08;update();close(left.value[2],0);close(right.value[2],1);
 frame.time=1.45;update();close(left.value[2],0);close(right.value[2],0);
 frame.time=2;update();close(right.value[2],0);
 actor.plySequence={fps:25};actor.metrics={currentFrame:26};
 update();close(right.value[2],1);close(left.value[2],1);
 actor.plySequence=null;
 anchor.y+=1;update();close(body.value[3],0);close(frame.stageLight.bounce,0);
 anchor.y-=1;scene.stageState.reveal=0;update();close(body.value[3],0);assert.equal(frame.stageLight,null);
 scene.stageState.reveal=1;scene.stageState.id='off';
 const legacy=frame.stageLight={strength:1};
 update();assert.equal(frame.stageLight,legacy);close(body.value[3],0);
 scene.stageState.id='prism-nova';config.footContacts=null;
 // Time-gated splats, a stray and a high arm must not move the estimate.
 const sample=[.7,-1,.53,1,0,0,.95,0,1,1];
 frame.sampledGeometry=Float32Array.from([
  ...Array(36).fill(sample).flat(),
  ...Array(36).fill([-1,-1,.51,0,0,0,1,10,.01,0]).flat(),
  8,-1,.4,0,0,0,1,0,0,1, .8,-1,1.8,0,0,0,1,0,0,1
 ]);
 update();vector(body.value,[.224,0,1/height,1]);close(left.value[2],0);close(right.value[2],0);
 const frozen=Array.from(body.value);update();vector(body.value,frozen);
 g.reset();g.apply(scene,actor,frame,motion,false);
 close(body.value[3],0);assert.ok(frame.stageLight);
 console.log('PASS asset basis, held-pose suppression, calibrated contacts, interpolation, fallbacks and stage off');
}

async function pixels(){
 const {ActorPlayer}=await import('/ar/actor.js');
 const {createGrounding,groundingGLSL}=await import('/ar/xr/objects/stage/grounding.js');
 const {gaussianEffectShader}=await import('/ar/gaussian-effects.js');
 const {sampleAshGeometry}=await import('/ar/xr/objects/ash-origin.js');
 const {inspectLocalPlySequence}=await import('/ar/ply-sequence-source.js');
 const {translated,inverseRigid}=await import('/ar/spatial/math.js');
 const {bindNative}=await import('/ar/spatial/gl-state.js');
 const {program}=await import('/ar/spatial/webgl-scene.js');
 const check=(ok,label)=>{if(!ok)throw Error(label);};
 const size=512,height=1.65,anchor={x:0,y:0,z:0},distance=3.5,eyeY=.85;
 const canvas=document.createElement('canvas');
 canvas.width=canvas.height=size;
 const gl=canvas.getContext('webgl2',{alpha:true,antialias:false,premultipliedAlpha:true});
 const gpu=gl.getExtension('WEBGL_debug_renderer_info');
 const result={gpu:gl.getParameter(gpu?.UNMASKED_RENDERER_WEBGL??gl.RENDERER),rows:[],timing:{}};
 const fb=gl.createFramebuffer(),vao=gl.createVertexArray(),color=gl.createRenderbuffer(),depth=gl.createRenderbuffer();
 gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
 for(const [rb,format,attachment] of [[depth,gl.DEPTH_COMPONENT24,gl.DEPTH_ATTACHMENT],[color,gl.RGBA8,gl.COLOR_ATTACHMENT0]]){
  gl.bindRenderbuffer(gl.RENDERBUFFER,rb);gl.renderbufferStorage(gl.RENDERBUFFER,format,size,size);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER,attachment,gl.RENDERBUFFER,rb);
 }
 check(gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE,'Actor FBO incomplete');
 const viewport={x:0,y:0,width:size,height:size},units=gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS);
 const target={viewport,maxEye:viewport,depthTest:true,framebuffer:fb};
 let hot=false;
 result.hotQueries=0;
 for(const method of ['getParameter','getError']){
  const fn=gl[method].bind(gl);
  gl[method]=(...args)=>{if(hot)result.hotQueries++;return fn(...args);};
 }
 const reset=()=>{
  bindNative(gl,fb,viewport,vao,units);
  gl.disable(gl.BLEND);gl.clearColor(0,0,0,0);
  gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
 };
 function read(x=0,y=0,w=size,h=size){
  const bytes=new Uint8Array(w*h*4);
  gl.readPixels(x,y,w,h,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
  check(gl.getError()===gl.NO_ERROR,'GL error during measurement');
  return bytes;
 }
 const vertex=`#version 300 es
  void main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);}`;
 const floor=program(gl,vertex,`#version 300 es
  precision highp float;
  out vec4 color;
  ${groundingGLSL}
  void main(){
   vec2 p=(gl_FragCoord.xy-256.5)/200.;
   vec3 c=groundDancer(vec3(.18),p);
   color=vec4(c,1.);
  }`);
 const g=createGrounding(),u=g.uniforms;
 function drawFloor(){
  reset();gl.useProgram(floor);
  for(const [name,{value}] of Object.entries(u)){
   gl['uniform'+value.length+'fv'](gl.getUniformLocation(floor,name),value);
  }
  gl.drawArrays(gl.TRIANGLES,0,3);
 }
 drawFloor();const flat=read(256,256,1,1);
 u.uContactBody.value.set([0,0,1/height,1]);
 u.uPoolL.value.set([.002,.008,.013]);u.uPoolR.value.set([.009,.004,.013]);
 drawFloor();
 const body=read(256,256,1,1),sole=read(216,256,1,1),reflected=read(174,298,1,1);
 u.uContactLeft.value.set([-.2,0,1]);drawFloor();
 const tight=read(216,256,1,1),remote=read(296,256,1,1);
 check(flat[0]===46&&body[0]<30&&tight[0]<sole[0]*.5&&Math.abs(sole[0]-remote[0])<2,'Ground attenuation');
 check(reflected[2]>reflected[0],'Expected colored floor reflection');
 result.ground={flat:[...flat],body:[...body],sole:[...sole],tight:[...tight],reflected:[...reflected]};
 gl.deleteProgram(floor);
 const light=gaussianEffectShader.slice(0,gaussianEffectShader.indexOf('void scanEffect'));
 const card=program(gl,vertex,`#version 300 es
  precision highp float;
  out vec4 color;
  ${light}
  void main(){
   vec3 pos=vec3((gl_FragCoord.x-256.5)/600.,(gl_FragCoord.y-.5)/511.,.019);
   vec3 skin=vec3(185.,129.,104.)/255.;
   color=vec4(applyStageLighting(skin,pos,vec3(0.,.9,4.2)),1.);
  }`);
 reset();gl.disable(gl.DEPTH_TEST);gl.useProgram(card);
 const uniform=name=>gl.getUniformLocation(card,name);
 gl.uniform1f(uniform('uFxHeight'),1);
 gl.uniform3f(uniform('uFxRight'),1,0,0);
 gl.uniform3f(uniform('uFxUp'),0,1,0);
 gl.uniform3f(uniform('uFxFront'),0,0,1);
 gl.uniform4f(uniform('uStageKey'),-.55,.7,.45,1);
 gl.uniform3f(uniform('uStageRimL'),.14,.74,1);
 gl.uniform3f(uniform('uStageRimR'),.71,.37,1);
 gl.uniform1f(uniform('uStagePulse'),1);
 gl.drawArrays(gl.TRIANGLES,0,3);
 const unlit=read(133,442,1,1);
 gl.uniform1f(uniform('uStageLight'),1);gl.drawArrays(gl.TRIANGLES,0,3);
 const lit=read(133,442,1,1),rim=read(133,242,1,1),bounce=read(133,11,1,1);
 check(unlit.join()==='185,129,104,255','Stage-off skin calibration');
 check(lit.every((v,k)=>Math.abs(v-unlit[k])<=4),'Head calibration '+lit);
 check(bounce[2]>rim[2]&&rim[2]>lit[2],'Rim and low fill separation failed '+[...lit,...rim,...bounce]);
 result.card={unlit:[...unlit],lit:[...lit],rim:[...rim],bounce:[...bounce]};
 gl.deleteProgram(card);


 const focus=1/Math.tan(43*Math.PI/360),near=.05,far=30;
 const centerView=inverseRigid(translated(0,eyeY,distance));
 async function pose(actor,time,index,yaw){
  actor.seek(time);
  const end=performance.now()+12000;
  do{
   const frame=actor.prepareFrame(centerView,anchor,height,yaw,performance.now());
   check(!actor.metrics.error,actor.metrics.error);
   if(actor.plySequence){
    if(frame&&actor.metrics.currentFrame===index&&actor.metrics.viewReady&&actor.metrics.mlpExpands)return frame;
   }else{
    const r=actor.resident,e=r.entries[r.active];
    if(frame&&e.latest&&Math.abs(e.latest.time-frame.local)<.0001&&r.depthKey(e.latest.camera)===r.depthKey(actor.camera))return frame;
   }
   await new Promise(resolve=>requestAnimationFrame(resolve));
  }while(performance.now()<end);
  throw Error('Actor not ready at '+time);
 }
 function diff(base,lit,quiet){
  let opaque=0,maximum=0,sum=0,head=0,headSum=0,peakPulse=0;
  const hist=new Uint32Array(256);
  let visible=0;
  for(let i=3;i<base.length;i+=4)if(base[i]>=230)visible++;
  let top=base.length-1,part=0;
  while(top>=0&&part<visible*.2){
   if(base[top]>=230)part++;
   top-=4;
  }
  const headStart=Math.floor(top/4/size);
  for(let i=0;i<base.length;i+=4){
   const alpha=base[i+3];
   check(alpha===lit[i+3]&&alpha===quiet[i+3],'Lighting changed coverage');
   if(alpha<230)continue;
   const isHead=Math.floor(i/4/size)>=headStart; // upper visible band, not a face segmentation
   opaque++;
   if(isHead)head++;
   let peak=0;
   for(let j=0;j<3;j++){
    const amount=Math.abs(lit[i+j]-base[i+j]);
    peak=Math.max(peak,amount);
    peakPulse=Math.max(peakPulse,Math.abs(lit[i+j]-quiet[i+j]));
    sum+=amount;if(isHead)headSum+=amount;
   }
   hist[peak]++;maximum=Math.max(maximum,peak);
  }
  let n=0,p99=0;
  for(;p99<256;p99++){n+=hist[p99];if(n>=opaque*.99)break;}
  check(opaque>1000&&head>100,'Insufficient samples '+[opaque,head]);
  return {opaque,head,mean:+(sum/(opaque*3)).toFixed(3),headMean:+(headSum/(head*3)).toFixed(3),p99,maximum,peakPulse};
 }
 const sheet=document.createElement('canvas');
 sheet.width=3*size;sheet.height=2*size+60;
 const ctx=sheet.getContext('2d');
 ctx.fillStyle='#111928';ctx.fillRect(0,0,sheet.width,sheet.height);
 ctx.fillStyle='#e4f2ff';ctx.font='16px sans-serif';
 function panel(label,column,row,source,other){
  const x=column*size,y=row*(size+30),image=ctx.createImageData(size,size);
  ctx.fillText(label,x+10,y+21);
  for(let i=0;i<size*size;i++){
   const j=((size-1-Math.floor(i/size))*size+i%size)*4;
   for(let k=0;k<3;k++)image.data[j+k]=other?Math.abs(other[i*4+k]-source[i*4+k])*16:
     source[i*4+k]+(1-source[i*4+3]/255)*[17,25,40][k];
   image.data[j+3]=255;
  }
  ctx.putImageData(image,x,y+30);
 }
 const scene={stageRoot:{center:[0,0,0],yaw:0},stageState:{id:'prism-nova',reveal:1,light:1},
  display:{phase:'visible',progress:1},clock:{pulse:1}};
 for(const id of ['id01','anchor-v3']){
  const content={id,name:id};
  if(id==='id01')content.configUrl=new URL('/ar/content/id01/config.json',location.href).href;
  else{
   const blob=await (await fetch('/actor.gsseq')).blob();
   content.localSequence=await inspectLocalPlySequence([new File([blob],'actor.gsseq')],{fps:25});
   check(content.localSequence.version===3&&content.localSequence.codec==='i3dv-anchor','Expected Anchor v3');
  }
  const actor=new ActorPlayer(gl,()=>{},'high',sampleAshGeometry);
  try{
   await actor.load(content);
   check(actor.metrics.ready,actor.metrics.error??'Actor not ready');
   actor.playing=false;
   const times=id==='id01'?[.03,1,2.2,3.7,5,6.8,8.5,9.8]:
    Array.from({length:actor.plySequence.frameCount},(_,i)=>(i+.25)/actor.plySequence.fps);
   for(const [index,time] of times.entries()){
    const yaw=(index%3)*Math.PI/2;
    const frame=await pose(actor,time,index,yaw);
    check(frame.sampledGeometry?.length===30720,'Geometry samples missing');
    const motion={transform:{anchor,height,yaw}};
    g.reset();g.apply(scene,actor,frame,motion);
    const light=frame.stageLight;
    check(light?.strength&&u.uContactBody.value[3]===1,'Missing lighting');
    check(u.uContactLeft.value[2]===0&&u.uContactRight.value[2]===0,'Invented foot contact');
    const center=Array.from(u.uContactBody.value.slice(0,2),v=>+v.toFixed(4));
    check(Math.hypot(...center)<height*.9,'Unstable body fit');
    if(index===0){
     const samples=240,test={...frame},probe=createGrounding();
     const start=performance.now();
     for(let i=0;i<samples;i++){
      test.time=i/30;probe.reset();probe.apply(scene,actor,test,motion);
     }
     result.timing[id]=+(1000*(performance.now()-start)/samples).toFixed(2);
    }
    for(const side of [-1,1]){
     const view=inverseRigid(translated(side*.032,eyeY,distance));
     const projection=new Float32Array([focus,0,0,0,0,focus,0,0,-side*.018,0,
      (far+near)/(near-far),-1,0,0,2*far*near/(near-far),0]);
     for(const path of ['float','direct']){
      target.accumulation=path;
      function draw(stageLight){
       reset();frame.stageLight=stageLight;
       hot=!!stageLight; // baseline draw already allocated Direct/Float resources
       actor.drawView(projection,view,frame,target);
       hot=false;
       const stats=actor.renderer.lastDrawStats;
       check(stats.drawn&&stats.points>1e4&&stats.floatAccum===(path==='float'),'Wrong rendering path');
       return read();
      }
      const base=draw(null),quiet=draw({...light,pulse:0}),lit=draw(light);
      if(index===0){
       const again=draw(null);
       check(again.every((v,i)=>v===base[i]),'Stage off left color behind');
       if(side<0&&path==='float'){
        const row=id==='id01'?0:1;
        panel(id+'   /   Unlit',0,row,base);
        panel('Prism Nova   /   Peak pulse',1,row,lit);
        panel('Absolute RGB difference   /   16x',2,row,base,lit);
       }
      }
      result.rows.push({id,path,time,yaw,side,center,...diff(base,lit,quiet)});
     }
    }
   }
  }finally{actor.dispose();}
 }
 gl.deleteVertexArray(vao);gl.deleteFramebuffer(fb);gl.deleteRenderbuffer(color);gl.deleteRenderbuffer(depth);
 result.error=gl.getError();
 return {result,png:sheet.toDataURL().split(',')[1]};
}

(async()=>{
 await units();
 if(process.argv.includes('--unit'))return;
 const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
 const root=path.resolve(__dirname, '../..');
 const dir=path.join(process.env.STUDIO_OUT||path.join(root,'test-results/stage-upgrade'),'grounding');
 const server=spawn(process.env.PYTHON||'python',['-u','tools/stages/serve-probe.py','--port','0'],
  {cwd:root,windowsHide:true,stdio:['ignore','pipe','ignore']});
 let browser;
 try{
  const port=await new Promise((resolve,reject)=>{
   server.stdout.once('data',d=>resolve(Number(d.toString().trim())));
   server.once('error',reject);server.once('exit',code=>reject(Error('probe server exited '+code)));
  });
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',m=>{if(m.type()==='error'||/GL_INVALID/.test(m.text()))errors.push(m.text());});
  const url='http://127.0.0.1:'+port+'/stage-grounding.html';
  await page.route(url,route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Stage calibration</title>'}));
  await page.goto(url);
  const {result,png}=await page.evaluate(pixels);
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'lighting.png'),Buffer.from(png,'base64'));
  fs.writeFileSync(path.join(dir,'grounding.json'),JSON.stringify(result,null,2)+'\n');
  assert.deepEqual(errors,[]);
  assert.equal(result.error,0);
  assert.equal(result.hotQueries,0);
  assert.equal(result.rows.length,(8+10)*2*2);
  const worst=Object.fromEntries(['mean','headMean','p99','maximum','peakPulse'].map(key=>[key,Math.max(...result.rows.map(row=>row[key]))]));
  console.log('Lighting tests',result.gpu,result.ground,result.card,'CPU microseconds',result.timing,'Worst frame',worst);
  assert.ok(worst.mean>.1&&worst.mean<4&&worst.headMean<2);
  assert.ok(worst.p99<=16&&worst.maximum<=26&&worst.peakPulse<=12);
  console.log('PASS 72 stereo eye images, same alpha, calibrated skin, Direct and Float, ID01 and v3 MLP');
 }finally{await browser?.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
