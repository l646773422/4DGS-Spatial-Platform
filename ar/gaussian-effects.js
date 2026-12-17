// Dynamic actor effects work in actor-height units, with y=0 at the calibrated pivot.
const letterRows = [
 '00100 0 11110 0 01110 0 01111',
 '01100 0 10001 0 10001 0 10000',
 '10100 0 10001 0 10000 0 10000',
 '10100 0 10001 0 10111 0 01110',
 '11111 0 10001 0 10001 0 00001',
 '00100 0 10001 0 10001 0 00001',
 '00100 0 11110 0 01110 0 11110'
].map(row=>Number.parseInt(row.replaceAll(' ',''),2)+'u').join(',');

export const FX_MODE_STATUE = 9;
export const FX_MODE_AWAKEN = 10;
export const FX_MODE_SPREAD = 11;
export const FX_MODE_GATHER = 12;
export const FX_MODE_ASCEND = 13;

export const LENS_MODES = {
 core: { id: 'core', label: '高斯核拆解', code: 1 },
 depth: { id: 'depth', label: '光谱深度', code: 2 },
 grid: { id: 'grid', label: '赛博点阵', code: 3 },
};

// Shared across both dynamic 4DGS actors and static 3DGS objects so the X-Ray Lens dissects everything.
export const xrayLensShader = `
uniform int uLensMode;
uniform vec3 uLensCenter,uLensNormal;
uniform float uLensRadius,uLensClock;

uint splatHash(uint id){
 id=(id^(id>>16u))*0x7feb352du;
 id=(id^(id>>15u))*0x846ca68bu;
 return id^(id>>16u);
}

vec4 effectSeed(uint hash){
 return vec4(uvec4(hash,hash>>8u,hash>>16u,hash>>24u)&255u)/255.;
}

vec3 spectralPalette(float v){
 v=clamp(v,0.,1.);
 vec3 c0=vec3(.14,.16,.58),c1=vec3(.08,.86,1.12),c2=vec3(.24,.96,.52),c3=vec3(1.22,.84,.22);
 if(v<.33)return mix(c0,c1,v/.33);
 if(v<.66)return mix(c1,c2,(v-.33)/.33);
 return mix(c2,c3,(v-.66)/.34);
}

void applyXRayLensView(inout vec3 viewPos,inout vec3 scale,inout float alpha,out vec4 lensTint,float modelScale){
 lensTint=vec4(0.);
 if(uLensMode<=0||uLensRadius<=1e-4)return;
 float denom=dot(viewPos,uLensNormal);
 float radial=1e6;
 if(abs(denom)>1e-5){
  float hitT=dot(uLensCenter,uLensNormal)/denom;
  if(hitT>0.&&hitT<=1.14){
   radial=length(viewPos*hitT-uLensCenter)/uLensRadius;
  }
 }
 float directRadial=length(viewPos-uLensCenter)/uLensRadius;
 radial=min(radial,directRadial);
 if(radial>1.09)return;
 float inside=1.-smoothstep(.84,.98,radial);
 float rim=1.-smoothstep(0.,.09,abs(radial-.95));
 if(inside>0.){
  vec4 seed=effectSeed(splatHash(aId));
  if(uLensMode==1){
   // Mode 1: Anisotropic 3D Gaussian kernel dissection.
   float maxS=max(scale.x,max(scale.y,scale.z));
   float minS=max(1e-5,min(scale.x,min(scale.y,scale.z)));
   float aniso=clamp((maxS/minS-1.)*.22,0.,1.);
   vec3 floorScale=vec3(uLensRadius*.009/modelScale);
   scale=mix(scale,max(scale*.26,floorScale),inside);
   alpha=min(1.,alpha*mix(1.,1.25,inside));
   vec3 kernelTint=mix(vec3(.22,.88,1.18),vec3(1.16,.54,1.08),aniso);
   lensTint=vec4(kernelTint,inside*.46);
  }else if(uLensMode==2){
   // Mode 2: Spectral depth & contour scan.
   float depth=clamp(length(viewPos)/max(length(uLensCenter)*1.85,uLensRadius*4.5),0.,1.);
   float contour=smoothstep(.72,.96,sin(52.*depth-4.5*uLensClock));
   scale=mix(scale,scale*.40,inside);
   vec3 thermal=spectralPalette(1.-depth)+vec3(.28,.35,.42)*contour;
   lensTint=vec4(thermal,inside*.90);
  }else if(uLensMode==3){
   // Mode 3: Cyber micro-voxel pulse grid in view space.
   float pitch=max(1e-4,uLensRadius*.09);
   vec3 snapped=round((viewPos-uLensCenter)/pitch)*pitch+uLensCenter;
   viewPos=mix(viewPos,snapped,inside*.72);
   scale=mix(scale,vec3(uLensRadius*.016/modelScale),inside);
   float pulse=.5+.5*sin(18.*radial-6.5*uLensClock+seed.x*3.14);
   vec3 cyber=mix(vec3(.12,.92,1.25),vec3(1.22,.28,.96),pulse);
   lensTint=vec4(cyber,inside*.86);
  }
 }
 if(rim>0.){
  vec3 rimColor=uLensMode==2?vec3(1.25,.88,.34):uLensMode==3?vec3(1.18,.42,1.22):vec3(.32,.98,1.32);
  lensTint=vec4(mix(lensTint.rgb,rimColor,clamp(rim*1.2,0.,1.)),max(lensTint.a,rim*.88));
  alpha=min(1.,alpha+rim*.2);
 }
}
`;

