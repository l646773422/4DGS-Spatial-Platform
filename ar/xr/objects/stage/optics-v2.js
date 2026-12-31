// Loaded only for Premiere. No readbacks or Three dependency in ActorPlayer.
import {multiply,identity} from '../../../gl-renderer.js';
import {inverse4} from '../../../ground.js';
import {anchorLoop} from '../../../sequence-layout.js';
import {shadowFragment} from './sun-shadow.js';
import {actorShadowSunFragment,actorShadowAoFragment} from './actor-shadow-engine.js';
import {lensGLSL} from './lens.js';

const WHITE=new Float32Array([1,1,1,1]);
export const MAX_REFLECTION=8192;
export const mirrorHeights=Object.freeze({
 'celestial-pavilion':-.38,
 'prism-nova':0,
 'neon-arena':0,
 'snowfield-sunrise':0,
 'yangshuo-karst':-1.338,
 'madagascar-island':-.87,
 'coastal-retreat':-.663,
 'basketball-arena':0
});

export function mirrorView(view,root,h){
 const inverse=inverse4(root);
 if(!inverse||!Number.isFinite(h))throw new Error('Invalid stage plane');
 const flip=identity();
 flip[5]=-1;flip[13]=2*h;
 const world=multiply(root,multiply(flip,inverse));
 return {view:multiply(view,world),inverse,h,world};
}

// The same aperture evaluated by Pass A's depth punch and Pass C's particles.
const stampFragment=`#version 300 es
precision highp float;
in vec2 vUV;
in vec4 vColor;
uniform float uOpacity;
out vec4 outColor;
${lensGLSL}
void main(){
 if(insideLens())discard;
 float ign=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
 float a=exp(-dot(vUV,vUV))*vColor.a*uOpacity;
 if(a<.56+.04*ign)discard;
 outColor=vec4(0.);
}`;

function makeVao(gl,buffer,stride){
 const vao=gl.createVertexArray();
 gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
 gl.enableVertexAttribArray(0);gl.vertexAttribIPointer(0,1,gl.UNSIGNED_INT,stride,0);
 gl.vertexAttribDivisor(0,1);
 gl.bindVertexArray(null);
 return vao;
}

export function selectSubset(ids,xyz,m,prior,limit=MAX_REFLECTION){
 const total=m?.count??ids.length,count=Math.min(total,MAX_REFLECTION,limit);
 const set=prior?.ids.length===count?prior:{
  ids:new Uint32Array(count),xyz:new Float32Array(count*3),
  motion:m?new Float32Array(count*3):null
 };
 const stride=set.stride=total/Math.max(1,count);
 let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
 for(let k=0,j=0;k<count;k++,j+=3){
  const i=Math.floor((k+.5)*stride),a=4*i,b=3*i;
  set.ids[k]=m?i:ids[i];
  // FTC positions at t=0. Never keep the large transferred arrays alive.
  for(let l=0;l<3;l++){
   if(m){
    const velocity=set.motion[j+l]=m.velGate[a+l];
    set.xyz[j+l]=m.posOpa[a+l]-velocity*m.colorCenter[a+3];
   }else set.xyz[j+l]=xyz[b+l];
  }
  const x=set.xyz[j],y=set.xyz[j+1],z=set.xyz[j+2];
  x0=Math.min(x,x0);x1=Math.max(x,x1);
  y0=Math.min(y,y0);y1=Math.max(y,y1);
  z0=Math.min(z,z0);z1=Math.max(z,z1);
 }
 Object.assign(set,{x0,y0,z0,x1,y1,z1});
 return set;
}

