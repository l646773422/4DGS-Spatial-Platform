// M1 experiment only. No production frame loop reads back an actor mask.
import {ActorPlayer} from '/ar/actor.js';
import {inspectLocalPlySequence} from '/ar/ply-sequence-source.js';
import {sampleAshGeometry} from '/ar/xr/objects/ash-origin.js';
import {program} from '/ar/spatial/webgl-scene.js';
import {bindNative} from '/ar/spatial/gl-state.js';
import {translated,inverseRigid,point,multiply} from '/ar/spatial/math.js';

const size=512,height=1.65,distance=3.5,cameraY=.85,fov=43;
const centerView=inverseRigid(translated(0,cameraY,distance));
const anchor={x:0,y:0,z:0};
const scale=1/Math.tan(fov*Math.PI/360);
const near=.05,far=30;
const viewport={x:0,y:0,width:size,height:size};
const variants={
 envelope:{low:0,high:1,trim:.05},
 torso:{low:.33,high:.77,trim:.1}
};
const verify=(ok,message)=>{if(!ok)throw Error(message);};
const waitFrame=()=>new Promise(resolve=>requestAnimationFrame(resolve));

function viewOf(side){
 const view=inverseRigid(translated(side*.032,cameraY,distance));
 const projection=new Float32Array([scale,0,0,0,0,scale,0,0,
  -side*.018,0,(far+near)/(near-far),-1,0,0,2*far*near/(near-far),0]);
 return {view,projection,vp:multiply(projection,view),eye:side<0?'L':'R'};
}

// Match the temporal terms of gaussian-renderer.js, then factor out placement
// yaw. No full-resolution pixel or sorted order is supplied to the mesh fitter.
function positions(frame,yaw){
 const s=frame.sampledGeometry,c=Math.cos(yaw),k=Math.sin(yaw),points=[];
 for(let i=0;i<s.length;i+=10){
  const dt=frame.local-s[i+7],sigma=s[i+8];
  const pulse=sigma>0?Math.exp(-.5*(dt/sigma)**2):Number(dt===0);
  const gate=Math.min(1,Math.max(0,s[i+9]));
  if(s[i+6]*(pulse*(1-gate)+gate)<.1)continue;
  const [x,y,z]=point(frame.model,[s[i]+dt*s[i+3],s[i+1]+dt*s[i+4],s[i+2]+dt*s[i+5]]);
  if(Number.isFinite(x+y+z))points.push([c*x-k*z,y,k*x+c*z]);
 }
 verify(points.length>20,'Missing temporal samples');
 return points;
}

function extent(points,axis,tail){
 const v=points.map(p=>p[axis]).sort((a,b)=>a-b);
 const trim=Math.floor(v.length*tail);
 return [v[trim],v[v.length-1-trim]];
}

// Seven horizontal 8-sided rings, 96 side triangles and 12 cap triangles.
// A percentile envelope rejects stray samples. A second candidate restricts
// both the height band and the radial envelope to protect silhouette gaps.
function mesh(points,yaw,{low,high,trim}){
 const [bottom,top]=extent(points,1,.01);
 const lo=bottom+(top-bottom)*low,hi=bottom+(top-bottom)*high;
 const c=Math.cos(yaw),s=Math.sin(yaw),rings=[],triangles=[];
 const step=(hi-lo)/6;
 for(let row=0;row<=6;row++){
  const y=lo+step*row;
  const band=points.filter(p=>Math.abs(p[1]-y)<step*.65);
  if(band.length<8)band.splice(0,band.length,...points.slice().sort((a,b)=>Math.abs(a[1]-y)-Math.abs(b[1]-y)).slice(0,8));
  const [x0,x1]=extent(band,0,trim),[z0,z1]=extent(band,2,trim);
  const ring=[];
  for(let j=0;j<8;j++){
   const angle=j*Math.PI/4;
   const x=(x0+x1+(x1-x0)*Math.cos(angle))*.5;
   const z=(z0+z1+(z1-z0)*Math.sin(angle))*.5;
   ring.push([c*x+s*z,y,c*z-s*x]);
  }
  rings.push(ring);
 }
 for(let r=0;r<6;r++)for(let i=0;i<8;i++){
  const a=rings[r],b=rings[r+1],j=(i+1)%8;
  triangles.push(...a[i],...a[j],...b[j],...a[i],...b[j],...b[i]);
 }
 for(const r of [rings[0],rings[6]])for(let i=1;i<7;i++)triangles.push(...r[0],...r[i],...r[i+1]);
 verify(triangles.length===108*9,'Unexpected proxy topology');
 const screen=y=>Math.floor(size*.5*(1+scale*(y-cameraY)/distance));
 return {vertices:new Float32Array(triangles),lo:screen(lo),hi:screen(hi)};
}

