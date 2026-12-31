// Clean-Room shared Linear-space actor shadow receiver GLSL for WebGL2 stages.
// Supports Phase 1 (Beer-Lambert RG16F + 2-level Kawase PCSS + R8 Contact AO)
// and Phase 2 (RGBA16F Beer-Lambert + VSM Chebyshev height separation).
// All smoothstep literals strictly satisfy edge0 < edge1 (test-stage-glsl-lint).

export function createActorShadowUniforms(T){
 return {
  uActorShadowEnabled:{value:0},
  uActorShadowSunTex:{value:null},
  uActorShadowBlur1:{value:null},
  uActorShadowBlur2:{value:null},
  uActorAoTex:{value:null},
  uActorShadowVP:{value:new T.Matrix4()},
  uActorShadowNadirBounds:{value:new T.Vector4(0,0,0.3,0)},
  uActorShadowFadeParams:{value:new T.Vector4(0,0,0.3125,1.65)},
  uActorShadowTint:{value:new T.Vector3(0.3,0.36,0.44)},
  uActorShadowParams:{value:new T.Vector4(0.65,0.58,1.15,-100.0)},
  uActorShadowGroundY:{value:0}
 };
}

export const actorShadowGLSL=`
uniform float uActorShadowEnabled;
uniform sampler2D uActorShadowSunTex;
uniform sampler2D uActorShadowBlur1;
uniform sampler2D uActorShadowBlur2;
uniform sampler2D uActorAoTex;
uniform mat4 uActorShadowVP;
uniform vec4 uActorShadowNadirBounds;
uniform vec4 uActorShadowFadeParams;
uniform vec3 uActorShadowTint;
uniform vec4 uActorShadowParams;
uniform float uActorShadowGroundY;

vec2 sampleLuminaShadowOcc(vec3 stagePos){
 if(uActorShadowEnabled<0.5)return vec2(0.0);
 float waterMask=smoothstep(uActorShadowParams.w,uActorShadowParams.w+0.08,stagePos.y);
 if(waterMask<=0.001)return vec2(0.0);
 float radial=length(stagePos.xz-uActorShadowFadeParams.xy)*uActorShadowFadeParams.z;
 float distFade=1.0-smoothstep(0.68,1.0,radial);
 if(distFade<=0.001)return vec2(0.0);

 float sunOcc=0.0;
 vec4 clip=uActorShadowVP*vec4(stagePos,1.0);
 vec3 ndc=clip.xyz/max(clip.w,1e-5);
 vec2 uv=ndc.xy*0.5+0.5;
 float zRecv=ndc.z*0.5+0.5;
 if(uv.x>0.0&&uv.x<1.0&&uv.y>0.0&&uv.y<1.0&&zRecv>0.0&&zRecv<1.0){
  float edge=smoothstep(0.0,0.06,uv.x)*(1.0-smoothstep(0.94,1.0,uv.x))
            *smoothstep(0.0,0.06,uv.y)*(1.0-smoothstep(0.94,1.0,uv.y));
  vec4 s0=texture2D(uActorShadowSunTex,uv);
  vec4 s1=texture2D(uActorShadowBlur1,uv);
  vec4 s2=texture2D(uActorShadowBlur2,uv);
  float contactRatio=clamp((s0.g+s1.g)/max(s0.r+s1.r,1e-4),0.0,1.0);
  float softW=clamp((1.0-contactRatio)*uActorShadowParams.z*0.62,0.0,1.0);
  float tau=mix(mix(s0.r,s1.r,clamp(softW*1.35,0.0,1.0)),s2.r,smoothstep(0.45,1.0,softW));
  sunOcc=(1.0-exp(-tau*1.25))*edge;
  if(uActorShadowEnabled>1.5){
   vec4 m=mix(s0,s1,clamp(softW,0.0,1.0));
   float mTau=max(m.r,1e-4);
   float mu=m.b/mTau;
   float variance=max(m.a/mTau-mu*mu,2.5e-4);
   float dFront=max(0.0,mu-zRecv-0.012);
   float pShadow=variance/(variance+dFront*dFront);
   sunOcc*=clamp(pShadow,0.0,1.0);
  }
 }

 float aoOcc=0.0;
 if(uActorShadowNadirBounds.w>0.5){
  vec2 aoUv=(stagePos.xz-uActorShadowNadirBounds.xy)*uActorShadowNadirBounds.z+0.5;
  if(aoUv.x>0.0&&aoUv.x<1.0&&aoUv.y>0.0&&aoUv.y<1.0){
   float aoEdge=smoothstep(0.0,0.08,aoUv.x)*(1.0-smoothstep(0.92,1.0,aoUv.x))
               *smoothstep(0.0,0.08,aoUv.y)*(1.0-smoothstep(0.92,1.0,aoUv.y));
   float aoTau=texture2D(uActorAoTex,aoUv).r;
   float hFade=exp(-abs(stagePos.y-uActorShadowGroundY)/0.38);
   aoOcc=(1.0-exp(-aoTau*2.1))*aoEdge*hFade;
  }
 }
 return vec2(sunOcc,aoOcc)*(waterMask*distFade);
}

vec3 applyLuminaActorShadow(vec3 linearColor,vec3 stagePos){
 if(uActorShadowEnabled<0.5)return linearColor;
 vec2 occ=sampleLuminaShadowOcc(stagePos);
 float combined=clamp(1.0-(1.0-occ.x*uActorShadowParams.x)*(1.0-occ.y*uActorShadowParams.y),0.0,0.92);
 if(combined<=0.001)return linearColor;
 float luma=dot(linearColor,vec3(0.2126,0.7152,0.0722));
 float litGuard=smoothstep(0.004,0.032,luma);
 return linearColor*mix(vec3(1.0),uActorShadowTint,combined*litGuard);
}
`;
