// Loaded only for Premiere. No readbacks or Three dependency in ActorPlayer.
import {multiply,identity} from '../../../gl-renderer.js';
import {inverse4} from '../../../ground.js';
import {shadowFragment} from './sun-shadow.js';
import {lensGLSL} from './lens.js';

const WHITE=new Float32Array([1,1,1,1]);
export const MAX_REFLECTION=8192;
export const mirrorHeights=Object.freeze({'celestial-pavilion':-.38,'prism-nova':0,'neon-arena':0,'snowfield-sunrise':0});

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
 constructor(actor,{desktop=true}={}){
  this.actor=actor;
  this.headset=!desktop;
  this.limit=desktop?MAX_REFLECTION:6144;
  this.sorter=new MirrorSort();
  this.stampVaos=new Map();
  this.coverageVariants=new Map();
 }
 // A short looping capture must fit in full. Evicting frame zero on each
 // turn turns camera movement into a continuous 190 MB/s decode and upload.
 reserveAnchorLoop(frames,first){
  if(!this.headset)return Infinity;
  const peak=frames.reduce((n,f)=>Math.max(n,f.anchors||0),first.anchorCount);
  if(frames.length>10||peak>first.anchorCount*1.16||frames.some(f=>!(f.anchors>0)))return 4;
  const bytes=frames.reduce((sum,{anchors:n})=>sum+Math.ceil(n/1024)*16384+
   Math.ceil(n/64)*8192+Math.ceil(10*n/1024)*4096+87040,0);
  const expanded=Math.ceil(peak/64)*832*32+Math.ceil(peak*10/1024)*1024*44;
  if(bytes+expanded>101*1048576)return 4;
  this.tightLoop=true;
  this.peakAnchors=peak;
  return frames.length;
 }
 select(ids,xyz,m,prior){return selectSubset(ids,xyz,m,prior,this.limit);}
 uploadSubset(gl,ids,count){
  if(!this.index){
   this.index=gl.createBuffer();
   this.vao=makeVao(gl,this.index,4);
   gl.bufferData(gl.ARRAY_BUFFER,this.limit*4,gl.DYNAMIC_DRAW);
   this.actor.bufferBytes+=this.limit*4;
   this.actor._updatePeakGpuBytes();
  }
  gl.bindBuffer(gl.ARRAY_BUFFER,this.index);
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
 beginReflection(device,r,view,model,time,{mirror,size}){
  const subset=r?.subset;
  if(!subset?.ids.length||!r.active)return null;
  const gl=device.gl,count=subset.ids.length;
  this.uploadSubset(gl,this.sorter.sort(subset,multiply(view,model),time),count);
  const local=multiply(mirror.inverse,model);
  const plane=[local[1],local[5],local[9],local[13]-mirror.h];
  const rt=device.reflectionTarget(size);
  gl.bindFramebuffer(gl.FRAMEBUFFER,rt.framebuffer);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
  gl.disable(gl.SCISSOR_TEST);gl.colorMask(true,true,true,true);
  gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
  return {...rt,pass:'reflection',vao:this.vao,count,plane,energy:.78*Math.min(1,subset.stride/(2.65*2.65))};
 }
 coverageProgram(device,variant,vertex,uniforms,shadow){
  const mode=shadow?'SUN_SHADOW':'CORE_STAMP',key=mode+variant;
  if(!this.coverageVariants.has(key)){
   const defines='#define '+mode+'\n'+(variant?'#define '+variant+'\n':'');
   const source=vertex.replace('\n','\n'+defines);
   const compiled=device._compileProgram(source,[...uniforms,'viewport','inverseProjection','center','axis','radius'],shadow?shadowFragment:stampFragment);
   this.coverageVariants.set(key,compiled);
  }
  return this.coverageVariants.get(key);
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
  if(this.index){
   gl.deleteBuffer(this.index);gl.deleteVertexArray(this.vao);
   this.actor.bufferBytes-=this.limit*4;
   this.index=this.vao=null;
  }
  for(const vao of this.stampVaos.values())gl.deleteVertexArray(vao);
  this.stampVaos.clear();this.coverageVariants.clear();
 }
}

