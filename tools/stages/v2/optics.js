import {ActorPlayer} from '/ar/actor.js';
import {inspectLocalPlySequence} from '/ar/ply-sequence-source.js';
import {ActorOptics,mirrorView,MirrorSort} from '/ar/xr/objects/stage/optics-v2.js';
import {ThreeStageHost} from '/ar/xr/objects/stage/three-stage-host.js';
import {AdaptiveQuality} from '/ar/xr/objects/stage/quality.js';
import * as T from '/ar/vendor/three/build/three.module.min.js';
import {program} from '/ar/spatial/webgl-scene.js';
import {bindNative} from '/ar/spatial/gl-state.js';
import {identity,multiply,lookAt,perspective,modelMatrix} from '/ar/gl-renderer.js';
import {inverse4} from '/ar/ground.js';
import {createCanary} from '/canary.js';
import {createCanaryV2} from '/canary-v2.js';

const SIZE=512,anchorX=-.48;
const check=(v,why)=>{if(!v)throw Error(why);};
const next=()=>new Promise(r=>requestAnimationFrame(r));
const hash=bytes=>bytes.reduce((n,x)=>Math.imul(n^x,16777619)>>>0,2166136261);
function camera(side){
 const viewMatrix=lookAt([side*.032,1.2,4.4],[side*.032,-.38,0]);
 const projection=perspective(1,60);projection[8]=-side*.018;
 const viewport={x:side<0?0:SIZE,y:0,width:SIZE,height:SIZE};
 return {viewMatrix,projection,viewport,matrix:inverse4(viewMatrix),eye:side<0?'left':'right'};
}
function screen(v,p){
 const m=multiply(v.projection,v.viewMatrix);
 const clip=[0,1,2,3].map(r=>m[r]*p[0]+m[4+r]*p[1]+m[8+r]*p[2]+m[12+r]);
 return [0,1].map(i=>(clip[i]/clip[3]+1)*.5*SIZE);
}
function image(d,w,h){
 const c=document.createElement('canvas');c.width=w;c.height=h;
 const ctx=c.getContext('2d'),data=ctx.createImageData(w,h);
 for(let y=0;y<h;y++)data.data.set(d.subarray(y*w*4,(y+1)*w*4),(h-1-y)*w*4);
 ctx.putImageData(data,0,0);
 return c.toDataURL().split(',')[1];
}
function target(gl){
 const fb=gl.createFramebuffer(),color=gl.createRenderbuffer(),depth=gl.createRenderbuffer();
 gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
 for(const [buffer,fmt,attachment] of [[color,gl.RGBA8,gl.COLOR_ATTACHMENT0],[depth,gl.DEPTH_COMPONENT24,gl.DEPTH_ATTACHMENT]]){
  gl.bindRenderbuffer(gl.RENDERBUFFER,buffer);
  gl.renderbufferStorage(gl.RENDERBUFFER,fmt,SIZE*2,SIZE);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER,attachment,gl.RENDERBUFFER,buffer);
 }
 gl.bindRenderbuffer(gl.RENDERBUFFER,null);
 check(gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE,'Incomplete eye buffer');
 return {fb,dispose(){gl.deleteFramebuffer(fb);gl.deleteRenderbuffer(color);gl.deleteRenderbuffer(depth);}};
}
async function ready(gl,blob,index,x,device){
 const file=new File([blob],'actor.gsseq');
 const localSequence=await inspectLocalPlySequence([file],{fps:25});
 check(localSequence.version===3,'Expected v3');
 const actor=new ActorPlayer(gl);
 actor.createOptics=r=>new ActorOptics(r,{desktop:!device});
 await actor.load({id:'anchor-'+index,name:file.name,localSequence});
 check(actor.metrics.ready,actor.metrics.error||'decode');
 actor.playing=false;actor.seek((index+.125)/25);
 const end=performance.now()+30000;
 while(performance.now()<end){
  const pose=actor.prepareFrame(camera(0).viewMatrix,{x,y:0,z:0},1.65,.16,performance.now());
  if(pose?.slot?.active&&actor.metrics.currentFrame===index&&actor.metrics.viewReady&&actor.metrics.mlpExpands)return {actor,pose,r:actor.renderer};
  await next();
 }
 throw Error('Cold Anchor '+JSON.stringify(actor.metrics));
}

