import {ActorPlayer} from '../../ar/actor.js';
import {inspectGsseqFile} from '../../ar/ply-sequence-source.js';
import {perspective,lookAt} from '../../ar/gl-renderer.js';
import {FrameGpuMeter} from '../../ar/xr/objects/stage/quality.js';
import {createPrepass} from './splat-prepass.js';

const tick=()=>new Promise(requestAnimationFrame);
function check(gl){
 const error=gl.getError();
 if(error||gl.isContextLost())throw Error('WebGL error '+error);
}

function stereoTarget(gl,width,height){
 const framebuffer=gl.createFramebuffer(),buffers=[];
 gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
 for(const [format,attachment] of [[gl.RGBA8,gl.COLOR_ATTACHMENT0],[gl.DEPTH_COMPONENT24,gl.DEPTH_ATTACHMENT]]){
  const buffer=gl.createRenderbuffer();
  buffers.push(buffer);
  gl.bindRenderbuffer(gl.RENDERBUFFER,buffer);
  gl.renderbufferStorage(gl.RENDERBUFFER,format,width,height);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER,attachment,gl.RENDERBUFFER,buffer);
 }
 if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('Incomplete stereo framebuffer');
 return {framebuffer,dispose(){
  buffers.forEach(b=>gl.deleteRenderbuffer(b));
  gl.deleteFramebuffer(framebuffer);
 }};
}

async function readback(gl,width,height){
 const pixels=new Uint8Array(width*height*4);
 gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
 check(gl);
 const stride=width*4,row=new Uint8Array(stride);
 for(let i=0;i<height/2;i++){
  const a=i*stride,b=(height-1-i)*stride;
  row.set(pixels.subarray(a,a+stride));
  pixels.copyWithin(a,b,b+stride);pixels.set(row,b);
 }
 // Transfer unmodified premultiplied RGBA8, without browser canvas alpha conversion.
 const stream=new Blob([pixels]).stream().pipeThrough(new CompressionStream('deflate'));
 const blob=await new Response(stream).blob();
 return new Promise((resolve,reject)=>{
  const reader=new FileReader();
  reader.onload=()=>resolve(reader.result.split(',')[1]);
  reader.onerror=()=>reject(reader.error);
  reader.readAsDataURL(blob);
 });
}

async function sample(gl,draw,n,repeats){
 const meter=new FrameGpuMeter(gl),times=[];
 try{
  if(!meter.supported)throw Error('Hardware GPU queries required');
  for(let i=0;i<4;i++)draw();
  for(let i=0;i<n+12&&times.length<n;i++){
   // FrameGpuMeter normally samples every eighth callback. Poll once per isolated batch.
   for(let j=0;j<7;j++)meter.begin(1);
   if(!meter.begin(1))throw Error('GPU query unavailable '+JSON.stringify(meter.snapshot()));
   const last=meter.take();
   if(last)times.push(last.ms/repeats);
   for(let k=0;k<repeats;k++)draw();
   meter.end();gl.flush();
   await tick();
  }
  const status=meter.snapshot();
  check(gl);
  if(times.length!==n||status.disjoint||status.dropped||document.hidden)
   throw Error('Invalid GPU samples '+JSON.stringify(status));
  return {times,status};
 }finally{meter.dispose();}
}

async function pose(actor,view,index){
 actor.seek((index+.1)/actor.plySequence.fps);
 const deadline=performance.now()+30000;
 do{
  const frame=actor.prepareFrame(view,{x:0,y:0,z:0},1.6,0,performance.now());
  if(actor.metrics.error)throw Error(actor.metrics.error);
  if(frame?.slot?.active&&actor.metrics.currentFrame===index&&actor.metrics.viewReady)return frame;
  await tick();
 }while(performance.now()<deadline);
 throw Error('Missing sorted frame '+index);
}

