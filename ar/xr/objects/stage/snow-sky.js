import * as T from '../../../vendor/three/build/three.module.min.js';
import {bedrock,snowMapping} from './snow-bake.js';

// Keep the reserve program in the normal warm-up and disposal traversal.
// The wide view needn't allocate registers for the telephoto rock shader.
export function skyEye(sky){
 const wide=sky.material;
 const {uniforms,vertexShader,fragmentShader,depthWrite,depthFunc}=wide;
 const close=new T.ShaderMaterial({uniforms,vertexShader,fragmentShader,depthWrite,depthFunc,
  defines:{...wide.defines,SNOW_CLOSE:1}});
 const reserve=new T.Mesh(sky.geometry,close);
 reserve.visible=false;
 sky.add(reserve);
 return view=>{
  const pitch=2/Math.abs(view.projection[5]*view.viewport.height);
  sky.material=pitch<.00085?close:wide;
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
 vec3 scattered(vec3 d){
  float az=acos(clamp(dot(normalize(sun.xz),normalize(d.xz+vec2(1.e-7))),-1.,1.));
  float h=sqrt(max(0.,asin(clamp(d.y,0.,1.))*.63661977));
  vec2 uv=vec2((.5+127.*az/PI_N)/128.,(skyLayer.x*64.+.5+63.*h)/384.);
  vec3 sky=mix(textureLod(skyLUT,uv,0.).rgb,textureLod(skyLUT,uv+vec2(0.,1./6.),0.).rgb,skyLayer.y);
  float nearSun=exp2(-5.*az),day=theatreCues.w;
  vec3 zenith=mix(vec3(.004,.011,.033),vec3(.019,.054,.152),day);
  float over=1.-exp2(-d.y*5.);
  vec3 response=mix(vec3(.76,.69,.79),vec3(.6,.47,.56),day);
  vec3 air=zenith*(.44+.57*over)+sky*response/(1.+sky*vec3(.28,.15,.104));
  air+=nearSun*exp2(-h*6.)*mix(vec3(.27,.066,.025),vec3(.48,.154,.029),day);
  return air;
 }
 vec3 snowSkyRadiance(vec3 d){
  float angle=length(d-sun);
  vec3 air=scattered(d);
  float solar=smoothstep(-.04,.009,sun.y);
  float aureole=exp2(-angle*38.)*1.92+exp2(-angle*9.)*.29;
  return air+solar*vec3(1.,.44,.114)*aureole;
 }
 vec3 farSnow(vec2 xz,vec3 ray){
  float sunward=exp2(-abs(ray.x-sun.x)*6.)*max(0.,-ray.z);
  float fog=.6+.4*snowNoise(xz*vec2(.25,.97));
  float w=1.-smoothstep(5.,9.6,abs(xz.x-.176*xz.y)+fog*.55);
  w*=1.-smoothstep(-24.,-8.,xz.y);
  vec3 sky=mix(vec3(.012,.023,.058),vec3(.168,.236,.364),lightLevel);
  float glitter=exp2(-abs(ray.x-sun.x)*45.)*(.36+.64*fog)*theatreCues.x*w;
  vec3 snow=sky*(.77+.23*fog)+vec3(.92,.44,.161)*(.17+.57*lightLevel)*sunward*fog;
  return snow+vec3(1.,.69,.31)*glitter;
 }
`;

export const snowSky=solarSky+snowMapping+bedrock+`
 uniform sampler2D ridgeAtlas,cirrusMap;
 float cirrus(vec3 d){
  if(d.y<.02)return 0.;
  vec2 q=d.xz/(d.y+.097);
  q=vec2(q.x+.54*q.y,q.y-.54*q.x);
  q.x+=clock*.006*airMotion;
  float cloud=textureLod(cirrusMap,(q+10.)/vec2(25.,20.),0.).r;
  float needles=textureLod(cirrusMap,.5+d.xz/(13.5*(d.y+.13)),0.).g;
  return cloud*smoothstep(.02,.16,d.y)*(.46+.68*needles);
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
  if(day<.98){
   vec2 uv=d.xz/(1.+d.y)*770.;
   vec2 i=floor(uv);
   float star=smoothstep(.993,1.,hash21(i));
   c+=vec3(.65,.81,1.)*star*bell(length(fract(uv)-.5)*4.)*(1.-day)*smoothstep(.055,.32,d.y);
  }
  float disc=1.-smoothstep(.00466-aa,.00466+aa,g);
  float rim=bell((g-.38162)/.0112);
  float parhelion=bell((g-.389)/.014)*bell((d.y-sun.y)/.014);
  float flash=bell((solarAge+.25)/.035)*bell((d.y-sun.y-.0046)/.00085)*bell(g/.006);
  vec3 opal=mix(vec3(1.,.26,.092),vec3(.59,.8,1.),smoothstep(.373,.394,g));
  float ice=theatreCues.x*(1.-theatreCues.z*.28);
  c+=opal*ice*(.073*rim+.82*parhelion)*airMotion;
  c+=vec3(.24,4.,1.45)*flash*airMotion;
  c+=mix(vec3(6.2,2.,.36),vec3(9.,7.1,3.75),theatreCues.y)*disc;
  return c;
 }

 vec3 ridge(float az,float y,float h,float ring,vec3 strip,float cover,float zoom){
  #ifdef SNOW_CLOSE
  // When a telephoto view magnifies individual texels, recover the
  // original full-frequency relief, with the camera's own mip footprint.
  vec2 bedding=vec2(0.),dx=vec2(0.),dy=vec2(0.);
  if(zoom>0.){
   bedding=strataUV(az,y,ring);
   dx=dFdx(bedding);dy=dFdy(bedding);
  }
  #endif
  if(cover<=0.)return vec3(0.);
  vec4 sampleRock=textureLod(ridgeAtlas,ridgeUV(az,y,strip),0.);
  #ifdef SNOW_CLOSE
  if(zoom>0.)sampleRock=mix(sampleRock,coefficients(az,y,h,ring,bedding,dx,dy),zoom);
  #endif
  float t=clamp(y/max(.03,h),.025,.978);
  float glow=smoothstep(-.052,.015,sun.y+(ring-1.)*.045);
  float raking=glow*smoothstep(.51,.865,sampleRock.b+.13*theatreCues.z);
  vec3 ice=mix(vec3(.017,.034,.088),vec3(.105,.175,.327),lightLevel);
  vec3 crag=ice*2.25*(sampleRock.r*vec3(.16,.193,.25)+sampleRock.g);
  crag+=vec3(.767,.285,.092)*raking*sampleRock.a*1.75;
  float a=abs(az+.17453);
  float closeSun=exp2(-min(a,2.*PI_N-a)*4.1);
  float centre=1.-smoothstep(.052,.226,abs(az));
  float haze=clamp(.043+.071*ring+.26*(1.-t)+.23*centre+.16*closeSun,.06,.91);
  vec3 veil=mix(vec3(.013,.027,.069),vec3(.176,.245,.39),theatreCues.w)+
   vec3(1.,.377,.127)*(.07+.57*theatreCues.w)*closeSun;
  crag=mix(crag,veil,haze);
  return crag*cover;
 }

 vec3 landscape(vec3 eye,vec3 d){
  float g=length(d-sun),aa=max(.00023,fwidth(g)*.56);
  // Intersect only rays that can reach the 46 / 90 / 180 m walls.
  // Keep the silhouette derivatives in uniform control flow, including
  // at the sun. Max heights in the shipped half profile: 5.63, 17.38, 58.85 m.
  float horizontal=max(.00001,length(d.xz)),slope=d.y/horizontal;
  float offset=length(eye.xz);
  bool band=d.y<.48&&eye.y+slope*(46.-offset)>-.7&&
   (slope<0.||eye.y+slope*(180.-offset)<62.||eye.y+slope*(90.-offset)<20.||eye.y+slope*(46.-offset)<8.);
  vec3 az=vec3(0.),h=vec3(0.),y=vec3(0.);
  if(band){
   vec2 dir=d.xz/horizontal;
   float side=dot(eye.xz,vec2(-dir.y,dir.x));
   vec3 dist=sqrt(max(vec3(0.),vec3(2116.,8100.,32400.)-side*side))-dot(eye.xz,dir);
   az=atan(eye.x+dir.x*dist,-eye.z-dir.y*dist);
   h=vec3(profileHeight(skyline,0.,az.x),profileHeight(skyline,1.,az.y),profileHeight(skyline,2.,az.z));
   y=eye.y+dist*slope;
  }
  vec3 px=max(vec3(.003),.82*fwidth(h-y));
  vec3 coverage=vec3(0.);
  if(band){
   coverage=(1.-smoothstep(-px,px,y-h))*smoothstep(-.43,.26,y)*step(y,vec3(6.,18.,60.));
   coverage.y*=1.-coverage.x;
   coverage.z*=1.-coverage.x-coverage.y;
  }
  float zoom=1.-smoothstep(.00053,.00085,2.*inverseProjection[1][1]/viewport.w);
  vec4 acc=vec4(0.);
  acc.a=dot(coverage,vec3(1.));
  acc.rgb=ridge(az.x,y.x,h.x,0.,nearStrip,coverage.x,zoom)
         +ridge(az.y,y.y,h.y,1.,midStrip,coverage.y,zoom)
         +ridge(az.z,y.z,h.z,2.,farStrip,coverage.z,zoom);
  acc.rgb+=vec3(1.,.383,.078)*exp2(-g*14.)*(.082+.91*theatreCues.w)*acc.a;
  if(acc.a<1.&&d.y<-.0001){
   vec2 xz=eye.xz-(eye.y/d.y)*d.xz;
   float ground=1.-smoothstep(49.,148.,length(xz));
   if(ground>0.)acc+=vec4(farSnow(xz,d),1.)*((1.-acc.a)*ground);
  }
  vec3 c=acc.rgb;
  if(acc.a<1.)c+=(1.-acc.a)*heavens(d,g,aa);
  // Near ice crystals catch the sundog even with a ridge behind them.
  float sundog=bell((g-.389)/.015)*bell((d.y-sun.y)/.009);
  c+=vec3(.137,.074,.024)*sundog*theatreCues.z*airMotion;
  return c;
 }
`;