function setupPassA(host){
 // Isolate the actual Three texture bridge and lens-punch pass. The full-screen
 // water calibration card makes a one-pixel sampling error directly observable.
 const box=host.box;
 for(const child of box.A.children)child.visible=false;
 const map={value:null},origin={value:0};
 const card=new T.Mesh(new T.PlaneGeometry(2,2),new T.ShaderMaterial({
  uniforms:{water:map,origin},depthWrite:false,depthTest:false,
  vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
  fragmentShader:`uniform sampler2D water;uniform float origin;
   void main(){
    vec2 st=(gl_FragCoord.xy-vec2(origin,0.))/512.;
    vec4 c=texture2D(water,st);
    float grid=step(.94,max(fract(st.x*16.),fract(st.y*16.)));
    vec3 floorColor=vec3(.026,.073,.115)+.032*grid;
    gl_FragColor=st.y<.5?vec4(c.rgb+floorColor*(1.-c.a),1.):vec4(.047,.068,.12,1.);
   }`
 }));
 card.frustumCulled=false;box.A.add(card);
 box.setReflection=tex=>{map.value=tex;};
 return (eye,texture)=>{
  origin.value=eye.viewport.x;
  box.setReflection(host.borrowReflection(texture));
 };
}

function benchmark(subset,view){
 const s=new MirrorSort(),times=[];
 for(let n=0;n<16;n++){
  const begin=performance.now();
  for(let i=0;i<96;i++)s.sort(subset,view);
  if(n>=4)times.push((performance.now()-begin)/96);
 }
 const map=new Map();
 for(let i=0;i<subset.ids.length;i++){
  const o=i*3,p=subset.xyz;
  map.set(subset.ids[i],view[2]*p[o]+view[6]*p[o+1]+view[10]*p[o+2]);
 }
 const ids=s.order.slice(0,subset.ids.length);
 check(new Set(ids).size===subset.ids.length,'Duplicate representative IDs');
 const span=Math.abs(view[2])*(subset.x1-subset.x0)+Math.abs(view[6])*(subset.y1-subset.y0)+Math.abs(view[10])*(subset.z1-subset.z0);
 let worst=0;
 for(let i=1;i<ids.length;i++)worst=Math.max(worst,map.get(ids[i-1])-map.get(ids[i]));
 check(worst<=span/4095+1e-6,'Unsorted mirrored IDs');
 times.sort((a,b)=>a-b);
 return {count:ids.length,binWidth:span/4095,worst,medianMs:times[6],p95Ms:times.at(-1)};
}