function makeProbe(gl){
 const fb=gl.createFramebuffer(),depth=gl.createRenderbuffer(),color=gl.createRenderbuffer();
 gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
 for(const [rb,format,attachment] of [[depth,gl.DEPTH_COMPONENT24,gl.DEPTH_ATTACHMENT],[color,gl.RGBA8,gl.COLOR_ATTACHMENT0]]){
  gl.bindRenderbuffer(gl.RENDERBUFFER,rb);
  gl.renderbufferStorage(gl.RENDERBUFFER,format,size,size);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER,attachment,gl.RENDERBUFFER,rb);
 }
 verify(gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE,'Missing probe target');
 gl.bindRenderbuffer(gl.RENDERBUFFER,null);
 const fragment=`#version 300 es
  precision highp float;
  out vec4 color;
  void main(){color=vec4(1.);}`;
 const hull=program(gl,`#version 300 es
  layout(location=0) in vec3 position;
  uniform mat4 vp;
  void main(){gl_Position=vp*vec4(position,1.);}`,fragment);
 const plate=program(gl,`#version 300 es
  uniform float ndc;
  void main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,ndc,1.);}`,fragment);
 const vpLoc=gl.getUniformLocation(hull,'vp'),zLoc=gl.getUniformLocation(plate,'ndc');
 const vao=gl.createVertexArray(),vertices=gl.createBuffer(),units=gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS);
 gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,vertices);
 gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,3,gl.FLOAT,false,0,0);
 gl.bindVertexArray(null);gl.bindBuffer(gl.ARRAY_BUFFER,null);
 function read(){
  const data=new Uint8Array(size*size*4);
  gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
  gl.readPixels(0,0,size,size,gl.RGBA,gl.UNSIGNED_BYTE,data);
  verify(gl.getError()===0,'GL error during readback');
  return data;
 }
 function reset(){
  bindNative(gl,fb,viewport,vao,units);
  gl.disable(gl.BLEND);
  gl.clearColor(0,0,0,0);
  gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
 }
 function fill(projection,d){
  gl.useProgram(plate);
  gl.uniform1f(zLoc,-projection[10]+projection[14]/d);
  gl.drawArrays(gl.TRIANGLES,0,3);
 }
 function mask({vp,projection},candidate){
  reset();
  if(candidate){
   gl.colorMask(false,false,false,false);gl.depthMask(true);
   gl.useProgram(hull);gl.uniformMatrix4fv(vpLoc,false,vp);
   gl.bindBuffer(gl.ARRAY_BUFFER,vertices);gl.bufferData(gl.ARRAY_BUFFER,candidate.vertices,gl.STREAM_DRAW);
   gl.drawArrays(gl.TRIANGLES,0,candidate.vertices.length/3);
   gl.colorMask(true,true,true,true);
  }
  gl.depthMask(false);
  fill(projection,6);
  const behind=read();
  fill(projection,1);
  const front=read();
  let foregroundErrors=0;
  const covered=new Uint8Array(size*size);
  for(let i=0;i<covered.length;i++){
   if(front[i*4+3]!==255)foregroundErrors++;
   if(!behind[i*4+3])covered[i]=1;
  }
  verify(foregroundErrors===0,'Foreground probe occluded');
  return covered;
 }
 function reference(actor,frame,{projection,view},path){
  reset();
  actor.renderer.floatAccum=path==='float';
  actor.drawView(projection,view,frame,{viewport,framebuffer:fb,maxEye:viewport,depthTest:true,accumulation:path});
  const stats=actor.renderer.lastDrawStats;
  verify(stats.drawn&&stats.points>1e4&&stats.floatAccum===(path==='float'),'Wrong renderer path '+path);
  return read();
 }
 return {reference,mask,dispose(){
  gl.useProgram(null);gl.bindVertexArray(null);
  gl.deleteVertexArray(vao);gl.deleteBuffer(vertices);gl.deleteProgram(hull);gl.deleteProgram(plate);
  gl.deleteFramebuffer(fb);gl.deleteRenderbuffer(depth);gl.deleteRenderbuffer(color);
 }};
}

