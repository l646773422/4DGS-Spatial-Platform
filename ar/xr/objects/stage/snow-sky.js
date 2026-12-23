import {panoramaGLSL} from './sky-bake.js';
import * as T from '../../../vendor/three/build/three.module.min.js';
import {snowMapping,scattering,steadySun} from './snow-bake.js';

// Compile and dispose reserve programs with the set. Once the sun and
// sky colour have settled, every eye can use the same scattering field.
export function skyEye(sky){
 const wide=sky.material;
 const {uniforms,vertexShader,fragmentShader,depthWrite,depthFunc}=wide;
 if(!uniforms.morningMap)return;
 const day=new T.ShaderMaterial({uniforms,vertexShader,fragmentShader,depthWrite,depthFunc,
  defines:{...wide.defines,MORNING:1}});
 const reserve=new T.Mesh(sky.geometry,day);
 reserve.visible=false;
 sky.add(reserve);
 return ()=>{
  const settled=uniforms.sun.value[1]===steadySun[1]&&uniforms.theatreCues.value.w===1;
  sky.material=settled?day:wide;
  reserve.material=settled?wide:day;
 };
}

export const solarSky=`
 // The low-frequency colour fields use explicit base-level sampling,
 // including in branches where implicit gradients would be undefined.
 float snowNoise(vec2 p){
  #ifdef NOISE_LUT
   vec2 i=floor(p),f=p-i;
   vec2 pair=textureLod(noiseMap,(i+f*f*(3.-2.*f)+.5)/256.,0.).rg;
   return (pair.x*256.+pair.y)/257.;
  #else
   return rockNoise(p);
  #endif
 }
 #if defined(MORNING) || defined(ICE_AIR)
 uniform highp sampler2D morningMap;
 vec3 morningLight(vec3 d){
  // The half chord is sin(azimuth / 2). Use the same change of variables
  // as the morning bake, without the inverse cosine at every reflected ray.
  vec2 chord=normalize(d.xz+vec2(1.e-7))-normalize(sun.xz);
  vec2 q=sqrt(vec2(.5*length(chord),max(d.y,0.)));
  vec3 air=textureLod(morningMap,(q*vec2(319.,191.)+.5)/vec2(320.,192.),0.).rgb;
  return d.y>=0.?air:air+vec3(.019,.054,.152)*.57*(1.-exp2(-d.y*5.));
 }
 #endif
 #ifdef MORNING
 vec3 scattered(vec3 d){return morningLight(d);}
 #else
`+scattering+`
 #endif
 vec3 snowHorizon(vec3 d){
  float wash=max(0.,-d.z)*exp2(-abs(d.x-sun.x)*6.);
  float streak=sq(sq(sq(wash)))*theatreCues.x;
  vec3 snow=mix(vec3(.012,.023,.058),vec3(.146,.221,.374),lightLevel);
  return snow+vec3(.92,.44,.161)*wash*(.13+.47*lightLevel)+vec3(.59,.38,.17)*streak;
 }
 vec3 snowSkyRadiance(vec3 d){
  float angle=length(d-sun);
  #ifdef ICE_AIR
  bool settled=sun.y==${steadySun[1]}&&theatreCues.w==1.;
  vec3 air=settled?morningLight(d):scattered(d);
  #else
  vec3 air=scattered(d);
  #endif
  float solar=smoothstep(-.04,.009,sun.y);
  float aureole=exp2(-angle*38.)*1.92+exp2(-angle*9.)*.29;
  return air+solar*vec3(1.,.44,.114)*aureole;
 }
`;

