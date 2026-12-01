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

export const gaussianEffectShader=`
uniform int uFxMode;
uniform float uFxProgress,uFxHeight,uFxParticleFraction;
uniform vec3 uFxPivot,uFxUp,uFxRight,uFxFront;

vec4 effectSeed(uint hash){
 return vec4(uvec4(hash,hash>>8u,hash>>16u,hash>>24u)&255u)/255.;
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

void applyActorEffect(inout vec3 pos,inout vec3 scale,inout float alpha,out vec4 tint,out vec2 bowTurn){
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
  switch(uFxMode){
   case 1:scanEffect(p,scale,alpha,tint,t,seed);break;
   case 2:stardustEffect(p,scale,alpha,tint,t,seed);break;
   case 3:portalEffect(p,scale,alpha,tint,t,seed);break;
   case 4:waterEffect(p,scale,alpha,tint,t,seed);break;
   case 5:latticeEffect(p,scale,alpha,tint,t,seed);break;
   case 7:fireflyEffect(p,scale,alpha,tint,t,seed);break;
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
