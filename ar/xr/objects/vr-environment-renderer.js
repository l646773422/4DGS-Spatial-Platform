import {resetUnpackState,checkPendingError} from '../../spatial/gl-state.js';
import {program} from '../../spatial/webgl-scene.js';
import {invert4} from '../../spatial/math.js';
import {CUBE_FACES,loadCubemapFaceBytes} from './vr-environment.js';

export const GROUND_MODES={
 none:0,
 grounded:1,
 'obsidian-ring':4,
};

export const TRANSITION_MODES={
 rift:0,
 portal:1,
};

const IDENTITY_4=new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
const WARMUP_ROTATIONS=[
 new Float32Array([1,0,0,0,1,0,0,0,1]),
 new Float32Array([1,0,0,0,0,1,0,-1,0]),
 new Float32Array([0,0,1,0,1,0,-1,0,0]),
];

const CUBE_TARGETS={
 px:'TEXTURE_CUBE_MAP_POSITIVE_X',
 nx:'TEXTURE_CUBE_MAP_NEGATIVE_X',
 py:'TEXTURE_CUBE_MAP_POSITIVE_Y',
 ny:'TEXTURE_CUBE_MAP_NEGATIVE_Y',
 pz:'TEXTURE_CUBE_MAP_POSITIVE_Z',
 nz:'TEXTURE_CUBE_MAP_NEGATIVE_Z',
};

export const vrEnvironmentVertex=`#version 300 es
precision highp float;
out vec2 vNdc;
void main(){
 vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);
 vNdc=p;
 gl_Position=vec4(p,.9999,1.);
}`;

export const VR_REVEAL_GLSL=`
float sq(float x){return x*x;}

float hash21(vec2 p){
 p=fract(p*vec2(123.34,456.21));
 p+=dot(p,p+45.32);
 return fract(p.x*p.y);
}

float noise(vec2 p){
 vec2 i=floor(p),f=fract(p);
 vec2 u=f*f*(3.-2.*f);
 return mix(
  mix(hash21(i),hash21(i+vec2(1.,0.)),u.x),
  mix(hash21(i+vec2(0.,1.)),hash21(i+vec2(1.,1.)),u.x),
  u.y
 );
}

float fbm(vec2 p){
 float v=0.,a=.5;
 mat2 rot=mat2(.8,.6,-.6,.8);
 for(int i=0;i<4;i++){
  v+=a*noise(p);
  p=rot*p*2.03+vec2(13.7,7.9);
  a*=.5;
 }
 return v;
}

// Pure ray-direction angular masking + isotropic tangent-plane turbulence (zero radial spoke rays).
float evalVrTransitionDelta(
 float reveal,int transitionStyle,vec3 eyePos,vec3 worldDir,
 vec3 riftOrigin,vec3 portalCenter,vec3 portalForward,float uTime
){
 vec3 rayDir=normalize(worldDir);
 if(transitionStyle==1){
  vec3 portalVec=portalCenter-eyePos;
  vec3 toPortal=length(portalVec)>1e-3?normalize(portalVec):normalize(vec3(-portalForward.x,0.,-portalForward.z)+vec3(0.,0.,-1e-4));
  float ang=acos(clamp(dot(rayDir,toPortal),-1.,1.));
  vec3 pFwd=abs(portalForward.y)>.92?vec3(0.,0.,1.):normalize(vec3(portalForward.x,0.,portalForward.z));
  vec3 pRight=normalize(cross(vec3(0.,1.,0.),pFwd));
  vec3 pUp=cross(pFwd,pRight);
  vec2 planeUv=vec2(dot(rayDir,pRight),dot(rayDir,pUp));
  float turb=fbm(planeUv*4.8+vec2(uTime*1.15,-uTime*.82))-.5;
  float openRad=mix(-.08,3.35,pow(reveal,1.35));
  return (ang+turb*.055)-openRad;
 }else{
  vec3 riftVec=riftOrigin-eyePos;
  vec3 toRift=length(riftVec)>1e-3?normalize(riftVec):vec3(0.,0.,-1.);
  float ang=acos(clamp(dot(rayDir,toRift),-1.,1.));
  vec3 rFwd=abs(toRift.y)>.92?vec3(0.,0.,1.):normalize(vec3(toRift.x,0.,toRift.z));
  vec3 rRight=normalize(cross(vec3(0.,1.,0.),rFwd));
  vec3 rUp=cross(rFwd,rRight);
  vec2 planeUv=vec2(dot(rayDir,rRight),dot(rayDir,rUp));
  float turb=fbm(planeUv*3.8+rayDir.xz*1.15+vec2(uTime*.88,-uTime*.64))-.5;
  float openRad=mix(-.14,3.48,pow(reveal,1.12));
  return (ang+turb*.14)-openRad;
 }
}

vec3 evalVrMaskWeights(
 float reveal,int transitionStyle,vec3 eyePos,vec3 worldDir,float floorHit,
 vec3 stageCenter,float floorY,vec3 riftOrigin,vec3 portalCenter,vec3 portalForward,float uTime
){
 if(reveal>=.999)return vec3(1.,0.,0.);
 if(reveal<=.001)return vec3(0.,0.,0.);
 float delta=evalVrTransitionDelta(reveal,transitionStyle,eyePos,worldDir,riftOrigin,portalCenter,portalForward,uTime);
 float innerMask=0.,filament=0.,halo=0.;
 if(transitionStyle==1){
  innerMask=1.-smoothstep(-.028,.022,delta);
  float activeEdge=smoothstep(0.,.05,reveal)*(1.-smoothstep(.91,1.,reveal));
  filament=exp(-sq(delta/.015))*activeEdge;
  float hW=delta<0.?.018:.048;
  halo=exp(-sq(delta/hW))*.52*activeEdge;
 }else{
  innerMask=1.-smoothstep(-.055,.035,delta);
  float activeEdge=smoothstep(0.,.04,reveal)*(1.-smoothstep(.90,1.,reveal));
  filament=exp(-sq(delta/.022))*activeEdge;
  float hW=delta<0.?.024:.065;
  halo=exp(-sq(delta/hW))*.52*activeEdge;
 }
 return vec3(innerMask,filament,halo);
}
`;