export class MirrorSort{
 constructor(){
  this.offsets=new Uint32Array(4096);
  this.keys=new Uint32Array(MAX_REFLECTION);
  this.order=new Uint32Array(MAX_REFLECTION);
  this.depth=new Float32Array(MAX_REFLECTION);
 }
 sort(set,mv,t=0){
  const {ids,xyz,motion}=set,{offsets,keys,order,depth}=this;
  const n=ids.length,a=mv[2],b=mv[6],c=mv[10];
  offsets.fill(0);
  if(!motion){
   const lo=a*(a<0?set.x1:set.x0)+b*(b<0?set.y1:set.y0)+c*(c<0?set.z1:set.z0);
   const span=Math.abs(a)*(set.x1-set.x0)+Math.abs(b)*(set.y1-set.y0)+Math.abs(c)*(set.z1-set.z0);
   const scale=4095/Math.max(1e-10,span),x=a*scale,y=b*scale,z=c*scale,d=.5-lo*scale;
   for(let i=0,j=0;i<n;i++,j+=3){
    const bin=(xyz[j]*x+xyz[j+1]*y+xyz[j+2]*z+d)|0;
    keys[i]=bin;offsets[bin]++;
   }
  }else{
   let lo=Infinity,hi=-Infinity;
   for(let i=0,j=0;i<n;i++,j+=3){
    depth[i]=(xyz[j]+motion[j]*t)*a+(xyz[j+1]+motion[j+1]*t)*b+(xyz[j+2]+motion[j+2]*t)*c;
    if(depth[i]<lo)lo=depth[i];
    if(depth[i]>hi)hi=depth[i];
   }
   const scale=4095/Math.max(1e-10,hi-lo);
   for(let i=0;i<n;i++){
    const bin=((depth[i]-lo)*scale+.5)|0;
    keys[i]=bin;offsets[bin]++;
   }
  }
  // Increasing eye-space z is back-to-front. Ties preserve the fixed ID order.
  for(let i=0,sum=0;i<4096;i++){const count=offsets[i];offsets[i]=sum;sum+=count;}
  for(let i=0;i<n;i++)order[offsets[keys[i]]++]=ids[i];
  return order;
 }
}

