import {weather} from './steppe-weather.js';

export const alpsBackdropGLSL=`
 uniform samplerCube alpsCube;
 uniform vec2 skyTurn;
 // Undo the display curve baked into the 20K sRGB photograph once in linear RGB
 // so displayRGB(c * gain) preserves true alpine sky, snow peaks, and meadow tones.
 vec3 alpsSceneLight(vec3 c){
  vec3 s=clamp(c,0.,.99);
  vec3 a=2.51-2.43*s,b=.59*s-.03;
  return max(vec3(0.),(b+sqrt(max(vec3(0.),b*b+.56*a*s)))/(2.*a));
 }
 vec3 alpsSample(vec3 d,float bias){
  vec3 ray=d;
  ray.xz=mat2(skyTurn.x,skyTurn.y,-skyTurn.y,skyTurn.x)*ray.xz;
  // Gently lower the photographic horizon pitch so the towering snow-capped
  // alpine peaks and crisp sky frame the dancer naturally from the viewing seat.
  ray.y=max(ray.y+.055,-.16);
  ray=normalize(ray);
  vec3 photo=alpsSceneLight(texture(alpsCube,ray,bias).rgb)*1.05;
  float lum=dot(photo,vec3(.2126,.7152,.0722));
  return mix(vec3(lum),photo,1.06);
 }
 vec3 alpsLit(vec3 d,float bias){
  vec3 photo=alpsSample(d,bias);
  vec3 twilight=photo*vec3(.22,.34,.52);
  if(sunSweep.z>.001){
   float reach=mix(46.,392.,smoothstep(0.,.24,max(0.,d.y)))+dot(normalize(d.xz+1e-5),-sun.xz)*20.;
   float front=smoothstep(reach-34.,reach+18.,sunSweep.x)*smoothstep(16.,32.,sunSweep.x);
   float rim=front*(1.-front)*4.*sunSweep.y;
   return mix(twilight,photo,max(.28*lightLevel,front))+photo*amber*rim*.32;
  }
  float daylight=clamp(.42*lightLevel+.58*theatreCues.z,0.,1.);
  return mix(twilight,photo,daylight);
 }
`;

export const steppeSky=weather+alpsBackdropGLSL+`
 uniform vec4 kiteA,kiteB;
 uniform vec2 bank;
 float dawnShaft(vec3 eye,vec3 d){
  vec2 slope=sun.xz/sun.y;
  vec2 o=(eye.xz-eye.y*slope+vec2(12.*(1.-uRitual.y),0.))*vec2(1.,.72);
  vec2 v=(d.xz-d.y*slope)*vec2(1.,.72);
  float t=clamp(-dot(o,v)/max(.001,dot(v,v)),0.,min(32.,max(0.,eye.y)/max(.001,-d.y)));
  float r=length(o+t*v);
  return uRitual.w*(1.-smoothstep(.55+uRitual.z,1.8+uRitual.z,r))*
   smoothstep(0.,1.6,t)*(1.-smoothstep(5.,15.,eye.y+t*d.y));
 }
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
  vec3 c=alpsLit(d,-.3);
  if(sunSweep.w>.001){
   float glow=exp2(-length(d-sun)*6.);
   c+=amber*sunSweep.w*glow*(.24+.95*glow);
  }
  if(uRitual.w>0.)c+=amber*.116*dawnShaft(eye,d);
  if(d.z<-.75&&d.y>.08&&d.y<.42&&abs(d.x)<.53){
   c=kite(c,eye,d,kiteA,bank.x);
   c=kite(c,eye,d,kiteB,bank.y);
  }
  return c;
 }
`;