export const spreadRevealShader = `
uniform float uSpreadProgress,uSpreadRadius,uSpreadRipple,uSpreadPointPx;
uniform vec3 uSpreadCenter,uSpreadUp;

float spreadRadialProgress(float posProgress,float phaseProgress,float feather){
 float start=min(posProgress,1.-feather);
 return clamp((phaseProgress-start)/feather,0.,1.);
}

void applySpreadView(inout vec3 viewPos,inout float alpha,out float gaussianReveal,out float pointScale){
 gaussianReveal=1.;
 pointScale=1.;
 if(uSpreadProgress>=1.)return;
 if(uSpreadProgress<=0.){alpha=0.;gaussianReveal=0.;return;}
 float sp=clamp(uSpreadProgress,0.,1.);
 float pointPhase=smoothstep(0.,.38,sp);
 float gaussianPhase=smoothstep(.42,1.,sp);
 vec3 offset=viewPos-uSpreadCenter;
 float alongUp=dot(offset,uSpreadUp);
 vec3 horiz=offset-uSpreadUp*alongUp;
 float radialDist=length(horiz);
 float dist=length(vec2(radialDist,alongUp*.65));
 float posProgress=clamp(dist/max(uSpreadRadius,1e-4),0.,1.);
 float pointReveal=spreadRadialProgress(posProgress,pointPhase,.08);
 if(pointReveal<=0.){alpha=0.;gaussianReveal=0.;return;}
 gaussianReveal=spreadRadialProgress(posProgress,gaussianPhase,.16);
 vec3 waveDir=radialDist>1e-4?horiz/radialDist:vec3(0.);
 viewPos+=waveDir*(sin(pointReveal*3.14159265)*uSpreadRipple*(1.-gaussianReveal));
 vec4 seed=effectSeed(splatHash(aId));
 float fillFactor=1.;
 if(seed.x>=.32){
  float fillStart=(seed.x-.32)*.85;
  float fillCompleted=smoothstep(fillStart,fillStart+.42,gaussianReveal);
  fillFactor=mix(.16,1.,fillCompleted);
  pointScale=mix(.72,1.,fillCompleted);
 }
 alpha*=pointReveal*fillFactor;
}
`;

