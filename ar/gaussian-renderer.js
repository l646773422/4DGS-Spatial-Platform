import {capacityRows,velocityRows} from './sequence-layout.js';
import {resetUnpackState,checkPendingError,gpuError} from './spatial/gl-state.js';
// FTC renderer for the SDK's WebGL2 context: never resize or clear camera color.
import {multiply} from './gl-renderer.js';
import {yieldToBrowser} from './task-scheduler.js';
import {FX_MODE_ASCEND,FX_MODE_GATHER,FX_MODE_SPREAD,gaussianEffectShader,spreadRevealShader,xrayLensShader} from './gaussian-effects.js';
import {AnchorMlpGpuEngine,ANCHOR_POS_WIDTH,ANCHOR_FEAT_WIDTH,SPLAT_WIDTH,WEIGHT_WIDTH,WEIGHT_HEIGHT} from './anchor-mlp-gpu.js';

const ZERO3=[0,0,0],ZERO4=[0,0,0,0],NEUTRAL=[1,1,1],IDENTITY=new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);
export const spreadPointPixels=height=>Math.max(2.2,Math.min(5.5,height*.0028));

export function viewSpaceSpread(view,spread){
 if(!spread||!(spread.progress<1)||!(spread.radius>0))return null;
 const [cx,cy,cz]=spread.center,[ux,uy,uz]=spread.up??[0,1,0];
 const vx=view[0]*cx+view[4]*cy+view[8]*cz+view[12];
 const vy=view[1]*cx+view[5]*cy+view[9]*cz+view[13];
 const vz=view[2]*cx+view[6]*cy+view[10]*cz+view[14];
 const vux=view[0]*ux+view[4]*uy+view[8]*uz;
 const vuy=view[1]*ux+view[5]*uy+view[9]*uz;
 const vuz=view[2]*ux+view[6]*uy+view[10]*uz;
 const len=Math.hypot(vux,vuy,vuz)||1;
 const radius=Math.max(.05,spread.radius);
 return {progress:Math.max(0,Math.min(1,spread.progress)),center:[vx,vy,vz],up:[vux/len,vuy/len,vuz/len],radius,ripple:spread.ripple??Math.min(.18,radius*.045)};
}