async function measurePose(actor,screen,frame,index,options){
 const {width,height,pairs,samples,repeats,fov,distance}=options;
 const {renderer:r}=actor,gl=r.gl,points=frame.slot.active;
 const probe=createPrepass(actor,frame.slot);
 const projection=perspective(width/2/height,fov);
 const eyes=[-.032,.032].map((x,i)=>({
  view:lookAt([x,1.35,distance],[x,.8,0]),
  target:{framebuffer:screen.framebuffer,depthTest:true,accumulation:'direct',
   viewport:{x:i*width/2,y:0,width:width/2,height}}
 }));
 function stereo(draw){
  gl.bindFramebuffer(gl.FRAMEBUFFER,screen.framebuffer);
  gl.disable(gl.SCISSOR_TEST);gl.depthMask(true);
  gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
  for(const {view,target} of eyes){
   draw(projection,view,frame,target);
   const stats=r.lastDrawStats;
   if(!stats.drawn||stats.points!==points||stats.programKind!=='sog'||stats.floatAccum)
    throw Error('Unexpected renderer path');
  }
 }
 const direct=actor.drawView.bind(actor);
 const draws={direct:()=>stereo(direct),prepass:()=>stereo(options.control?direct:probe.draw)};
 const batch=(name,n)=>sample(gl,draws[name],n,repeats);
 try{
  const start=performance.now();
  let warmup=0;
  do{
   for(let i=0;i<repeats;i+=2){draws.direct();draws.prepass();}
   warmup++;
   await tick();
  }while(warmup<30||performance.now()-start<2000);
  const warmupMs=performance.now()-start;
  const before=await batch('direct',45),runs=[];
  for(let i=0;i<pairs;i++){
   const order=i%2?['prepass','direct']:['direct','prepass'];
   const row={order};
   for(const name of order)row[name]=await batch(name,samples);
   runs.push(row);
  }
  const after=await batch('direct',45);
  if(frame.slot.active!==points||actor.metrics.currentFrame!==index)throw Error('Pose changed during sampling');
  draws.direct();const a=await readback(gl,width,height);
  draws.prepass();const b=await readback(gl,width,height);
  const {columns,rows,bytes}=probe;
  return {index,points,decoded:frame.slot.count,shCoeffs:frame.slot.shCoeffs,columns,rows,bytes,
   warmup,warmupMs,before,runs,after,a,b};
 }finally{probe.dispose();}
}

export async function runProbe(options){
 const gl=document.querySelector('canvas').getContext('webgl2',{antialias:false});
 const debug=gl?.getExtension('WEBGL_debug_renderer_info');
 const gpu=debug&&gl.getParameter(debug.UNMASKED_RENDERER_WEBGL);
 if(!gpu||/swiftshader|llvmpipe|software|microsoft basic/i.test(gpu))throw Error('Hardware WebGL2 required: '+gpu);
 const timer=gl.getExtension('EXT_disjoint_timer_query_webgl2');
 const bits=timer&&gl.getQuery(timer.TIME_ELAPSED_EXT,timer.QUERY_COUNTER_BITS_EXT);
 if(!bits||!gl.getExtension('EXT_color_buffer_float'))throw Error('GPU timer and RGBA32F attachments required');
 const clip=await inspectGsseqFile(document.querySelector('input').files[0]);
 if(clip.codec!=='sog-quantized'||options.frames.some(i=>!clip.frames[i]))throw Error('Select existing SOG2 frames');
 if(!clip.actorCalibration){clip.filterIsolated=true;clip.fitSogFloor=true;}
 const actor=new ActorPlayer(gl),screen=stereoTarget(gl,options.width,options.height);
 try{
  await actor.load({id:'probe',name:clip.name,localSequence:clip});
  if(!actor.metrics.ready)throw Error(actor.metrics.error);
  actor.playing=false;
  const view=lookAt([0,1.35,options.distance],[0,.8,0]);
  for(const index of options.frames){
   const frame=await pose(actor,view,index);
   const row=await measurePose(actor,screen,frame,index,options);
   await window.saveFrame({...row,gpu,bits,sourceFrame:clip.frames[index].sourceFrame,
    sourcePoints:clip.frames[index].points,filterIsolated:!!clip.filterIsolated});
  }
 }finally{
  actor.dispose();screen.dispose();check(gl);
 }
}