function score(rgba,mask,y0=0,y1=size){
 let opaque=0,covered=0,falseBlock=0,hardEdge=0,leak=0,intersection=0,union=0,softError=0,softUnion=0;
 for(let i=Math.max(0,y0)*size;i<Math.min(size,y1)*size;i++){
  const alpha=rgba[i*4+3],block=mask[i];
  if(alpha>=230){opaque++;if(!block)leak++;}
  if(block){
   covered++;
   if(alpha<=12)falseBlock++;
   else if(alpha<128)hardEdge++;
   if(alpha>=128)intersection++;
  }
  if(block||alpha>=128)union++;
  softError+=Math.abs(block*255-alpha);
  softUnion+=Math.max(block*255,alpha);
 }
 return {opaque,covered,falseBlock,hardEdge,leak,intersection,union,softError,softUnion};
}

async function prepare(actor,time,yaw,index){
 actor.seek(time);
 const deadline=performance.now()+12000;
 do{
  const frame=actor.prepareFrame(centerView,anchor,height,yaw,performance.now());
  verify(!actor.metrics.error,actor.metrics.error);
  if(actor.plySequence){
   if(frame&&actor.metrics.currentFrame===index&&actor.metrics.viewReady&&actor.metrics.mlpExpands)return frame;
  }else{
   const resident=actor.resident,entry=resident.entries[resident.active];
   if(frame&&entry.latest&&Math.abs(entry.latest.time-frame.local)<.0001&&
      resident.depthKey(entry.latest.camera)===resident.depthKey(actor.camera))return frame;
  }
  await waitFrame();
 }while(performance.now()<deadline);
 throw Error('Actor did not settle at '+[time,yaw,index,JSON.stringify(actor.metrics)]);
}

function contactSheet(examples){
 const tile=364,caption=33,gutter=12;
 const c=document.createElement('canvas');
 c.width=tile*3+gutter*4;c.height=84+examples.length*(tile+caption+gutter);
 const ctx=c.getContext('2d');
 ctx.fillStyle='#0d111a';ctx.fillRect(0,0,c.width,c.height);
 ctx.fillStyle='#f1f4fc';ctx.font='bold 20px sans-serif';
 ctx.fillText('Depth proxy  /  Real actor alpha vs. 108-triangle occlusion',gutter,26);
 ctx.font='15px sans-serif';
 for(const [i,[label,color]] of [
  ['Blocks clear background','#ff5267'],['Partially covered edge','#ffbc5d'],
  ['Leaks through opaque actor','#39d1ff'],['Covered silhouette','#778799']
 ].entries()){
  const x=gutter+i*(tile+gutter)*.75;
  ctx.fillStyle=color;ctx.fillRect(x,41,12,12);ctx.fillStyle='#dbe3f1';ctx.fillText(label,x+19,53);
 }
 const surface=document.createElement('canvas');
 surface.width=surface.height=size;
 const s=surface.getContext('2d'),image=s.createImageData(size,size);
 examples.forEach(({label,rgba,masks},row)=>{
  const y=72+row*(tile+caption+gutter);
  for(const [col,key] of ['reference','envelope','torso'].entries()){
   const x=gutter+(tile+gutter)*col;
   ctx.fillStyle='#dbe3f1';ctx.fillText(col?key==='torso'?'B    Torso, 80% envelope':'A    Full body, 90% envelope':label,x,y+19);
   for(let i=0;i<size*size;i++){
    const j=((size-1-Math.floor(i/size))*size+i%size)*4;
    const a=rgba[i*4+3];
    const tint=col?(masks[key][i]?(a<=12?[255,82,103]:a<128?[255,188,93]:[119,135,153]):a>=230?[57,209,255]:null):null;
    for(let k=0;k<3;k++)image.data[j+k]=tint?tint[k]:Math.round(rgba[i*4+k]*(col?.4:1)+(1-a/255)*[21,27,40][k]);
    image.data[j+3]=255;
   }
   s.putImageData(image,0,0);ctx.drawImage(surface,x,y+caption,tile,tile);
  }
 });
 return c.toDataURL().split(',')[1];
}