export function viewSpaceLens(view,lens){
 if(!lens||!(lens.mode>=1&&lens.mode<=3)||!(lens.radius>0))return null;
 const [cx,cy,cz]=lens.center,[nx,ny,nz]=lens.normal;
 const vx=view[0]*cx+view[4]*cy+view[8]*cz+view[12];
 const vy=view[1]*cx+view[5]*cy+view[9]*cz+view[13];
 const vz=view[2]*cx+view[6]*cy+view[10]*cz+view[14];
 const vnx=view[0]*nx+view[4]*ny+view[8]*nz;
 const vny=view[1]*nx+view[5]*ny+view[9]*nz;
 const vnz=view[2]*nx+view[6]*ny+view[10]*nz;
 const len=Math.hypot(vnx,vny,vnz)||1;
 return {mode:lens.mode,center:[vx,vy,vz],normal:[vnx/len,vny/len,vnz/len],radius:lens.radius,clock:lens.clock??0};
}
export const gaussianVertex=`#version 300 es
precision highp float;precision highp int;
precision highp usampler2D;
layout(location=0) in uint aId;
#ifdef STATIC_INSTANCES
layout(location=1) in uint aObject;
uniform sampler2D uObjectPoses;
uniform vec4 uObjectGrade;
#else
uniform vec4 uMirrorPlane;
uniform float uMirrorScale;
#ifdef CORE_STAMP
uniform float uOpacity;
#endif
uniform float uRevealHeight;
uniform vec3 uRevealUp,uRevealPivot;
uniform float uAshProgress,uAshHeight;
uniform vec3 uAshOrigin,uAshWind,uAshUp;
uniform usampler2D uSplatState;
uniform int uSplatStateEnabled;
uniform vec4 uSplatSelectColor,uSplatLockColor;
uniform int uInspectVizMode;
uniform float uInspectPointSize,uInspectXrayBoost;
#ifdef PICK_ID
flat out uint vSplatId;
#endif
#endif
uniform float uRevealProgress;
#ifdef SOG_QUANTIZED
uniform usampler2D uSogMeans,uSogQuat,uSogScale,uSogSh0,uSogShN;
uniform sampler2D uSogLut;
uniform vec3 uSogMeansMin,uSogMeansMax;
uniform int uSogQuatEncoding,uSogFlags;
#elif defined(CHUNK_4DV)
uniform usampler2D u4dvPacked,u4dvSh;
uniform sampler2D u4dvChunks;
#else
uniform sampler2D uPosOpa,uVelGate,uQuat,uScaleSigma,uColorCenter,uFloatSH;
#endif
uniform mat4 uModelView,uProjection,uModel;
uniform vec3 uEye,uEyeWorld;uniform vec2 uSize;uniform float uTime,uNearClamp,uMinAlpha,uCutoff;uniform vec4 uPruneScore;uniform int uSHCoeffs,uSHStride,uAntialiased;
uniform int uFusionMode,uFusionOutputSdr;
uniform float uStageGroundY,uFusionExposure;
uniform vec3 uWhiteBalance,uBlackLevelLift,uFogColor;
uniform vec4 uFogParams,uGroundBounce;
uniform float uStageShadowStrength,uStageShadowOcclusion;
uniform int uStageFlipbookActive;
uniform sampler2D uStageFlipbookTex;
uniform vec4 uStageFlipbookParams,uStageFlipbookBounds;
uniform mat4 uStageInvMatrix;
uniform vec3 uTargetSH9[9],uStudioBaseSH9[9];
uniform vec4 uRelightParams,uActorWorldBounds;
out vec2 vUV;out vec4 vColor;out float vSupport;
#ifdef FUSION_MRT
out vec4 vNormalDepth;
#endif
#ifdef ACTOR_SHADOW_CASTER
out vec2 vShadowData;
#endif
vec3 evalIrradianceSH9(vec3 sh[9],vec3 n){
 return max(vec3(.02),
  sh[0]
  +sh[1]*n.y+sh[2]*n.z+sh[3]*n.x
  +sh[4]*(n.x*n.y)+sh[5]*(n.y*n.z)
  +sh[6]*(3.*n.z*n.z-1.)+sh[7]*(n.x*n.z)
  +sh[8]*(n.x*n.x-n.y*n.y));
}
vec3 srgbToLinearExact(vec3 c){
 vec3 cl=max(c,vec3(0.));
 return mix(pow((cl+.055)/1.055,vec3(2.4)),cl/12.92,lessThanEqual(cl,vec3(.04045)));
}
vec3 linearToSrgbExact(vec3 c){
 vec3 cl=max(c,vec3(0.));
 return mix(1.055*pow(cl,vec3(1./2.4))-.055,12.92*cl,lessThanEqual(cl,vec3(.0031308)));
}
vec3 acesFilmInline(vec3 x){
 vec3 c=max(x,vec3(0.));
 return clamp((c*(2.51*c+.03))/(c*(2.43*c+.59)+.14),0.,1.);
}
mat3 axes(vec4 q){
 float w=q.x,x=q.y,y=q.z,z=q.w;
 return mat3(1.-2.*(y*y+z*z),2.*(x*y+w*z),2.*(x*z-w*y),
  2.*(x*y-w*z),1.-2.*(x*x+z*z),2.*(y*z+w*x),
  2.*(x*z+w*y),2.*(y*z-w*x),1.-2.*(x*x+y*y));
}
#ifdef SOG_QUANTIZED
vec4 decodeSogQuat(uvec4 qm){
 if(uSogQuatEncoding==0){
  vec3 ax=(vec3(qm.xyz)-128.)/127.;
  float d=length(ax),n=d*1.57079632679;
  float k=d>1e-6?sin(n)/d:1.57079632679;
  return normalize(vec4(cos(n),ax*k));
 }
 vec3 t=(vec3(qm.xyz)/255.-.5)*1.41421356237;
 float d=sqrt(max(0.,1.-dot(t,t)));
 int m=int(qm.w)-252;
 vec4 q=m==0?vec4(d,t.x,t.y,t.z):m==1?vec4(t.x,d,t.y,t.z):m==2?vec4(t.x,t.y,d,t.z):vec4(t.x,t.y,t.z,d);
 return normalize(q);
}
uvec4 sogShTexel(int base,int off){
 int a=base+off;
 return texelFetch(uSogShN,ivec2(a&1023,a>>10),0);
}
vec3 sogShColor(uint r,uint g,uint b){
 return vec3(
  texelFetch(uSogLut,ivec2(int(r),0),0).b,
  texelFetch(uSogLut,ivec2(int(g),0),0).b,
  texelFetch(uSogLut,ivec2(int(b),0),0).b
 );
}
vec3 shadingSog(vec3 d,int shLabel,int coeffs){
 if(coeffs<=0)return vec3(0.);
 float x=d.x,y=d.y,z=d.z;
 int base=shLabel*uSHStride;
 uvec4 t0=sogShTexel(base,0),t1=sogShTexel(base,1),t2=sogShTexel(base,2);
 vec3 s0=sogShColor(t0.r,t0.g,t0.b),s1=sogShColor(t0.a,t1.r,t1.g),s2=sogShColor(t1.b,t1.a,t2.r);
 vec3 c=.4886025119*(-s0*y+s1*z-s2*x);
 if(coeffs>=8){
  vec3 s3=sogShColor(t2.g,t2.b,t2.a);
  uvec4 t3=sogShTexel(base,3),t4=sogShTexel(base,4),t5=sogShTexel(base,5);
  vec3 s4=sogShColor(t3.r,t3.g,t3.b),s5=sogShColor(t3.a,t4.r,t4.g),s6=sogShColor(t4.b,t4.a,t5.r),s7=sogShColor(t5.g,t5.b,t5.a);
  c+=1.0925484306*s3*x*y-1.0925484306*s4*y*z
   +.3153915653*s5*(2.*z*z-x*x-y*y)-1.0925484306*s6*x*z+.5462742153*s7*(x*x-y*y);
 }
 if(coeffs>=15){
  uvec4 t6=sogShTexel(base,6),t7=sogShTexel(base,7),t8=sogShTexel(base,8);
  uvec4 t9=sogShTexel(base,9),t10=sogShTexel(base,10),t11=sogShTexel(base,11);
  vec3 s8=sogShColor(t6.r,t6.g,t6.b),s9=sogShColor(t6.a,t7.r,t7.g),s10=sogShColor(t7.b,t7.a,t8.r),s11=sogShColor(t8.g,t8.b,t8.a);
  vec3 s12=sogShColor(t9.r,t9.g,t9.b),s13=sogShColor(t9.a,t10.r,t10.g),s14=sogShColor(t10.b,t10.a,t11.r);
  c+=-.5900435899*s8*y*(3.*x*x-y*y)+2.8906114426*s9*x*y*z
   -.4570457995*s10*y*(4.*z*z-x*x-y*y)+.3731763326*s11*z*(2.*z*z-3.*x*x-3.*y*y)
   -.4570457995*s12*x*(4.*z*z-x*x-y*y)+1.4453057213*s13*z*(x*x-y*y)
   -.5900435899*s14*x*(x*x-3.*y*y);
 }
 return c;
}
#elif defined(CHUNK_4DV)
vec3 unpack4dv3(uint b){
 return vec3(float(b>>21u)/2047.,float((b>>11u)&1023u)/1023.,float(b&2047u)/2047.);
}
vec4 decode4dvQuat(uint b){
 vec3 s=(vec3(float((b>>20u)&1023u),float((b>>10u)&1023u),float(b&1023u))/1023.-.5)*1.41421356237;
 float m=sqrt(max(0.,1.-dot(s,s)));
 uint k=b>>30u;
 if(k==0u)return vec4(m,s);
 if(k==1u)return vec4(s.x,m,s.yz);
 if(k==2u)return vec4(s.xy,m,s.z);
 return vec4(s,m);
}
uvec4 sh4dvTexel(int base,int off){
 int a=base+off;
 return texelFetch(u4dvSh,ivec2(a&1023,a>>10),0);
}
vec3 sh4dvColor(uint r,uint g,uint b,float lo,float sc){
 return vec3(lo)+vec3(float(r),float(g),float(b))*sc;
}
vec3 shading4dv(vec3 d,int base,int coeffs,float lo,float hi){
 if(coeffs<=0)return vec3(0.);
 float x=d.x,y=d.y,z=d.z,sc=(hi-lo)/255.;
 uvec4 t0=sh4dvTexel(base,0),t1=sh4dvTexel(base,1),t2=sh4dvTexel(base,2);
 vec3 s0=sh4dvColor(t0.r,t0.g,t0.b,lo,sc),s1=sh4dvColor(t0.a,t1.r,t1.g,lo,sc),s2=sh4dvColor(t1.b,t1.a,t2.r,lo,sc);
 vec3 c=.4886025119*(-s0*y+s1*z-s2*x);
 if(coeffs>=8){
  vec3 s3=sh4dvColor(t2.g,t2.b,t2.a,lo,sc);
  uvec4 t3=sh4dvTexel(base,3),t4=sh4dvTexel(base,4),t5=sh4dvTexel(base,5);
  vec3 s4=sh4dvColor(t3.r,t3.g,t3.b,lo,sc),s5=sh4dvColor(t3.a,t4.r,t4.g,lo,sc),s6=sh4dvColor(t4.b,t4.a,t5.r,lo,sc),s7=sh4dvColor(t5.g,t5.b,t5.a,lo,sc);
  c+=1.0925484306*s3*x*y-1.0925484306*s4*y*z
   +.3153915653*s5*(2.*z*z-x*x-y*y)-1.0925484306*s6*x*z+.5462742153*s7*(x*x-y*y);
 }
 if(coeffs>=15){
  uvec4 t6=sh4dvTexel(base,6),t7=sh4dvTexel(base,7),t8=sh4dvTexel(base,8);
  uvec4 t9=sh4dvTexel(base,9),t10=sh4dvTexel(base,10),t11=sh4dvTexel(base,11);
  vec3 s8=sh4dvColor(t6.r,t6.g,t6.b,lo,sc),s9=sh4dvColor(t6.a,t7.r,t7.g,lo,sc),s10=sh4dvColor(t7.b,t7.a,t8.r,lo,sc),s11=sh4dvColor(t8.g,t8.b,t8.a,lo,sc);
  vec3 s12=sh4dvColor(t9.r,t9.g,t9.b,lo,sc),s13=sh4dvColor(t9.a,t10.r,t10.g,lo,sc),s14=sh4dvColor(t10.b,t10.a,t11.r,lo,sc);
  c+=-.5900435899*s8*y*(3.*x*x-y*y)+2.8906114426*s9*x*y*z
   -.4570457995*s10*y*(4.*z*z-x*x-y*y)+.3731763326*s11*z*(2.*z*z-3.*x*x-3.*y*y)
   -.4570457995*s12*x*(4.*z*z-x*x-y*y)+1.4453057213*s13*z*(x*x-y*y)
   -.5900435899*s14*x*(x*x-3.*y*y);
 }
 return c;
}
#else
float coefficient(int component){
 int address=int(aId)*uSHStride+component/4;
 return texelFetch(uFloatSH,ivec2(address%1024,address/1024),0)[component%4];
}
vec3 sh(int k){return vec3(coefficient(3*k),coefficient(3*k+1),coefficient(3*k+2));}
vec3 shading(vec3 d,int coeffs){
 float x=d.x,y=d.y,z=d.z;
 vec3 c=.4886025119*(-sh(0)*y+sh(1)*z-sh(2)*x);
 if(coeffs>=8)c+=1.0925484306*sh(3)*x*y-1.0925484306*sh(4)*y*z
  +.3153915653*sh(5)*(2.*z*z-x*x-y*y)-1.0925484306*sh(6)*x*z+.5462742153*sh(7)*(x*x-y*y);
 if(coeffs>=15)c+=-.5900435899*sh(8)*y*(3.*x*x-y*y)+2.8906114426*sh(9)*x*y*z
  -.4570457995*sh(10)*y*(4.*z*z-x*x-y*y)+.3731763326*sh(11)*z*(2.*z*z-3.*x*x-3.*y*y)
  -.4570457995*sh(12)*x*(4.*z*z-x*x-y*y)+1.4453057213*sh(13)*z*(x*x-y*y)
  -.5900435899*sh(14)*x*(x*x-3.*y*y);
 return c;
}
#endif
bool outsideSide(float limit,float center,float w,vec3 row,vec3 rowW,mat3 axes,float support){
 if(abs(center)<=limit)return false;
 vec3 plane=limit*rowW-sign(center)*row;
 return (abs(center)-limit)*w>support*length(plane*axes);
}
float revealAlpha(float height){
 height=clamp(height,0.,1.);
 return smoothstep(height,height+.12,uRevealProgress*1.12);
}
${xrayLensShader}
${spreadRevealShader}
#ifndef STATIC_INSTANCES
void applyAsh(inout vec3 pos,inout vec3 scale,inout float alpha,out vec2 ashColor){
 ashColor=vec2(0.);
 uint hash=splatHash(aId);
 vec4 seed=vec4(uvec4(hash,hash>>8u,hash>>16u,hash>>24u)&255u)/255.;
 float distanceFromOrigin=length(pos-uAshOrigin)/uAshHeight;
 // Stagger the radial front so nearby splats break apart at different times.
 float arrival=.57*clamp((distanceFromOrigin+.08*(seed.x-.5))/1.45,0.,1.);
 float age=uAshProgress-arrival;
 if(age<=0.)return;
 alpha*=1.-smoothstep(mix(.12,.23,seed.z),mix(.27,.42,seed.z),age);
 if(alpha<1./255.)return;
 float detached=smoothstep(0.,mix(.055,.1,seed.y),age);
 float grainSize=uAshHeight*mix(.0017,.006,seed.y);
 scale=mix(scale,min(scale*mix(.35,.8,seed.y),vec3(grainSize)),detached);
 ashColor=vec2(detached,mix(.24,.66,seed.w));
 vec3 scatter=cross(uAshUp,uAshWind)*mix(-.75,.75,seed.z);
 vec3 drift=uAshWind*mix(.65,1.65,seed.y)+uAshUp*mix(.05,.75,seed.w)+scatter;
 pos+=uAshHeight*age*(.5+2.*age)*detached*drift;
}
${gaussianEffectShader}
#endif
void main(){
 vUV=vec2(0.);vColor=vec4(0.);vSupport=1.;gl_Position=vec4(2.,2.,2.,1.);
#ifdef FUSION_MRT
 vNormalDepth=vec4(0.,1.,0.,1.);
#endif
#ifdef ACTOR_SHADOW_CASTER
 vShadowData=vec2(0.);
#endif
#if !defined(STATIC_INSTANCES) && defined(PICK_ID)
 vSplatId=0u;
#endif
 ivec2 uv=ivec2(int(aId%1024u),int(aId/1024u));
#ifndef STATIC_INSTANCES
 uint splatState=0u;
 if(uSplatStateEnabled!=0){
  splatState=texelFetch(uSplatState,uv,0).r;
  if((splatState&12u)!=0u){gl_Position=vec4(0.,0.,2.,1.);return;}
 }
#endif
#ifdef SOG_QUANTIZED
 uvec4 c0=texelFetch(uSogSh0,uv,0);
 float alpha=texelFetch(uSogLut,ivec2(int(c0.w),0),0).a;
 if(alpha<1./255.)return;
 uvec4 ml=texelFetch(uSogMeans,uv,0),sc=texelFetch(uSogScale,uv,0);
 vec3 vPos=mix(uSogMeansMin,uSogMeansMax,vec3(ml.xyz)/65535.);
 vec3 pos=sign(vPos)*(exp(abs(vPos))-1.);
 vec4 ss=vec4(
  texelFetch(uSogLut,ivec2(int(sc.x),0),0).r,
  texelFetch(uSogLut,ivec2(int(sc.y),0),0).r,
  texelFetch(uSogLut,ivec2(int(sc.z),0),0).r,
  0.
 );
 vec4 cc=vec4(
  texelFetch(uSogLut,ivec2(int(c0.x),0),0).g,
  texelFetch(uSogLut,ivec2(int(c0.y),0),0).g,
  texelFetch(uSogLut,ivec2(int(c0.z),0),0).g,
  0.
 );
 vec3 eye=uEye;
 if(uRevealProgress<1.)alpha*=revealAlpha(dot(pos-uRevealPivot,uRevealUp)/uRevealHeight);
 vec2 ashColor=vec2(0.);
 if(uAshProgress>0.&&alpha>=1./255.)applyAsh(pos,ss.xyz,alpha,ashColor);
 vec4 effectTint=vec4(0.);
 vec2 bowTurn=vec2(1.,0.);
 if(uTouchCount>0)brushHem(pos);
 if(uFxMode!=0&&alpha>=1./255.)applyActorEffect(pos,ss.xyz,alpha,effectTint,bowTurn,cc.rgb);
 mat4 modelView=uModelView;
#elif defined(CHUNK_4DV)
 uint chunkId=aId>>8u;
 ivec2 cuv=ivec2(int(chunkId&255u)*5,int(chunkId>>8u));
 vec4 c0=texelFetch(u4dvChunks,cuv,0),c1=texelFetch(u4dvChunks,cuv+ivec2(1,0),0);
 vec4 c2=texelFetch(u4dvChunks,cuv+ivec2(2,0),0),c3=texelFetch(u4dvChunks,cuv+ivec2(3,0),0),c4=texelFetch(u4dvChunks,cuv+ivec2(4,0),0);
 uvec4 pk=texelFetch(u4dvPacked,uv,0);
 float alpha=float(pk.w&255u)/255.;
 if(alpha<1./255.)return;
 vec3 pos=mix(c0.xyz,vec3(c0.w,c1.xy),unpack4dv3(pk.x));
 vec4 ss=vec4(exp(mix(vec3(c1.zw,c2.x),c2.yzw,unpack4dv3(pk.z))),0.);
 vec3 rawCol=vec3(float(pk.w>>24u),float((pk.w>>16u)&255u),float((pk.w>>8u)&255u))/255.;
 vec4 cc=vec4(mix(c3.xyz,vec3(c3.w,c4.xy),rawCol),0.);
 vec3 eye=uEye;
 if(uRevealProgress<1.)alpha*=revealAlpha(dot(pos-uRevealPivot,uRevealUp)/uRevealHeight);
 vec2 ashColor=vec2(0.);
 if(uAshProgress>0.&&alpha>=1./255.)applyAsh(pos,ss.xyz,alpha,ashColor);
 vec4 effectTint=vec4(0.);
 vec2 bowTurn=vec2(1.,0.);
 if(uTouchCount>0)brushHem(pos);
 if(uFxMode!=0&&alpha>=1./255.)applyActorEffect(pos,ss.xyz,alpha,effectTint,bowTurn,cc.rgb);
 mat4 modelView=uModelView;
#elif defined(ANCHOR_COLOR_ALPHA)
 vec4 cc=texelFetch(uColorCenter,uv,0);
 float alpha=cc.a;
 if(alpha<1./255.)return;
 vec4 po=texelFetch(uPosOpa,uv,0),ss=texelFetch(uScaleSigma,uv,0);
 vec3 pos=po.xyz,eye=uEye;
 if(uRevealProgress<1.)alpha*=revealAlpha(dot(pos-uRevealPivot,uRevealUp)/uRevealHeight);
 vec2 ashColor=vec2(0.);
 if(uAshProgress>0.&&alpha>=1./255.)applyAsh(pos,ss.xyz,alpha,ashColor);
 vec4 effectTint=vec4(0.);
 vec2 bowTurn=vec2(1.,0.);
 if(uTouchCount>0)brushHem(pos);
 if(uFxMode!=0&&alpha>=1./255.)applyActorEffect(pos,ss.xyz,alpha,effectTint,bowTurn,cc.rgb);
 mat4 modelView=uModelView;
#else
 vec4 po=texelFetch(uPosOpa,uv,0),ss=texelFetch(uScaleSigma,uv,0),cc=texelFetch(uColorCenter,uv,0);
#ifdef STATIC_INSTANCES
 int obj=int(aObject);
 mat4 modelView=mat4(texelFetch(uObjectPoses,ivec2(0,obj),0),texelFetch(uObjectPoses,ivec2(1,obj),0),texelFetch(uObjectPoses,ivec2(2,obj),0),texelFetch(uObjectPoses,ivec2(3,obj),0));
 vec4 eyeData=texelFetch(uObjectPoses,ivec2(4,obj),0);
 vec3 eye=eyeData.xyz,pos=po.xyz;
 float alpha=po.w;
 if(eyeData.w<0.)alpha*=texelFetch(uObjectPoses,ivec2(5,obj),0).x;
 if(uRevealProgress<1.&&eyeData.w>0.){
  vec4 revealAxis=texelFetch(uObjectPoses,ivec2(5,obj),0);
  alpha*=revealAlpha(dot(vec4(pos,1.),revealAxis));
 }
#else
 vec4 vg=texelFetch(uVelGate,uv,0);
 float dt=uTime-cc.w,pulse=ss.w>0.?exp(-.5*(dt/ss.w)*(dt/ss.w)):(dt==0.?1.:0.);
 float alpha=po.w*mix(pulse,1.,clamp(vg.w,0.,1.));
 vec3 pos=po.xyz+vg.xyz*dt,eye=uEye;
 if(uRevealProgress<1.)alpha*=revealAlpha(dot(pos-uRevealPivot,uRevealUp)/uRevealHeight);
 vec2 ashColor=vec2(0.);
 if(uAshProgress>0.&&alpha>=1./255.)applyAsh(pos,ss.xyz,alpha,ashColor);
 vec4 effectTint=vec4(0.);
 vec2 bowTurn=vec2(1.,0.);
 if(uTouchCount>0)brushHem(pos);
 if(uFxMode!=0&&alpha>=1./255.)applyActorEffect(pos,ss.xyz,alpha,effectTint,bowTurn,cc.rgb);
 mat4 modelView=uModelView;
#endif
#endif
 float cut=max(1./255.,uCutoff);
 if(alpha<max(cut,uMinAlpha))return;
 if(uPruneScore.x>0.){
  float sMax=max(ss.x,max(ss.y,ss.z));
  if(uPruneScore.y>0.&&sMax>uPruneScore.y)return;
  if(uPruneScore.z>0.&&sMax>uPruneScore.z&&alpha<.35)return;
  float rEff=sqrt(max(0.,(ss.x*ss.y+ss.y*ss.z+ss.z*ss.x)/3.));
  float rCap=uPruneScore.w>0.?min(rEff,uPruneScore.w):rEff;
  if(alpha*sqrt(rCap)<uPruneScore.x)return;
 }
#ifndef STATIC_INSTANCES
#if defined(SUN_SHADOW) || defined(ACTOR_SHADOW_CASTER)
#ifdef ACTOR_SHADOW_AO
 if(((uModel*vec4(pos,1.)).y-uStageGroundY)>=.55)return;
#endif
 ss.xyz*=uMirrorScale;
#else
 if(uMirrorScale>0.){
  if(dot(uMirrorPlane,vec4(pos,1.))<.01)return;
  ss.xyz*=2.65;
  alpha*=uMirrorScale;
 }
#endif
#endif
 vec4 p=modelView*vec4(pos,1.);
 vec4 lensTint=vec4(0.);
 float spreadGaussianReveal=1.,spreadPointScale=1.;
#ifdef STATIC_INSTANCES
 if(eyeData.w!=0.){
  vec4 clipPlane=texelFetch(uObjectPoses,ivec2(6,obj),0);
  float clipDist=dot(p.xyz,clipPlane.xyz)+clipPlane.w;
  if(clipDist<0.)return;
  vec4 clipStyle=texelFetch(uObjectPoses,ivec2(7,obj),0);
  if(clipStyle.w>0.&&clipDist<clipStyle.w){
   float seam=1.-smoothstep(0.,clipStyle.w,clipDist);
   lensTint=vec4(clipStyle.rgb,seam*.88);
  }
  if(eyeData.w>0.&&uSpreadProgress<1.)applySpreadView(p.xyz,alpha,spreadGaussianReveal,spreadPointScale);
  if(uLensMode>0){
   vec4 xrayTint=vec4(0.);
   applyXRayLensView(p.xyz,ss.xyz,alpha,xrayTint,max(1e-5,length(modelView[0].xyz)));
   if(xrayTint.a>0.)lensTint=vec4(mix(lensTint.rgb,xrayTint.rgb,xrayTint.a),max(lensTint.a,xrayTint.a));
  }
 }
#else
 if(uSpreadProgress<1.)applySpreadView(p.xyz,alpha,spreadGaussianReveal,spreadPointScale);
 if(uLensMode>0)applyXRayLensView(p.xyz,ss.xyz,alpha,lensTint,max(1e-5,length(modelView[0].xyz)));
#endif
 if(alpha<1./255.)return;
#ifdef CORE_STAMP
 // Coverage only decreases in the EWA antialiasing correction below.
 if(alpha*uOpacity<.56)return;
#endif
 vec4 clip=uProjection*p;
 if(p.z>=-.01||!(clip.w>0.)||abs(clip.z)>clip.w)return;
 vec2 center=clip.xy/clip.w;
#ifdef SOG_QUANTIZED
 uvec4 qm=texelFetch(uSogQuat,uv,0);
 mat3 r=axes(decodeSogQuat(qm));
#elif defined(CHUNK_4DV)
 mat3 r=axes(decode4dvQuat(pk.y));
#else
 mat3 r=axes(texelFetch(uQuat,uv,0));
#endif
#ifndef STATIC_INSTANCES
 if(bowTurn.y!=0.)r=bowCovariance(r,bowTurn);
#endif
 mat3 covarianceAxes=mat3(modelView)*r*mat3(ss.x,0.,0.,0.,ss.y,0.,0.,0.,ss.z);
 // Derivative of calibrated clip.xy/clip.w. This preserves off-center SDK
 // principal points and unequal x/y focal lengths, in portrait and landscape.
 vec3 rowX=vec3(uProjection[0][0],uProjection[1][0],uProjection[2][0]);
 vec3 rowY=vec3(uProjection[0][1],uProjection[1][1],uProjection[2][1]);
 vec3 rowW=vec3(uProjection[0][3],uProjection[1][3],uProjection[2][3]);
 float support=sqrt(max(0.,log(alpha/cut)));
 vec2 limit=1.+2.*sqrt(.6)*support/uSize;
 // The 3D footprint can cross a side plane even when its center is outside.
 if(outsideSide(limit.x,center.x,clip.w,rowX,rowW,covarianceAxes,sqrt(2.)*support)||
    outsideSide(limit.y,center.y,clip.w,rowY,rowW,covarianceAxes,sqrt(2.)*support))return;
 // Keep the perspective derivative bounded for partially visible splats.
 vec2 jacobianCenter=clamp(center,vec2(-1.3),vec2(1.3));
 vec3 jx=(rowX-jacobianCenter.x*rowW)*(.5*uSize.x/clip.w);
 vec3 jy=(rowY-jacobianCenter.y*rowW)*(.5*uSize.y/clip.w);
 vec3 px=vec3(dot(jx,covarianceAxes[0]),dot(jx,covarianceAxes[1]),dot(jx,covarianceAxes[2]));
 vec3 py=vec3(dot(jy,covarianceAxes[0]),dot(jy,covarianceAxes[1]),dot(jy,covarianceAxes[2]));
 float px2=dot(px,px),py2=dot(py,py);
 float a=px2+.3,b=dot(px,py),c=py2+.3;
 float mid=(a+c)*.5,gap=length(vec2((a-c)*.5,b)),l1=mid+gap;
 vec3 area=cross(px,py);float detRaw=dot(area,area);
 float determinant=detRaw+.3*(px2+py2)+.09;
 float l2=max(.3,determinant/l1);
 if(uAntialiased!=0){
  alpha*=sqrt(max(0.,detRaw/determinant));
  if(alpha<cut)return;
  support=sqrt(max(0.,log(alpha/cut)));
 }
#ifdef CORE_STAMP
 // The stable threshold is always >= .56. Bound fragment work to its
 // ellipse, keeping one rounding margin and retaining the original Jacobian.
 if(alpha*uOpacity<.56)return;
 if(spreadGaussianReveal==1.)support=min(support,sqrt(log(alpha*uOpacity/.559)));
#endif
 vec2 basis=abs(b)>1e-6?normalize(vec2(b,l1-a)):(a>=c?vec2(1.,0.):vec2(0.,1.));
 vec2 axis1=basis*sqrt(2.*l1),axis2=vec2(-basis.y,basis.x)*sqrt(2.*l2);
 if(uNearClamp>0.){
  float splatRadPx=max(length(axis1),length(axis2))*support;
  float maxRadPx=uNearClamp*max(uSize.x,uSize.y);
  if(splatRadPx>maxRadPx){
   float over=splatRadPx/maxRadPx;
   // Fade low-opacity near-camera veils smoothly; only clamp opaque foreground splats
   // without dropping them unless they explode past 3x the screen-radius cap.
   if(alpha<.35){
    if(over>2.2)return;
    alpha*=smoothstep(2.2,1.,over);
    if(alpha<1./255.)return;
   }else if(over>3.){
    return;
   }
   float shrink=maxRadPx/splatRadPx;
   axis1*=shrink;axis2*=shrink;
  }
 }
#ifndef STATIC_INSTANCES
 if(uInspectVizMode==3&&alpha<.35)support=max(support,1.35);
#endif
 vec2 corner=vec2((gl_VertexID&1)==0?-support:support,(gl_VertexID&2)==0?-support:support);
 vec2 pixelOffset=corner.x*axis1+corner.y*axis2;
 if(spreadGaussianReveal<1.){
  vec2 perp=vec2(-basis.y,basis.x);
  vec2 pointPixel=(corner.x*basis+corner.y*perp)*(uSpreadPointPx*spreadPointScale/max(support,1e-4));
  pixelOffset=mix(pointPixel,pixelOffset,spreadGaussianReveal);
 }
#ifndef STATIC_INSTANCES
 if(uInspectVizMode==1){
  float ptPx=max(2.,uInspectPointSize);
  if(uSplatStateEnabled!=0&&(splatState&1u)!=0u)ptPx*=1.35;
  corner=vec2((gl_VertexID&1)==0?-1.:1.,(gl_VertexID&2)==0?-1.:1.);
  pixelOffset=corner*ptPx;
 }
#endif
 vec2 offset=pixelOffset/uSize*2.;
 gl_Position=vec4(clip.xy+offset*clip.w,clip.zw);vUV=corner;vSupport=max(support,1e-4);
#ifdef ACTOR_SHADOW_CASTER
 vec3 shWorldPos=(uModel*vec4(pos,1.)).xyz;
 vShadowData=vec2(max(0.,shWorldPos.y-uStageGroundY),clamp(clip.z/max(clip.w,1e-5)*.5+.5,0.,1.));
#endif
#if !defined(STATIC_INSTANCES) && defined(PICK_ID)
 vSplatId=aId+1u;
#endif
 vec3 rgb=cc.rgb;
#ifdef SOG_QUANTIZED
 if(uSHCoeffs>0&&ashColor.x<1.&&effectTint.a<1.&&lensTint.a<1.){
  int shLabel=int(ml.w)+((uSogFlags&1)!=0?(int(qm.w)<<16):0);
  rgb+=shadingSog(normalize(pos-eye),shLabel,uSHCoeffs);
 }
 if(uStageLight>0.&&ashColor.x<1.)rgb=applyStageLighting(rgb,pos,eye);
 rgb=mix(rgb,vec3(ashColor.y),ashColor.x);
 rgb=mix(rgb,effectTint.rgb,effectTint.a);
 rgb=mix(rgb,lensTint.rgb,lensTint.a);
#elif defined(CHUNK_4DV)
 if(uSHCoeffs>0&&ashColor.x<1.&&effectTint.a<1.&&lensTint.a<1.){
  rgb+=shading4dv(normalize(pos-eye),int(aId)*uSHStride,uSHCoeffs,c4.z,c4.w);
 }
 if(uStageLight>0.&&ashColor.x<1.)rgb=applyStageLighting(rgb,pos,eye);
 rgb=mix(rgb,vec3(ashColor.y),ashColor.x);
 rgb=mix(rgb,effectTint.rgb,effectTint.a);
 rgb=mix(rgb,lensTint.rgb,lensTint.a);
#elif defined(STATIC_INSTANCES)
 int coeffs=int(abs(eyeData.w))-1;
 if(coeffs>0&&lensTint.a<1.)rgb+=shading(normalize(pos-eye),coeffs);
 if(eyeData.w!=0.)rgb*=uObjectGrade.rgb*uObjectGrade.w;
 rgb=mix(rgb,lensTint.rgb,lensTint.a);
 if(uFusionMode>=1){
  rgb=srgbToLinearExact(rgb)*uWhiteBalance*uFusionExposure;
  if(uFusionOutputSdr!=0)rgb=linearToSrgbExact(acesFilmInline(rgb));
 }
#else
 if(uSHCoeffs>0&&ashColor.x<1.&&effectTint.a<1.&&lensTint.a<1.)rgb+=shading(normalize(pos-eye),uSHCoeffs);
 if(uStageLight>0.&&ashColor.x<1.)rgb=applyStageLighting(rgb,pos,eye);
 rgb=mix(rgb,vec3(ashColor.y),ashColor.x);
 rgb=mix(rgb,effectTint.rgb,effectTint.a);
 rgb=mix(rgb,lensTint.rgb,lensTint.a);
#endif
#ifndef STATIC_INSTANCES
 if(uFusionMode>=1&&uInspectVizMode==0){
  vec3 worldPos=(uModel*vec4(pos,1.)).xyz;
  rgb=srgbToLinearExact(rgb);
  if(uFusionMode>=2){
   vec3 nLocal=(ss.x<=ss.y&&ss.x<=ss.z)?r[0]:((ss.y<=ss.z)?r[1]:r[2]);
   vec3 nWS=normalize(mat3(uModel)*nLocal);
   vec3 viewDirWS=normalize(uEyeWorld-worldPos);
   if(dot(nWS,viewDirWS)<0.)nWS=-nWS;
   vec3 relCenter=worldPos-uActorWorldBounds.xyz;
   float radLen=length(relCenter.xz);
   vec3 radialWS=radLen>1e-4?normalize(vec3(relCenter.x/radLen,clamp((relCenter.y/max(uActorWorldBounds.w,.2)-.45)*.25,-.35,.35),relCenter.z/radLen)):vec3(0.,1.,0.);
   nWS=normalize(mix(nWS,radialWS,uRelightParams.w));
   vec3 eTarget=evalIrradianceSH9(uTargetSH9,nWS);
   vec3 eStudio=max(evalIrradianceSH9(uStudioBaseSH9,nWS),vec3(.08));
   vec3 ratio=clamp(eTarget/eStudio,vec3(uRelightParams.y),vec3(uRelightParams.z));
   rgb*=mix(vec3(1.),ratio,uRelightParams.x);
#ifdef FUSION_MRT
   vNormalDepth=vec4(nWS,max(.01,-p.z));
#endif
  }
  if(uStageShadowStrength>0.001){
   float stageShade=mix(1.,clamp(uStageShadowOcclusion,0.,1.),uStageShadowStrength);
   if(uStageFlipbookActive!=0){
    vec3 sp=(uStageInvMatrix*vec4(worldPos,1.)).xyz;
    vec2 fUv=(sp.xz-uStageFlipbookBounds.xy)*uStageFlipbookBounds.zw;
    if(fUv.x>=0.&&fUv.x<=1.&&fUv.y>=0.&&fUv.y<=1.){
     vec2 tiles=max(uStageFlipbookParams.xy,vec2(1.));
     float totalF=tiles.x*tiles.y;
     float fPos=fract(uStageFlipbookParams.w*uStageFlipbookParams.z)*totalF;
     float f0=floor(fPos),f1=mod(f0+1.,totalF),fMix=fract(fPos);
     vec2 cell=clamp(fUv,vec2(.006),vec2(.994));
     vec2 uv0=(vec2(mod(f0,tiles.x),floor(f0/tiles.x))+cell)/tiles;
     vec2 uv1=(vec2(mod(f1,tiles.x),floor(f1/tiles.x))+cell)/tiles;
     float s0=textureLod(uStageFlipbookTex,uv0,0.).r;
     float s1=textureLod(uStageFlipbookTex,uv1,0.).r;
     float palmMask=1.-mix(s0,s1,fMix);
     stageShade*=(1.-palmMask*.46*uStageShadowStrength);
    }
   }
   rgb*=stageShade;
  }
  rgb*=uWhiteBalance*uFusionExposure;
  float hGround=max(0.,worldPos.y-uStageGroundY);
  rgb+=uGroundBounce.rgb*(uGroundBounce.w*exp(-hGround/.65)*.32);
  float dist=length(p.xyz);
  float fogF=clamp((1.-exp(-max(0.,dist-uFogParams.z)*uFogParams.x))*exp(-hGround*uFogParams.y),0.,uFogParams.w);
  rgb=mix(rgb,uFogColor,fogF);
  rgb=max(rgb,uBlackLevelLift);
  if(uFusionOutputSdr!=0)rgb=linearToSrgbExact(acesFilmInline(rgb));
 }
 if(uInspectVizMode==3){
  float origA=alpha;
  if(uSplatStateEnabled==0||(splatState&1u)==0u){
   float haze=1.-smoothstep(.01,.22,origA);
   float luma=dot(rgb,vec3(.299,.587,.114));
   vec3 coreCol=vec3(.14,.46,.72)*(.42+.58*luma);
   vec3 hazeCol=vec3(1.,.22,.76);
   rgb=mix(coreCol,hazeCol,haze);
   alpha=mix(.10,clamp(origA*uInspectXrayBoost+.48,.42,.92),haze);
  }
 }
 if(uSplatStateEnabled!=0){
  if((splatState&1u)!=0u){
   rgb=mix(rgb,uSplatSelectColor.rgb,uSplatSelectColor.a);
   alpha=max(alpha,.68);
  }else if((splatState&2u)!=0u){
   rgb=mix(rgb,uSplatLockColor.rgb,uSplatLockColor.a);
  }
 }
#endif
 vColor=vec4(max(rgb,vec3(0.)),alpha);
}`;
export const gaussianFragment=`#version 300 es
precision mediump float;
in vec2 vUV;in vec4 vColor;in float vSupport;
uniform highp float uOpacity,uCutoff;
uniform highp int uInspectVizMode;
out vec4 outColor;
void main(){
 if(uInspectVizMode==1){
  float r2=dot(vUV,vUV);
  if(r2>1.)discard;
  float edge=1.-smoothstep(.6,1.,r2);
  float a=max(.78,vColor.a)*edge*uOpacity;
  if(a<max(1./255.,uCutoff))discard;
  outColor=vec4(vColor.rgb*a,a);
  return;
 }
 if(uInspectVizMode==2){
  float rNorm=length(vUV)/max(vSupport,1e-4);
  if(rNorm>1.)discard;
  float fw=max(.04,fwidth(rNorm)*1.75);
  float ring=smoothstep(1.-fw*1.7,1.-fw*.45,rNorm)*(1.-smoothstep(1.-fw*.15,1.,rNorm));
  float a=max(ring*max(.78,vColor.a),.035*vColor.a)*uOpacity;
  if(a<max(1./255.,uCutoff))discard;
  vec3 col=mix(vColor.rgb,vec3(.42,.92,1.),ring*.38);
  outColor=vec4(col*a,a);
  return;
 }
 float a=exp(-dot(vUV,vUV))*vColor.a*uOpacity;
 if(a<max(1./255.,uCutoff))discard;
 outColor=vec4(vColor.rgb*a,a);
}`;
const gaussianFragmentMRT=`#version 300 es
precision mediump float;
in vec2 vUV;in vec4 vColor;in float vSupport;in highp vec4 vNormalDepth;
uniform highp float uOpacity,uCutoff;
uniform highp int uInspectVizMode;
layout(location=0) out vec4 outColor;
layout(location=1) out vec4 outNormalDepth;
void main(){
 float a=exp(-dot(vUV,vUV))*vColor.a*uOpacity;
 if(a<max(1./255.,uCutoff))discard;
 outColor=vec4(vColor.rgb*a,a);
 outNormalDepth=vec4(vNormalDepth.xyz*a,vNormalDepth.w*a);
}`;
const pickFragment=`#version 300 es
precision highp float;precision highp int;
in vec2 vUV;in vec4 vColor;in float vSupport;
flat in uint vSplatId;
uniform int uInspectVizMode;
uniform float uPickAlphaCutoff;
out uint outId;
void main(){
 if(uInspectVizMode==1){
  if(dot(vUV,vUV)>1.)discard;
 }else if(uInspectVizMode==2){
  if(length(vUV)/max(vSupport,1e-4)>1.)discard;
 }else{
  float a=exp(-dot(vUV,vUV))*vColor.a;
  if(a<uPickAlphaCutoff)discard;
 }
 outId=vSplatId;
}`;
const SHARED_UNIFORMS=['uPremiere','uHasGrade','uMirrorPlane','uMirrorScale','uActorExposure','uActorFill','uRimBoost','uStageTint','uTouchCount','uTouch','uModelView','uProjection','uModel','uEye','uEyeWorld','uSize','uTime','uNearClamp','uMinAlpha','uCutoff','uPruneScore','uSHCoeffs','uSHStride','uAntialiased','uOpacity','uRevealProgress','uRevealHeight','uRevealUp','uRevealPivot','uAshProgress','uAshHeight','uAshOrigin','uAshWind','uAshUp','uFxMode','uFxProgress','uFxHeight','uFxPivot','uFxUp','uFxRight','uFxFront','uFxParticleFraction','uFxClock','uFxPull','uFxOrigin','uStageLight','uStageClock','uStagePulse','uStageKey','uStageCenter','uStageRimL','uStageRimR','uLensMode','uLensCenter','uLensNormal','uLensRadius','uLensClock','uSpreadProgress','uSpreadCenter','uSpreadUp','uSpreadRadius','uSpreadRipple','uSpreadPointPx','uSplatState','uSplatStateEnabled','uSplatSelectColor','uSplatLockColor','uInspectVizMode','uInspectPointSize','uInspectXrayBoost','uPickAlphaCutoff','uFusionMode','uFusionOutputSdr','uStageGroundY','uFusionExposure','uWhiteBalance','uBlackLevelLift','uFogColor','uFogParams','uGroundBounce','uStageShadowStrength','uStageShadowOcclusion','uStageFlipbookActive','uStageFlipbookTex','uStageFlipbookParams','uStageFlipbookBounds','uStageInvMatrix','uTargetSH9','uStudioBaseSH9','uRelightParams','uActorWorldBounds'];
const FLOAT_TEXTURES=['uPosOpa','uVelGate','uQuat','uScaleSigma','uColorCenter','uFloatSH'];
const SOG_TEXTURES=['uSogMeans','uSogQuat','uSogScale','uSogSh0','uSogShN','uSogLut'];
const CHUNK4DV_TEXTURES=['u4dvPacked','u4dvChunks','u4dvSh'];
const accumCompositeVertex=`#version 300 es
void main(){
 vec2 p=vec2((gl_VertexID&1)==0?-1.:3.,(gl_VertexID&2)==0?-1.:3.);
 gl_Position=vec4(p,0.,1.);
}`;
const accumCompositeFragment=`#version 300 es
precision highp float;
uniform highp sampler2D uAccum,uGlow,uAccumNormalDepth,uSceneDepthTex;
uniform vec4 uRaster;
uniform float uWrap;
uniform ivec2 uOrigin;
uniform int uLinearOutput,uPhase2Enabled,uHasSceneDepth;
uniform mat4 uInvProjection,uCamWorld;
uniform vec3 uSunDirWS,uFresnelRimColor;
uniform vec4 uFresnelRimParams,uProjDepthParams;
out vec4 outColor;
void main(){
 ivec2 p=ivec2(gl_FragCoord.xy)-uOrigin;
 ivec2 dim=textureSize(uAccum,0);
 vec2 uv=(vec2(p)+.5)/vec2(dim);
 // The classic XR budget may use only a subrect of the shared eye.
 // Clamp to texel centers so a smaller eye never samples stale padding.
 vec4 c;
 if(uRaster.x>0.){
  vec2 q=clamp((vec2(p)+.5)*uRaster.xy,vec2(.5),uRaster.zw-.5);
  uv=q/vec2(dim);
  c=texture(uAccum,uv);
 }else c=texelFetch(uAccum,p,0);
 if(uLinearOutput==0&&uWrap>0.&&c.a<.999){
  ivec2 edge=dim-1;
  float x=texelFetch(uAccum,min(edge,p+ivec2(1,0)),0).a;
  float y=texelFetch(uAccum,min(edge,p+ivec2(0,1)),0).a;
  float z=texelFetch(uAccum,min(edge,p+ivec2(1,1)),0).a;
  float g=clamp(length(vec2(x+z-y-c.a,y+z-x-c.a))*1.75,0.,1.)*(1.-c.a);
  vec3 l=texture(uGlow,(vec2(p)+.5)/vec2(dim)).rgb;
  vec3 aces=clamp(l*(2.51*l+.03)/(l*(2.43*l+.59)+.14),0.,1.);
  vec3 display=mix(12.92*aces,1.055*pow(aces,vec3(1./2.4))-.055,step(.0031308,aces));
  c.rgb+=uWrap*g*display;
 }
 if(c.a<=0.)discard;
 if(uPhase2Enabled!=0&&c.a>.015){
  vec2 texel=1./vec2(dim);
  vec4 nd0=texture(uAccumNormalDepth,uv);
  float z0=nd0.a/max(c.a,1e-3);
  vec3 nAccum=nd0.rgb/max(c.a,1e-3)*c.a;
  float wSum=c.a;
  // 5-tap depth-aware bilateral normal smoothing (+-1.5px cross)
  vec2 offs[4]=vec2[4](vec2(1.5,0.),vec2(-1.5,0.),vec2(0.,1.5),vec2(0.,-1.5));
  for(int i=0;i<4;i++){
   vec2 suv=clamp(uv+offs[i]*texel,vec2(.001),vec2(.999));
   float ca=texture(uAccum,suv).a;
   if(ca>.02){
    vec4 ndT=texture(uAccumNormalDepth,suv);
    float zT=ndT.a/ca;
    float w=exp(-abs(zT-z0)*22.)*ca;
    nAccum+=(ndT.rgb/ca)*w;
    wSum+=w;
   }
  }
  vec3 N=normalize(nAccum/max(wSum,1e-4));
  vec2 ndcXY=uv*2.-1.;
  vec4 viewRayH=uInvProjection*vec4(ndcXY,-1.,1.);
  vec3 viewRay=viewRayH.xyz/max(abs(viewRayH.w),1e-5);
  vec3 viewPos=viewRay*(z0/max(-viewRay.z,1e-4));
  vec3 worldPos=(uCamWorld*vec4(viewPos,1.)).xyz;
  vec3 V=normalize(uCamWorld[3].xyz-worldPos);
  // Fresnel Rim Light with backlight wrap and head overexposure guard
  if(uFresnelRimParams.y>.001){
   float ndotv=clamp(dot(N,V),0.,1.);
   float fres=pow(max(1.-ndotv,1e-4),max(1.,uFresnelRimParams.x));
   float backWrap=mix(.45,1.,clamp(dot(-V,uSunDirWS)*.5+.5,0.,1.));
   float normY=clamp((worldPos.y-uFresnelRimParams.z)/max(uFresnelRimParams.w,.2),0.,1.);
   float headGuard=1.-.6*smoothstep(.65,.88,normY);
   vec3 baseLin=c.rgb/max(c.a,1e-3);
   vec3 headroom=clamp(1.25-baseLin*.65,.15,1.);
   c.rgb+=uFresnelRimColor*(uFresnelRimParams.y*fres*backWrap*headGuard)*headroom*c.a;
  }
  // 6-tap rotated Vogel Light SSAO against scene depth
  if(uHasSceneDepth!=0&&z0>.05){
   float phi=6.2831853*fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
   float radUv=clamp(.12*abs(uProjDepthParams.w)/max(z0,.25)*.5,.003,.032);
   float aspect=float(dim.y)/max(float(dim.x),1.);
   float occ=0.;
   for(int i=0;i<6;i++){
    float r=sqrt((float(i)+.5)/6.);
    float ang=float(i)*2.3999632+phi;
    vec2 sUv=clamp(uv+vec2(cos(ang)*aspect,sin(ang))*(r*radUv),vec2(.001),vec2(.999));
    float dSample=texture(uSceneDepthTex,sUv).r;
    if(dSample<.9999){
     float ndcZ=dSample*2.-1.;
     float zScene=uProjDepthParams.y/min(ndcZ+uProjDepthParams.x,-1e-5);
     float diff=z0-zScene;
     if(diff>.008&&diff<.24){
      occ+=smoothstep(.008,.04,diff)*(1.-smoothstep(.14,.24,diff));
     }
    }
   }
   float ssao=mix(1.,.78,clamp(occ*(1.4/6.),0.,1.));
   c.rgb*=ssao;
  }
 }
 vec3 outRgb=uLinearOutput!=0?max(c.rgb,vec3(0.)):clamp(c.rgb,0.,1.);
 outColor=vec4(outRgb,clamp(c.a,0.,1.));
}`;
// Program state is overwritten on every submission. Textures of the expanded
// Anchor frame, including the outputs of its MLP, never enter this cache.
const devices=new WeakMap();
let nextSerial=0;

