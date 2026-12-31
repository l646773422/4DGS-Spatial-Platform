// Clean-Room Proxy-Free 3DGS/4DGS Dynamic Soft Shadow Engine (WebGL2).
// Layer A: Unordered Beer-Lambert optical depth (512^2 RG16F Phase 1 / RGBA16F VSM Phase 2; XR 256^2)
//          + 2-level Kawase blur pyramid (2 fullscreen triangles).
// Layer B: Nadir low-altitude Contact AO (128^2 R8 -> 64^2 R8 blur, VS culls h >= 0.55m).
// Zero CPU sorting (additive ONE,ONE blending is strictly commutative).
import {multiply} from '../../../gl-renderer.js';
import {computeShadowProjectionFrame} from './stage-fusion-rig.js';

const FULLSCREEN_VS=`#version 300 es
out vec2 vUv;
void main(){
 vUv=vec2(gl_VertexID==1?2.0:0.0,gl_VertexID==2?2.0:0.0);
 gl_Position=vec4(vUv*2.0-1.0,0.0,1.0);
}`;

const KAWASE_FS=`#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uStep;
in vec2 vUv;
out vec4 outColor;
void main(){
 vec4 s=texture(uSrc,vUv+vec2(-uStep.x,-uStep.y))
       +texture(uSrc,vUv+vec2( uStep.x,-uStep.y))
       +texture(uSrc,vUv+vec2(-uStep.x, uStep.y))
       +texture(uSrc,vUv+vec2( uStep.x, uStep.y));
 outColor=s*0.25;
}`;

export const actorShadowSunFragment=`#version 300 es
precision highp float;
in vec2 vUV;
in vec4 vColor;
in vec2 vShadowData;
uniform float uOpacity;
out vec4 outColor;
void main(){
 float r2=dot(vUV,vUV);
 if(r2>4.5)discard;
 float g=exp(-r2)*vColor.a*uOpacity;
 if(g<0.008)discard;
 float w=min(g,0.88)*0.48;
 float wNear=w*exp(-vShadowData.x/0.45);
 #ifdef ACTOR_SHADOW_VSM
 float z=vShadowData.y;
 outColor=vec4(w,wNear,w*z,w*z*z);
 #else
 outColor=vec4(w,wNear,0.0,0.0);
 #endif
}`;

export const actorShadowAoFragment=`#version 300 es
precision highp float;
in vec2 vUV;
in vec4 vColor;
in vec2 vShadowData;
uniform float uOpacity;
out vec4 outColor;
void main(){
 float r2=dot(vUV,vUV);
 if(r2>4.5)discard;
 float g=exp(-r2)*vColor.a*uOpacity;
 if(g<0.01)discard;
 float hWeight=1.0-smoothstep(0.0,0.55,vShadowData.x);
 outColor=vec4(min(g,0.9)*hWeight*0.52,0.0,0.0,0.0);
}`;

function compileShaderProgram(gl,vsSrc,fsSrc,uniformNames){
 const prog=gl.createProgram();
 const compile=(type,src)=>{
  const s=gl.createShader(type);
  gl.shaderSource(s,src);
  gl.compileShader(s);
  if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)){
   const log=gl.getShaderInfoLog(s);
   gl.deleteShader(s);
   gl.deleteProgram(prog);
   throw new Error('ActorShadowEngine shader error: '+log);
  }
  return s;
 };
 const vs=compile(gl.VERTEX_SHADER,vsSrc);
 const fs=compile(gl.FRAGMENT_SHADER,fsSrc);
 gl.attachShader(prog,vs);
 gl.attachShader(prog,fs);
 gl.deleteShader(vs);
 gl.deleteShader(fs);
 gl.linkProgram(prog);
 if(!gl.getProgramParameter(prog,gl.LINK_STATUS)){
  const log=gl.getProgramInfoLog(prog);
  gl.deleteProgram(prog);
  throw new Error('ActorShadowEngine link error: '+log);
 }
 const u={};
 for(const name of uniformNames)u[name]=gl.getUniformLocation(prog,name);
 return {program:prog,uniforms:u};
}

function makeTarget(gl,size,internalFormat,bytesPerPx){
 const texture=gl.createTexture();
 const fb=gl.createFramebuffer();
 gl.bindTexture(gl.TEXTURE_2D,texture);
 gl.texStorage2D(gl.TEXTURE_2D,1,internalFormat,size,size);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
 gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
 gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
 gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);
 const ok=gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE;
 gl.bindFramebuffer(gl.FRAMEBUFFER,null);
 gl.bindTexture(gl.TEXTURE_2D,null);
 if(!ok){
  gl.deleteFramebuffer(fb);
  gl.deleteTexture(texture);
  return null;
 }
 return {fb,texture,size,bytes:size*size*bytesPerPx};
}

