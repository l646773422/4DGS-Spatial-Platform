import {groundingGLSL} from './grounding.js';
import {softGlowGLSL} from './soft-glow.js';

export const surfaceVertex=`
 varying vec3 p,normalV,eye;
 varying vec2 st;
 uniform mat4 stageInverse;
 void main(){
  vec4 world=modelMatrix*vec4(position,1.);
  p=(stageInverse*world).xyz;
  eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  st=uv;
  normalV=normal;
  gl_Position=projectionMatrix*viewMatrix*world;
 }`;

const lighting=softGlowGLSL+`
 uniform float seconds,punch,chorus,hold,signal,panels,gain;
 uniform vec4 ringSpec;
 varying vec3 p,normalV,eye;
 varying vec2 st;
 const float tau=6.28318531;
 const vec3 cherry=vec3(1.,.017,.194);
 const vec3 pink=vec3(.98,.085,.624);
 const vec3 grape=vec3(.38,.042,1.);
 const vec3 pearl=vec3(1.,.71,.9);
 float tooth(float x){return abs(fract(x+.5)-.5);}
 vec3 led(float a){
  return mix(grape,cherry,.55+.45*sin(5.*a+.57*seconds));
 }
 float hit(float a){
  return exp(-4.7*tooth(1.41*abs(a)-seconds*.63))*(.38+.62*punch);
 }
`;

export const deckFragment=lighting+groundingGLSL+`
 uniform vec4 viewport,steps;
 #ifdef PREMIERE
 uniform sampler2D dancerMap;
 uniform float dancerGain;
 #endif
 float grain(vec2 x){return fract(52.982*fract(dot(x,vec2(.06711056,.00583715))));}
 void main(){
  float r=length(p.xz),a=atan(p.x,-p.z);
  float band=min(min(abs(r-steps.x),abs(r-steps.y)),abs(r-steps.z));
  float e=1.-smoothstep(.015,.037,band);
  float seams=tooth(a*8./tau);
  vec3 view=normalize(eye-p);
  float fres=pow(1.-abs(view.y),3.);
  // Reflect the same rear emissive annulus analytically. The fine radial
  // brushing broadens its reflection without a full-screen blur pass.
  vec3 ray=vec3(-view.x,view.y,-view.z);
  float k=(p.z-ringSpec.z)/max(.001,-ray.z);
  vec2 q=p.xy+ray.xy*k-ringSpec.xy;
  float grainV=grain(floor(vec2(r*242.,a*58.)))-.5;
  float rim=length(q)-ringSpec.w;
  float glimmer=softGlow((rim+.17*grainV)*9.)*step(.0,k)*step(ray.z,-.04);
  float metal=.73+.24*grainV+.07*sin(r*519.);
  vec3 c=vec3(.011,.009,.026)*metal;
  c+=pink*glimmer*(.43+.62*fres)*metal;
  c+=led(a)*(.029+.11*fres)*(.25+hit(a))*metal;
  c+=mix(grape,pink,.61)*softGlow((r-1.82)*158.)*.32;
  c+=pearl*.091*softGlow(158.*seams)*smoothstep(1.32,1.94,r);
  c+=led(a)*.037*softGlow(59.*(r-1.44-.12*punch));
  #ifdef PREMIERE
  if(dancerGain>0.&&r<steps.x){
   vec2 uv=(gl_FragCoord.xy-viewport.xy)/viewport.zw;
   vec2 smear=vec2(.0005,.002)*(.86+grainV);
   vec4 stamp=.6*texture2D(dancerMap,uv)+.2*(texture2D(dancerMap,uv+smear)+texture2D(dancerMap,uv-smear));
   vec3 reflection=pow(clamp(stamp.rgb/max(stamp.a,.002),vec3(0.),vec3(1.)),vec3(2.2));
   c=mix(c,reflection,stamp.a*(.34+.42*fres));
  }
  #endif
  if(r>steps.z+.01){
   float strips=softGlow((r-3.08)*112.)+.53*softGlow((r-5.04)*32.);
   float ticks=softGlow(tooth(a*36./tau)*61.);
   float aisle=pow(.5+.5*cos(a*33.),7.)*softGlow((r-4.71)*3.);
   c+=led(a)*(.084+.29*hit(a))*(.21+1.62*aisle)+ticks*pink*.26;
   c+=pink*strips*.64+grape*softGlow((r-3.21)*72.)*.41;
  }
  c=groundDancer(c,p.xz);
  float strip=softGlow((tooth((p.y+.041)/steps.w))*10.7)*e;
  vec3 rail=led(a)*(.79+.38*chorus+.62*hit(a))+pink*.37;
  c+=rail*(.31*softGlow(band*71.)+strip*1.56);
  c+=pearl*e*softGlow(tooth((p.y+.024)/steps.w)*17.)*.72;
  c+=cherry*softGlow((band-.042)*170.)*.28;
  gl_FragColor=linearToOutputTexel(vec4(c*gain,1.));
 }`;