class TextureOwner{
 constructor(gl){
  this.gl=gl;this.gpuBytes=0;this.textureBytes=new Map();this.peakGpuBytes=0;
 }
 restoreUnpack(){
  const gl=this.gl;
  gl.activeTexture(gl.TEXTURE0);resetUnpackState(gl);
 }
 allocTexture(width,height,internalFormat,bytesPerTexel){
  const gl=this.gl,texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,texture);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  gl.texStorage2D(gl.TEXTURE_2D,1,internalFormat,width,height);
  const bytes=width*height*bytesPerTexel;this.textureBytes.set(texture,bytes);this.gpuBytes+=bytes;this._updatePeakGpuBytes();
  return texture;
 }
 deleteOwnedTexture(texture){
  if(!texture||!this.textureBytes.has(texture))return;
  this.gl.deleteTexture(texture);this.gpuBytes-=this.textureBytes.get(texture)||0;this.textureBytes.delete(texture);
 }
}

export class GaussianSharedDevice extends TextureOwner{
 static acquire(gl){
  let device=devices.get(gl);
  if(!device){
   device=new GaussianSharedDevice(gl);
   devices.set(gl,device);
  }
  device.references++;
  return device;
 }
 constructor(gl){
  super(gl);
  this.references=0;this.contextSerial=++nextSerial;
  this.programs=new Map();this.borrower=null;this.retired=false;
  this.onLoss=()=>this.retire(true);
  gl.canvas?.addEventListener?.('webglcontextlost',this.onLoss);
  this.floatAccumSupported=null;this.floatAccumDepthSupported=null;
  this.accumFbo=null;this.accumTex=null;this.accumNormalTex=null;this.accumMrtActive=false;this.accumMrtSupported=null;
  this.accumDepth=null;this.accumDepthIsTex=false;this.accumDepthAtt=0;this.accumDepthFmt=0;this.accumW=0;this.accumH=0;
  this.compositeProgram=null;this.compositeUniforms=null;this.compositeVao=null;this.lastCompositeMs=0;
 }
 get sharedDeviceBytes(){return this.gpuBytes+this.depthStorageBytes;}
 _updatePeakGpuBytes(){this.peakGpuBytes=Math.max(this.peakGpuBytes,this.sharedDeviceBytes);}
 reflectionTarget(size,eyeIndex=0){
  if(!this.borrower)throw new Error('Reflection requires an active draw');
  const gl=this.gl;
  this.reflections??=[];
  const slot=this.reflections[eyeIndex];
  if(slot?.size!==size){
   if(slot){
    this.deleteOwnedTexture(slot.texture);
    gl.deleteFramebuffer(slot.framebuffer);
    this.reflections[eyeIndex]=null;
   }
   this.restoreUnpack();
   const texture=this.allocTexture(size,size,gl.RGBA8,4);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
   gl.bindTexture(gl.TEXTURE_2D,null);
   const framebuffer=gl.createFramebuffer();
   const next={texture,framebuffer,size,viewport:{x:0,y:0,width:size,height:size}};
   this.reflections[eyeIndex]=next;
   this.reflection=this.reflections[0]??next;
   gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
   gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);
   if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE){
    this.releaseReflection();throw new Error('Incomplete reflection target');
   }
  }
  return this.reflections[eyeIndex];
 }
 releaseReflection(){
  if(this.reflections){
   for(const slot of this.reflections){
    if(!slot)continue;
    this.deleteOwnedTexture(slot.texture);
    this.gl.deleteFramebuffer(slot.framebuffer);
   }
   this.reflections=null;
  }else if(this.reflection){
   this.deleteOwnedTexture(this.reflection.texture);
   this.gl.deleteFramebuffer(this.reflection.framebuffer);
  }
  this.reflection=null;
 }
 release(){
  if(--this.references===0)this.retire(false);
 }
 retire(lost){
  if(this.retired)return;
  this.retired=true;
  const gl=this.gl;
  gl.canvas?.removeEventListener?.('webglcontextlost',this.onLoss);
  if(devices.get(gl)===this)devices.delete(gl);
  if(!lost){
   this.releaseReflection();
   this._disposeFloatAccum();
   for(const {program} of this.programs.values())gl.deleteProgram(program);
  }
  this.programs.clear();this.textureBytes.clear();this.gpuBytes=0;
  this.reflection=this.accumFbo=this.accumTex=this.accumDepth=null;
  this.compositeProgram=this.compositeUniforms=this.compositeVao=null;
 }
 get depthStorageBytes(){
  if(!this.accumDepth)return 0;
  const bytes=this.accumDepthFmt===this.gl.DEPTH_COMPONENT16?2:this.accumDepthFmt===this.gl.DEPTH32F_STENCIL8?8:4;
  return this.accumW*this.accumH*bytes;
 }
 _compileProgram(vertexSource,uniformNames,fragmentSource=gaussianFragment){
  const key=vertexSource+'\u0000'+fragmentSource;
  const cached=this.programs.get(key);
  if(cached)return cached;
  const gl=this.gl,program=gl.createProgram();
  for(const [type,source] of [[gl.VERTEX_SHADER,vertexSource],[gl.FRAGMENT_SHADER,fragmentSource]]){
   const shader=gl.createShader(type);gl.shaderSource(shader,source);gl.compileShader(shader);
   if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS)){const error=gl.getShaderInfoLog(shader);gl.deleteShader(shader);gl.deleteProgram(program);throw new Error(error);}
   gl.attachShader(program,shader);gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS)){const error=gl.getProgramInfoLog(program);gl.deleteProgram(program);throw new Error(error);}
  const uniforms=Object.fromEntries(uniformNames.map(k=>[k,gl.getUniformLocation(program,k)??gl.getUniformLocation(program,k+'[0]')]));
  const compiled=Object.freeze({program,uniforms:Object.freeze(uniforms)});
  this.programs.set(key,compiled);
  return compiled;
 }
 _blitEyeDepth(target,v){
  const gl=this.gl;
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER,target.framebuffer);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,this.accumFbo);
  gl.disable(gl.SCISSOR_TEST);
  gl.blitFramebuffer(v.x,v.y,v.x+v.width,v.y+v.height,0,0,this.rasterW,this.rasterH,gl.DEPTH_BUFFER_BIT,gl.NEAREST);
 }
 _probeEyeDepth(target,v){
  // Cold path only. Match the layer format instead of trying incompatible blits every frame.
  const gl=this.gl;
  checkPendingError(gl);
  gl.bindFramebuffer(gl.FRAMEBUFFER,target.framebuffer);
  const depth=gl.getParameter(gl.DEPTH_BITS),stencil=gl.getParameter(gl.STENCIL_BITS);
  const samples=gl.getParameter(gl.SAMPLES);
  const info=this.depthProbe={depth,stencil,samples,width:this.accumW,height:this.accumH,
   attempts:(this.depthProbe?.attempts??0)+1,supported:false};
  // A multisample resolve must preserve the source rectangle. Only the
  // owned desktop target opts in, never a compositor-owned XR layer.
  const resolve=target.resolveDepth&&v.x===0&&v.y===0&&v.width===this.rasterW&&v.height===this.rasterH;
  if(!depth||(samples&&!resolve))return false;
  this.accumDepthFmt=stencil?(depth===32?gl.DEPTH32F_STENCIL8:gl.DEPTH24_STENCIL8):
   depth===16?gl.DEPTH_COMPONENT16:depth===32?gl.DEPTH_COMPONENT32F:gl.DEPTH_COMPONENT24;
  this.accumDepthAtt=stencil?gl.DEPTH_STENCIL_ATTACHMENT:gl.DEPTH_ATTACHMENT;
  gl.bindFramebuffer(gl.FRAMEBUFFER,this.accumFbo);
  const useDepthTex=!stencil&&this.accumDepthFmt===gl.DEPTH_COMPONENT24&&!!target?.sceneDepthTexture;
  if(useDepthTex){
   this.accumDepth=gl.createTexture();
   this.accumDepthIsTex=true;
   gl.activeTexture(gl.TEXTURE0);
   gl.bindTexture(gl.TEXTURE_2D,this.accumDepth);
   gl.texStorage2D(gl.TEXTURE_2D,1,gl.DEPTH_COMPONENT24,this.accumW,this.accumH);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
   gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.TEXTURE_2D,this.accumDepth,0);
   gl.bindTexture(gl.TEXTURE_2D,null);
  }else{
   this.accumDepth=gl.createRenderbuffer();
   this.accumDepthIsTex=false;
   gl.bindRenderbuffer(gl.RENDERBUFFER,this.accumDepth);
   gl.renderbufferStorage(gl.RENDERBUFFER,this.accumDepthFmt,this.accumW,this.accumH);
   gl.framebufferRenderbuffer(gl.FRAMEBUFFER,this.accumDepthAtt,gl.RENDERBUFFER,this.accumDepth);
   gl.bindRenderbuffer(gl.RENDERBUFFER,null);
  }
  this._updatePeakGpuBytes();
  info.status=gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if(info.status===gl.FRAMEBUFFER_COMPLETE)this._blitEyeDepth(target,v);
  info.error=gl.getError();
  info.supported=info.status===gl.FRAMEBUFFER_COMPLETE&&info.error===gl.NO_ERROR;
  if(!info.supported){
   gl.bindFramebuffer(gl.FRAMEBUFFER,this.accumFbo);
   if(this.accumDepthIsTex){
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.TEXTURE_2D,null,0);
    gl.deleteTexture(this.accumDepth);
   }else{
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER,this.accumDepthAtt,gl.RENDERBUFFER,null);
    gl.deleteRenderbuffer(this.accumDepth);
   }
   this.accumDepth=null;this.accumDepthIsTex=false;
  }
  return info.supported;
 }
 _beginFloatAccum(target,viewport){
  if(target?.accumulation==='direct'){
   // An explicit path change retires the eye allocation. Keep capability
   // rejection on this context, even when returning to Float later.
   if(this.accumTex){
    const rejected=this.floatAccumSupported===false;
    this._disposeFloatAccum();
    this.floatAccumSupported=rejected?false:null;
    this.floatAccumDepthSupported=null;
   }
   return false;
  }
  if(this.floatAccumSupported===false)return false;
  const {width:w,height:h}=target?.maxEye??viewport;
  if(!(w>0&&h>0))return false;
  const needDepth=!!target?.depthTest;
  if(needDepth&&this.depthProbe?.supported===false)return false;
  const gl=this.gl;
  if(this.floatAccumSupported===null){
   const ext=gl.getExtension('EXT_color_buffer_half_float')||gl.getExtension('EXT_color_buffer_float');
   if(!ext){this.floatAccumSupported=false;return false;}
   try{
    const {program,uniforms}=this._compileProgram(accumCompositeVertex,['uAccum','uOrigin','uGlow','uWrap','uRaster','uLinearOutput','uAccumNormalDepth','uSceneDepthTex','uPhase2Enabled','uHasSceneDepth','uInvProjection','uCamWorld','uSunDirWS','uFresnelRimColor','uFresnelRimParams','uProjDepthParams'],accumCompositeFragment);
    this.compositeProgram=program;this.compositeUniforms=uniforms;
    this.compositeVao=gl.createVertexArray();
    this.accumFbo=gl.createFramebuffer();
   }catch{
    this.floatAccumSupported=false;return false;
   }
  }
  const resized=w!==this.accumW||h!==this.accumH;
  if(resized||!this.accumTex){
   this.deleteOwnedTexture(this.accumTex);
   this.restoreUnpack();
   this.accumTex=this.allocTexture(w,h,gl.RGBA16F,8);
   // Full-size draws still use texelFetch. Only scaled draws filter, after
   // premultiplied RGBA16F accumulation, never before blending splats.
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
   gl.bindTexture(gl.TEXTURE_2D,null);
   gl.bindFramebuffer(gl.FRAMEBUFFER,this.accumFbo);
   gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,this.accumTex,0);
   if(this.accumNormalTex){
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT1,gl.TEXTURE_2D,null,0);
    this.deleteOwnedTexture(this.accumNormalTex);this.accumNormalTex=null;
   }
   if(this.accumDepth){
    if(this.accumDepthIsTex){
     gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.TEXTURE_2D,null,0);
     gl.deleteTexture(this.accumDepth);
    }else{
     gl.framebufferRenderbuffer(gl.FRAMEBUFFER,this.accumDepthAtt,gl.RENDERBUFFER,null);
     gl.deleteRenderbuffer(this.accumDepth);
    }
    this.accumDepth=null;this.accumDepthIsTex=false;this.accumDepthAtt=0;this.accumDepthFmt=0;
   }
   this.accumW=w;this.accumH=h;this.floatAccumDepthSupported=null;
   this.accumAllocations=(this.accumAllocations??0)+1;
   { // A successful old size is no guarantee that the new attachment fits.
    const status=gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if(status!==gl.FRAMEBUFFER_COMPLETE){
     this.floatAccumSupported=false;
     this._disposeFloatAccum();
     return false;
    }
    this.floatAccumSupported=true;
   }
  }
  const wantMrt=!!(target?.fusion?.mode>=2&&target?.linearOutput)&&this.accumMrtSupported!==false;
  if(wantMrt&&!this.accumNormalTex){
   this.restoreUnpack();
   const normTex=this.allocTexture(w,h,gl.RGBA16F,8);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
   gl.bindTexture(gl.TEXTURE_2D,null);
   gl.bindFramebuffer(gl.FRAMEBUFFER,this.accumFbo);
   gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT1,gl.TEXTURE_2D,normTex,0);
   if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE){
    this.accumNormalTex=normTex;
    this.accumMrtSupported=true;
   }else{
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT1,gl.TEXTURE_2D,null,0);
    this.deleteOwnedTexture(normTex);
    this.accumMrtSupported=false;
   }
  }
  this.accumMrtActive=!!(wantMrt&&this.accumNormalTex);
  const scale=target?.actorScale??1;
  this.rasterW=Math.max(1,Math.round(viewport.width*scale));
  this.rasterH=Math.max(1,Math.round(viewport.height*scale));
  if(needDepth){
   if(this.floatAccumDepthSupported===null)this.floatAccumDepthSupported=this._probeEyeDepth(target,viewport);
   else if(this.floatAccumDepthSupported)this._blitEyeDepth(target,viewport);
   if(!this.floatAccumDepthSupported){
    this._disposeFloatAccum();
    this.floatAccumSupported=null;
    return false;
   }
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER,this.accumFbo);
  gl.drawBuffers(this.accumMrtActive?[gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1]:[gl.COLOR_ATTACHMENT0]);
  gl.viewport(0,0,this.rasterW,this.rasterH);
  gl.disable(gl.SCISSOR_TEST);
  gl.colorMask(true,true,true,true);
  gl.clearBufferfv(gl.COLOR,0,ZERO4);
  if(this.accumMrtActive)gl.clearBufferfv(gl.COLOR,1,ZERO4);
  return true;
 }
 _compositeFloatAccum(target,viewport){
  const t0=performance.now();
  const gl=this.gl,u=this.compositeUniforms;
  gl.bindFramebuffer(gl.FRAMEBUFFER,target?.framebuffer??null);
  gl.viewport(viewport.x,viewport.y,viewport.width,viewport.height);
  if(target){const sc=target.scissor??viewport;gl.enable(gl.SCISSOR_TEST);gl.scissor(sc.x,sc.y,sc.width,sc.height);}else gl.disable(gl.SCISSOR_TEST);
  gl.disable(gl.DEPTH_TEST);gl.depthMask(false);gl.disable(gl.CULL_FACE);
  gl.colorMask(true,true,true,true);gl.enable(gl.BLEND);gl.blendEquation(gl.FUNC_ADD);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
  gl.useProgram(this.compositeProgram);
  gl.activeTexture(gl.TEXTURE0);gl.bindSampler(0,null);gl.bindTexture(gl.TEXTURE_2D,this.accumTex);
  gl.uniform1i(u.uAccum,0);
  gl.uniform1f(u.uWrap,target?.wrap?.strength??0);
  gl.uniform1i(u.uGlow,target?.wrap?1:0);
  if(target?.wrap){
   gl.activeTexture(gl.TEXTURE1);gl.bindSampler(1,null);gl.bindTexture(gl.TEXTURE_2D,target.wrap.texture);
   gl.activeTexture(gl.TEXTURE0);
  }
  const fusion=target?.fusion;
  const phase2Active=!!(this.accumMrtActive&&this.accumNormalTex&&fusion?.mode>=2);
  if(u.uPhase2Enabled!=null)gl.uniform1i(u.uPhase2Enabled,phase2Active?1:0);
  const hasDepth=!!(phase2Active&&this.accumDepthIsTex&&this.accumDepth&&fusion?.projDepthParams);
  if(u.uHasSceneDepth!=null)gl.uniform1i(u.uHasSceneDepth,hasDepth?1:0);
  if(u.uAccumNormalDepth!=null){
   gl.activeTexture(gl.TEXTURE2);gl.bindSampler(2,null);
   gl.bindTexture(gl.TEXTURE_2D,phase2Active?this.accumNormalTex:this.accumTex);
   gl.uniform1i(u.uAccumNormalDepth,2);
  }
  if(u.uSceneDepthTex!=null){
   gl.activeTexture(gl.TEXTURE3);gl.bindSampler(3,null);
   gl.bindTexture(gl.TEXTURE_2D,hasDepth?this.accumDepth:this.accumTex);
   gl.uniform1i(u.uSceneDepthTex,3);
  }
  if(phase2Active){
   if(u.uInvProjection!=null)gl.uniformMatrix4fv(u.uInvProjection,false,fusion.invProjection??IDENTITY);
   if(u.uCamWorld!=null)gl.uniformMatrix4fv(u.uCamWorld,false,fusion.camWorld??IDENTITY);
   if(u.uSunDirWS!=null)gl.uniform3fv(u.uSunDirWS,fusion.sunDirWS??[0.3,0.85,0.4]);
   if(u.uFresnelRimColor!=null)gl.uniform3fv(u.uFresnelRimColor,fusion.fresnelRimColor??NEUTRAL);
   if(u.uFresnelRimParams!=null)gl.uniform4fv(u.uFresnelRimParams,fusion.fresnelRimParams??[3,0.25,0,1.65]);
   if(u.uProjDepthParams!=null)gl.uniform4fv(u.uProjDepthParams,fusion.projDepthParams??ZERO4);
  }
  gl.activeTexture(gl.TEXTURE0);
  gl.uniform2i(u.uOrigin,viewport.x,viewport.y);
  if(u.uLinearOutput!=null)gl.uniform1i(u.uLinearOutput,target?.linearOutput?1:0);
  const scaled=this.rasterW!==viewport.width||this.rasterH!==viewport.height;
  gl.uniform4f(u.uRaster,scaled?this.rasterW/viewport.width:0,
   this.rasterH/viewport.height,this.rasterW,this.rasterH);
  gl.bindVertexArray(this.compositeVao);
  gl.drawArrays(gl.TRIANGLES,0,3);
  gl.activeTexture(gl.TEXTURE3);gl.bindTexture(gl.TEXTURE_2D,null);
  gl.activeTexture(gl.TEXTURE2);gl.bindTexture(gl.TEXTURE_2D,null);
  if(target?.wrap){gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,null);}
  gl.activeTexture(gl.TEXTURE0);
  this.lastCompositeMs=performance.now()-t0;
 }
 _disposeFloatAccum(){
  const gl=this.gl;
  if(this.accumTex){this.deleteOwnedTexture(this.accumTex);this.accumTex=null;}
  if(this.accumNormalTex){this.deleteOwnedTexture(this.accumNormalTex);this.accumNormalTex=null;}
  this.accumMrtActive=false;
  if(this.accumDepth){
   if(this.accumDepthIsTex)gl.deleteTexture(this.accumDepth);
   else gl.deleteRenderbuffer(this.accumDepth);
   this.accumDepth=null;this.accumDepthIsTex=false;this.accumDepthAtt=0;this.accumDepthFmt=0;
  }
  if(this.accumFbo){gl.deleteFramebuffer(this.accumFbo);this.accumFbo=null;}
  if(this.compositeProgram){this.compositeProgram=null;this.compositeUniforms=null;}
  if(this.compositeVao){gl.deleteVertexArray(this.compositeVao);this.compositeVao=null;}
  this.accumW=0;this.accumH=0;
 }
}