export const gaussianEffectShader=`
uniform int uFxMode;
uniform float uFxProgress,uFxHeight,uFxParticleFraction,uFxClock,uFxPull;
uniform vec3 uFxPivot,uFxUp,uFxRight,uFxFront,uFxOrigin;
uniform float uStageLight,uStageClock,uStagePulse;
uniform float uActorExposure,uActorFill,uRimBoost;
uniform vec3 uStageTint;
uniform int uTouchCount,uHasGrade,uPremiere;
uniform vec4 uTouch;
uniform vec4 uStageKey; // normalized source-space direction, floor proximity
uniform vec3 uStageRimL,uStageRimR;
uniform vec2 uStageCenter;

// Space is normalized by performer height. The strongest possible push
// is .033 of height (4.95 mm on the palm), below the .035 limit.
void brushHem(inout vec3 pos){
 mat3 axes=mat3(uFxRight,uFxUp,uFxFront);
 vec3 local=(pos-uFxPivot)*axes/uFxHeight;
 vec3 dist=local-uTouch.xyz;
 float w=exp(-59.*dot(dist,dist))*clamp(uTouch.w,0.,1.)*(1.-smoothstep(.38,.55,local.y));
 pos+=axes*normalize(dist+vec3(.001,.018,.007))*(uFxHeight*.033*w);
}
vec3 applyStageLighting(vec3 rgb,vec3 pos,vec3 eye){
 if(uHasGrade==1&&uActorExposure<=0.)return vec3(0.);
 if(uStageLight<=0.)return rgb;
 mat3 basis=mat3(uFxRight,uFxUp,uFxFront);
 vec3 local=(pos-uFxPivot)*basis/max(uFxHeight,1e-4);
 // Standalone legacy calibration shaders have zero-initialized uniforms.
 float boost=uHasGrade==1?uRimBoost:1.;
 if(uHasGrade==1)rgb*=uActorExposure*mix(uStageTint,vec3(1.),smoothstep(.54,.70,local.y));
 // A soft, neutral front fill opens the captured midtones without clipping
 // pale silk or adding a halo outside the reconstructed silhouette.
 if(uActorFill>0.)rgb+=rgb*max(vec3(0.),1.-rgb)*uActorFill*(.58+.42*smoothstep(.18,.72,local.y));
 if(uTouchCount>0){
  vec3 delta=local-uTouch.xyz;
  rgb+=vec3(1.,.48,.13)*(.14*uTouch.w*exp(-180.*dot(delta,delta)));
 }
 vec2 radialXZ=local.xz-uStageCenter;
 float rLen=length(radialXZ);
 vec3 pseudoNormal=rLen>1e-4?normalize(vec3(radialXZ.x/rLen,.14*(local.y-.45),radialXZ.y/rLen)):vec3(0.,1.,0.);
 vec3 toEye=(eye-pos)*basis;
 float eyeLen=length(toEye);
 vec3 viewLocal=eyeLen>1e-4?toEye/eyeLen:vec3(0.,0.,1.);
 if(dot(uStageKey.xyz,uStageKey.xyz)>.5){
  // The captured colors already contain illumination. Keep the key neutral,
  // taper the colored rim near the head and confine bounce to the lowest 18%.
  vec3 key=uStageKey.xyz*basis;
  float light=max(0.,dot(pseudoNormal,key));
  float grazing=1.-abs(dot(pseudoNormal,viewLocal));
  float guard=1.-.82*smoothstep(.45,.72,local.y);
  float rim=grazing*grazing*guard*smoothstep(.015,.092,rLen);
  float side=smoothstep(-.48,.48,dot(pseudoNormal.xz,vec2(key.z,-key.x)));
  vec3 edge=mix(uStageRimL,uStageRimR,side)*(.046*rim*boost);
  float low=(1.-smoothstep(.015,.18,local.y))*uStageKey.w;
  vec3 reflected=mix(uStageRimL,uStageRimR,.32+.36*side)*(.025*low);
  vec3 headroom=clamp(1.-rgb*.86,0.,1.);
  float pulse=1.+.09*clamp(uStagePulse,0.,1.);
  vec3 lift=rgb*(light*.016)+(edge+reflected)*pulse;
  return rgb+headroom*min(lift,vec3(.073*max(1.,boost)))*min(uStageLight,1.);
 }
 float ndotv=clamp(dot(pseudoNormal,viewLocal),0.,1.);
 float rim=pow(max(1.-ndotv,1e-4),2.15);

 // Slowly orbiting dual-color theatrical spotlights: cool cyan (left) & warm gold (right).
 float angle=uStageClock*.48;
 vec3 dirCool=normalize(vec3(-cos(angle),.34,-sin(angle)));
 vec3 dirWarm=normalize(vec3(cos(angle),.28,sin(angle)));
 vec3 coolColor=vec3(.24,.84,1.22);
 vec3 warmColor=vec3(1.22,.78,.34);
 float wCool=smoothstep(-.28,.86,dot(pseudoNormal,dirCool));
 float wWarm=smoothstep(-.28,.86,dot(pseudoNormal,dirWarm));
 vec3 keyLight=wCool*coolColor+wWarm*warmColor;

 float surge=1.+uStagePulse*.65;
 // Subtle directional color-temperature drift + crisp contour rim highlight.
 vec3 wash=rgb*mix(vec3(1.),.88+.24*keyLight,uStageLight*.42);
 vec3 rimGlow=keyLight*(rim*.46*surge*uStageLight);
 // Soft upward floor bounce light tying the lower hem & feet to the stage pool.
 float low=1.-smoothstep(0.,.46,clamp(local.y,0.,1.));
 vec3 bounceColor=mix(coolColor,warmColor,.5+.5*sin(angle));
 vec3 bounce=bounceColor*(low*.14*surge*uStageLight);
 return wash+rimGlow+bounce;
}

void scanEffect(inout vec3 p,inout vec3 scale,inout float alpha,out vec4 tint,float t,vec4 seed){
 float line=mix(-.14,1.17,t);
 float edge=line-p.y-.075*(seed.x-.5);
 float glow=1.-smoothstep(.012,.088,abs(edge));
 float bars=smoothstep(.36,.91,sin(124.*p.y-23.*t));
 float noise=mix(.36,1.,seed.z);
 alpha*=mix(1.,noise,glow)*clamp(smoothstep(-.055,.025,edge)+.33*glow,0.,1.);
 p.xz+=.039*glow*bars*(seed.yw-.5);
 scale*=1.+.31*glow*noise;
 tint=vec4(vec3(.13,.92,1.32)*(1.+.34*bars),glow*(.65+.34*bars));
}

void stardustEffect(inout vec3 p,inout vec3 scale,inout float alpha,out vec4 tint,float t,vec4 seed){
 float delay=.59*clamp(.83*p.y+.17*seed.w,0.,1.);
 float settled=smoothstep(delay,delay+.32,t);
 float angle=6.2831853*(seed.y+1.36*t)+2.8*p.y;
 float radius=.085+.42*seed.x;
 vec3 spiral=vec3(radius*cos(angle),.025+.45*t+.29*seed.z+.12*p.y,radius*sin(angle));
 p=mix(spiral,p,settled);
 float size=uFxHeight*mix(.0019,.0075,seed.w*seed.w);
 scale=mix(vec3(size),scale,settled);
 float sparkle=.52+.48*sin(6.2831853*seed.z+29.*t);
 alpha*=mix(smoothstep(.78,.91,seed.w)*(.45+.55*sparkle),1.,settled);
 tint=vec4(mix(vec3(.41,.57,1.22),vec3(1.25,.63,1.05),seed.x),1.-settled);
}

void portalEffect(inout vec3 p,inout vec3 scale,inout float alpha,out vec4 tint,float t,vec4 seed){
 float radius=length(p.xz*vec2(1.,.77));
 float front=1.12*t-.14-radius-.11*p.y-.063*(seed.y-.5);
 float material=smoothstep(-.075,.15,front);
 float seam=1.-smoothstep(.025,.17,abs(front));
 float column=(1.-smoothstep(.018,.24,radius))*(1.-smoothstep(.32,.61,t));
 alpha*=clamp(material+.34*seam+.43*column,0.,1.);
 p.xz*=mix(.38,1.,material);
 p.xz+=.063*seam*(seed.xz-.5);
 scale=mix(vec3(.003,.018,.003)*uFxHeight,scale,material);
 tint=vec4(mix(vec3(.54,.25,1.2),vec3(1.25,.91,.52),column),max(.92*seam,.88*column));
}

void waterEffect(inout vec3 p,inout vec3 scale,inout float alpha,out vec4 tint,float t,vec4 seed){
 float depth=.83*(1.-smoothstep(.10,.92,t));
 float waves=1.-smoothstep(.58,.96,t);
 p.y-=depth-.012*waves*(sin(21.*p.x-17.*t)+.56*cos(24.*p.z-13.*t));
 float surface=1.-smoothstep(.02,.23,p.y);
 p.xz+=vec2(sin(35.*p.y+11.*t+4.*p.z),cos(22.*p.y-17.*t+6.*p.x))*.033*waves*(.19+.81*surface);
 alpha*=smoothstep(0.,.033,p.y);
 scale*=mix(.28,1.,smoothstep(0.,.056,p.y));
 float foam=surface*(.58+.42*sin(51.*p.x+7.*t+6.*seed.z));
 tint=vec4(vec3(.21,.89,1.1),waves*(.10+.60*foam));
}

void latticeEffect(inout vec3 p,inout vec3 scale,inout float alpha,out vec4 tint,float t,vec4 seed){
 float settled=smoothstep(.27,.91,t+.12*(seed.w-.5));
 float density=mix(.026,1.,smoothstep(.20,.82,t));
 float dotPitch=.048;
 p=mix(round(p/dotPitch)*dotPitch,p,settled);
 alpha*=mix(1.-smoothstep(density*.8,density,seed.x),1.,settled);
 scale=mix(vec3(.0048*uFxHeight),scale,settled);
 tint=vec4(vec3(mix(.72,1.05,seed.y)),1.-settled);
}

void blockEffect(inout vec3 p,inout vec3 scale,inout float alpha,out vec4 tint,float t){
 vec3 cellSize=vec3(.135,.148,.135);
 vec3 cell=floor(p/cellSize);
 uvec3 index=uvec3(ivec3(cell));
 vec4 seed=effectSeed(splatHash(index.x*73856093u^index.y*19349663u^index.z*83492791u));
 float delay=.49*seed.z+.13*clamp(p.y,0.,1.);
 float connected=smoothstep(delay,delay+.32,t);
 vec3 center=(cell+.5)*cellSize;
 vec3 packed=round((p-center)/.041)*.041;
 vec3 scatter=(seed.xyw-.5)*vec3(1.62,1.03,1.37);
 p=mix(center+packed,p,connected)+scatter*(1.-connected);
 alpha*=mix(.43+.57*smoothstep(.035,.21,t+.13*seed.w),1.,connected);
 scale=mix(vec3(.009*uFxHeight),scale,connected);
 tint=vec4(mix(vec3(.34,.61,1.08),vec3(1.24,.67,.32),seed.y),.85*(1.-connected));
}

const uint FX_LETTER_ROWS[7]=uint[7](${letterRows});
void fireflyEffect(inout vec3 p,inout vec3 scale,inout float alpha,out vec4 tint,float t,vec4 seed){
 float dissolve=smoothstep(0.,.09,t)*smoothstep(.035,.42,t+.10*(seed.w-.5));
 vec3 amber=mix(vec3(.91,1.13,.32),vec3(1.28,.81,.24),seed.z);
 tint=vec4(amber,dissolve);
 if(seed.x>uFxParticleFraction){
  alpha*=1.-dissolve;
  return;
 }
 vec2 pixel=min(seed.yz*vec2(23.,7.),vec2(22.999,6.999));
 int column=int(pixel.x),row=int(pixel.y);
 bool letter=(FX_LETTER_ROWS[row]&(1u<<uint(22-column)))!=0u;
 float gathered=smoothstep(.17,.60,t);
 vec2 dotPosition=vec2(float(column)-11.,3.-float(row))+.24*(fract(pixel)-.5);
 vec3 word=vec3(.052*dotPosition.x,.76+.69*t+.052*dotPosition.y,.22+.018*(seed.w-.5));
 float phase=6.2831853*seed.z+18.*t;
 vec3 flutter=vec3(cos(phase),.45*sin(1.4*phase),sin(phase))*.19*(1.-gathered);
 p=mix(p+flutter*dissolve,word,gathered);
 float flicker=.70+.30*sin(27.*t+6.2831853*seed.w);
 float size=uFxHeight*mix(.0032,.009,seed.w);
 scale=mix(scale,vec3(size),dissolve);
 alpha=mix(alpha,mix(.26,.82,seed.z)*flicker,dissolve);
 alpha*=1.-smoothstep(.77,1.,t);
 if(!letter)alpha*=1.-smoothstep(.38,.59,t);
}

vec2 bowEffect(inout vec3 p,inout float alpha,float t){
 float bow=smoothstep(0.,.41,t);
 float torso=smoothstep(.38,.65,p.y);
 float hinge=.47;
 float angle=.97*bow*torso;
 vec2 turn=vec2(cos(angle),sin(angle));
 p.yz=mat2(turn.x,turn.y,-turn.y,turn.x)*vec2(p.y-hinge,p.z)+vec2(hinge,0.);
 float hip=smoothstep(.10,.49,p.y);
 p.yz-=vec2(.055,.081)*bow*hip;
 alpha*=1.-smoothstep(.53,1.,t);
 return turn;
}

vec3 marbleTone(vec3 baseRgb,float y,vec4 seed){
 float luma=clamp(dot(baseRgb,vec3(.299,.587,.114)),0.,1.);
 float vein=.5+.5*sin(14.*y+6.2831853*seed.y);
 vec3 stone=mix(vec3(.26,.30,.36),vec3(.96,.94,.89),pow(max(luma,1e-4),.76));
 stone+=vec3(.08,.07,.04)*smoothstep(.65,1.,y)+vec3(.12,.09,.03)*vein*smoothstep(.72,.98,luma);
 if(uPremiere>0)stone=mix(vec3(.044,.19,.222),vec3(.91,1.05,.938),luma)*(.85+.21*vein);
 return stone;
}

void statueEffect(inout vec3 p,inout vec3 scale,inout float alpha,out vec4 tint,vec3 baseRgb,vec3 originP,vec4 seed){
 vec3 stone=marbleTone(baseRgb,p.y,seed);
 float shimmer=.5+.5*sin(2.4*uFxClock+6.2831853*seed.w);
 // ~3.5% ambient motes breathe gently around the statue and lean toward the charging hand.
 if(seed.x>.965){
  float orbit=uFxClock*(.9+.8*seed.y)+6.2831853*seed.z;
  vec3 drift=vec3(cos(orbit),.42*sin(orbit*1.3),sin(orbit))*(.032+.045*seed.w);
  vec3 toHand=originP-p;
  float dist=length(toHand);
  vec3 pullDir=dist>1e-4?toHand/dist:vec3(0.,1.,0.);
  p+=drift+pullDir*(uFxPull*(.11+.18*seed.w));
  scale=min(scale,vec3(uFxHeight*mix(.0024,.0062,seed.w)));
  alpha*=mix(.45,.88,shimmer);
  vec3 moteColor=mix(vec3(.78,.92,1.18),vec3(1.26,.98,.46),clamp(uFxPull*1.2+.25*seed.y,0.,1.));
  tint=vec4(moteColor,.95);
  return;
 }
 // Subtle golden rim glow builds across the marble during snap anticipation.
 vec3 charged=mix(stone,vec3(1.12,.92,.58),uFxPull*.22*(.4+.6*shimmer));
 // The premiere landing travels along the actual garment, below the face.
 if(uPremiere==1&&uFxProgress<1.){
  float trace=p.y+.054*sin(p.x*9.+p.z*4.)-mix(-.12,.93,uFxProgress);
  float hem=(1.-smoothstep(.68,.8,p.y))*exp2(-abs(trace)*44.);
  charged+=vec3(.59,.32,.075)*hem;
 }
 tint=vec4(charged,.94);
}

void awakenEffect(inout vec3 p,inout vec3 scale,inout float alpha,out vec4 tint,float t,vec3 baseRgb,vec3 originP,vec4 seed){
 float dist=length(p-originP);
 float front=mix(-.08,uPremiere>0?1.19:1.95,t);
 float edge=front-dist-.045*(seed.x-.5);
 float stoneMask=1.-smoothstep(-.055,.065,edge);
 float ring=(1.-smoothstep(0.,.105,abs(edge)))*(uPremiere==2?.27:1.);
 vec3 stone=marbleTone(baseRgb,p.y,seed);
 if(ring>.01){
  vec3 dir=dist>1e-4?(p-originP)/dist:vec3(0.,1.,0.);
  p+=dir*(.032*ring*(.45+.55*seed.y));
  scale*=1.+.28*ring;
 }
 vec3 glow=mix(vec3(.32,.96,1.32),vec3(1.36,.95,.38),seed.z);
 float totalAlpha=clamp(max(stoneMask*.94,ring*.96),0.,1.);
 vec3 color=ring>stoneMask*.6?mix(stone,glow,clamp(ring*1.25,0.,1.)):stone;
 tint=vec4(color,totalAlpha);
}

void driftGold(inout vec3 p,inout vec3 scale,inout float alpha,out vec4 tint,float t,vec4 seed,bool ascent,vec3 rgb){
 float height=clamp(p.y,0.,1.);
 float delay=(ascent?1.-height:height)*.39+.29*seed.z;
 float progress=smoothstep(delay,delay+.32,t);
 float dust=ascent?progress:1.-progress;
 float spin=6.283185*seed.y+(ascent?2.8:4.5)*dust;
 float r=(.16+.84*seed.w)*dust;
 vec3 sweep=vec3(cos(spin)*r,dust*(ascent?.49+.84*seed.y:seed.z-height),sin(spin)*r);
 p+=sweep*(uPremiere==2?.19:1.);
 float keep=1.-smoothstep(uFxParticleFraction*.76,uFxParticleFraction,seed.x);
 float lum=.54+.46*sin(4.*uFxClock+17.*seed.w);
 alpha=mix(alpha,(.28+.55*lum)*keep,dust)*(ascent?1.-smoothstep(.64,1.,t):smoothstep(0.,.22,t));
 scale=mix(scale,vec3(uFxHeight*(.0016+.0028*seed.y)),dust);
 vec3 base=ascent?rgb:marbleTone(rgb,height,seed);
 tint=vec4(mix(base,mix(vec3(1.23,.57,.1),vec3(1.28,1.09,.69),seed.y),dust),ascent?dust:.94);
}

void applyActorEffect(inout vec3 pos,inout vec3 scale,inout float alpha,out vec4 tint,out vec2 bowTurn,vec3 baseRgb){
 mat3 basis=mat3(uFxRight,uFxUp,uFxFront);
 float t=uFxProgress;
 vec3 local=(pos-uFxPivot)*basis/uFxHeight;
 vec3 p=local,baseScale=scale;
 float baseAlpha=alpha;
 tint=vec4(0.);
 bowTurn=vec2(1.,0.);
 if(uFxMode==8){
  bowTurn=bowEffect(p,alpha,t);
 }else if(uFxMode==6){
  blockEffect(p,scale,alpha,tint,t);
 }else{
  vec4 seed=effectSeed(splatHash(aId));
  vec3 originP=(uFxOrigin-uFxPivot)*basis/uFxHeight;
  switch(uFxMode){
   case 12:driftGold(p,scale,alpha,tint,t,seed,false,baseRgb);break;
   case 13:driftGold(p,scale,alpha,tint,t,seed,true,baseRgb);break;
   case 1:scanEffect(p,scale,alpha,tint,t,seed);break;
   case 2:stardustEffect(p,scale,alpha,tint,t,seed);break;
   case 3:portalEffect(p,scale,alpha,tint,t,seed);break;
   case 4:waterEffect(p,scale,alpha,tint,t,seed);break;
   case 5:latticeEffect(p,scale,alpha,tint,t,seed);break;
   case 7:fireflyEffect(p,scale,alpha,tint,t,seed);break;
   case 9:statueEffect(p,scale,alpha,tint,baseRgb,originP,seed);break;
   case 10:awakenEffect(p,scale,alpha,tint,t,baseRgb,originP,seed);break;
  }
 }
 if(uFxMode<7){
  float finish=smoothstep(.88,1.,t);
  p=mix(p,local,finish);
  scale=mix(scale,baseScale,finish);
  alpha=smoothstep(0.,.095,t)*mix(alpha,baseAlpha,finish);
  tint.a*=1.-finish;
 }
 pos+=basis*(p-local)*uFxHeight;
}

mat3 bowCovariance(mat3 axes,vec2 turn){
 vec3 up=uFxUp,front=uFxFront;
 mat3 plane=outerProduct(up,up)+outerProduct(front,front);
 mat3 rotation=outerProduct(front,up)-outerProduct(up,front);
 return (mat3(1.)+(turn.x-1.)*plane+turn.y*rotation)*axes;
}
`;