export class ActorShadowEngine{
 constructor(gl,{desktop=true}={}){
  this.gl=gl;
  this.desktop=desktop;
  this.disposed=false;
  this.vsmMode=false;
  this.sunSize=0;
  this.sunRaw=null;
  this.sunBlur1=null;
  this.sunBlur2=null;
  this.aoRaw=null;
  this.aoBlur=null;
  this.kawase=null;
  this.fsVao=null;
  this.vramBytes=0;
  this.lastCpuMs=0;
  this.lastDrawCalls=0;
  this.lastFrame=null;
  this.supported=null;
 }

 _ensureResources(vsmMode){
  const gl=this.gl;
  const targetSunSize=this.desktop?512:256;
  const wantVsm=!!vsmMode&&this.desktop;
  if(this.sunRaw&&this.sunSize===targetSunSize&&this.vsmMode===wantVsm)return true;
  if(this.supported===false)return false;

  this._releaseTargets();
  const hasFloat=!!(gl.getExtension('EXT_color_buffer_float')||gl.getExtension('EXT_color_buffer_half_float'));
  if(!hasFloat){this.supported=false;return false;}

  const sunFmt=wantVsm?gl.RGBA16F:gl.RG16F;
  const sunBpp=wantVsm?8:4;
  // R8 is color-renderable in core WebGL2; fallback to RGBA8 if needed.
  const aoFmt=gl.R8;
  const aoBpp=1;

  gl.activeTexture(gl.TEXTURE0);
  this.sunRaw=makeTarget(gl,targetSunSize,sunFmt,sunBpp);
  this.sunBlur1=this.sunRaw?makeTarget(gl,targetSunSize>>1,sunFmt,sunBpp):null;
  this.sunBlur2=this.sunBlur1?makeTarget(gl,targetSunSize>>2,sunFmt,sunBpp):null;
  this.aoRaw=this.sunBlur2?makeTarget(gl,128,aoFmt,aoBpp):null;
  this.aoBlur=this.aoRaw?makeTarget(gl,64,aoFmt,aoBpp):null;

  if(!this.aoBlur){
   // Retry sun with RGBA16F if RG16F isn't renderable on a quirky driver
   if(!wantVsm){
    this._releaseTargets();
    this.sunRaw=makeTarget(gl,targetSunSize,gl.RGBA16F,8);
    this.sunBlur1=this.sunRaw?makeTarget(gl,targetSunSize>>1,gl.RGBA16F,8):null;
    this.sunBlur2=this.sunBlur1?makeTarget(gl,targetSunSize>>2,gl.RGBA16F,8):null;
    this.aoRaw=this.sunBlur2?makeTarget(gl,128,gl.RGBA8,4):null;
    this.aoBlur=this.aoRaw?makeTarget(gl,64,gl.RGBA8,4):null;
   }
   if(!this.aoBlur){
    this._releaseTargets();
    this.supported=false;
    return false;
   }
  }

  if(!this.kawase){
   this.kawase=compileShaderProgram(gl,FULLSCREEN_VS,KAWASE_FS,['uSrc','uStep']);
   this.fsVao=gl.createVertexArray();
  }

  this.sunSize=targetSunSize;
  this.vsmMode=wantVsm;
  this.supported=true;
  this.vramBytes=(this.sunRaw?.bytes??0)+(this.sunBlur1?.bytes??0)+(this.sunBlur2?.bytes??0)
   +(this.aoRaw?.bytes??0)+(this.aoBlur?.bytes??0);
  return true;
 }