async function calibration(r,size){
 const data=()=>new Float32Array(4096);
 const model={mode:'ftgs',count:2,shSize:0,posOpa:data(),velGate:data(),quat:data(),scaleSigma:data(),colorCenter:data()};
 // One red dot above the pool, one green dot below it.
 model.posOpa.set([.15,.7,0,1,.32,-.62,0,1]);
 model.quat.set([1,0,0,0,1,0,0,0]);model.scaleSigma.set([.035,.035,.035,1,.035,.035,.035,1]);
 model.colorCenter.set([1,0,0,0,0,1,0,0]);
 const slot=await r.prepareResident(model);
 r.uploadOrderImmediate(slot,new Uint32Array([0,1]));
 const root=modelMatrix({x:.13,y:.12,z:.08},1,.57);
 const output=[],gl=r.gl;
 for(const side of [-1,1]){
  const eye=camera(side),mirror=mirrorView(eye.viewMatrix,root,-.38);
  const pass=r.drawSlot(slot,eye.projection,mirror.view,root,[0,0,5],0,1,{pass:'reflection',size,mirror});
  const dots=new Uint8Array(size*size*4);
  gl.readPixels(0,0,size,size,gl.RGBA,gl.UNSIGNED_BYTE,dots);
  let x=0,y=0,weight=0,leak=0;
  for(let i=0;i<size*size;i++){
   const red=dots[4*i];
   x+=(i%size+.5)*red;y+=(Math.floor(i/size)+.5)*red;weight+=red;leak+=dots[4*i+1];
  }
  const expected=screen(eye,[.13+.15*Math.cos(.57),.12-1.46,.08-.15*Math.sin(.57)]);
  const actual=[x/weight*SIZE/size,y/weight*SIZE/size];
  const errorPx=Math.hypot(actual[0]-expected[0],actual[1]-expected[1]);
  check(weight>50&&leak===0&&errorPx<.5,'Reflection plane/axis error '+[errorPx,leak,weight]);
  output.push({eye:eye.eye,expected,actual,errorPx,leak,energy:pass.energy});
 }
 check(Math.abs(output[0].actual[0]-output[1].actual[0])>1,'Zero parallax');
 r.releaseResidents([slot]);
 return output;
}