export class ActorOptics{
 constructor(actor,{desktop=true,reflectionEnabled=true}={}){
  this.actor=actor;
  this.headset=!desktop;
  this.reflectionEnabled=reflectionEnabled;
  this.limit=desktop?MAX_REFLECTION:2048;
  this.sorter=new MirrorSort();
  this.stampVaos=new Map();
  this.coverageVariants=new Map();
  this.strideShadowVao=null;
  this.strideShadowBuf=null;
  this.strideShadowCap=0;
  this.strideShadowStride=0;
  this.indices=null;
  this.vaos=null;
  this.bufSlot=0;
  this.lastSortKey=null;
 }
 // A short looping capture must fit in full. Evicting frame zero on each
 // turn turns camera movement into a continuous 190 MB/s decode and upload.
 reserveAnchorLoop(frames,first){
  if(!this.headset)return Infinity;
  const loop=anchorLoop(frames,first.anchorCount);
  this.tightLoop=!!loop;
  this.peakAnchors=loop?.peak;
  return loop?frames.length:4;
 }
 select(ids,xyz,m,prior){
  if(!this.reflectionEnabled&&!m)return null;
  return selectSubset(ids,xyz,m,prior,this.limit);
 }
 uploadSubset(gl,ids,count){
  if(!this.indices){
   this.indices=[gl.createBuffer(),gl.createBuffer()];
   this.vaos=[makeVao(gl,this.indices[0],4),makeVao(gl,this.indices[1],4)];
   for(const buf of this.indices){
    gl.bindBuffer(gl.ARRAY_BUFFER,buf);
    gl.bufferData(gl.ARRAY_BUFFER,this.limit*4,gl.DYNAMIC_DRAW);
   }
   gl.bindBuffer(gl.ARRAY_BUFFER,null);
   this.actor.bufferBytes+=this.limit*4*2;
   this.actor._updatePeakGpuBytes();
  }
  this.bufSlot^=1;
  const buf=this.indices[this.bufSlot];
  this.index=buf;
  this.vao=this.vaos[this.bufSlot];
  gl.bindBuffer(gl.ARRAY_BUFFER,buf);
  gl.bufferSubData(gl.ARRAY_BUFFER,0,ids,0,count);
  gl.bindBuffer(gl.ARRAY_BUFFER,null);
 }
 beginShadow(device,r){
  const subset=r?.subset;
  if(!subset?.ids.length||!r.active)return null;
  const gl=device.gl,size=256,count=subset.ids.length;
  this.uploadSubset(gl,subset.ids,count);
  if(!this.shadow){
   device.restoreUnpack();
   const texture=device.allocTexture(size,size,gl.R8,1);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
   gl.bindTexture(gl.TEXTURE_2D,null);
   const framebuffer=gl.createFramebuffer();
   this.shadow={texture,framebuffer,viewport:{x:0,y:0,width:size,height:size}};
   gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
   gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);
   if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE){
    this.releaseShadow();throw Error('Incomplete sunlight target');
   }
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER,this.shadow.framebuffer);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
  gl.disable(gl.SCISSOR_TEST);gl.colorMask(true,true,true,true);
  gl.clearBufferfv(gl.COLOR,0,WHITE);
  return {...this.shadow,pass:'shadow',vao:this.vao,count,scale:Math.min(4.5,Math.sqrt(subset.stride))};
 }
 releaseShadow(){
  if(!this.shadow)return;
  const {device,gl}=this.actor;
  if(!device.retired){
   device.deleteOwnedTexture(this.shadow.texture);
   gl.deleteFramebuffer(this.shadow.framebuffer);
  }
  this.shadow=null;
 }
 beginReflection(device,r,view,model,time,{mirror,size,eyeIndex=0}){
  const subset=r?.subset;
  if(!subset?.ids.length||!r.active)return null;
  const gl=device.gl,count=subset.ids.length;
  const mv=multiply(view,model);
  const ax=mv[2],ay=mv[6],az=mv[10];
  const alen=Math.hypot(ax,ay,az)||1;
  const nx=ax/alen,ny=ay/alen,nz=az/alen;
  const gen=r.orderMeta?.uploadGen??0;
  const k=this.lastSortKey;
  const needSort=!k||!this.vao||k.r!==r||k.gen!==gen||k.count!==count||
   (subset.motion&&Math.abs(time-k.time)>.025)||
   (nx*k.nx+ny*k.ny+nz*k.nz)<.996;
  if(needSort){
   this.uploadSubset(gl,this.sorter.sort(subset,mv,time),count);
   this.lastSortKey={r,gen,count,time,nx,ny,nz};
  }
  const local=multiply(mirror.inverse,model);
  const plane=[local[1],local[5],local[9],local[13]-mirror.h];
  const rt=device.reflectionTarget(size,eyeIndex);
  gl.bindFramebuffer(gl.FRAMEBUFFER,rt.framebuffer);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
  gl.disable(gl.SCISSOR_TEST);gl.colorMask(true,true,true,true);
  gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
  return {...rt,pass:'reflection',vao:this.vao,count,plane,energy:.78*Math.min(1,subset.stride/(2.65*2.65))};
 }
 coverageProgram(device,variant,vertex,uniforms,shadow){
  const mode=shadow===true?'SUN_SHADOW':typeof shadow==='string'?shadow:'CORE_STAMP',key=mode+'|'+variant;
  if(!this.coverageVariants.has(key)){
   const extraDefs=mode==='ACTOR_SHADOW_VSM'?'#define ACTOR_SHADOW_CASTER\n#define ACTOR_SHADOW_VSM\n'
    :mode==='ACTOR_SHADOW_SUN'?'#define ACTOR_SHADOW_CASTER\n'
    :mode==='ACTOR_SHADOW_AO'?'#define ACTOR_SHADOW_CASTER\n#define ACTOR_SHADOW_AO\n'
    :'#define '+mode+'\n';
   const defines=extraDefs+(variant?'#define '+variant+'\n':'');
   const source=vertex.replace('\n','\n'+defines);
   const fs=mode==='ACTOR_SHADOW_VSM'?actorShadowSunFragment.replace('#version 300 es\n','#version 300 es\n#define ACTOR_SHADOW_VSM\n')
    :mode==='ACTOR_SHADOW_SUN'?actorShadowSunFragment
    :mode==='ACTOR_SHADOW_AO'?actorShadowAoFragment
    :mode==='SUN_SHADOW'?shadowFragment:stampFragment;
   const compiled=device._compileProgram(source,[...uniforms,'viewport','inverseProjection','center','axis','radius'],fs);
   this.coverageVariants.set(key,compiled);
  }
  return this.coverageVariants.get(key);
 }
 // Stride-decimated sequential VAO for unordered Beer-Lambert shadow maps
 // (breaks past MAX_REFLECTION=8192 cap, covers ~50k-60k splats at stride=2 with zero sorting).
 shadowStrideVao(gl,r,stride=2){
  const s=Math.max(1,stride|0);
  const total=Math.max(0,r?.count||r?.active||0);
  const count=Math.min(total,Math.ceil(total/s));
  if(!count)return null;
  if(!this.strideShadowBuf||this.strideShadowCap<count||this.strideShadowStride!==s){
   const cap=Math.max(count,this.strideShadowCap);
   const ids=new Uint32Array(cap);
   for(let i=0;i<cap;i++)ids[i]=i*s;
   if(!this.strideShadowBuf){
    this.strideShadowBuf=gl.createBuffer();
    this.strideShadowVao=makeVao(gl,this.strideShadowBuf,4);
   }else{
    this.actor.bufferBytes=Math.max(0,this.actor.bufferBytes-this.strideShadowCap*4);
   }
   gl.bindBuffer(gl.ARRAY_BUFFER,this.strideShadowBuf);
   gl.bufferData(gl.ARRAY_BUFFER,ids,gl.STATIC_DRAW);
   gl.bindBuffer(gl.ARRAY_BUFFER,null);
   this.strideShadowCap=cap;
   this.strideShadowStride=s;
   this.actor.bufferBytes+=cap*4;
   this.actor._updatePeakGpuBytes();
  }
  return {vao:this.strideShadowVao,count};
 }
 depthVao(gl,r){
  if(!this.stampVaos.has(r.index))this.stampVaos.set(r.index,makeVao(gl,r.index,16));
  return this.stampVaos.get(r.index);
 }
 depthLens(gl,u,projection,v,lens){
  gl.uniform4f(u.viewport,v.x,v.y,v.width,v.height);
  gl.uniformMatrix4fv(u.inverseProjection,false,lens?new Float32Array(inverse4(projection)):identity());
  gl.uniform3fv(u.center,lens?.center??[0,0,0]);
  gl.uniform3fv(u.axis,lens?.normal??[0,0,0]);
  gl.uniform1f(u.radius,lens?.radius??0);
 }
 forget(r){
  for(const key of [r.index,r.stagingIndex]){
   if(this.stampVaos.has(key))this.actor.gl.deleteVertexArray(this.stampVaos.get(key));
   this.stampVaos.delete(key);
  }
 }
 dispose(){
  this.releaseShadow();
  const {gl}=this.actor;
  if(this.indices){
   for(const buf of this.indices)gl.deleteBuffer(buf);
   for(const vao of this.vaos)gl.deleteVertexArray(vao);
   this.actor.bufferBytes-=this.limit*4*this.indices.length;
   this.indices=this.vaos=this.index=this.vao=null;
  }
  this.lastSortKey=null;
  if(this.strideShadowBuf){
   gl.deleteBuffer(this.strideShadowBuf);
   gl.deleteVertexArray(this.strideShadowVao);
   this.actor.bufferBytes=Math.max(0,this.actor.bufferBytes-this.strideShadowCap*4);
   this.strideShadowBuf=this.strideShadowVao=null;this.strideShadowCap=0;this.strideShadowStride=0;
  }
  for(const vao of this.stampVaos.values())gl.deleteVertexArray(vao);
  this.stampVaos.clear();this.coverageVariants.clear();
 }
}