export const vrEnvironmentFragment=`#version 300 es
precision highp float;
in vec2 vNdc;
uniform mat4 uInvProj;
uniform mat3 uViewRot;
uniform vec3 uEyePos;
uniform samplerCube uEnvCube;
uniform int uHasTexture;
uniform int uGroundMode;
uniform int uGrounded;
uniform float uTime;
uniform float uYawOffset;
uniform float uExposure;
uniform float uFloorY;
uniform float uTripodHeight;
uniform vec3 uStageCenter;
uniform vec3 uGroundTint;
uniform float uGroundReflectivity;
uniform float uReveal;
uniform int uTransitionStyle;
uniform vec3 uRiftOrigin;
uniform vec3 uPortalCenter;
uniform vec3 uPortalForward;
uniform vec3 uRiftDeep;
uniform vec3 uRiftMid;
uniform vec3 uRiftHot;
uniform int uLensMode;
uniform vec3 uLensCenter;
uniform vec3 uLensNormal;
uniform float uLensRadius;
uniform float uLensOpacity;
out vec4 outColor;

${VR_REVEAL_GLSL}

vec3 rotateYaw(vec3 dir){
 float cy=cos(uYawOffset),sy=sin(uYawOffset);
 return vec3(dir.x*cy-dir.z*sy,dir.y,dir.x*sy+dir.z*cy);
}

vec3 sampleCube(vec3 dir){
 vec3 d=normalize(rotateYaw(dir));
 return texture(uEnvCube,d,-.35).rgb*uExposure;
}

float starLayer(vec2 uv,float scale,float density){
 vec2 gv=fract(uv*scale)-.5;
 vec2 id=floor(uv*scale);
 float seed=hash21(id);
 float twinkle=.65+.35*sin(uTime*(1.4+seed*3.2)+seed*31.4);
 float spot=exp(-dot(gv,gv)*(18.+seed*24.));
 return step(density,seed)*spot*twinkle;
}

vec3 sampleProceduralSky(vec3 dir){
 vec3 d=normalize(rotateYaw(dir));
 float up=clamp(d.y*.5+.5,0.,1.);
 vec3 col=mix(vec3(.02,.04,.09),vec3(.006,.01,.028),smoothstep(.45,1.,up));
 float horizonGlow=exp(-abs(d.y)*7.5);
 col+=vec3(.04,.11,.22)*horizonGlow;

 if(d.y>-.08){
  vec2 skyUv=d.xz/(max(d.y,.08)+.24);
  float band1=fbm(skyUv*1.35+vec2(uTime*.025,-uTime*.018));
  float band2=fbm(skyUv*2.6-vec2(uTime*.032,uTime*.021)+band1*1.4);
  float ribbon=smoothstep(.44,.82,band1)*smoothstep(.35,.78,band2);
  float arcMask=smoothstep(-.05,.24,d.y)*(1.-smoothstep(.58,.96,d.y));
  vec3 aurora=mix(vec3(.08,.82,.68),vec3(.42,.26,.94),band2);
  col+=aurora*(ribbon*arcMask*.85);
 }

 float az=atan(d.x,-d.z)/6.28318530718+.5;
 float el=asin(clamp(d.y,-1.,1.))/3.14159265359+.5;
 vec2 starUv=vec2(az*2.,el);
 float stars=starLayer(starUv,48.,.93)*.95+starLayer(starUv+vec2(.37,.19),96.,.96)*.65;
 float skyMask=smoothstep(-.02,.12,d.y);
 col+=vec3(.78,.88,1.)*(stars*skyMask);

 float ridge=.038*fbm(vec2(az*14.,1.7))+.014*noise(vec2(az*38.,4.2));
 float mountain=1.-smoothstep(ridge-.008,ridge+.008,d.y);
 col=mix(col,vec3(.012,.02,.042),mountain*smoothstep(-.22,.02,d.y));
 return col*uExposure;
}

vec3 shadeAstralGround(vec3 worldDir,vec3 hitPos){
 float stageDist=length(hitPos.xz-uStageCenter.xz);
 vec3 reflDir=normalize(vec3(worldDir.x,abs(worldDir.y)+.02,worldDir.z));
 float fresnel=clamp(.18+.82*pow(1.-max(-worldDir.y,0.),3.2),0.,1.)*uGroundReflectivity;
 vec3 mirror=mix(uGroundTint,sampleProceduralSky(reflDir),fresnel);
 float r1=exp(-sq((stageDist-1.42)/.028));
 float r2=exp(-sq((stageDist-4.15)/.042));
 float rPulse=.7+.3*sin(uTime*1.8-stageDist*2.);
 mirror+=uRiftMid*(r1*.48*rPulse)+uRiftHot*(r2*.24);
 return mix(mirror,sampleProceduralSky(worldDir),smoothstep(9.,26.,stageDist));
}

void main(){
 vec4 viewPos=uInvProj*vec4(vNdc,-1.,1.);
 vec3 viewDir=normalize(viewPos.xyz/max(viewPos.w,1e-6));
 vec3 worldDir=normalize(uViewRot*viewDir);

 // Branchless horizon projection prevents GPU 2x2 quad derivative spikes and dashed horizon seams.
 float safeDown=min(worldDir.y,-.002);
 float floorDist=(uFloorY-uEyePos.y)/safeDown;
 vec3 hitPos=uEyePos+worldDir*floorDist;
 float stageDist=length(hitPos.xz-uStageCenter.xz);
 vec3 tripod=vec3(uStageCenter.x,uFloorY+max(uTripodHeight,.2),uStageCenter.z);
 float belowHorizon=(1.-smoothstep(-.035,-.003,worldDir.y))*step(.02,uEyePos.y-uFloorY);
 float groundWeight=(uHasTexture==1&&uGrounded==1)
  ?belowHorizon*(1.-smoothstep(5.5,24.,stageDist)):0.;
 vec3 sampleDir=normalize(mix(worldDir,normalize(hitPos-tripod),groundWeight));

 vec3 vrColor;
 if(uHasTexture==1){
  vrColor=sampleCube(sampleDir);
 }else{
  float astralFloor=uGroundMode==4?belowHorizon:0.;
  vrColor=mix(sampleProceduralSky(worldDir),shadeAstralGround(worldDir,hitPos),astralFloor);
 }

 if(uReveal<=.001)discard;
 vec3 outRgb=vrColor;
 float alpha=1.;
 if(uReveal<.999){
  vec3 w=evalVrMaskWeights(
   uReveal,uTransitionStyle,uEyePos,worldDir,floorDist,uStageCenter,uFloorY,
   uRiftOrigin,uPortalCenter,uPortalForward,uTime
  );
  float innerMask=w.x,filament=w.y,halo=w.z;
  alpha=clamp(max(innerMask,clamp(filament+halo*.72,0.,1.)),0.,1.);
  if(alpha<.004)discard;
  vec3 rimCol=mix(uRiftMid,uRiftHot,clamp(filament*1.15,0.,1.));
  outRgb=mix(rimCol,vrColor,innerMask)+rimCol*(filament*.92+halo*.38)+uRiftDeep*(halo*.18);
 }

 if(uLensMode>0&&uLensRadius>1e-4&&uLensOpacity>1e-3){
  float denom=dot(worldDir,uLensNormal);
  if(abs(denom)>1e-5){
   float hitT=dot(uLensCenter-uEyePos,uLensNormal)/denom;
   if(hitT>.01){
    float radial=length(uEyePos+worldDir*hitT-uLensCenter)/uLensRadius;
    if(radial<1.09){
     float cut=(1.-smoothstep(.84,.98,radial))*uLensOpacity;
     float lensRim=(1.-smoothstep(0.,.09,abs(radial-.95)))*uLensOpacity*smoothstep(.02,.18,alpha);
     vec3 lensRimCol=uLensMode==2?vec3(1.25,.88,.34):uLensMode==3?vec3(1.18,.42,1.22):vec3(.32,.98,1.32);
     float pulse=.86+.14*sin(uTime*5.2+radial*24.);
     alpha=clamp(alpha*(1.-cut)+lensRim*.55,0.,1.);
     outRgb=mix(outRgb,lensRimCol*pulse,clamp(lensRim*.78,0.,1.))+lensRimCol*(lensRim*.22*pulse);
    }
   }
  }
 }
 if(alpha<.004)discard;
 outColor=vec4(outRgb,alpha);
}`;

 const yieldTick=()=>new Promise(resolve=>setTimeout(resolve,0));
 const isConstrainedXrDevice=()=>{
  const ua=globalThis.navigator?.userAgent||'';
  const mem=globalThis.navigator?.deviceMemory;
  return /Android|Mobile|PICO|Quest|Oculus|VR/i.test(ua)||(Number.isFinite(mem)&&mem<=6);
 };

 export class XRVREnvironmentRenderer{
 constructor(overlay){
  this.overlay=overlay;
  this.gl=overlay.gl;
  this.program=null;
  this.u=null;
  this.vao=null;
  this.warmupTex=null;
  this.warmupFbo=null;
  this.warmupPixel=new Uint8Array(4);
  this.fallbackTexture=null;
  this.activeTexture=null;
  this.activeId=null;
  this.loadedFaceSize=0;
  this.loadingId=null;
  this.loadingController=null;
  this.loadingPromise=null;
  this.failedIds=new Set();
  this.status='idle';
  this.error=null;
  this.viewRotMat=new Float32Array(9);
  this.maxCubeSize=this.gl.getParameter(this.gl.MAX_CUBE_MAP_TEXTURE_SIZE)||4096;
  const anisoExt=this.gl.getExtension('EXT_texture_filter_anisotropic')||this.gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
  this.anisoExt=anisoExt;
  this.maxAniso=anisoExt?Math.min(8,this.gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT)||1):1;
  this.ensureResources();
 }

 ensureResources(){
  if(this.program)return;
  const gl=this.gl;
  this.program=program(gl,vrEnvironmentVertex,vrEnvironmentFragment);
  this.overlay.programs.push(this.program);
  this.u=Object.fromEntries([
   'uInvProj','uViewRot','uEyePos','uEnvCube','uHasTexture','uGroundMode','uGrounded',
   'uTime','uYawOffset','uExposure','uFloorY','uTripodHeight','uStageCenter','uGroundTint',
   'uGroundReflectivity','uReveal','uTransitionStyle','uRiftOrigin',
   'uPortalCenter','uPortalForward','uRiftDeep','uRiftMid','uRiftHot',
   'uLensMode','uLensCenter','uLensNormal','uLensRadius','uLensOpacity',
  ].map(name=>[name,gl.getUniformLocation(this.program,name)]));
  this.vao=gl.createVertexArray();
  this.fallbackTexture=gl.createTexture();
  gl.bindTexture(gl.TEXTURE_CUBE_MAP,this.fallbackTexture);
  resetUnpackState(gl);
  const blackPixel=new Uint8Array([8,12,24,255]);
  for(const face of CUBE_FACES){
   gl.texImage2D(gl[CUBE_TARGETS[face]],0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,blackPixel);
  }
  gl.texParameteri(gl.TEXTURE_CUBE_MAP,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP,gl.TEXTURE_WRAP_R,gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_CUBE_MAP,null);
 }

 async uploadCubemapAtSize(env,faceSize,signal){
  const gl=this.gl;
  if(gl.isContextLost())throw new Error('WebGL 上下文已丢失');
  const texture=gl.createTexture();
  if(!texture)throw new Error('无法分配 VR 立方体贴图纹理');
  // The image decoder is not cancellable. Release partially uploaded faces
  // immediately on a stage switch, even if its next bitmap never resolves.
  let released=false;
  const release=()=>{
   if(!released&&!gl.isContextLost())gl.deleteTexture(texture);
   released=true;
  };
  signal.addEventListener('abort',release,{once:true});
  const rawSize=env.resources?.faces?.px?.size||4096;
  const needResize=faceSize!==rawSize;
  const bitmapOptions=needResize?{resizeWidth:faceSize,resizeHeight:faceSize,resizeQuality:'high'}:undefined;
  try{
   globalThis.__xrRecorder?.mark?.('vr-env-upload-begin',{id:env.id,faceSize,rawSize,needResize},true);
   // Stream one cubemap face at a time and yield between faces to avoid 6x CPU/GPU spikes and XR frame stalls.
   for(const face of CUBE_FACES){
    signal.throwIfAborted();
    const bytes=await loadCubemapFaceBytes(env,face,signal);
    signal.throwIfAborted();
    let bitmap=null;
    try{
     bitmap=await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}),bitmapOptions);
     signal.throwIfAborted();
     if(gl.isContextLost())throw new Error('WebGL 上下文已丢失');
     checkPendingError(gl);
     gl.activeTexture(gl.TEXTURE0);
     gl.bindTexture(gl.TEXTURE_CUBE_MAP,texture);
     gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER,null);
     resetUnpackState(gl);
     gl.texImage2D(gl[CUBE_TARGETS[face]],0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,bitmap);
     const faceErr=gl.getError();
     gl.bindTexture(gl.TEXTURE_CUBE_MAP,null);
     if(faceErr!==gl.NO_ERROR)throw new Error(`VR 贴图上传失败 (${face}: ${faceErr})`);
     globalThis.__xrRecorder?.mark?.('vr-env-face-uploaded',{id:env.id,face,faceSize,bytes:bytes.byteLength});
    }finally{
     bitmap?.close?.();
    }
    await yieldTick();
   }

   signal.throwIfAborted();
   if(gl.isContextLost())throw new Error('WebGL 上下文已丢失');
   checkPendingError(gl);
   gl.activeTexture(gl.TEXTURE0);
   gl.bindTexture(gl.TEXTURE_CUBE_MAP,texture);
   gl.texParameteri(gl.TEXTURE_CUBE_MAP,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
   gl.texParameteri(gl.TEXTURE_CUBE_MAP,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
   gl.texParameteri(gl.TEXTURE_CUBE_MAP,gl.TEXTURE_WRAP_R,gl.CLAMP_TO_EDGE);
   gl.texParameteri(gl.TEXTURE_CUBE_MAP,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
   gl.texParameteri(gl.TEXTURE_CUBE_MAP,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
   if(this.anisoExt&&this.maxAniso>1){
    gl.texParameterf(gl.TEXTURE_CUBE_MAP,this.anisoExt.TEXTURE_MAX_ANISOTROPY_EXT,this.maxAniso);
   }
   globalThis.__xrRecorder?.mark?.('vr-env-mipmap-begin',{id:env.id,faceSize},true);
   gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
   const mipErr=gl.getError();
   gl.bindTexture(gl.TEXTURE_CUBE_MAP,null);
   if(mipErr!==gl.NO_ERROR)throw new Error(`VR 立方体 Mipmap 生成失败 (${mipErr})`);
   await yieldTick();
   signal.throwIfAborted();
   globalThis.__xrRecorder?.mark?.('vr-env-verify-begin',{id:env.id,faceSize});
   this.verifyCubemapReady(texture);
   globalThis.__xrRecorder?.mark?.('vr-env-upload-done',{id:env.id,faceSize},true);
   return texture;
  }catch(error){
   if(!gl.isContextLost()){
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP,null);
    release();
   }
   throw error;
  }finally{
   signal.removeEventListener('abort',release);
  }
 }

 ensureWarmupTarget(){
  if(this.warmupFbo&&this.warmupTex)return;
  const gl=this.gl;
  const tex=gl.createTexture();
  const fbo=gl.createFramebuffer();
  if(!tex||!fbo)throw new Error('无法创建 VR 纹理验证缓冲');
  gl.bindTexture(gl.TEXTURE_2D,tex);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
  resetUnpackState(gl);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
  gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,tex,0);
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  gl.bindTexture(gl.TEXTURE_2D,null);
  this.warmupTex=tex;
  this.warmupFbo=fbo;
 }

 verifyCubemapReady(texture){
  const gl=this.gl;
  if(gl.isContextLost())throw new Error('WebGL 上下文已丢失');
  this.ensureResources();
  this.ensureWarmupTarget();
  const prevViewport=gl.getParameter(gl.VIEWPORT);
  const prevScissor=gl.isEnabled(gl.SCISSOR_TEST);
  const u=this.u,pixel=this.warmupPixel;
  let nonBlackSamples=0;
  try{
   checkPendingError(gl);
   gl.bindFramebuffer(gl.FRAMEBUFFER,this.warmupFbo);
   gl.viewport(0,0,1,1);
   gl.disable(gl.SCISSOR_TEST);
   gl.disable(gl.DEPTH_TEST);
   gl.depthMask(false);
   gl.disable(gl.CULL_FACE);
   gl.disable(gl.BLEND);
   gl.colorMask(true,true,true,true);
   gl.useProgram(this.program);
   gl.bindVertexArray(this.vao);
   gl.activeTexture(gl.TEXTURE0);
   gl.bindSampler(0,null);
   gl.bindTexture(gl.TEXTURE_CUBE_MAP,texture);
   gl.uniform1i(u.uEnvCube,0);
   gl.uniform1i(u.uHasTexture,1);
   gl.uniform1i(u.uGroundMode,GROUND_MODES.grounded);
   gl.uniform1i(u.uGrounded,0);
   gl.uniformMatrix4fv(u.uInvProj,false,IDENTITY_4);
   gl.uniform3f(u.uEyePos,0,0,0);
   gl.uniform1f(u.uTime,0);
   gl.uniform1f(u.uYawOffset,0);
   gl.uniform1f(u.uExposure,1);
   gl.uniform1f(u.uFloorY,0);
   gl.uniform1f(u.uTripodHeight,1.55);
   gl.uniform3f(u.uStageCenter,0,0,-1.4);
   gl.uniform3f(u.uGroundTint,.05,.08,.12);
   gl.uniform1f(u.uGroundReflectivity,.7);
   gl.uniform1f(u.uReveal,1);
   gl.uniform1i(u.uTransitionStyle,0);
   gl.uniform3f(u.uRiftOrigin,0,1.2,-1.2);
   gl.uniform3f(u.uPortalCenter,0,1.25,-1.25);
   gl.uniform3f(u.uPortalForward,0,0,1);
   gl.uniform3f(u.uRiftDeep,.05,.14,.42);
   gl.uniform3f(u.uRiftMid,.16,.72,1.18);
   gl.uniform3f(u.uRiftHot,.95,.96,1.32);
   gl.uniform1i(u.uLensMode,0);
   gl.uniform3f(u.uLensCenter,0,0,0);
   gl.uniform3f(u.uLensNormal,0,0,1);
   gl.uniform1f(u.uLensRadius,0);
   gl.uniform1f(u.uLensOpacity,0);
   for(const rot of WARMUP_ROTATIONS){
    gl.clearColor(0,0,0,0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniformMatrix3fv(u.uViewRot,false,rot);
    gl.drawArrays(gl.TRIANGLES,0,3);
    pixel.fill(0);
    gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
    const glErr=gl.getError();
    if(glErr!==gl.NO_ERROR||pixel[3]!==255){
     throw new Error(`VR 纹理就绪校验失败 (${glErr}, a=${pixel[3]})`);
    }
    if((pixel[0]|pixel[1]|pixel[2])>0)nonBlackSamples++;
   }
   if(nonBlackSamples===0){
    throw new Error('VR 立方体贴图采样全黑，将自动降级重试');
   }
  }finally{
   if(!gl.isContextLost()){
    gl.bindTexture(gl.TEXTURE_CUBE_MAP,null);
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    if(prevViewport)gl.viewport(prevViewport[0],prevViewport[1],prevViewport[2],prevViewport[3]);
    if(prevScissor)gl.enable(gl.SCISSOR_TEST);
    gl.bindVertexArray(this.overlay.vao);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(true);
   }
  }
 }

 async load(env,signal){
  if(!env||env.kind!=='cubemap')return null;
  if(this.activeId===env.id&&this.activeTexture)return this.activeTexture;
  if(this.loadingId===env.id&&this.loadingPromise){
   return this.awaitWithSignal(this.loadingPromise,signal);
  }
  this.loadingController?.abort();
  const controller=new AbortController();
  this.loadingController=controller;
  this.loadingId=env.id;
  this.status='loading';
  this.error=null;
  this.failedIds.delete(env.id);

  const task=(async()=>{
   try{
    // Release the previous cubemap BEFORE allocating the next one so switching VR worlds never doubles VRAM.
    if(this.activeTexture&&this.activeId!==env.id){
     const previous=this.activeTexture;
     this.activeTexture=null;
     this.activeId=null;
     this.loadedFaceSize=0;
     if(!this.gl.isContextLost())this.gl.deleteTexture(previous);
    }

    const rawSize=env.resources?.faces?.px?.size||4096;
    const capSize=isConstrainedXrDevice()?2048:4096;
    const primarySize=Math.min(rawSize,this.maxCubeSize,capSize);
    const fallbackSize=primarySize>2048?2048:primarySize>1024?1024:0;
    let actualSize=primarySize;
    let texture;
    try{
     texture=await this.uploadCubemapAtSize(env,primarySize,controller.signal);
    }catch(primaryError){
     if(controller.signal.aborted||!fallbackSize)throw primaryError;
     actualSize=fallbackSize;
     texture=await this.uploadCubemapAtSize(env,fallbackSize,controller.signal);
    }
    if(controller.signal.aborted){this.gl.deleteTexture(texture);controller.signal.throwIfAborted();}
    const previous=this.activeTexture;
    this.activeTexture=texture;
    this.activeId=env.id;
    this.loadedFaceSize=actualSize;
    if(previous&&previous!==texture&&!this.gl.isContextLost())this.gl.deleteTexture(previous);
    this.status='ready';
    return texture;
   }catch(error){
    if(!controller.signal.aborted){
     this.failedIds.add(env.id);
     this.status='error';
     this.error=error?.message||'VR 场景加载失败';
    }
    throw error;
   }finally{
    if(this.loadingController===controller){
     this.loadingController=null;
     this.loadingId=null;
     this.loadingPromise=null;
    }
   }
  })();

  this.loadingPromise=task;
  return this.awaitWithSignal(task,signal);
 }

 awaitWithSignal(promise,signal){
  if(!signal)return promise;
  if(signal.aborted)return Promise.reject(signal.reason);
  return new Promise((resolve,reject)=>{
   const onAbort=()=>reject(signal.reason);
   signal.addEventListener('abort',onAbort,{once:true});
   promise.then(
    value=>{signal.removeEventListener('abort',onAbort);resolve(value);},
    error=>{signal.removeEventListener('abort',onAbort);reject(error);}
   );
  });
 }

 releaseEnvironment(){
  this.loadingController?.abort();
  this.loadingController=null;this.loadingId=null;this.loadingPromise=null;
  if(this.activeTexture)this.gl.deleteTexture(this.activeTexture);
  this.activeTexture=null;this.activeId=null;this.loadedFaceSize=0;this.status='idle';
 }

 sync(envPayload){
  const target=envPayload?.entry?.kind==='cubemap'?envPayload.entry:
   envPayload?.preloadEntry?.kind==='cubemap'?envPayload.preloadEntry:null;
  if(!target)return;
  if(this.activeId===target.id||this.loadingId===target.id||this.failedIds.has(target.id))return;
  this.load(target).catch(()=>{});
 }

 draw(view,envPayload,time,lens=null){
  if(!envPayload||envPayload.id==='mr'||!(envPayload.reveal>.001)||!view?.projection||!view?.matrix)return;
  const invProj=invert4(view.projection);
  if(!invProj)return;
  this.ensureResources();
  const gl=this.gl,u=this.u,m=view.matrix;
  const hasTexture=envPayload.kind==='cubemap'&&this.activeId===envPayload.id&&!!this.activeTexture;
  const groundMode=GROUND_MODES[envPayload.ground]??0;
  const transitionStyle=TRANSITION_MODES[envPayload.transition]??0;
  const r=this.viewRotMat;
  r[0]=m[0];r[1]=m[1];r[2]=m[2];
  r[3]=m[4];r[4]=m[5];r[5]=m[6];
  r[6]=m[8];r[7]=m[9];r[8]=m[10];

  gl.disable(gl.DEPTH_TEST);
  gl.depthMask(false);
  gl.disable(gl.CULL_FACE);
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);

  gl.useProgram(this.program);
  gl.bindVertexArray(this.vao);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindSampler(0,null);
  gl.bindTexture(gl.TEXTURE_CUBE_MAP,hasTexture?this.activeTexture:this.fallbackTexture);
  gl.uniform1i(u.uEnvCube,0);
  gl.uniform1i(u.uHasTexture,hasTexture?1:0);
  gl.uniform1i(u.uGroundMode,groundMode);
  gl.uniform1i(u.uGrounded,envPayload.grounded!==false?1:0);
  gl.uniformMatrix4fv(u.uInvProj,false,invProj);
  gl.uniformMatrix3fv(u.uViewRot,false,r);
  gl.uniform3f(u.uEyePos,m[12],m[13],m[14]);
  gl.uniform1f(u.uTime,(time??0)/1000);
  gl.uniform1f(u.uYawOffset,(envPayload.yawOffset??0)+(envPayload.yaw??0));
  gl.uniform1f(u.uExposure,envPayload.exposure??1);
  gl.uniform1f(u.uFloorY,envPayload.floorY??0);
  gl.uniform1f(u.uTripodHeight,envPayload.tripodHeight??1.55);
  gl.uniform3fv(u.uStageCenter,envPayload.stageCenter??[0,0,-1.4]);
  gl.uniform3fv(u.uGroundTint,envPayload.groundTint??[.05,.08,.12]);
  gl.uniform1f(u.uGroundReflectivity,envPayload.groundReflectivity??.7);
  gl.uniform1f(u.uReveal,Math.max(0,Math.min(1,envPayload.reveal)));
  gl.uniform1i(u.uTransitionStyle,transitionStyle);
  gl.uniform3fv(u.uRiftOrigin,envPayload.origin??[0,1.2,-1.2]);
  gl.uniform3fv(u.uPortalCenter,envPayload.portalCenter??[0,1.25,-1.25]);
  gl.uniform3fv(u.uPortalForward,envPayload.portalForward??[0,0,1]);
  gl.uniform3fv(u.uRiftDeep,envPayload.riftColors?.deep??[.05,.14,.42]);
  gl.uniform3fv(u.uRiftMid,envPayload.riftColors?.mid??[.16,.72,1.18]);
  gl.uniform3fv(u.uRiftHot,envPayload.riftColors?.hot??[.95,.96,1.32]);
  const lensActive=!!(lens&&lens.mode>0&&lens.radius>1e-4&&(lens.opacity??1)>1e-3&&lens.center&&lens.normal);
  gl.uniform1i(u.uLensMode,lensActive?lens.mode:0);
  if(lensActive){
   gl.uniform3f(u.uLensCenter,lens.center[0],lens.center[1],lens.center[2]);
   gl.uniform3f(u.uLensNormal,lens.normal[0],lens.normal[1],lens.normal[2]);
   gl.uniform1f(u.uLensRadius,lens.radius);
   gl.uniform1f(u.uLensOpacity,Math.max(0,Math.min(1,lens.opacity??1)));
  }else{
   gl.uniform3f(u.uLensCenter,0,0,0);
   gl.uniform3f(u.uLensNormal,0,0,1);
   gl.uniform1f(u.uLensRadius,0);
   gl.uniform1f(u.uLensOpacity,0);
  }
  gl.drawArrays(gl.TRIANGLES,0,3);

  gl.bindTexture(gl.TEXTURE_CUBE_MAP,null);
  gl.bindVertexArray(this.overlay.vao);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.CULL_FACE);
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
  gl.depthFunc(gl.LESS);
  gl.depthMask(true);
 }

 dispose(){
  this.loadingController?.abort();
  this.loadingController=null;
  if(this.activeTexture)this.gl.deleteTexture(this.activeTexture);
  if(this.fallbackTexture)this.gl.deleteTexture(this.fallbackTexture);
  if(this.warmupTex)this.gl.deleteTexture(this.warmupTex);
  if(this.warmupFbo)this.gl.deleteFramebuffer(this.warmupFbo);
  if(this.vao)this.gl.deleteVertexArray(this.vao);
  this.activeTexture=null;
  this.fallbackTexture=null;
  this.warmupTex=null;
  this.warmupFbo=null;
  this.loadedFaceSize=0;
  this.vao=null;
 }
}