 _kawasePass(dst,src,radius){
  const gl=this.gl;
  gl.bindFramebuffer(gl.FRAMEBUFFER,dst.fb);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
  gl.viewport(0,0,dst.size,dst.size);
  gl.disable(gl.SCISSOR_TEST);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.BLEND);
  gl.disable(gl.CULL_FACE);
  gl.colorMask(true,true,true,true);
  gl.useProgram(this.kawase.program);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindSampler(0,null);
  gl.bindTexture(gl.TEXTURE_2D,src.texture);
  gl.uniform1i(this.kawase.uniforms.uSrc,0);
  gl.uniform2f(this.kawase.uniforms.uStep,radius/src.size,radius/src.size);
  gl.bindVertexArray(this.fsVao);
  gl.drawArrays(gl.TRIANGLES,0,3);
  this.lastDrawCalls++;
 }

 /**
  * Renders Layer A (Sun Beer-Lambert / VSM) + 2-level Kawase pyramid and
  * Layer B (Nadir Contact AO) + blur for the primary actor.
  * Returns shadow receiver binding payload or null when inactive.
  */
 render({actor,animation,rootMatrix,rig,actorLocalPos,actorHeight,fusionMode,sunDirOverride=null}){
  if(this.disposed||!actor?.renderer||!animation||!(fusionMode>=1))return null;
  const vsmMode=fusionMode>=2;
  if(!this._ensureResources(vsmMode))return null;

  const t0=performance.now();
  this.lastDrawCalls=0;
  const gl=this.gl;
  const frame=computeShadowProjectionFrame(rootMatrix,rig,actorLocalPos,actorHeight,sunDirOverride);
  const stride=this.desktop?2:4;
  const radiusScale=Math.sqrt(stride)*1.15;
  const groundYWorld=(rootMatrix?rootMatrix[13]:0)+(frame.groundY||0);

  // Layer A: Sun directional unordered Beer-Lambert (+ VSM moments in Phase 2)
  gl.bindFramebuffer(gl.FRAMEBUFFER,this.sunRaw.fb);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
  gl.disable(gl.SCISSOR_TEST);
  gl.colorMask(true,true,true,true);
  gl.clearColor(0,0,0,0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  actor.drawView(frame.sunProj,frame.sunViewWorld,animation,{
   pass:'actor-shadow-sun',
   framebuffer:this.sunRaw.fb,
   viewport:{x:0,y:0,width:this.sunRaw.size,height:this.sunRaw.size},
   stride,
   scale:radiusScale,
   vsm:this.vsmMode,
   stageGroundY:groundYWorld
  });
  this.lastDrawCalls++;

  // 2-level Kawase blur pyramid for Layer A
  this._kawasePass(this.sunBlur1,this.sunRaw,1.15);
  this._kawasePass(this.sunBlur2,this.sunBlur1,1.65);

  // Layer B: Nadir Contact AO (VS culls h >= 0.55m)
  gl.bindFramebuffer(gl.FRAMEBUFFER,this.aoRaw.fb);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
  gl.disable(gl.SCISSOR_TEST);
  gl.colorMask(true,true,true,true);
  gl.clearColor(0,0,0,0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  actor.drawView(frame.nadirProj,frame.nadirViewWorld,animation,{
   pass:'actor-shadow-ao',
   framebuffer:this.aoRaw.fb,
   viewport:{x:0,y:0,width:this.aoRaw.size,height:this.aoRaw.size},
   stride,
   scale:radiusScale*1.1,
   vsm:false,
   stageGroundY:groundYWorld
  });
  this.lastDrawCalls++;

  // Contact AO blur (128^2 -> 64^2)
  this._kawasePass(this.aoBlur,this.aoRaw,1.35);

  gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  gl.bindVertexArray(null);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D,null);

  this.lastCpuMs=performance.now()-t0;
  this.lastFrame=frame;

  return {
   enabled:this.vsmMode?2:1,
   sunTex:this.sunRaw.texture,
   blur1Tex:this.sunBlur1.texture,
   blur2Tex:this.sunBlur2.texture,
   aoTex:this.aoBlur.texture,
   sunVpLocal:frame.sunVpLocal,
   nadirBounds:frame.nadirBounds,
   fadeParams:frame.sunFadeParams,
   tint:rig.shadowAmbientTint??[0.3,0.36,0.44],
   params:[rig.maxCastOpacity??0.65,rig.contactAoOpacity??0.58,rig.penumbraScale??1.15,rig.waterCutoffY??-100],
   groundY:frame.groundY,
   frame
  };
 }

 _releaseTargets(){
  const gl=this.gl;
  for(const k of ['sunRaw','sunBlur1','sunBlur2','aoRaw','aoBlur']){
   const t=this[k];
   if(!t)continue;
   gl.deleteFramebuffer(t.fb);
   gl.deleteTexture(t.texture);
   this[k]=null;
  }
  this.vramBytes=0;
  this.sunSize=0;
 }

 dispose(){
  if(this.disposed)return;
  this.disposed=true;
  this._releaseTargets();
  if(this.kawase){this.gl.deleteProgram(this.kawase.program);this.kawase=null;}
  if(this.fsVao){this.gl.deleteVertexArray(this.fsVao);this.fsVao=null;}
 }
}