export async function runDepthProxy(){
 const gl=document.querySelector('canvas').getContext('webgl2',{antialias:false,alpha:true});
 const ext=gl.getExtension('WEBGL_debug_renderer_info');
 const gpu=gl.getParameter(ext?ext.UNMASKED_RENDERER_WEBGL:gl.RENDERER);
 const probe=makeProbe(gl),rows=[],examples=[];
 const controls={noProxyBackPlatePassed:0,proxyFrontPlatePassed:0};
 try{
  for(const id of ['id01','anchor-v3']){
   const content={id,name:id};
   if(id==='id01')content.configUrl=new URL('/ar/content/id01/config.json',location.href).href;
   else{
    const res=await fetch('/actor.gsseq');verify(res.ok,'Missing v3 fixture');
    const file=new File([await res.blob()],'actor.gsseq');
    content.localSequence=await inspectLocalPlySequence([file],{fps:25});
    verify(content.localSequence.version===3&&content.localSequence.codec==='i3dv-anchor','Expected Anchor v3');
   }
   const actor=new ActorPlayer(gl,()=>{},'high',sampleAshGeometry);
   try{
    await actor.load(content);
    verify(actor.metrics.ready,actor.metrics.error??'Actor unavailable');
    actor.playing=false;
    const times=id==='id01'?[.03,1,2.2,3.7,5,6.8,8.5,9.8]:
     Array.from({length:actor.plySequence.frameCount},(_,i)=>(i+.25)/actor.plySequence.fps);
    verify(times.length===(id==='id01'?8:10),'Unexpected number of source poses');
    for(const degrees of [0,90,180]){
     console.log('Depth proxy',id,degrees);
     const yaw=degrees*Math.PI/180;
     for(const [index,time] of times.entries()){
      const frame=await prepare(actor,time,yaw,index);
      verify(frame.sampledGeometry?.length===30720,'Expected 3072 source samples');
      const xyz=positions(frame,yaw);
      const meshes=Object.fromEntries(Object.entries(variants).map(([key,options])=>[key,mesh(xyz,yaw,options)]));
      for(const camera of [viewOf(-1),viewOf(1)]){
       const negative=probe.mask(camera,null);
       verify(!negative.some(Boolean),'Unoccluded control failed');
       controls.noProxyBackPlatePassed++;
       const masks=Object.fromEntries(Object.entries(meshes).map(([key,m])=>[key,probe.mask(camera,m)]));
       controls.proxyFrontPlatePassed+=Object.keys(masks).length;
       for(const path of ['direct','float']){
        const data=probe.reference(actor,frame,camera,path);
        const row={id,index,time:+time.toFixed(5),sourceFrame:actor.metrics.sourceFrame??null,
         yaw:degrees,eye:camera.eye,path,points:actor.renderer.lastDrawStats.points,samples:xyz.length};
        for(const key of Object.keys(masks)){
         row[key]=score(data,masks[key]);
         verify(row[key].opaque>1000&&row[key].covered>100,'Empty actor or proxy');
        }
        row.torsoBand=score(data,masks.torso,meshes.torso.lo,meshes.torso.hi);
        rows.push(row);
        if(camera.eye==='L'&&path==='float'&&((degrees===0&&index===0)||(degrees===90&&index===Math.floor(times.length/2)))){
         const tag=id==='id01'?'FTC ID01  '+time+'s':'Anchor v3  #'+actor.metrics.sourceFrame;
         examples.push({label:tag+'  /  '+degrees+'°  L  Float',rgba:data,masks});
        }
       }
      }
     }
    }
   }finally{actor.dispose();}
  }
 }finally{probe.dispose();}
 const glError=gl.getError();
 verify(glError===0,'GL error on final measurement');
 return {gpu,size,height,distance,cameraY,fov,near,far,variants,triangles:108,
  controls,glError,rows,png:contactSheet(examples)};
}