export const wallFragment=lighting+`
 void main(){
  float a=atan(p.x,-p.z),y=p.y;
  float edge=smoothstep(.19,.65,abs(a));
  vec2 cell=vec2(a*panels/tau,(y+.24)*1.57);
  vec2 d=abs(fract(cell+.5)-.5);
  float mullion=softGlow(d.x*81.)+softGlow(d.y*98.);
  float screen=(1.-smoothstep(3.46,4.55,y))*smoothstep(-.9,-.29,y);
  float panel=0.54+.36*cos(floor(cell.x)*61.17+floor(cell.y)*3.512+seconds*.45);
  vec3 ink=led(a);
  float ledMask=.77+.23*sin(y*231.)*sin(cell.x*118.);
  // Leave a dark, unbroken lane behind the performer's highest gestures.
  float cut=.068+.932*edge;
  vec3 c=vec3(.006,.004,.019)+ink*screen*cut*panel*.094*ledMask;
  c+=ink*cut*screen*(.13+.24*hit(a))*mullion;
  float slash=tooth((y*.34+abs(a)*1.71+.14*sin(seconds*.89)));
  float echo=tooth(y*.48-abs(a)*2.41-seconds*.103);
  float lead=softGlow(slash*75.)+.48*softGlow((slash-.067)*132.);
  c+=.76*screen*edge*(1.-.83*hold)*(ink*lead*(.46+hit(a))+grape*softGlow(echo*107.)*.54);
  float pulse=pow(.5+.5*cos(61.*a+seconds*2.41),3.);
  c+=pink*softGlow((y-.44)*26.)*(.17+.56*pulse);
  c+=ink*(.63+.74*hit(a))*softGlow((y-3.69)*45.);
  c+=pearl*.58*softGlow(tooth(a*panels*4./tau)*16.)*softGlow((y-3.53)*49.);
  c+=ink*.16*softGlow((y-1.24)*1.81)*edge;
  gl_FragColor=linearToOutputTexel(vec4(c*gain,1.));
 }`;

export const haloFragment=lighting+`
 void main(){
  vec2 delta=p.xy-ringSpec.xy;
  float r=length(delta),d=r-ringSpec.w,a=atan(delta.y,delta.x);
  float segment=tooth(a*48./tau);
  float crown=smoothstep(.0,.26,delta.y+1.64);
  float streak=pow(.5+.5*cos(3.*a-seconds*1.69),6.);
  float focus=.32+1.12*punch+.74*chorus+.34*signal;
  vec3 hue=mix(cherry,pink,.51+.49*sin(a*2.+.68*seconds));
  vec3 c=hue*(.83+.75*focus)*softGlow(d*14.);
  c+=hue*.38*softGlow(d*3.8);
  c+=pearl*(1.76+1.21*streak)*softGlow(63.*d);
  c+=grape*(.66+.65*streak)*softGlow(111.*(d-.146));
  c+=pink*softGlow((d+.104)*114.)*(.29+.92*smoothstep(.08,.11,segment));
  c+=pearl*.95*softGlow(d*86.-18.)*smoothstep(.35,.42,segment);
  float limit=1.-smoothstep(.38,.58,abs(d));
  gl_FragColor=vec4(c*gain,crown*limit);
  #include <colorspace_fragment>
 }`;
