import {panoramaGLSL} from './sky-bake.js';
import {weather,cumulusSky} from './steppe-weather.js';
import {stripMapping} from './steppe-panorama.js';

export const steppeSky=weather+cumulusSky+stripMapping+panoramaGLSL+`
 uniform sampler2D horizonMap;
 uniform vec4 kiteA,kiteB;
 uniform vec2 bank;
 vec3 kite(vec3 c,vec3 eye,vec3 d,vec4 center,float tilt){
  float t=(center.z-eye.z)/d.z;
  vec2 q=eye.xy+d.xy*t-center.xy;
  if(max(abs(q.x),abs(q.y))>1.3)return c;
  float angle=tilt+.32*max(gesture.y,0.);
  q=mat2(cos(angle),sin(angle),-sin(angle),cos(angle))*q;
  float wing=abs(q.x);
  float feather=.062*sin(wing*46.)*smoothstep(.69,1.08,wing);
  float line=abs(q.y-(.22+center.w)*wing+.11*wing*wing+feather);
  float shape=min(max(wing-1.11,line-.104+.052*wing),length(q*vec2(1.,.49))-.112);
  return mix(c,vec3(.039,.038,.041),.92*(1.-smoothstep(-.047,.062,shape)));
 }
 vec3 landscape(vec3 eye,vec3 d){
  // Reproject the strip at the 76 m camp radius. Both eyes and lateral
  // head travel see the tents move against the distant cloud layer.
  vec3 ground=vec3(.137,.165,.083)*(.32+.68*lightLevel);
  float az=atan(d.x,-d.z+1e-8)*.15915494309;
  float horizontal=max(.00001,length(d.xz));
  vec2 dir=d.xz/horizontal;
  float side=dot(eye.xz,vec2(-dir.y,dir.x))/76.;
  float distance=sqrt(max(0.,1.-side*side))-dot(eye.xz,dir)/76.;
  float slope=eye.y/76.+distance*d.y/horizontal;
  // The cubic expansion stays within half a texel over the 22 m pasture.
  vec2 uv=stripUV(az*2.*PI_N+side*(1.+side*side/6.),slope);
  vec4 land=panoramaSample(horizonMap,uv,d.y>=-.12&&d.y<.45);
  if(d.y<-.12){
   if(uRitual.w>0.)ground+=amber*.116*dawnShaft(eye,d);
   return ground;
  }
  if(d.y<.45){
   land.rgb*=1.25*land.rgb/max(.001,land.a);
   vec3 dawn=land.rgb*vec3(.26,.38,.54);
   if(sunSweep.z>.001){
    // Estimate depth from the strip's elevation. The camp spans slopes
    // .05–.10 towards the sun. Keep its roofs ahead of the high ridges.
    float reach=mix(46.,392.,smoothstep(.018,.22,slope))+dot(dir,-sun.xz)*20.;
    float front=smoothstep(reach-34.,reach+18.,sunSweep.x)*smoothstep(16.,32.,sunSweep.x);
    float rim=front*(1.-front)*4.*sunSweep.y;
    float baseLit=.28*lightLevel;
    land.rgb=mix(dawn,land.rgb,max(baseLit,front))+land.rgb*amber*rim*.38;
   }else{
    land.rgb=mix(dawn,land.rgb,.42*lightLevel+.58*theatreCues.z);
   }
   if(d.y<-.055)land=mix(land,vec4(ground,1.),smoothstep(.055,.12,-d.y));
  }
  vec3 c=land.rgb;
  #ifdef STEPPE_DEFER
   if(land.a<1.)c+=(1.-land.a)*dome(eye,d,az);
  #else
   if(d.y>-.055)c+=(1.-land.a)*dome(eye,d,az);
  #endif
  if(uRitual.w>0.)c+=amber*.116*dawnShaft(eye,d);
  if(d.z<-.75&&d.y>.069&&d.y<.41&&abs(d.x)<.53){
   c=kite(c,eye,d,kiteA,bank.x);
   c=kite(c,eye,d,kiteB,bank.y);
  }
  return c;
 }
`;
