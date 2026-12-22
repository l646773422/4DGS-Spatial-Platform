import * as T from '../../../vendor/three/build/three.module.min.js';
import {bedrock,snowMapping,scattering,steadySun,sampleArc} from './snow-bake.js';

// Compile and dispose reserve programs with the set. Once the sun and
// sky colour have settled, every eye can use the same scattering field.
export function skyEye(sky){
 const wide=sky.material;
 const {uniforms,vertexShader,fragmentShader,depthWrite,depthFunc}=wide;
 const texel=sampleArc/uniforms.ridgeAtlas.value.image.width;
 uniforms.reliefWeight={value:0};
 function variant(defines){
  const material=new T.ShaderMaterial({uniforms,vertexShader,fragmentShader,depthWrite,depthFunc,
   defines:{...wide.defines,...defines}});
  const reserve=new T.Mesh(sky.geometry,material);
  reserve.visible=false;
  sky.add(reserve);
  return {material,reserve};
 }
 const close=variant({SNOW_CLOSE:1});
 const day=uniforms.morningMap?variant({MORNING:1}):null;
 return view=>{
  // Fade to analytic detail as the angular footprint falls below two
  // atlas texels. This also adapts to smaller GPU texture-size limits.
  const pitch=2/Math.abs(view.projection[5]*view.viewport.height);
  const weight=1-T.MathUtils.smoothstep(pitch,1.8*texel,2*texel);
  uniforms.reliefWeight.value=weight;
  const settled=uniforms.sun.value[1]===steadySun[1]&&uniforms.theatreCues.value.w===1;
  const active=weight>0?close:settled?day:null;
  // The first view may already be zoomed or in full sun. Keep every
  // inactive variant in the renderer's cold compilation traversal.
  sky.material=active?.material??wide;
  close.reserve.material=active===close?wide:close.material;
  if(day)day.reserve.material=active===day?wide:day.material;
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
 uniform float reliefWeight;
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
  vec4 sampleRock=textureLod(ridgeAtlas,ridgeUV(az,y,h,strip),0.);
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

 // The horizon rings all see the same perpendicular displacement. In the
 // central 8 m, asin(side/46) through x^7 errs by less than 5e-9 rad.
 vec3 meridians(vec2 dir,float side,float offset){
  float az=atan(dir.x,-dir.y);
  vec3 x=side/vec3(46.,90.,180.),s=x*x;
  vec3 arc=offset<8.?x*(1.+s*(1./6.+s*(.075+s*(5./112.)))):asin(clamp(x,-1.,1.));
  return mod(az+arc+PI_N,2.*PI_N)-PI_N;
 }
 vec3 landscape(vec3 eye,vec3 d){
  float g=length(d-sun),aa=max(.00023,fwidth(g)*.56);
  float horizontal=max(.00001,length(d.xz)),slope=d.y/horizontal;
  float offset=length(eye.xz);
  // Conservative support for the authored half profile plus the
  // silhouette kernel, including rays from a translated eye.
  vec3 radii=vec3(46.,90.,180.);
  vec3 limits=eye.y+slope*(radii-offset);
  bool band=d.y<.48&&limits.x>-.7&&(slope<0.||any(lessThan(limits,vec3(8.,20.,62.))));
  vec3 az=vec3(0.),h=vec3(0.),y=vec3(0.);
  if(band){
   vec2 dir=d.xz/horizontal;
   float side=dot(eye.xz,vec2(-dir.y,dir.x));
   vec3 dist=sqrt(max(vec3(0.),radii*radii-side*side))-dot(eye.xz,dir);
   az=meridians(dir,side,offset);
   h=vec3(profileHeight(skyline,0.,az.x),profileHeight(skyline,1.,az.y),profileHeight(skyline,2.,az.z));
   y=eye.y+dist*slope;
  }
  vec3 px=max(vec3(.003),.82*fwidth(h-y));
  vec4 acc=vec4(0.);
  #ifdef SNOW_CLOSE
   float zoom=reliefWeight;
  #else
   const float zoom=0.;
  #endif
  vec3 coverage=vec3(0.);
  if(band){
   coverage=(1.-smoothstep(-px,px,y-h))*smoothstep(-.43,.26,y)*step(y,vec3(6.,18.,60.));
   coverage.y*=1.-coverage.x;
   coverage.z*=1.-coverage.x-coverage.y;
   acc.a=dot(coverage,vec3(1.));
  }
  #ifndef SNOW_CLOSE
  if(acc.a>0.){
  #endif
   acc.rgb=ridge(az.x,y.x,h.x,0.,nearStrip,coverage.x,zoom)
          +ridge(az.y,y.y,h.y,1.,midStrip,coverage.y,zoom)
          +ridge(az.z,y.z,h.z,2.,farStrip,coverage.z,zoom);
   acc.rgb+=vec3(1.,.383,.078)*exp2(-g*14.)*(.082+.91*theatreCues.w)*acc.a;
  #ifndef SNOW_CLOSE
  }
  #endif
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