export async function probe(canvas,{device=false,loss=true}={}){
 const gl=canvas.getContext('webgl2',{alpha:true,antialias:false,depth:true,preserveDrawingBuffer:true});
 const size=device?320:512;
 const blob=await (await fetch('/actor.gsseq')).blob();
 const report={platform:device?'PICO Browser WebGL2':'desktop WebGL2',immersive:false,size,eyes:[]},images={};
 const a=await ready(gl,blob,0,anchorX,device);
 const b=await ready(gl,blob,7,.48,device);
 const d=a.r.device;
 check(d===b.r.device&&d.references===2&&a.r.program===b.r.program&&a.r.anchorProgram===b.r.anchorProgram,'Device sharing');
 check(a.r.anchorEngine!==b.r.anchorEngine&&a.pose.slot!==b.pose.slot&&a.pose.slot.textures[0]!==b.pose.slot.textures[0],'MLP contamination');
 check(a.r.anchorEngine.expandedFrameIndex!==b.r.anchorEngine.expandedFrameIndex||a.actor.metrics.currentFrame!==b.actor.metrics.currentFrame,'Frame alias');
 const vao=gl.createVertexArray(),units=gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS);
 const canary=createCanaryV2(gl),legacy=createCanary(gl),surface=target(gl),fb=surface.fb;
 const shot=camera(-1);
 const reset=(view=shot)=>{
  bindNative(gl,fb,view.viewport,vao,units);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
 };
 const read=(x=0,w=SIZE,h=SIZE)=>{
  const rgba=new Uint8Array(w*h*4);
  gl.readPixels(x,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
  check(!gl.getError(),'Readback failed');return rgba;
 };
 const render=(item,v,options={})=>item.actor.drawView(v.projection,v.viewMatrix,item.pose,
  {viewport:v.viewport,framebuffer:fb,maxEye:v.viewport,accumulation:'float',depthTest:true,...options},item.pose.slot);
 const solo=item=>{reset();render(item,shot);return read();};
 const onlyA=solo(a),onlyB=solo(b);
 const baseA=hash(onlyA),baseB=hash(onlyB);
 check(baseA!==baseB&&onlyA.filter(x=>x).length>500&&onlyB.filter(x=>x).length>500,'No independent actors');
 const hdr=a.r.accumTex;
 check(hdr===b.r.accumTex&&d.accumAllocations===1,'Duplicated float target');
 a.pose.stageLight={strength:1,exposure:.22,rimBoost:1.85,tint:[1,.8,.7],direction:[.5,.5,.5],rimLeft:[1,.4,0],rimRight:[.5,.5,1],touch:[0,.2,0,1]};
 const dark=solo(a);
 check(hash(dark)!==baseA,'No silhouette');
 const luminance=data=>data.reduce((sum,v,i)=>sum+(i%4===3?0:v),0);
 const ratio=luminance(dark)/luminance(onlyA);
 check(ratio<.41&&ratio>.1,'Exposure '+ratio);
 check(hash(solo(b))===baseB,'Stage uniform leaked from actor A to B');
 const p=b.r.anchorProgram;
 for(const [name,value] of Object.entries({uTouchCount:0,uStageLight:0,uLensMode:0,uActorExposure:1,uRimBoost:1}))
  check(gl.getUniform(p,gl.getUniformLocation(p,name))===value,'Stale '+name);
 delete a.pose.stageLight;
 check(hash(solo(a))===baseA,'Color not restored');
 let refused=false;
 try{a.actor.drawView(shot.projection,shot.viewMatrix,a.pose,{},b.pose.slot);}catch(e){refused=/another actor/.test(e.message);}
 check(refused,'Foreign slot was accepted');
 report.serial=d.contextSerial;
 report.sort=benchmark(a.pose.slot.subset,multiply(mirrorView(shot.viewMatrix,identity(),-.38).view,a.pose.model));
 report.calibration=await calibration(a.r,size);
 const host=new ThreeStageHost(gl,{canary:legacy});
 const setWater=setupPassA(host);
 const plate=program(gl,`#version 300 es
 uniform float z;
 void main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,z,1.);}`,`#version 300 es
 precision highp float;out vec4 color;
 void main(){color=vec4(1.,0.,1.,1.);}`);
 const location=gl.getUniformLocation(plate,'z');
 const lens={mode:2,center:[anchorX/2,1.04,2.2],normal:[0,0,1],radius:.14,clock:0};
 const scene={stageRoot:{center:[0,0,0],yaw:0},lens,probe:{freeze:true,stars:false}};
 const frame={framebufferWidth:1024,framebufferHeight:512,time:0};
 host.update(frame,scene,'alpha-blend');
 const views=[shot,camera(1)];
 let refl;
 for(const eye of views){
  const x0=eye.viewport.x;
  reset(eye);host.native(0,fb,eye,vao);
  const mirror=mirrorView(eye.viewMatrix,identity(),-.38);
  canary.pollute();
  const reflection=a.actor.drawView(eye.projection,mirror.view,a.pose,{pass:'reflection',mirror,size});
  check(reflection.count<=8192&&reflection.count>500,'Wrong mirror budget');
  if(refl)check(refl===reflection.texture,'Duplicate allocation across eyes');
  refl=reflection.texture;
  canary.verify('mirror',reflection.framebuffer,a.pose.slot.textures);
  const mirrorPixels=read(0,size,size);
  const reflected=mirrorPixels.filter((x,i)=>i%4===3&&x>32).length;
  check(reflected>100,'Empty reflection');
  setWater(eye,refl);host.draw('A',eye,fb);
  check(!host.borrowing&&gl.isTexture(refl),'Three took ownership of reflection');
  host.native(1,fb,eye,vao);
  const bg=read(x0);
  const through=bg.filter((x,i)=>i%4===3&&x===0).length;
  check(through>300&&through<20000,'Lens failed '+through);
  const water=bg.filter((x,i)=>i%4===0&&i<bg.length/2&&x>55).length;
  check(water>40,'Three failed to sample mirrored source '+water);
  a.pose.lens=lens;
  canary.pollute();render(a,eye);
  canary.verify('float',fb,[hdr,...a.pose.slot.textures.slice(1)]);
  render(b,eye);
  const color=read(x0);
  const inside=color.filter((v,i)=>i%4===3&&v>40&&bg[i]===0).length;
  check(inside>35&&inside<through,'Missing X-Ray actor/background '+[inside,through]);
  canary.pollute();
  render(a,eye,{pass:'depth'});
  canary.verify('depth',fb,a.pose.slot.textures,true);
  check(hash(read(x0))===hash(color),'Stamp modified color');
  host.draw('C',eye,fb);host.native(3,fb,eye,vao);
  const completed=read(x0);
  gl.disable(gl.BLEND);gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LESS);gl.depthMask(false);
  gl.useProgram(plate);gl.uniform1f(location,.9996);gl.drawArrays(gl.TRIANGLES,0,3);
  const far=read(x0);
  gl.uniform1f(location,0);gl.drawArrays(gl.TRIANGLES,0,3);
  const near=read(x0);
  let occluded=0,blockedInLens=0,frontErrors=0;
  for(let i=0;i<far.length;i+=4){
   if(far[i]!==255||far[i+1]!==0||far[i+2]!==255){
    occluded++;if(bg[i+3]===0)blockedInLens++;
   }
   if(near[i]!==255||near[i+1]!==0||near[i+2]!==255)frontErrors++;
  }
  check(occluded>30&&blockedInLens===0&&frontErrors===0,'Depth mask '+[occluded,blockedInLens,frontErrors]);
  delete a.pose.lens;
  report.eyes.push({eye:eye.eye,reflected,water,through,inside,occluded,blockedInLens,frontErrors,hash:hash(completed)});
  images[eye.eye]=image(completed,SIZE,SIZE);
  images['mirrored-'+eye.eye]=image(mirrorPixels,size,size);
  if(!x0)images.depth=image(far,SIZE,SIZE);
 }
 report.canary={hits:canary.hits,failures:canary.failures,legacy:legacy.report()};
 const snapshot=r=>r.getMemoryLedger(false).totalAllocatedBytes;
 report.memory={sharedDeviceBytes:d.sharedDeviceBytes,actors:[snapshot(a.r),snapshot(b.r)],reflectionBytes:4*size*size};
 report.memory.trackedBytes=d.sharedDeviceBytes+snapshot(a.r)+snapshot(b.r);
 if(device)check(report.memory.trackedBytes<=215*1048576,JSON.stringify(report.memory));
 host.dispose();legacy.stop();canary.dispose();gl.deleteProgram(plate);
 check(gl.isTexture(refl),'Host deleted native texture');
 a.actor.dispose();
 check(snapshot(a.r)===0&&d.references===1&&gl.isProgram(p),'Actor A release '+JSON.stringify(a.r.getMemoryLedger(false)));
 const afterB=hash(solo(b));
 check(baseB===afterB,'Actor B changed on release');
 report.actors={baseA,baseB,afterB,ratio,foreignRejected:refused};
 b.actor.dispose();
 check(!d.references&&!snapshot(b.r)&&d.retired&&!gl.isTexture(refl)&&!gl.isTexture(hdr),'Native resources survived teardown');
 surface.dispose();gl.deleteVertexArray(vao);
 report.released=d.sharedDeviceBytes+snapshot(a.r)+snapshot(b.r);
 check(!gl.getError(),'GL error before loss');
 if(loss){
  const ext=gl.getExtension('WEBGL_lose_context');
  check(ext,'No context loss extension');
  const old=await ready(gl,blob,0,anchorX,device);
  const stale=old.r.device;
  const event=name=>new Promise(resolve=>canvas.addEventListener(name,e=>{e.preventDefault();resolve();},{once:true}));
  const lost=event('webglcontextlost');
  ext.loseContext();await lost;
  check(stale.retired,'Device survived context loss');
  old.actor.dispose();
  await new Promise(r=>setTimeout(r,150));
  const restored=event('webglcontextrestored');
  ext.restoreContext();await restored;
  const fresh=await ready(gl,blob,7,.48,device);
  const serial=fresh.r.contextSerial;
  const out=target(gl);
  bindNative(gl,out.fb,shot.viewport,null,units);
  gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
  fresh.actor.drawView(shot.projection,shot.viewMatrix,fresh.pose,{viewport:shot.viewport,framebuffer:out.fb,depthTest:true,accumulation:'float'});
  const restoredHash=hash(read());
  check(serial>stale.contextSerial&&restoredHash===baseB,'Bad recovery '+[restoredHash,baseB]);
  report.recovered={before:stale.contextSerial,after:serial,restoredHash};
  fresh.actor.dispose();out.dispose();
 }
 const adaptive=new AdaptiveQuality('?coreDepth=1&reflection=1&detailPbr=1');
 const trial=(gpuMs,accumulation)=>adaptive.updateOptics({gpuMs,accumulation,enabled:true});
 check(trial(10,'float').coreDepth&&!trial(10.6,'float').coreDepth&&!trial(8,'direct').coreDepth,'Adaptive policy');
 check(!new AdaptiveQuality('').updateOptics({enabled:true,accumulation:'float'}).reflection,'Unmeasured PICO default');
 report.error=gl.getError();
 check(!report.error,'GL error after teardown');
 return {report,images};
}