// Per-player lifetime, sort buffers, decode/MLP state and upload cancellation.
export class ActorGpuSlot extends TextureOwner{
 constructor(gl,sampleGeometry=null){
  super(gl);this.sortHz=30;this.resource=null;this.gpuBytes=0;this.bufferBytes=0;this.peakGpuBytes=0;this.reallocCount=0;this.drawnFrames=0;
  this.antialiasedOverride=null;
  this.nearClampRatio=0;
  this.minAlpha=0;
  this.splatCutoff=1/255;
  this.pruneScore=null;
  this.sampleGeometry=sampleGeometry;
  this.onTelemetry=null;
  this.lastDrawStats={drawn:false,points:0,programKind:'float',width:0,height:0,submitMs:0,orderMeta:null};
  this.lastUploadStats={bytes:0,ms:0,syncGetErrorMs:0,batches:0};
  this.controller=new AbortController();this.pending=new Set();this.residents=new Set();
  this.staticSlots=new Set();this.staticVelGate=null;this.staticVelGateRows=0;
  this.anchorSlots=new Set();this.anchorEngine=null;
  this.splatStateTex=null;this.splatStateRows=0;this.splatStateDummyTex=null;this.whiteDummyTex=null;
  this.splatStateEnabled=false;this.splatStateRowScratch=null;this.lastStateUploadMs=0;
  this.splatSelectColor=new Float32Array([1.0,0.84,0.12,0.72]);
  this.splatLockColor=new Float32Array([0.28,0.82,1.0,0.28]);
  this.inspectVizMode=0;
  this.inspectPointSize=3.2;
  this.inspectXrayBoost=1.8;
  this.pickFbo=null;this.pickColorTex=null;this.pickDepthRbo=null;this.pickSize=0;this.pickRboBytes=0;
  this.pickPrograms=new Map();this.mrtPrograms=new Map();this.lastPickMs=0;
  this.program=null;this.uniforms=null;this.sogProgram=null;this.sogUniforms=null;this.chunk4dvProgram=null;this.chunk4dvUniforms=null;this.anchorProgram=null;this.anchorUniforms=null;
  this.floatAccum=true;
  this.device=GaussianSharedDevice.acquire(gl);
  this.contextSerial=this.device.contextSerial;
  try{
   const {program,uniforms}=this._compileProgram(gaussianVertex,[...FLOAT_TEXTURES,...SHARED_UNIFORMS]);
   this.program=program;this.uniforms=uniforms;
  }catch(error){this.device.release();throw error;}
 }
 _compileProgram(...args){return this.device._compileProgram(...args);}
 _beginFloatAccum(target,v){return this.floatAccum&&this.device._beginFloatAccum(target,v);}
 get compositeProgram(){return this.device.compositeProgram;}
 get accumTex(){return this.device.accumTex;}
 get accumFbo(){return this.device.accumFbo;}
 get accumW(){return this.device.accumW;}
 get accumH(){return this.device.accumH;}
 get accumAllocations(){return this.device.accumAllocations;}
 get depthProbe(){return this.device.depthProbe;}
 get depthStorageBytes(){return this.device.depthStorageBytes;}
 get floatAccumSupported(){return this.device.floatAccumSupported;}
 get floatAccumDepthSupported(){return this.device.floatAccumDepthSupported;}
 ensureSogProgram(){
  if(this.sogProgram)return this.sogProgram;
  const vertexSource=gaussianVertex.replace(/^#version 300 es\r?\n/,'#version 300 es\n#define SOG_QUANTIZED\n');
  const {program,uniforms}=this._compileProgram(vertexSource,[...SOG_TEXTURES,'uSogMeansMin','uSogMeansMax','uSogQuatEncoding','uSogFlags',...SHARED_UNIFORMS]);
  this.sogProgram=program;this.sogUniforms=uniforms;
  return program;
 }
 ensureChunk4dvProgram(){
  if(this.chunk4dvProgram)return this.chunk4dvProgram;
  const vertexSource=gaussianVertex.replace(/^#version 300 es\r?\n/,'#version 300 es\n#define CHUNK_4DV\n');
  const {program,uniforms}=this._compileProgram(vertexSource,[...CHUNK4DV_TEXTURES,...SHARED_UNIFORMS]);
  this.chunk4dvProgram=program;this.chunk4dvUniforms=uniforms;
  return program;
 }
 ensureAnchorProgram(){
  if(this.anchorProgram)return this.anchorProgram;
  const vertexSource=gaussianVertex.replace(/^#version 300 es\r?\n/,'#version 300 es\n#define ANCHOR_COLOR_ALPHA\n');
  const {program,uniforms}=this._compileProgram(vertexSource,[...FLOAT_TEXTURES,...SHARED_UNIFORMS]);
  this.anchorProgram=program;this.anchorUniforms=uniforms;
  return program;
 }
 _ensureMrtProgram(r){
  const variant=r.chunk4dv?'CHUNK_4DV':(r.quantized?'SOG_QUANTIZED':(r.anchorColorAlpha?'ANCHOR_COLOR_ALPHA':'FLOAT'));
  const cached=this.mrtPrograms.get(variant);
  if(cached)return cached;
  const defs=['#define FUSION_MRT'];
  if(variant!=='FLOAT')defs.push('#define '+variant);
  const vertexSource=gaussianVertex.replace(/^#version 300 es\r?\n/,`#version 300 es\n${defs.join('\n')}\n`);
  const extra=variant==='SOG_QUANTIZED'?[...SOG_TEXTURES,'uSogMeansMin','uSogMeansMax','uSogQuatEncoding','uSogFlags']
   :(variant==='CHUNK_4DV'?CHUNK4DV_TEXTURES:FLOAT_TEXTURES);
  const compiled=this._compileProgram(vertexSource,[...extra,...SHARED_UNIFORMS],gaussianFragmentMRT);
  this.mrtPrograms.set(variant,compiled);
  return compiled;
 }
 ensureAnchorEngine(){
  if(this.anchorEngine){
   this.anchorEngine._compileProgramsSync();
   return this.anchorEngine;
  }
  this.ensureAnchorProgram();
  this.anchorEngine=new AnchorMlpGpuEngine(this);
  return this.anchorEngine;
 }
 async ensureAnchorEngineAsync(){
  const signal=this.controller.signal;
  signal.throwIfAborted();
  this.ensureAnchorProgram();
  await new Promise(r=>setTimeout(r,0));
  signal.throwIfAborted();
  if(!this.anchorEngine){
   this.anchorEngine=new AnchorMlpGpuEngine(this,{deferCompile:true});
  }
  await this.anchorEngine.compileProgramsAsync(signal);
  signal.throwIfAborted();
  return this.anchorEngine;
 }
 captureResident(){return null;}
 useResident(resource){this.resource=resource;}
 cloneResidentOrder(resource){
  const gl=this.gl,r={...resource,index:gl.createBuffer(),vao:gl.createVertexArray(),stagingIndex:gl.createBuffer(),stagingVao:gl.createVertexArray(),active:0,orderCapacity:0,stagingCapacity:0,orderMeta:null,released:false};
  for(const [vao,index] of [[r.vao,r.index],[r.stagingVao,r.stagingIndex]]){
   gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,index);gl.enableVertexAttribArray(0);
   gl.vertexAttribIPointer(0,1,gl.UNSIGNED_INT,4,0);gl.vertexAttribDivisor(0,1);
  }
  this.residents.add(r);
  gl.bindVertexArray(null);return r;
 }
 _updatePeakGpuBytes(){
  const total=this.gpuBytes+this.bufferBytes;
  if(total>this.peakGpuBytes)this.peakGpuBytes=total;
 }
 getMemoryLedger(includeShared=true){
  // Legacy callers include the eye scratch allocation in a single actor ledger.
  const d=this.device,shared=includeShared&&!this.disposed;
  const allocatedTextureBytes=this.gpuBytes+(shared?d.gpuBytes:0);
  const allocatedDepthBytes=this.pickRboBytes+(shared?d.depthStorageBytes:0);
  const totalAllocatedBytes=allocatedTextureBytes+this.bufferBytes+allocatedDepthBytes;
  if(shared)this.legacyPeak=Math.max(this.legacyPeak||0,totalAllocatedBytes);
  return {
   allocatedTextureBytes,allocatedBufferBytes:this.bufferBytes,allocatedDepthBytes,
   accumulationColorBytes:shared?d.textureBytes.get(d.accumTex)??0:0,
   totalAllocatedBytes,peakAllocatedBytes:shared?Math.max(this.peakGpuBytes,this.legacyPeak):this.peakGpuBytes,
   reallocCount:this.reallocCount,
  };
 }
 async prepareResident(m,onProgress=()=>{}){
  if(m.mode!=='ftgs')throw new Error('AR 人物需要 FTC / FTGS 素材');
  const gl=this.gl,signal=this.controller.signal;
  signal.throwIfAborted();
  const r=this.cloneResidentOrder({count:m.count,textures:[],shCoeffs:m.shSize/3,shStride:Math.ceil(m.shSize/4),sampledGeometry:this.sampleGeometry?.(m)});
  if(this.optics)r.subset=this.optics.select(null,null,m);
  this.pending.add(r);
  const shHalf=this.shHalf!==false&&typeof Float16Array!=='undefined'&&m.shData&&m.shData.length>4;
  const shUpload=shHalf?new Float16Array(m.shData):(m.shData||new Float32Array(4));
  const data=[m.posOpa,m.velGate,m.quat,m.scaleSigma,m.colorCenter,shUpload];
  const total=data.reduce((sum,d)=>sum+d.byteLength,0);
  let field=0,row=0,completed=0;
  try{
   while(field<data.length){
    await yieldToBrowser(signal);
    const began=performance.now();let bytes=0;
    do{
     const values=data[field],useHalf=field===5&&shHalf,width=values.length===4?1:1024,height=values.length/4/width;
     // The camera pipeline shares this context and can change unpack state
     // between turns. Restore it for each batch; keep no GL binding over await.
     gl.activeTexture(gl.TEXTURE0);resetUnpackState(gl);
     if(!r.textures[field]){
      const texture=gl.createTexture();r.textures.push(texture);gl.bindTexture(gl.TEXTURE_2D,texture);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      gl.texStorage2D(gl.TEXTURE_2D,1,useHalf?gl.RGBA16F:gl.RGBA32F,width,height);
      this.textureBytes.set(texture,values.byteLength);this.gpuBytes+=values.byteLength;this._updatePeakGpuBytes();
     }else gl.bindTexture(gl.TEXTURE_2D,r.textures[field]);
     const rows=Math.min(useHalf?32:16,height-row),slice=values.subarray(row*width*4,(row+rows)*width*4);
     if(useHalf){
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,row,width,rows,gl.RGBA,gl.HALF_FLOAT,new Uint16Array(slice.buffer,slice.byteOffset,slice.length));
     }else{
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,row,width,rows,gl.RGBA,gl.FLOAT,slice);
     }
     gl.bindTexture(gl.TEXTURE_2D,null);
     bytes+=slice.byteLength;completed+=slice.byteLength;row+=rows;
     if(row===height){field++;row=0;}
    }while(field<data.length&&bytes<1048576&&performance.now()-began<2);
    onProgress({completed,total});
   }
   const errStart=performance.now();
   const error=gl.getError();
   this.lastUploadStats.syncGetErrorMs=performance.now()-errStart;
   if(error!==gl.NO_ERROR)throw gpuError(`人物 GPU 上传失败 (${error})`,error,'ftc-upload');
   return r;
  }catch(error){this.releaseResidents([r]);throw error;}
  finally{this.pending.delete(r);gl.bindTexture(gl.TEXTURE_2D,null);}
 }
 async setResidentOrder(resource,order,orderMeta=null){
  const gl=this.gl,signal=this.controller.signal;let offset=0;
  let cpuSubmitMs=0,totalBytes=0,batches=0;
  const wallStart=performance.now();
  // Upload to a second index buffer. Rendering keeps the previous complete
  // order until all slices arrive, so yielding cannot expose a partial order.
  do{
   await yieldToBrowser(signal);
   if(resource.released)throw new DOMException('Scene changed','AbortError');
   const batchStart=performance.now();
   gl.bindBuffer(gl.ARRAY_BUFFER,resource.stagingIndex);
   if(resource.stagingCapacity<Math.max(4,order.byteLength)){
    const prevCap=resource.stagingCapacity;
    resource.stagingCapacity=Math.max(4,resource.count*4,order.byteLength);
    gl.bufferData(gl.ARRAY_BUFFER,resource.stagingCapacity,gl.DYNAMIC_DRAW);
    this.bufferBytes+=resource.stagingCapacity-prevCap;this._updatePeakGpuBytes();
   }
   const began=performance.now();let bytes=0;
   while(offset<order.length){
    const next=Math.min(order.length,offset+65536),slice=order.subarray(offset,next);
    gl.bufferSubData(gl.ARRAY_BUFFER,offset*4,slice);offset=next;bytes+=slice.byteLength;
    if(bytes>=1048576||performance.now()-began>=2)break;
   }
   totalBytes+=bytes;batches++;
   cpuSubmitMs+=performance.now()-batchStart;
  }while(offset<order.length);
  [resource.index,resource.stagingIndex]=[resource.stagingIndex,resource.index];
  [resource.vao,resource.stagingVao]=[resource.stagingVao,resource.vao];
  [resource.orderCapacity,resource.stagingCapacity]=[resource.stagingCapacity,resource.orderCapacity];
  resource.active=order.length;
  const uploadedAt=performance.now();
  if(orderMeta){
   orderMeta.uploadedAt=uploadedAt;
   orderMeta.orderUploadCpuMs=cpuSubmitMs;
   orderMeta.orderUploadWallMs=uploadedAt-wallStart;
   orderMeta.orderUploadBytes=totalBytes;
   orderMeta.active=order.length;
   resource.orderMeta=orderMeta;
  }
  this.lastUploadStats.bytes=totalBytes;this.lastUploadStats.ms=cpuSubmitMs;this.lastUploadStats.batches=batches;
  this.onTelemetry?.({kind:'order-upload',async:true,bytes:totalBytes,cpuMs:cpuSubmitMs,wallMs:uploadedAt-wallStart,batches,at:uploadedAt});
 }
 allocFloatTexture(width,height,halfFloat=false){
  const gl=this.gl;
  return this.allocTexture(width,height,halfFloat?gl.RGBA16F:gl.RGBA32F,halfFloat?8:16);
 }
 ensureStaticVelGate(rows){
  if(this.staticVelGate&&this.staticVelGateRows>=rows)return this.staticVelGate;
  const gl=this.gl,capRows=velocityRows(rows);
  const data=new Float32Array(1024*capRows*4);
  for(let i=3;i<data.length;i+=4)data[i]=1;
  this.restoreUnpack();
  const next=this.allocFloatTexture(1024,capRows);
  gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,1024,capRows,gl.RGBA,gl.FLOAT,data);
  gl.bindTexture(gl.TEXTURE_2D,null);
  const previous=this.staticVelGate;
  this.staticVelGate=next;this.staticVelGateRows=capRows;
  for(const slot of this.staticSlots)if(!slot.released&&!slot.quantized&&!slot.chunk4dv)slot.textures[1]=next;
  if(previous){this.deleteOwnedTexture(previous);this.reallocCount++;}
  return next;
 }
 slotRows(slot){
  return slot.isAnchorSlot?{position:slot.posCapRows,features:slot.featCapRows,crop:slot.cropCapRows}:
   {base:slot.capacityRows,chunks:slot.chunkCapacityRows,sh:slot.shCapacityRows};
 }
 beginAllocation(slot,frame){
  const entry={slotId:slot.slotId,frameIndex:frame.frameIndex,uploadGen:slot.orderMeta?.uploadGen??slot.uploadGen,
   oldRows:this.slotRows(slot),at:performance.now(),allocatedBefore:this.gpuBytes};
  this.lastAllocation=entry;
  return entry;
 }
 endAllocation(slot,entry,error){
  if(!entry)return;
  const newRows=this.slotRows(slot),grew=Object.keys(newRows).some(k=>newRows[k]>entry.oldRows[k]);
  const reallocation=!!slot.allocation&&grew;
  if(reallocation&&!error)slot.reallocations=(slot.reallocations||0)+1;
  const elapsed=performance.now()-entry.at;
  slot.allocationMs=(slot.allocationMs||0)+elapsed;
  this.lastAllocation=slot.allocation={...entry,newRows,allocatedAfter:this.gpuBytes,ms:elapsed,
   reallocation,reallocations:slot.reallocations||0,error:error?.message};
  globalThis.__xrRecorder?.allocation?.(slot.allocation);
 }
 sequenceAllocations(){
  return [...this.staticSlots,...this.anchorSlots].map(slot=>({...slot.allocation,
   totalMs:slot.allocationMs,orderBytes:(slot.orderCapacity||0)+(slot.stagingCapacity||0)}));
 }
 createStaticSlot(slotId,minRows=null){
  const slot=this.cloneResidentOrder({slotId,minRows,isStaticSlot:true,quantized:false,chunk4dv:false,halfFloat:false,count:0,capacityRows:0,chunkCapacityRows:0,shCapacityRows:0,shCoeffs:0,shStride:1,sogMeansMin:null,sogMeansMax:null,sogQuatEncoding:0,sogFlags:0,textures:[null,null,null,null,null,null],sampledGeometry:null,alphaHistogram:null,scoreSummary:null});
  this.staticSlots.add(slot);
  return slot;
 }
 uploadOrderImmediate(resource,order,orderMeta=null){
  const gl=this.gl;
  if(resource.released)throw new DOMException('Scene changed','AbortError');
  const t0=performance.now();
  gl.bindBuffer(gl.ARRAY_BUFFER,resource.stagingIndex);
  if(resource.stagingCapacity<Math.max(4,order.byteLength)){
   const prevCap=resource.stagingCapacity;
   resource.stagingCapacity=Math.max(4,resource.count*4,order.byteLength);
   gl.bufferData(gl.ARRAY_BUFFER,resource.stagingCapacity,gl.DYNAMIC_DRAW);
   this.bufferBytes+=resource.stagingCapacity-prevCap;this._updatePeakGpuBytes();
  }
  gl.bufferSubData(gl.ARRAY_BUFFER,0,order);
  gl.bindBuffer(gl.ARRAY_BUFFER,null);
  [resource.index,resource.stagingIndex]=[resource.stagingIndex,resource.index];
  [resource.vao,resource.stagingVao]=[resource.stagingVao,resource.vao];
  [resource.orderCapacity,resource.stagingCapacity]=[resource.stagingCapacity,resource.orderCapacity];
  resource.active=order.length;
  const uploadedAt=performance.now();
  const ms=uploadedAt-t0;
  if(orderMeta){
   orderMeta.uploadedAt=uploadedAt;
   orderMeta.orderUploadCpuMs=ms;
   orderMeta.orderUploadBytes=order.byteLength;
   orderMeta.active=order.length;
   resource.orderMeta=orderMeta;
  }
  this.lastUploadStats.bytes=order.byteLength;this.lastUploadStats.ms=ms;this.lastUploadStats.batches=1;
  return ms;
 }
 _allocSlotShTexture(slot,texIdx,shCoeffs,shRows,needShAlloc,internalFormat,bytesPerTexel,glFormat,glType,emptyData){
  const gl=this.gl;
  if(shCoeffs===0){
   if(!needShAlloc)return;
   this.deleteOwnedTexture(slot.textures[texIdx]);
   this.restoreUnpack();
   slot.textures[texIdx]=this.allocTexture(1,1,internalFormat,bytesPerTexel);
   gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,1,1,glFormat,glType,emptyData);
   gl.bindTexture(gl.TEXTURE_2D,null);
   slot.shCapacityRows=0;
  }else if(needShAlloc){
   if(slot.textures[texIdx])this.reallocCount++;
   this.deleteOwnedTexture(slot.textures[texIdx]);
   const shCap=Math.max(capacityRows(shRows),slot.minRows?.sh||0);
   this.restoreUnpack();
   slot.textures[texIdx]=this.allocTexture(1024,shCap,internalFormat,bytesPerTexel);
   gl.bindTexture(gl.TEXTURE_2D,null);
   slot.shCapacityRows=shCap;
  }
 }
 beginStaticSlotUpload(slot,frame){
  const gl=this.gl,signal=this.controller.signal;
  signal.throwIfAborted();
  if(slot.released)throw new DOMException('Scene changed','AbortError');
  const quantized=!!frame.quantized,chunk4dv=!!frame.chunk4dv;
  let allocation;
  this.pending.add(slot);
  try{
   if(!!slot.quantized!==quantized||!!slot.chunk4dv!==chunk4dv){
    for(const t of slot.textures)if(t&&t!==this.staticVelGate)this.deleteOwnedTexture(t);
    slot.textures=[null,null,null,null,null,null];
    slot.capacityRows=0;slot.chunkCapacityRows=0;slot.shCapacityRows=0;slot.quantized=quantized;slot.chunk4dv=chunk4dv;slot.halfFloat=false;
   }
   let uploads;
   if(chunk4dv){
    this.ensureChunk4dvProgram();
    const reallocBase=!slot.textures[0]||slot.capacityRows<frame.rows;
    const reallocChunks=!slot.textures[1]||slot.chunkCapacityRows<frame.chunkRows;
    const needShAlloc=frame.shCoeffs===0?(!slot.textures[2]||slot.shCapacityRows>0):(!slot.textures[2]||slot.shCapacityRows<frame.shRows);
    const allocatedAny=reallocBase||reallocChunks||needShAlloc;
    if(allocatedAny){allocation=this.beginAllocation(slot,frame);checkPendingError(gl,allocation);}
    if(reallocBase){
     if(slot.textures[0])this.reallocCount++;
     const capRows=Math.max(capacityRows(frame.rows),slot.minRows?.base||0);
     this.restoreUnpack();
     this.deleteOwnedTexture(slot.textures[0]);
     slot.textures[0]=this.allocTexture(1024,capRows,gl.RGBA32UI,16);
     gl.bindTexture(gl.TEXTURE_2D,null);
     slot.capacityRows=capRows;
    }
    if(reallocChunks){
     if(slot.textures[1])this.reallocCount++;
     const chunkCap=Math.max(capacityRows(frame.chunkRows),slot.minRows?.chunks||0);
     this.restoreUnpack();
     this.deleteOwnedTexture(slot.textures[1]);
     slot.textures[1]=this.allocTexture(1280,chunkCap,gl.RGBA32F,16);
     gl.bindTexture(gl.TEXTURE_2D,null);
     slot.chunkCapacityRows=chunkCap;
    }
    this._allocSlotShTexture(slot,2,frame.shCoeffs,frame.shRows,needShAlloc,gl.RGBA8UI,4,gl.RGBA_INTEGER,gl.UNSIGNED_BYTE,new Uint8Array(4));
    if(allocatedAny){
     const errT0=performance.now();
     const allocErr=gl.getError();
     this.lastUploadStats.syncGetErrorMs=performance.now()-errT0;
     if(allocErr!==gl.NO_ERROR)throw gpuError(`4DV 序列帧 GPU 纹理分配失败 (${allocErr})`,allocErr,'allocation',allocation);
    }
    slot.quantized=false;slot.chunk4dv=true;slot.halfFloat=false;
    uploads=[
     [0,frame.packed,1024,frame.rows,gl.RGBA_INTEGER,gl.UNSIGNED_INT,64],
     [1,frame.chunks,1280,frame.chunkRows,gl.RGBA,gl.FLOAT,32],
    ];
    if(frame.shCoeffs>0)uploads.push([2,frame.shData,1024,frame.shRows,gl.RGBA_INTEGER,gl.UNSIGNED_BYTE,128]);
   }else if(quantized){
    this.ensureSogProgram();
    const reallocBase=!slot.textures[0]||slot.capacityRows<frame.rows;
    const needShAlloc=frame.shCoeffs===0?(!slot.textures[4]||slot.shCapacityRows>0):(!slot.textures[4]||slot.shCapacityRows<frame.shRows);
    const needLut=!slot.textures[5];
    const allocatedAny=reallocBase||needShAlloc||needLut;
    if(allocatedAny){allocation=this.beginAllocation(slot,frame);checkPendingError(gl,allocation);}
    if(reallocBase){
     if(slot.textures[0])this.reallocCount++;
     const capRows=Math.max(capacityRows(frame.rows),slot.minRows?.base||0);
     this.restoreUnpack();
     this.deleteOwnedTexture(slot.textures[0]);
     slot.textures[0]=this.allocTexture(1024,capRows,gl.RGBA16UI,8);
     for(const idx of [1,2,3]){
      this.deleteOwnedTexture(slot.textures[idx]);
      slot.textures[idx]=this.allocTexture(1024,capRows,gl.RGBA8UI,4);
     }
     gl.bindTexture(gl.TEXTURE_2D,null);
     slot.capacityRows=capRows;
    }
    this._allocSlotShTexture(slot,4,frame.shCoeffs,frame.shRows,needShAlloc,gl.RGBA8UI,4,gl.RGBA_INTEGER,gl.UNSIGNED_BYTE,new Uint8Array(4));
    if(needLut){
     this.restoreUnpack();
     slot.textures[5]=this.allocTexture(256,1,gl.RGBA32F,16);
     gl.bindTexture(gl.TEXTURE_2D,null);
    }
    if(allocatedAny){
     const errT0=performance.now();
     const allocErr=gl.getError();
     this.lastUploadStats.syncGetErrorMs=performance.now()-errT0;
     if(allocErr!==gl.NO_ERROR)throw gpuError(`序列帧 GPU 纹理分配失败 (${allocErr})`,allocErr,'allocation',allocation);
    }
    slot.quantized=true;slot.halfFloat=false;
    uploads=[
     [0,frame.meansLabel,1024,frame.rows,gl.RGBA_INTEGER,gl.UNSIGNED_SHORT,64],
     [1,frame.quatMeta,1024,frame.rows,gl.RGBA_INTEGER,gl.UNSIGNED_BYTE,128],
     [2,frame.scale,1024,frame.rows,gl.RGBA_INTEGER,gl.UNSIGNED_BYTE,128],
     [3,frame.sh0,1024,frame.rows,gl.RGBA_INTEGER,gl.UNSIGNED_BYTE,128],
    ];
    if(frame.shCoeffs>0)uploads.push([4,frame.shNCentroids,1024,frame.shRows,gl.RGBA_INTEGER,gl.UNSIGNED_BYTE,128]);
    uploads.push([5,frame.lut,256,1,gl.RGBA,gl.FLOAT,1]);
   }else{
    const halfFloat=!!frame.halfFloat;
    const needShAlloc=frame.shCoeffs===0?(!slot.textures[5]||slot.shCapacityRows>0):(!slot.textures[5]||slot.shCapacityRows<frame.shRows||slot.halfFloat!==halfFloat);
    const reallocBase=!slot.textures[0]||slot.capacityRows<frame.rows||slot.halfFloat!==halfFloat;
    const allocatedAny=reallocBase||needShAlloc||!this.staticVelGate||this.staticVelGateRows<frame.rows;
    if(allocatedAny){allocation=this.beginAllocation(slot,frame);checkPendingError(gl,allocation);}
    slot.textures[1]=this.ensureStaticVelGate(frame.rows);
    if(reallocBase){
     if(slot.textures[0])this.reallocCount++;
     const capRows=Math.max(capacityRows(frame.rows),slot.minRows?.base||0);
     this.restoreUnpack();
     if(!slot.textures[0]||slot.capacityRows<frame.rows){
      this.deleteOwnedTexture(slot.textures[0]);
      slot.textures[0]=this.allocFloatTexture(1024,capRows,false);
     }
     for(const idx of [2,3,4]){
      this.deleteOwnedTexture(slot.textures[idx]);
      slot.textures[idx]=this.allocFloatTexture(1024,capRows,halfFloat);
     }
     gl.bindTexture(gl.TEXTURE_2D,null);
     slot.capacityRows=capRows;
    }
    const shInternal=frame.shCoeffs===0?gl.RGBA32F:(halfFloat?gl.RGBA16F:gl.RGBA32F);
    const shBpt=frame.shCoeffs===0?16:(halfFloat?8:16);
    const shGlType=frame.shCoeffs===0?gl.FLOAT:(halfFloat?gl.HALF_FLOAT:gl.FLOAT);
    this._allocSlotShTexture(slot,5,frame.shCoeffs,frame.shRows,needShAlloc,shInternal,shBpt,gl.RGBA,shGlType,new Float32Array(4));
    if(allocatedAny){
     const errT0=performance.now();
     const allocErr=gl.getError();
     this.lastUploadStats.syncGetErrorMs=performance.now()-errT0;
     if(allocErr!==gl.NO_ERROR)throw gpuError(`序列帧 GPU 纹理分配失败 (${allocErr})`,allocErr,'allocation',allocation);
    }
    slot.quantized=false;slot.halfFloat=halfFloat;
    const attrView=v=>(typeof Float16Array!=='undefined'&&v instanceof Float16Array)?new Uint16Array(v.buffer,v.byteOffset,v.length):v;
    const attrType=halfFloat?gl.HALF_FLOAT:gl.FLOAT;
    const attrBatch=halfFloat?64:32;
    uploads=[
     [0,frame.posOpa,1024,frame.rows,gl.RGBA,gl.FLOAT,32],
     [2,attrView(frame.quat),1024,frame.rows,gl.RGBA,attrType,attrBatch],
     [3,attrView(frame.scaleSigma),1024,frame.rows,gl.RGBA,attrType,attrBatch],
     [4,attrView(frame.colorCenter),1024,frame.rows,gl.RGBA,attrType,attrBatch],
    ];
    if(frame.shCoeffs>0)uploads.push([5,attrView(frame.shData),1024,frame.shRows,gl.RGBA,attrType,attrBatch]);
   }
   const total=uploads.reduce((sum,[,values,width,rowCount])=>sum+Math.min(values.byteLength,rowCount*width*4*values.BYTES_PER_ELEMENT),0);
   this.endAllocation(slot,allocation);
   return {slot,frame,uploads,uIdx:0,row:0,completed:0,total,done:false};
  }catch(error){
   this.endAllocation(slot,allocation,error);
   this.pending.delete(slot);gl.bindTexture(gl.TEXTURE_2D,null);throw error;
  }
 }
 stepStaticSlotUpload(job,budgetMs=6,checkError=false,maxBytes=Infinity){
  if(job.done)return {done:true,completed:job.completed,total:job.total};
  const gl=this.gl,signal=this.controller.signal;
  try{
   signal.throwIfAborted();
   if(job.slot.released)throw new DOMException('Scene changed','AbortError');
   const began=performance.now();let stepBytes=0;
   this.restoreUnpack();
   do{
    const [texIdx,values,width,rowCount,glFormat,glType,batchRows]=job.uploads[job.uIdx];
    gl.bindTexture(gl.TEXTURE_2D,job.slot.textures[texIdx]);
    const batch=Math.min(batchRows,rowCount-job.row),slice=values.subarray(job.row*width*4,(job.row+batch)*width*4);
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,job.row,width,batch,glFormat,glType,slice);
    job.completed+=slice.byteLength;stepBytes+=slice.byteLength;job.row+=batch;
    if(job.row===rowCount){job.uIdx++;job.row=0;}
   }while(job.uIdx<job.uploads.length&&stepBytes<maxBytes&&performance.now()-began<budgetMs);
   gl.bindTexture(gl.TEXTURE_2D,null);
   const stepMs=performance.now()-began;
   this.lastUploadStats.bytes=stepBytes;this.lastUploadStats.ms=stepMs;this.lastUploadStats.batches=1;
   if(job.uIdx>=job.uploads.length){
    const {slot,frame}=job;
    slot.count=frame.count;slot.shCoeffs=frame.shCoeffs;slot.shStride=frame.shStride;slot.sampledGeometry=frame.sampledGeometry;slot.alphaHistogram=frame.alphaHistogram??null;slot.scoreSummary=frame.scoreSummary??null;slot.antialiased=!!frame.antialiased;
    if(frame.quantized){
     slot.sogMeansMin=frame.meansMin;slot.sogMeansMax=frame.meansMax;
     slot.sogQuatEncoding=frame.quatEncoding;slot.sogFlags=frame.flags;
    }
    this.uploadOrderImmediate(slot,frame.order,slot.orderMeta);
    if(checkError){
     const errT0=performance.now(),error=gl.getError();
     this.lastUploadStats.syncGetErrorMs=performance.now()-errT0;
     if(error!==gl.NO_ERROR)throw gpuError(`序列帧 GPU 上传失败 (${error})`,error,'upload',{
      slotId:job.slot.slotId,frameIndex:job.frame.frameIndex,uploadGen:job.slot.orderMeta?.uploadGen});
    }
    this.pending.delete(slot);job.done=true;
   }
   return {done:job.done,completed:job.completed,total:job.total,stepBytes,stepMs};
  }catch(error){
   this.pending.delete(job.slot);gl.bindTexture(gl.TEXTURE_2D,null);throw error;
  }
 }
 async uploadStaticSlot(slot,frame,onProgress=()=>{}){
  const job=this.beginStaticSlotUpload(slot,frame);
  while(!job.done){
   await new Promise(resolve=>setTimeout(resolve,0));
   const status=this.stepStaticSlotUpload(job,10,true);
   onProgress({completed:status.completed,total:status.total});
  }
  return slot;
 }
 createAnchorSlot(slotId){
  const slot={
   slotId,isAnchorSlot:true,released:false,anchorCount:0,survivingSplats:0,
   posCapRows:0,featCapRows:0,cropCapRows:0,
   anchorPosTex:null,anchorFeatTex:null,cropTex:null,weightsTex:null,
   sampledGeometry:null,order:null,frameIndex:-1,uploadGen:0,
  };
  this.anchorSlots.add(slot);
  return slot;
 }
 beginAnchorSlotUpload(slot,frame){
  const gl=this.gl,signal=this.controller.signal;
  signal.throwIfAborted();
  if(slot.released)throw new DOMException('Scene changed','AbortError');
  this.ensureAnchorEngine();
  let allocation;
  this.pending.add(slot);
  try{
   const needPos=!slot.anchorPosTex||slot.posCapRows<frame.posRows;
   const needFeat=!slot.anchorFeatTex||slot.featCapRows<frame.featRows;
   const needCrop=!slot.cropTex||slot.cropCapRows<frame.splatRows;
   const needWeights=!slot.weightsTex;
   const allocatedAny=needPos||needFeat||needCrop||needWeights;
   if(allocatedAny){allocation=this.beginAllocation(slot,frame);checkPendingError(gl,allocation);}
   if(allocatedAny)this.restoreUnpack();
   if(needPos){
    if(slot.anchorPosTex)this.reallocCount++;
    const cap=this.optics?.tightLoop?frame.posRows:capacityRows(frame.posRows);
    this.deleteOwnedTexture(slot.anchorPosTex);
    slot.anchorPosTex=this.allocTexture(ANCHOR_POS_WIDTH,cap,gl.RGBA32F,16);
    slot.posCapRows=cap;
   }
   if(needFeat){
    if(slot.anchorFeatTex)this.reallocCount++;
    const cap=this.optics?.tightLoop?frame.featRows:capacityRows(frame.featRows);
    this.deleteOwnedTexture(slot.anchorFeatTex);
    slot.anchorFeatTex=this.allocTexture(ANCHOR_FEAT_WIDTH,cap,gl.RGBA16F,8);
    slot.featCapRows=cap;
   }
   if(needCrop){
    if(slot.cropTex)this.reallocCount++;
    const cap=this.optics?.tightLoop?frame.splatRows:capacityRows(frame.splatRows);
    this.deleteOwnedTexture(slot.cropTex);
    slot.cropTex=this.allocTexture(SPLAT_WIDTH,cap,gl.RGBA8,4);
    slot.cropCapRows=cap;
   }
   if(needWeights){
    slot.weightsTex=this.allocTexture(WEIGHT_WIDTH,WEIGHT_HEIGHT,gl.RGBA32F,16);
   }
   if(allocatedAny){
    gl.bindTexture(gl.TEXTURE_2D,null);
    const allocErr=gl.getError();
    if(allocErr!==gl.NO_ERROR)throw gpuError(`Anchor 帧 GPU 纹理分配失败 (${allocErr})`,allocErr,'allocation',allocation);
   }
   const uploads=[
    [slot.anchorPosTex,frame.anchorPos,ANCHOR_POS_WIDTH,frame.posRows,gl.RGBA,gl.FLOAT,32],
    [slot.anchorFeatTex,frame.anchorFeat,ANCHOR_FEAT_WIDTH,frame.featRows,gl.RGBA,gl.HALF_FLOAT,64],
    [slot.cropTex,frame.crop,SPLAT_WIDTH,frame.splatRows,gl.RGBA,gl.UNSIGNED_BYTE,128],
    [slot.weightsTex,frame.weights,WEIGHT_WIDTH,WEIGHT_HEIGHT,gl.RGBA,gl.FLOAT,WEIGHT_HEIGHT],
   ];
   const total=uploads.reduce((sum,[,values,width,rowCount])=>sum+Math.min(values.byteLength,rowCount*width*4*values.BYTES_PER_ELEMENT),0);
   this.endAllocation(slot,allocation);
   return {slot,frame,uploads,uIdx:0,row:0,completed:0,total,done:false};
  }catch(error){
   this.endAllocation(slot,allocation,error);
   this.pending.delete(slot);gl.bindTexture(gl.TEXTURE_2D,null);throw error;
  }
 }
 stepAnchorSlotUpload(job,budgetMs=6,checkError=false){
  if(job.done)return {done:true,completed:job.completed,total:job.total};
  const gl=this.gl,signal=this.controller.signal;
  try{
   signal.throwIfAborted();
   if(job.slot.released)throw new DOMException('Scene changed','AbortError');
   const began=performance.now();
   this.restoreUnpack();
   do{
    const [tex,values,width,rowCount,glFormat,glType,batchRows]=job.uploads[job.uIdx];
    gl.bindTexture(gl.TEXTURE_2D,tex);
    const batch=Math.min(batchRows,rowCount-job.row),slice=values.subarray(job.row*width*4,(job.row+batch)*width*4);
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,job.row,width,batch,glFormat,glType,slice);
    job.completed+=slice.byteLength;job.row+=batch;
    if(job.row===rowCount){job.uIdx++;job.row=0;}
   }while(job.uIdx<job.uploads.length&&performance.now()-began<budgetMs);
   gl.bindTexture(gl.TEXTURE_2D,null);
   if(job.uIdx>=job.uploads.length){
    const {slot,frame}=job;
    slot.anchorCount=frame.anchorCount;
    slot.survivingSplats=frame.survivingSplats;
    slot.sampledGeometry=frame.sampledGeometry;
    slot.order=frame.order;
    if(checkError){
     const error=gl.getError();
     if(error!==gl.NO_ERROR)throw gpuError(`Anchor 帧 GPU 上传失败 (${error})`,error,'upload',{
      slotId:job.slot.slotId,frameIndex:job.frame.frameIndex,uploadGen:job.slot.uploadGen});
    }
    this.pending.delete(slot);job.done=true;
   }
   return {done:job.done,completed:job.completed,total:job.total};
  }catch(error){
   this.pending.delete(job.slot);gl.bindTexture(gl.TEXTURE_2D,null);throw error;
  }
 }
 async uploadAnchorSlot(slot,frame,onProgress=()=>{}){
  const job=this.beginAnchorSlotUpload(slot,frame);
  while(!job.done){
   await new Promise(resolve=>setTimeout(resolve,0));
   const status=this.stepAnchorSlotUpload(job,10,true);
   onProgress({completed:status.completed,total:status.total});
  }
  return slot;
 }
 expandAnchorSlot(slot,eye){
  const engine=this.ensureAnchorEngine();
  engine.expandSlot(slot,eye);
  engine.activeResource.subset=slot.subset;
  if(slot.order)this.uploadOrderImmediate(engine.activeResource,slot.order);
  this.useResident(engine.activeResource);
  return engine.activeResource;
 }
 updateAnchorAppearance(slot,eye){
  const engine=this.ensureAnchorEngine();
  engine.updateAppearance(slot,eye);
  return engine.activeResource;
 }
 uploadAnchorOrder(order){
  const engine=this.anchorEngine;
  if(!engine||engine.disposed||!order)return;
  this.uploadOrderImmediate(engine.activeResource,order);
 }
 releaseAnchorSlots(slots){
  for(const s of slots){
   this.anchorSlots.delete(s);
   this.pending.delete(s);
   if(s.released)continue;
   s.released=true;
   this.deleteOwnedTexture(s.anchorPosTex);
   this.deleteOwnedTexture(s.anchorFeatTex);
   this.deleteOwnedTexture(s.cropTex);
   this.deleteOwnedTexture(s.weightsTex);
   s.anchorPosTex=s.anchorFeatTex=s.cropTex=s.weightsTex=null;
   s.order=null;
  }
 }
 releaseResidents(resources){
  const gl=this.gl;
  for(const r of resources){
   if(r.isAnchorSlot){this.releaseAnchorSlots([r]);continue;}
   for(const texture of r.textures||[]){
    if(!texture||texture===this.staticVelGate)continue;
    this.deleteOwnedTexture(texture);
   }
   this.staticSlots.delete(r);this.residents.delete(r);
   if(!r.released){
    r.released=true;this.optics?.forget(r);
    this.bufferBytes=Math.max(0,this.bufferBytes-(r.orderCapacity||0)-(r.stagingCapacity||0));
    r.orderCapacity=0;r.stagingCapacity=0;
    gl.deleteBuffer(r.index);gl.deleteBuffer(r.stagingIndex);gl.deleteVertexArray(r.vao);gl.deleteVertexArray(r.stagingVao);
   }
  }
 }
 _ensureSplatStateDummy(){
  if(this.splatStateDummyTex)return this.splatStateDummyTex;
  const gl=this.gl;
  gl.activeTexture(gl.TEXTURE6);resetUnpackState(gl);gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
  const tex=this.allocTexture(1,1,gl.R8UI,1);
  gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,1,1,gl.RED_INTEGER,gl.UNSIGNED_BYTE,new Uint8Array(1));
  gl.bindTexture(gl.TEXTURE_2D,null);
  this.splatStateDummyTex=tex;
  return tex;
 }
 setSplatState(stateArray,count=stateArray?.length??0,dirtyMinRow=0,dirtyMaxRow=-1){
  if(this.disposed||!stateArray||!(count>0)){this.clearSplatState();return 0;}
  const gl=this.gl,t0=performance.now();
  const rows=Math.max(1,Math.ceil(count/1024));
  this.restoreUnpack();
  gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
  let reallocated=false;
  if(!this.splatStateTex||this.splatStateRows<rows){
   const capRows=capacityRows(rows);
   if(this.splatStateTex){this.deleteOwnedTexture(this.splatStateTex);this.reallocCount++;}
   this.splatStateTex=this.allocTexture(1024,capRows,gl.R8UI,1);
   this.splatStateRows=capRows;
   reallocated=true;
  }
  gl.bindTexture(gl.TEXTURE_2D,this.splatStateTex);
  const fullRows=Math.floor(count/1024);
  const r0=reallocated?0:Math.max(0,Math.min(rows-1,dirtyMinRow|0));
  const r1=reallocated?(rows-1):(dirtyMaxRow>=0?Math.min(rows-1,dirtyMaxRow|0):(rows-1));
  const uploadFullEnd=Math.min(fullRows,r1+1);
  if(r0<uploadFullEnd){
   const rowCount=uploadFullEnd-r0;
   gl.texSubImage2D(gl.TEXTURE_2D,0,0,r0,1024,rowCount,gl.RED_INTEGER,gl.UNSIGNED_BYTE,
    stateArray.subarray(r0*1024,uploadFullEnd*1024));
  }
  if(rows>fullRows&&r1>=fullRows){
   const rem=count-fullRows*1024;
   if(!this.splatStateRowScratch)this.splatStateRowScratch=new Uint8Array(1024);
   this.splatStateRowScratch.fill(0);
   this.splatStateRowScratch.set(stateArray.subarray(fullRows*1024,fullRows*1024+rem),0);
   gl.texSubImage2D(gl.TEXTURE_2D,0,0,fullRows,1024,1,gl.RED_INTEGER,gl.UNSIGNED_BYTE,this.splatStateRowScratch);
  }
  gl.bindTexture(gl.TEXTURE_2D,null);
  this.splatStateEnabled=true;
  this.lastStateUploadMs=performance.now()-t0;
  return this.lastStateUploadMs;
 }
 clearSplatState(){
  this.splatStateEnabled=false;
 }
 _ensureWhiteDummy(){
  if(this.whiteDummyTex)return this.whiteDummyTex;
  const gl=this.gl;
  gl.activeTexture(gl.TEXTURE7);resetUnpackState(gl);gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
  const tex=this.allocTexture(1,1,gl.RGBA8,4);
  gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([255,255,255,255]));
  gl.bindTexture(gl.TEXTURE_2D,null);
  this.whiteDummyTex=tex;
  return tex;
 }
 _bindSplatStateUniforms(gl,u){
  if(u.uSplatState!=null){
   const active=this.splatStateEnabled&&!!this.splatStateTex;
   const tex=active?this.splatStateTex:this._ensureSplatStateDummy();
   gl.activeTexture(gl.TEXTURE6);gl.bindSampler(6,null);
   gl.bindTexture(gl.TEXTURE_2D,tex);
   gl.uniform1i(u.uSplatState,6);
   if(u.uSplatStateEnabled!=null)gl.uniform1i(u.uSplatStateEnabled,active?1:0);
   if(u.uSplatSelectColor!=null)gl.uniform4fv(u.uSplatSelectColor,this.splatSelectColor);
   if(u.uSplatLockColor!=null)gl.uniform4fv(u.uSplatLockColor,this.splatLockColor);
   gl.activeTexture(gl.TEXTURE0);
  }
  if(u.uInspectVizMode!=null)gl.uniform1i(u.uInspectVizMode,this.inspectVizMode|0);
  if(u.uInspectPointSize!=null)gl.uniform1f(u.uInspectPointSize,this.inspectPointSize||3.2);
  if(u.uInspectXrayBoost!=null)gl.uniform1f(u.uInspectXrayBoost,this.inspectXrayBoost||1.8);
 }
 _ensurePickProgram(r){
  const variant=r.chunk4dv?'CHUNK_4DV':(r.quantized?'SOG_QUANTIZED':(r.anchorColorAlpha?'ANCHOR_COLOR_ALPHA':'FLOAT'));
  const cached=this.pickPrograms.get(variant);
  if(cached)return cached;
  const defines=['#define PICK_ID'];
  if(variant==='CHUNK_4DV')defines.push('#define CHUNK_4DV');
  else if(variant==='SOG_QUANTIZED')defines.push('#define SOG_QUANTIZED');
  else if(variant==='ANCHOR_COLOR_ALPHA')defines.push('#define ANCHOR_COLOR_ALPHA');
  const vertexSource=gaussianVertex.replace(/^#version 300 es\r?\n/,`#version 300 es\n${defines.join('\n')}\n`);
  const extra=variant==='SOG_QUANTIZED'?[...SOG_TEXTURES,'uSogMeansMin','uSogMeansMax','uSogQuatEncoding','uSogFlags']
   :(variant==='CHUNK_4DV'?CHUNK4DV_TEXTURES:FLOAT_TEXTURES);
  const compiled=this._compileProgram(vertexSource,[...extra,...SHARED_UNIFORMS],pickFragment);
  this.pickPrograms.set(variant,compiled);
  return compiled;
 }
 _ensurePickTarget(size=15){
  if(this.pickFbo&&this.pickSize===size)return true;
  const gl=this.gl;
  this._disposePickTarget();
  this.restoreUnpack();
  const colorTex=this.allocTexture(size,size,gl.R32UI,4);
  gl.bindTexture(gl.TEXTURE_2D,null);
  const depthRbo=gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER,depthRbo);
  gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT24,size,size);
  gl.bindRenderbuffer(gl.RENDERBUFFER,null);
  const fbo=gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,colorTex,0);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,depthRbo);
  const status=gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  if(status!==gl.FRAMEBUFFER_COMPLETE){
   this.deleteOwnedTexture(colorTex);
   gl.deleteRenderbuffer(depthRbo);
   gl.deleteFramebuffer(fbo);
   return false;
  }
  this.pickFbo=fbo;this.pickColorTex=colorTex;this.pickDepthRbo=depthRbo;
  this.pickSize=size;this.pickRboBytes=size*size*4;
  return true;
 }
 _disposePickTarget(){
  const gl=this.gl;
  if(this.pickColorTex){this.deleteOwnedTexture(this.pickColorTex);this.pickColorTex=null;}
  if(this.pickDepthRbo){gl.deleteRenderbuffer(this.pickDepthRbo);this.pickDepthRbo=null;}
  if(this.pickFbo){gl.deleteFramebuffer(this.pickFbo);this.pickFbo=null;}
  this.pickSize=0;this.pickRboBytes=0;
 }
 /**
  * Precision on-demand GPU ID pick around normalized DOM coordinates (normX, normY in [0,1]).
  * Renders a tiny 15x15 sub-frustum R32UI + DEPTH24 patch at 1:1 pixel resolution so
  * front-most visible splats win via hardware depth test, skipping HIDDEN|DELETED splats.
  * Returns 0-based splat index or -1 if background.
  */
 pickSplatAt(r,projection,view,model,eye,time,normX,normY,viewW,viewH,pickSize=15){
  const {device,gl}=this;
  if(device.retired||this.disposed||!r||r.released||!r.active||device.borrower)return -1;
  if(!(viewW>0&&viewH>0))return -1;
  const t0=performance.now();
  if(!this._ensurePickTarget(pickSize))return -1;
  const nx=normX*2-1,ny=1-normY*2;
  const sx=viewW/pickSize,sy=viewH/pickSize;
  const crop=new Float32Array([sx,0,0,0, 0,sy,0,0, 0,0,1,0, -nx*sx,-ny*sy,0,1]);
  const pickProj=multiply(crop,projection);
  const {program,uniforms:u}=this._ensurePickProgram(r);
  const isSog=!!r.quantized,isChunk4dv=!!r.chunk4dv;
  const texNames=isChunk4dv?CHUNK4DV_TEXTURES:(isSog?SOG_TEXTURES:FLOAT_TEXTURES);
  device.borrower=this;
  try{
   gl.bindFramebuffer(gl.FRAMEBUFFER,this.pickFbo);
   gl.viewport(0,0,pickSize,pickSize);
   gl.disable(gl.SCISSOR_TEST);
   gl.disable(gl.BLEND);
   gl.disable(gl.CULL_FACE);
   gl.disable(gl.RASTERIZER_DISCARD);
   gl.enable(gl.DEPTH_TEST);
   gl.depthFunc(gl.LESS);
   gl.depthMask(true);
   gl.colorMask(true,true,true,true);
   gl.clearBufferuiv(gl.COLOR,0,new Uint32Array([0,0,0,0]));
   gl.clearDepth(1);
   gl.clear(gl.DEPTH_BUFFER_BIT);
   gl.useProgram(program);
   for(let i=0;i<texNames.length;i++){
    gl.activeTexture(gl.TEXTURE0+i);gl.bindSampler(i,null);
    gl.bindTexture(gl.TEXTURE_2D,r.textures[i]);gl.uniform1i(u[texNames[i]],i);
   }
   this._bindSplatStateUniforms(gl,u);
   if(isSog){
    gl.uniform3fv(u.uSogMeansMin,r.sogMeansMin);gl.uniform3fv(u.uSogMeansMax,r.sogMeansMax);
    gl.uniform1i(u.uSogQuatEncoding,r.sogQuatEncoding);gl.uniform1i(u.uSogFlags,r.sogFlags);
   }
   const modelView=multiply(view,model);
   gl.uniformMatrix4fv(u.uModelView,false,modelView);
   gl.uniformMatrix4fv(u.uProjection,false,pickProj);
   gl.uniform3fv(u.uEye,eye);
   gl.uniform2f(u.uSize,pickSize,pickSize);
   gl.uniform1f(u.uTime,time||0);
   gl.uniform1i(u.uSHCoeffs,0);gl.uniform1i(u.uSHStride,r.shStride||1);
   gl.uniform1i(u.uAntialiased,(this.antialiasedOverride??!!r.antialiased)?1:0);
   gl.uniform1f(u.uNearClamp,this.nearClampRatio||0);
   gl.uniform1f(u.uMinAlpha,this.minAlpha||0);
   gl.uniform1f(u.uCutoff,this.splatCutoff>0?this.splatCutoff:1/255);
   gl.uniform4fv(u.uPruneScore,this.pruneScore||ZERO4);
   gl.uniform1f(u.uOpacity,1);
   gl.uniform4fv(u.uMirrorPlane,ZERO4);gl.uniform1f(u.uMirrorScale,0);
   gl.uniform1f(u.uRevealProgress,1);gl.uniform1f(u.uRevealHeight,1);
   gl.uniform3fv(u.uRevealUp,ZERO3);gl.uniform3fv(u.uRevealPivot,ZERO3);
   gl.uniform1f(u.uAshProgress,0);gl.uniform1f(u.uAshHeight,1);
   gl.uniform3fv(u.uAshOrigin,ZERO3);gl.uniform3fv(u.uAshWind,ZERO3);gl.uniform3fv(u.uAshUp,ZERO3);
   gl.uniform1i(u.uFxMode,0);gl.uniform1f(u.uFxProgress,0);gl.uniform1f(u.uFxHeight,1);
   gl.uniform3fv(u.uFxPivot,ZERO3);gl.uniform3fv(u.uFxUp,ZERO3);gl.uniform3fv(u.uFxRight,ZERO3);gl.uniform3fv(u.uFxFront,ZERO3);
   gl.uniform1f(u.uFxClock,0);gl.uniform1f(u.uFxPull,0);gl.uniform3fv(u.uFxOrigin,ZERO3);gl.uniform1f(u.uFxParticleFraction,0);
   gl.uniform1f(u.uSpreadProgress,1);gl.uniform3fv(u.uSpreadCenter,ZERO3);gl.uniform3fv(u.uSpreadUp,ZERO3);
   gl.uniform1f(u.uSpreadRadius,0);gl.uniform1f(u.uSpreadRipple,0);gl.uniform1f(u.uSpreadPointPx,0);
   gl.uniform1f(u.uStageLight,0);gl.uniform1i(u.uHasGrade,1);gl.uniform1i(u.uPremiere,0);
   gl.uniform1f(u.uActorExposure,1);gl.uniform1f(u.uActorFill,0);gl.uniform1f(u.uRimBoost,1);
   gl.uniform3fv(u.uStageTint,NEUTRAL);gl.uniform1i(u.uTouchCount,0);gl.uniform4fv(u.uTouch,ZERO4);
   gl.uniform1f(u.uStageClock,0);gl.uniform1f(u.uStagePulse,0);gl.uniform2f(u.uStageCenter,0,0);
   gl.uniform4f(u.uStageKey,0,0,0,0);gl.uniform3fv(u.uStageRimL,ZERO3);gl.uniform3fv(u.uStageRimR,ZERO3);
   gl.uniform1i(u.uLensMode,0);gl.uniform3fv(u.uLensCenter,ZERO3);gl.uniform3fv(u.uLensNormal,ZERO3);
   gl.uniform1f(u.uLensRadius,0);gl.uniform1f(u.uLensClock,0);
   if(u.uPickAlphaCutoff!=null)gl.uniform1f(u.uPickAlphaCutoff,this.inspectVizMode===3?.015:.06);
   gl.bindVertexArray(r.vao);
   gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,r.active);
   const buf=new Uint32Array(pickSize*pickSize);
   gl.readPixels(0,0,pickSize,pickSize,gl.RED_INTEGER,gl.UNSIGNED_INT,buf);
   const half=pickSize>>1;
   let bestId=0,bestD2=Infinity;
   for(let y=0;y<pickSize;y++){
    const dy=y-half;
    for(let x=0;x<pickSize;x++){
     const v=buf[y*pickSize+x];
     if(!v)continue;
     const dx=x-half,d2=dx*dx+dy*dy;
     if(d2<bestD2){bestD2=d2;bestId=v;if(d2===0)break;}
    }
    if(bestD2===0)break;
   }
   this.lastPickMs=performance.now()-t0;
   return bestId>0?(bestId-1):-1;
  }finally{
   device.borrower=null;
   gl.bindFramebuffer(gl.FRAMEBUFFER,null);
   gl.bindVertexArray(null);gl.activeTexture(gl.TEXTURE0);
   gl.disable(gl.DEPTH_TEST);gl.depthMask(false);gl.disable(gl.BLEND);
   gl.colorMask(true,true,true,true);
  }
 }
 // Commit & tile a newly uploaded static slot's GPU textures with a 1-splat invisible
 // draw during prewarm so mobile GPUs (Adreno/ANGLE) do not stall 50-190 ms on first bind.
 touchStaticSlot(r){
  const {device,gl}=this;
  if(device.retired||this.disposed||!r||r.released||!r.active||device.borrower)return false;
  const isSog=!!r.quantized,isChunk4dv=!!r.chunk4dv,isAnchor=!!r.anchorColorAlpha;
  const prog=isChunk4dv?this.ensureChunk4dvProgram():(isSog?this.ensureSogProgram():(isAnchor?this.ensureAnchorProgram():this.program));
  const u=isChunk4dv?this.chunk4dvUniforms:(isSog?this.sogUniforms:(isAnchor?this.anchorUniforms:this.uniforms));
  const texNames=isChunk4dv?CHUNK4DV_TEXTURES:(isSog?SOG_TEXTURES:FLOAT_TEXTURES);
  device.borrower=this;
  try{
   gl.bindFramebuffer(gl.FRAMEBUFFER,null);
   gl.viewport(0,0,1,1);gl.enable(gl.SCISSOR_TEST);gl.scissor(0,0,1,1);
   gl.colorMask(false,false,false,false);gl.depthMask(false);
   gl.disable(gl.DEPTH_TEST);gl.disable(gl.BLEND);gl.disable(gl.CULL_FACE);
   gl.useProgram(prog);
   for(let i=0;i<texNames.length;i++){
    gl.activeTexture(gl.TEXTURE0+i);gl.bindSampler(i,null);
    gl.bindTexture(gl.TEXTURE_2D,r.textures[i]);gl.uniform1i(u[texNames[i]],i);
   }
   this._bindSplatStateUniforms(gl,u);
   if(isSog&&r.sogMeansMin&&r.sogMeansMax){
    gl.uniform3fv(u.uSogMeansMin,r.sogMeansMin);gl.uniform3fv(u.uSogMeansMax,r.sogMeansMax);
    gl.uniform1i(u.uSogQuatEncoding,r.sogQuatEncoding);gl.uniform1i(u.uSogFlags,r.sogFlags);
   }
   gl.uniformMatrix4fv(u.uModelView,false,IDENTITY);gl.uniformMatrix4fv(u.uProjection,false,IDENTITY);
   gl.uniform3fv(u.uEye,ZERO3);gl.uniform2f(u.uSize,1,1);gl.uniform1f(u.uOpacity,0);
   gl.bindVertexArray(r.vao);
   gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,1);
   return true;
  }finally{
   device.borrower=null;
   gl.bindVertexArray(null);gl.activeTexture(gl.TEXTURE0);gl.disable(gl.SCISSOR_TEST);
   gl.colorMask(true,true,true,true);gl.depthMask(true);
  }
 }
 // Keep the public draw signature used by calibration and the standalone
 // decoder. The actor supplies its frame-stable slot as the final argument.
 draw(projection,view,model,eye,time,opacity,target,reveal,ash,fx,lens,stage,slot=this.resource){
  return this.drawSlot(slot,projection,view,model,eye,time,opacity,target,reveal,ash,fx,lens,stage);
 }
 drawSlot(r,projection,view,model,eye,time,opacity=1,target=null,reveal=null,ash=null,fx=null,lens=null,stage=null){
  const {device,gl}=this;
  if(device.retired||this.disposed||r?.released)return;
  if(r&&!this.residents.has(r))throw new Error('Gaussian order belongs to another actor');
  if(device.borrower)throw new Error('Nested Gaussian submission');
  device.borrower=this;
  try{
   if(target?.pass==='shadow'){
    target=this.optics.beginShadow(device,r);
    if(!target)return;
   }else if(target?.pass==='reflection'){
    target=this.optics.beginReflection(device,r,view,model,time,target);
    if(!target)return;
   }
   return this._submit(r,projection,view,model,eye,time,opacity,target,reveal,ash,fx,lens,stage);
  }finally{
   device.borrower=null;
   gl.bindVertexArray(null);gl.activeTexture(gl.TEXTURE0);
   gl.colorMask(true,true,true,true);gl.depthMask(true);gl.disable(gl.BLEND);gl.disable(gl.DEPTH_TEST);
  }
 }
 _submit(r,projection,view,model,eye,time,opacity,target,reveal,ash,fx,lens,stage){
  const depth=target?.pass==='depth',mirror=target?.pass==='reflection',shadow=target?.pass==='shadow';
  const actorShadowSun=target?.pass==='actor-shadow-sun',actorShadowAo=target?.pass==='actor-shadow-ao';
  const actorShadow=actorShadowSun||actorShadowAo;
  const subset=mirror||shadow||actorShadow;
  const gl=this.gl,ashProgress=ash?.progress??0,ds=depth||subset?{}:this.lastDrawStats;
  ds.drawn=false;ds.points=0;ds.orderMeta=null;ds.submitMs=0;
  if(!r?.active||ashProgress>=1)return;
  let shadowVaoInfo=null;
  if(actorShadow){
   shadowVaoInfo=this.optics?.shadowStrideVao?.(gl,r,target.stride??2);
   if(!shadowVaoInfo?.count)return;
  }
  const fxMode=Number.isInteger(fx?.mode)&&fx.mode>=1&&fx.mode<=FX_MODE_ASCEND?fx.mode:0;
  const fxProgress=fx?.progress??0,fxExits=fxMode===7||fxMode===8||fxMode===FX_MODE_ASCEND,fxSteady=fxMode===9,fxAwaken=fxMode===10;
  // Keep the visible endpoints identical to the original Gaussian draw.
  if(fxMode&&!fxSteady&&!fxAwaken&&(fxExits?fxProgress>=1:fxProgress<=0))return;
  const drawStart=performance.now();
  const fxActive=fxMode!==0&&(fxSteady||(fxAwaken?fxProgress<1:(fxExits?fxProgress>0:fxProgress<1)));
  const spreadActive=fxActive&&fxMode===FX_MODE_SPREAD;
  const viewLens=viewSpaceLens(view,lens);
  const lensMode=viewLens?.mode??0;
  const viewport=target?.viewport??{x:0,y:0,width:gl.drawingBufferWidth,height:gl.drawingBufferHeight};
  const usedFloatAccum=!depth&&!subset&&this._beginFloatAccum(target,viewport);
  if(!usedFloatAccum){
   gl.bindFramebuffer(gl.FRAMEBUFFER,target?.framebuffer??null);gl.viewport(viewport.x,viewport.y,viewport.width,viewport.height);
   if(target){const sc=target.scissor??viewport;gl.enable(gl.SCISSOR_TEST);gl.scissor(sc.x,sc.y,sc.width,sc.height);}else gl.disable(gl.SCISSOR_TEST);
  }
  if(target?.depthTest)gl.enable(gl.DEPTH_TEST);else gl.disable(gl.DEPTH_TEST);
  gl.depthMask(false);gl.disable(gl.CULL_FACE);gl.disable(gl.RASTERIZER_DISCARD);
  gl.colorMask(true,true,true,true);gl.enable(gl.BLEND);gl.blendEquation(gl.FUNC_ADD);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
  const isSog=!!r.quantized;
  const isChunk4dv=!!r.chunk4dv;
  const isAnchor=!!r.anchorColorAlpha;
  let prog=isChunk4dv?this.ensureChunk4dvProgram():(isSog?this.ensureSogProgram():(isAnchor?this.ensureAnchorProgram():this.program));
  let u=isChunk4dv?this.chunk4dvUniforms:(isSog?this.sogUniforms:(isAnchor?this.anchorUniforms:this.uniforms));
  const texNames=isChunk4dv?CHUNK4DV_TEXTURES:(isSog?SOG_TEXTURES:FLOAT_TEXTURES);
  if(usedFloatAccum&&this.device.accumMrtActive&&!depth&&!subset&&this.inspectVizMode===0){
   ({program:prog,uniforms:u}=this._ensureMrtProgram(r));
  }
  if(depth||shadow||actorShadow){
   const variant=isChunk4dv?'CHUNK_4DV':isSog?'SOG_QUANTIZED':isAnchor?'ANCHOR_COLOR_ALPHA':'';
   const mode=actorShadowAo?'ACTOR_SHADOW_AO':actorShadowSun?(target.vsm?'ACTOR_SHADOW_VSM':'ACTOR_SHADOW_SUN'):shadow;
   ({program:prog,uniforms:u}=this.optics.coverageProgram(this.device,variant,gaussianVertex,Object.keys(u),mode));
   if(actorShadow)gl.blendFunc(gl.ONE,gl.ONE);
   else if(shadow)gl.blendFunc(gl.ZERO,gl.ONE_MINUS_SRC_ALPHA);
   else{
    gl.colorMask(false,false,false,false);gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);gl.depthMask(true);gl.disable(gl.BLEND);
   }
  }
  gl.useProgram(prog);
  if(depth)this.optics.depthLens(gl,u,projection,viewport,viewLens);
  for(let i=0;i<texNames.length;i++){gl.activeTexture(gl.TEXTURE0+i);gl.bindSampler(i,null);gl.bindTexture(gl.TEXTURE_2D,r.textures[i]);gl.uniform1i(u[texNames[i]],i);}
  this._bindSplatStateUniforms(gl,u);
  if(isSog){
   gl.uniform3fv(u.uSogMeansMin,r.sogMeansMin);gl.uniform3fv(u.uSogMeansMax,r.sogMeansMax);
   gl.uniform1i(u.uSogQuatEncoding,r.sogQuatEncoding);gl.uniform1i(u.uSogFlags,r.sogFlags);
  }
  const modelView=multiply(view,model);
  gl.uniformMatrix4fv(u.uModelView,false,modelView);gl.uniformMatrix4fv(u.uProjection,false,projection);
  if(u.uModel!=null)gl.uniformMatrix4fv(u.uModel,false,model);
  gl.uniform3fv(u.uEye,eye);
  const fusion=target?.fusion;
  const fusionMode=depth||subset?0:(fusion?.mode|0);
  if(u.uEyeWorld!=null)gl.uniform3fv(u.uEyeWorld,fusion?.eyeWorld??ZERO3);
  if(u.uFusionMode!=null)gl.uniform1i(u.uFusionMode,fusionMode);
  if(u.uFusionOutputSdr!=null)gl.uniform1i(u.uFusionOutputSdr,fusion?.outputSdr?1:0);
  if(u.uStageGroundY!=null)gl.uniform1f(u.uStageGroundY,actorShadow?(target.stageGroundY??0):(fusion?.stageGroundY??0));
  if(u.uFusionExposure!=null)gl.uniform1f(u.uFusionExposure,fusion?.exposure??1);
  if(u.uWhiteBalance!=null)gl.uniform3fv(u.uWhiteBalance,fusion?.whiteBalance??NEUTRAL);
  if(u.uBlackLevelLift!=null)gl.uniform3fv(u.uBlackLevelLift,fusion?.blackLevelLift??ZERO3);
  if(u.uFogColor!=null)gl.uniform3fv(u.uFogColor,fusion?.fogColor??ZERO3);
  if(u.uFogParams!=null)gl.uniform4fv(u.uFogParams,fusion?.fogParams??ZERO4);
  if(u.uGroundBounce!=null)gl.uniform4fv(u.uGroundBounce,fusion?.groundBounce??ZERO4);
  if(u.uStageShadowStrength!=null)gl.uniform1f(u.uStageShadowStrength,fusion?.stageShadowStrength??0);
  if(u.uStageShadowOcclusion!=null)gl.uniform1f(u.uStageShadowOcclusion,fusion?.stageShadowOcclusion??1);
  if(u.uTargetSH9!=null&&fusion?.targetSH9)gl.uniform3fv(u.uTargetSH9,fusion.targetSH9);
  if(u.uStudioBaseSH9!=null&&fusion?.studioBaseSH9)gl.uniform3fv(u.uStudioBaseSH9,fusion.studioBaseSH9);
  if(u.uRelightParams!=null)gl.uniform4fv(u.uRelightParams,fusion?.relightParams??[0,0.35,2.2,0.25]);
  if(u.uActorWorldBounds!=null)gl.uniform4fv(u.uActorWorldBounds,fusion?.actorWorldBounds??[0,0.8,0,1.65]);
  if(u.uStageFlipbookTex!=null){
   const fb=fusion?.flipbook;
   const fbActive=!!(fusionMode>=1&&fb?.texture);
   gl.activeTexture(gl.TEXTURE7);gl.bindSampler(7,null);
   gl.bindTexture(gl.TEXTURE_2D,fbActive?fb.texture:this._ensureWhiteDummy());
   gl.uniform1i(u.uStageFlipbookTex,7);
   if(u.uStageFlipbookActive!=null)gl.uniform1i(u.uStageFlipbookActive,fbActive?1:0);
   if(u.uStageFlipbookParams!=null)gl.uniform4fv(u.uStageFlipbookParams,fbActive?fb.params:ZERO4);
   if(u.uStageFlipbookBounds!=null)gl.uniform4fv(u.uStageFlipbookBounds,fbActive?fb.bounds:ZERO4);
   if(u.uStageInvMatrix!=null)gl.uniformMatrix4fv(u.uStageInvMatrix,false,fbActive?fb.stageInv:IDENTITY);
   gl.activeTexture(gl.TEXTURE0);
  }
  gl.uniform2f(u.uSize,usedFloatAccum?this.device.rasterW:viewport.width,usedFloatAccum?this.device.rasterH:viewport.height);
  gl.uniform1f(u.uTime,time);
  gl.uniform1i(u.uSHCoeffs,r.shCoeffs);gl.uniform1i(u.uSHStride,r.shStride);
  gl.uniform1i(u.uAntialiased,(this.antialiasedOverride??!!r.antialiased)?1:0);
  gl.uniform1f(u.uNearClamp,this.nearClampRatio||0);
  gl.uniform1f(u.uMinAlpha,this.minAlpha||0);
  gl.uniform1f(u.uCutoff,this.splatCutoff>0?this.splatCutoff:1/255);
  gl.uniform4fv(u.uPruneScore,this.pruneScore||ZERO4);
  gl.uniform1f(u.uOpacity,opacity);
  // Programs are shared, so explicitly reset dormant effects and axes, too.
  gl.uniform4fv(u.uMirrorPlane,mirror?target.plane:ZERO4);
  gl.uniform1f(u.uMirrorScale,(shadow||actorShadow)?target.scale:mirror?target.energy:0);
  gl.uniform1f(u.uRevealProgress,reveal?.progress??1);
  gl.uniform1f(u.uRevealHeight,reveal?.height??1);
  gl.uniform3fv(u.uRevealUp,reveal?.up??ZERO3);gl.uniform3fv(u.uRevealPivot,reveal?.pivot??ZERO3);
  gl.uniform1f(u.uAshProgress,ashProgress);
  gl.uniform1f(u.uAshHeight,ash?.height??1);
  gl.uniform3fv(u.uAshOrigin,ash?.origin??ZERO3);gl.uniform3fv(u.uAshWind,ash?.wind??ZERO3);gl.uniform3fv(u.uAshUp,ash?.up??ZERO3);
  const effect=fxActive&&!spreadActive?fx:null,axes=effect??stage;
  gl.uniform1i(u.uFxMode,effect?fxMode:0);
  gl.uniform1f(u.uFxProgress,effect?fxProgress:0);gl.uniform1f(u.uFxHeight,axes?.height??1);
  gl.uniform3fv(u.uFxPivot,axes?.pivot??ZERO3);gl.uniform3fv(u.uFxUp,axes?.up??ZERO3);
  gl.uniform3fv(u.uFxRight,axes?.right??ZERO3);gl.uniform3fv(u.uFxFront,axes?.front??ZERO3);
  gl.uniform1f(u.uFxClock,effect?.clock??0);gl.uniform1f(u.uFxPull,effect?.pull??0);
  gl.uniform3fv(u.uFxOrigin,effect?.origin??effect?.pivot??ZERO3);
  gl.uniform1f(u.uFxParticleFraction,effect&&(fxMode===7||fxMode>=FX_MODE_GATHER)?Math.min(1,6500/r.active):0);
  let viewSpread=null;
  if(spreadActive){
   if(fx.spread){
    viewSpread=viewSpaceSpread(view,{...fx.spread,progress:fxProgress});
   }else{
    const [px,py,pz]=fx.pivot,[ux,uy,uz]=fx.up,h=fx.height*.48;
    const lx=px+ux*h,ly=py+uy*h,lz=pz+uz*h;
    const cx=modelView[0]*lx+modelView[4]*ly+modelView[8]*lz+modelView[12];
    const cy=modelView[1]*lx+modelView[5]*ly+modelView[9]*lz+modelView[13];
    const cz=modelView[2]*lx+modelView[6]*ly+modelView[10]*lz+modelView[14];
    const vux=modelView[0]*ux+modelView[4]*uy+modelView[8]*uz;
    const vuy=modelView[1]*ux+modelView[5]*uy+modelView[9]*uz;
    const vuz=modelView[2]*ux+modelView[6]*uy+modelView[10]*uz;
    const len=Math.hypot(vux,vuy,vuz)||1;
    const modelScale=Math.hypot(modelView[0],modelView[1],modelView[2])||1;
    const radius=fx.spreadRadius??Math.max(.35,modelScale*fx.height*.62);
    viewSpread={progress:Math.max(0,Math.min(1,fxProgress)),center:[cx,cy,cz],up:[vux/len,vuy/len,vuz/len],radius,ripple:Math.min(.18,radius*.045)};
   }
  }
  gl.uniform1f(u.uSpreadProgress,viewSpread?viewSpread.progress:1);
  gl.uniform3fv(u.uSpreadCenter,viewSpread?.center??ZERO3);
  gl.uniform3fv(u.uSpreadUp,viewSpread?.up??ZERO3);
  gl.uniform1f(u.uSpreadRadius,viewSpread?.radius??0);
  gl.uniform1f(u.uSpreadRipple,viewSpread?.ripple??0);
  gl.uniform1f(u.uSpreadPointPx,viewSpread?spreadPointPixels(viewport.height):0);
  const light=stage?.strength>0?stage:null;
  gl.uniform1f(u.uStageLight,light?.strength??0);
  gl.uniform1i(u.uHasGrade,1);
  gl.uniform1i(u.uPremiere,stage?.premiere??0);
  gl.uniform1f(u.uActorExposure,light?.exposure??1);
  gl.uniform1f(u.uActorFill,light?.frontFill??0);
  gl.uniform1f(u.uRimBoost,light?.rimBoost??1);
  gl.uniform3fv(u.uStageTint,light?.tint??NEUTRAL);
  gl.uniform1i(u.uTouchCount,light?.touch?1:0);
  gl.uniform4fv(u.uTouch,light?.touch??ZERO4);
  gl.uniform1f(u.uStageClock,light?.clock??0);
  gl.uniform1f(u.uStagePulse,light?.pulse??0);
  gl.uniform2f(u.uStageCenter,light?.centerX??0,light?.centerZ??0);
  const k=light?.direction;
  if(k&&light.rimLeft&&light.rimRight)
   gl.uniform4f(u.uStageKey,k[0],k[1],k[2],Math.min(1,Math.max(0,light.bounce??0)));
  else gl.uniform4f(u.uStageKey,0,0,0,0);
  gl.uniform3fv(u.uStageRimL,light?.rimLeft??ZERO3);
  gl.uniform3fv(u.uStageRimR,light?.rimRight??ZERO3);
  gl.uniform1i(u.uLensMode,lensMode);
  gl.uniform3fv(u.uLensCenter,viewLens?.center??ZERO3);
  gl.uniform3fv(u.uLensNormal,viewLens?.normal??ZERO3);
  gl.uniform1f(u.uLensRadius,viewLens?.radius??0);
  gl.uniform1f(u.uLensClock,viewLens?.clock??0);
  const vao=depth?this.optics.depthVao(gl,r):actorShadow?shadowVaoInfo.vao:subset?target.vao:r.vao;
  const count=depth?Math.ceil(r.active/4):actorShadow?shadowVaoInfo.count:subset?target.count:r.active;
  gl.bindVertexArray(vao);gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,count);
  if(depth||subset)return target;
  this.drawnFrames++;
  if(usedFloatAccum)this.device._compositeFloatAccum(target,viewport);
  ds.drawn=true;ds.points=r.active;ds.programKind=isChunk4dv?'chunk4dv':(isSog?'sog':(isAnchor?'anchor':'float'));
  ds.floatAccum=usedFloatAccum;
  ds.width=viewport.width;ds.height=viewport.height;ds.orderMeta=r.orderMeta||null;
  ds.submitMs=performance.now()-drawStart;
 }
 dispose(){
  if(this.disposed)return;
  this.disposed=true;
  this.controller.abort();
  this.releaseAnchorSlots([...this.anchorSlots]);this.anchorEngine?.dispose();this.anchorEngine=null;
  this.releaseResidents([...this.residents]);this.pending.clear();this.staticSlots.clear();
  this.optics?.dispose();this.optics=null;
  if(this.staticVelGate){this.deleteOwnedTexture(this.staticVelGate);this.staticVelGate=null;this.staticVelGateRows=0;}
  if(this.splatStateTex){this.deleteOwnedTexture(this.splatStateTex);this.splatStateTex=null;this.splatStateRows=0;}
  if(this.splatStateDummyTex){this.deleteOwnedTexture(this.splatStateDummyTex);this.splatStateDummyTex=null;}
  if(this.whiteDummyTex){this.deleteOwnedTexture(this.whiteDummyTex);this.whiteDummyTex=null;}
  this._disposePickTarget();this.pickPrograms.clear();this.mrtPrograms.clear();
  this.splatStateEnabled=false;this.splatStateRowScratch=null;
  this.resource=this.program=this.uniforms=this.sogProgram=this.sogUniforms=null;
  this.chunk4dvProgram=this.chunk4dvUniforms=this.anchorProgram=this.anchorUniforms=null;
  this.device.release();
 }
}

export class ARGaussianRenderer extends ActorGpuSlot{}