export const snowSky=solarSky+snowMapping+panoramaGLSL+`
 uniform sampler2D mountainMap,cirrusMap;
 float cirrus(vec3 d){
  if(d.y<.02)return 0.;
  vec2 q=d.xz/(d.y+.097);
  q=vec2(q.x+.54*q.y,q.y-.54*q.x);
  q.x+=clock*.006*airMotion;
  vec2 cloud=textureLod(cirrusMap,(q+10.)/vec2(25.,20.),0.).rg;
  return cloud.r*smoothstep(.02,.16,d.y)*(.46+.68*cloud.g);
 }
 vec3 heavens(vec3 d,float g,float aa){
  float day=theatreCues.w,back=smoothstep(.2,.93,d.z);
  vec3 c=snowSkyRadiance(d);
  float cloud=cirrus(d);
  c=mix(c,mix(vec3(.081,.039,.076),vec3(.89,.448,.199),day),
        .46*cloud*mix(.25,1.,smoothstep(-.8,.86,dot(sun,d))));
  vec3 venus=vec3(.14,.055,.064)*bell((d.y-.104)/.064);
  c+=venus*back*(1.-theatreCues.z*.72);
  c=mix(c,vec3(.012,.019,.047),back*(1.-day)*(1.-smoothstep(.035,.11,d.y)));
  if(d.z>.87){
   vec3 moon=normalize(vec3(.17365,.052-.022*day,.98481));
   vec2 q=vec2(dot(d-moon,vec3(.98481,0.,-.17365)),d.y-moon.y)/.0053;
   float m=length(q);
   float face=m<1.12?.6+.24*rockNoise(q*3.)+.16*rockNoise(q*9.):0.;
   float limb=1.-smoothstep(.86,1.12,m);
   c+=vec3(1.,.81,.62)*(.063*exp2(-m*.86)+face*limb)*(.88-.62*day);
  }
  #ifndef MORNING
  if(day<.98){
   vec2 uv=d.xz/(1.+d.y)*770.;
   vec2 i=floor(uv);
   float star=smoothstep(.993,1.,hash21(i));
   c+=vec3(.65,.81,1.)*star*bell(length(fract(uv)-.5)*4.)*(1.-day)*smoothstep(.055,.32,d.y);
  }
  #endif
  float disc=1.-smoothstep(.00466-aa,.00466+aa,g);
  float rim=bell((g-.38162)/.0112);
  float parhelion=bell((g-.389)/.014)*bell((d.y-sun.y)/.014);
  #ifdef MORNING
  const float flash=0.;
  #else
  float flash=bell((solarAge+.25)/.035)*bell((d.y-sun.y-.0046)/.00085)*bell(g/.006);
  #endif
  vec3 opal=mix(vec3(1.,.26,.092),vec3(.59,.8,1.),smoothstep(.373,.394,g));
  float ice=theatreCues.x*(1.-theatreCues.z*.28);
  c+=opal*ice*(.073*rim+.82*parhelion)*airMotion;
  c+=vec3(.24,4.,1.45)*flash*airMotion;
  c+=mix(vec3(6.2,2.,.36),vec3(9.,7.1,3.75),theatreCues.y)*disc;
  return c;
 }

 vec3 landscape(vec3 eye,vec3 d){
  float g=length(d-sun),aa=max(.00023,fwidth(g)*.56);
  // One effective distance for stereo and small translations. The
  // terrain's direct shadows still use the three authored profiles.
  vec3 ray=d+(eye-house)/90.;
  vec4 peaks=vec4(0.);
  if(ray.y>-.06&&ray.y<.36){
   float az=atan(ray.x,-ray.z);
   float slope=ray.y/max(.00001,length(ray.xz));
   vec2 uv=vec2(.5+(az+stretch*clamp(az,-valley,valley))/arc,
                (slope-slopeRange.x)/slopeRange.y);
   peaks=panoramaSample(mountainMap,uv);
  }
  vec3 c=2.*peaks.rgb;
  #ifndef MORNING
   vec3 shadow=vec3(.052,.098,.239)*c.b;
   c=mix(shadow,c,smoothstep(-.025,.066,sun.y)*theatreCues.w);
  #endif
  c+=vec3(1.,.383,.078)*exp2(-g*14.)*(.082+.91*theatreCues.w)*peaks.a;
  if(peaks.a<1.){
   vec3 sky;
   if(d.y<-.028)sky=snowHorizon(d);
   else{
    sky=heavens(d,g,aa);
    if(d.y<0.)sky=mix(sky,snowHorizon(d),smoothstep(0.,.028,-d.y));
   }
   c+=sky*(1.-peaks.a);
  }
  // Near ice crystals catch the sundog even with a ridge behind them.
  float sundog=bell((g-.389)/.015)*bell((d.y-sun.y)/.009);
  c+=vec3(.137,.074,.024)*sundog*theatreCues.z*airMotion;
  return c;
 }
`;