export async function record(canvas,send,stress=null){
 const {createScore}=await import('/ar/xr/objects/stage/intro-score.js');
 const gl=canvas.getContext('webgl2',{alpha:true,antialias:false,depth:true,preserveDrawingBuffer:!stress});
 const blob=await (await fetch('/actor.gsseq')).blob();
 const a=await ready(gl,blob,0,anchorX,!!stress);
 const b=stress?.solo?null:await ready(gl,blob,7,.48,!!stress);
 const actors=b?[a,b]:[a];
 const surface=target(gl),{fb}=surface;
 const vao=gl.createVertexArray(),host=new ThreeStageHost(gl),setWater=setupPassA(host);
 const lens={mode:2,center:[anchorX/2,1.04,2.2],normal:[0,0,1],radius:.14,clock:0};
 const scene={stageRoot:{center:[0,0,0],yaw:0},lens,probe:{stars:false}};
 const eyes=[camera(-1),camera(1)],seen=new Set();
 const frames=[];
 const duration=6;
 function tick(t){
  host.update({framebufferWidth:1024,framebufferHeight:512,time:t*1000},scene,'alpha-blend');
  const center=camera(0);
  for(const [item,x,offset] of b?[[a,anchorX,0],[b,.48,.28]]:[[a,anchorX,0]]){
   const actor=item.actor;
   actor.setExternalClock(t*(stress?1:.42)+offset);
   item.pose=actor.prepareFrame(center.viewMatrix,{x,y:0,z:0},1.65,.16+.35*Math.sin(t*1.8),t*1000);
  }
  seen.add(a.actor.metrics.currentFrame);
  host.native(0,fb,eyes[0],vao);
  gl.disable(gl.SCISSOR_TEST);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
  lens.clock=t;lens.center[1]=1.065+.28*Math.sin(t*1.57);a.pose.lens=lens;
  for(const eye of eyes){
   const {projection,viewMatrix,viewport}=eye;
   if(stress?.reflection!==false){
    const mirror=mirrorView(viewMatrix,identity(),-.38);
    const pass=a.actor.drawView(projection,mirror.view,a.pose,{pass:'reflection',mirror,size:stress?320:512});
    setWater(eye,pass.texture);
   }
   host.draw('A',eye,fb);host.native(1,fb,eye,vao);
   const target={framebuffer:fb,viewport,maxEye:viewport,accumulation:stress?.path??'float',depthTest:true};
   for(const item of actors)item.actor.drawView(projection,viewMatrix,item.pose,target);
   if(stress?.depth!==false)a.actor.drawView(projection,viewMatrix,a.pose,{...target,pass:'depth'});
   host.draw('C',eye,fb);host.native(3,fb,eye,vao);
  }
  if(stress)return;
  // Ordinary browser preview, no XRWebGLLayer.
  gl.disable(gl.SCISSOR_TEST);gl.bindFramebuffer(gl.READ_FRAMEBUFFER,fb);gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,null);
  gl.blitFramebuffer(0,0,1024,512,0,0,1024,512,gl.COLOR_BUFFER_BIT,gl.NEAREST);
 }
 for(const item of actors)item.actor.playing=true;
 for(let n=0;n<25;n++){tick(0);await next();}
 if(stress){
  const start=performance.now(),series=[],intervals=[];let lastRAF=null;
  let last=null,actual=0,expected=0,changed=0,matched=0;
  while(performance.now()-start<7000){
   const raf=await next();const ms=performance.now()-start;
   tick(ms*.001);
   if(ms<1800)continue;
   if(lastRAF!==null)intervals.push(raf-lastRAF);
   lastRAF=raf;
   const frame=a.actor.metrics.currentFrame,request=a.actor.metrics.clockTargetFrame;
   if(last!==null){
    series.push(ms-last);if(frame!==actual)changed++;
    if(request!==expected)matched++;
   }
   last=ms;actual=frame;expected=request;
  }
  const sum=series.reduce((x,y)=>x+y,0),ordered=[...series].sort((a,b)=>a-b);
  const memory=actors.reduce((t,item)=>t+item.r.getMemoryLedger(false).totalAllocatedBytes,0)+a.r.device.sharedDeviceBytes;
  const report={...stress,immersive:false,platform:'PICO WebGL2 simulated stereo',actors:actors.length,
   rafP95Ms:[...intervals].sort((a,b)=>a-b)[Math.ceil(.95*intervals.length)-1],intervals,
   slots:a.actor.plySequence.slots.length,frames:series.length,meanHz:series.length*1000/sum,actualChanges:changed,
   expectedChanges:matched,seen:[...seen],p95Ms:ordered[Math.ceil(.95*ordered.length)-1],maxMs:ordered.at(-1),memory,series};
  host.dispose();for(const item of actors)item.actor.dispose();
  surface.dispose();gl.deleteVertexArray(vao);
  report.glError=gl.getError();return report;
 }
 const context=new AudioContext({sampleRate:48000});
 await context.resume();
 const track=context.createMediaStreamDestination(),voice=context.createBufferSource();
 const {buffer}=createScore({bpm:120,sound:{gain:.8,tuning:440,enabled:true}},{duration,tunnel:0,impact:4.5});
 voice.buffer=buffer;voice.connect(track);
 const stream=canvas.captureStream(30);stream.addTrack(track.stream.getAudioTracks()[0]);
 const recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8,opus',videoBitsPerSecond:5000000});
 let pending=Promise.resolve();
 recorder.ondataavailable=e=>{
  pending=pending.then(()=>new Promise((resolve,reject)=>{
   const reader=new FileReader();reader.onload=()=>send(reader.result.split(',').at(-1)).then(resolve,reject);
   reader.onerror=reject;reader.readAsDataURL(e.data);
  }));
 };
 const stopped=new Promise(resolve=>recorder.onstop=resolve);
 const start=context.currentTime;
 recorder.start(500);voice.start(start);
 while(context.currentTime-start<duration){
  await next();const t=context.currentTime-start;
  tick(t);frames.push(t);
 }
 recorder.stop();await stopped;await pending;
 stream.getTracks().forEach(t=>t.stop());await context.close();
 const png=canvas.toDataURL().split(',')[1];
 const {device}=a.r;
 const memory={actors:[a.r,b.r].map(r=>r.getMemoryLedger(false).totalAllocatedBytes),sharedDeviceBytes:device.sharedDeviceBytes,
  pcmBytes:buffer.length*buffer.numberOfChannels*4};
 host.dispose();a.actor.dispose();b.actor.dispose();surface.dispose();gl.deleteVertexArray(vao);
 const glError=gl.getError();
 check(!glError&&seen.size===10,'Live v3 '+[glError,seen.size]);
 return {png,report:{duration,frames:frames.length,uniqueFrames:seen.size,glError,memory,
  audio:'Original legacy intro-score, real Web Audio output',rate:buffer.sampleRate,channels:buffer.numberOfChannels}};
}
