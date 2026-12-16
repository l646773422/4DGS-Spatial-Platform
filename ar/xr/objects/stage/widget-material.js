import {softGlowGLSL} from './soft-glow.js';

export const widgetVertex=`
 attribute vec2 style;
 attribute vec4 anchor,controls,ink;
 uniform float seconds,still;
 varying vec4 tint,params;
 varying vec2 st;
 varying vec3 sight,facet;
 void main(){
  float u=controls.x,c=cos(u),s=sin(u);
  mat3 yaw=mat3(c,0.,-s,0.,1.,0.,s,0.,c);
  float time=seconds*controls.z*(1.-still);
  vec3 p=position;
  #ifdef BALLOONS
   p.x+=p.y*.064*sin(time*1.83+anchor.x);
   p.z+=p.y*.046*cos(time*1.26+anchor.z);
  #endif
  #ifdef SHARDS
   p.y+=.073*sin(time*1.94+style.y)*smoothstep(.0,.8,p.y);
  #endif
  vec4 mv=modelViewMatrix*vec4(anchor.xyz+yaw*p*controls.y,1.);
  sight=-mv.xyz;facet=normalMatrix*yaw*normal;
  tint=vec4(ink.rgb,anchor.w);
  params=vec4(style.x,style.y,time,controls.w);
  st=uv;
  gl_Position=projectionMatrix*mv;
 }`;

export const widgetFragment=softGlowGLSL+`
 varying vec4 tint,params;
 varying vec2 st;
 varying vec3 sight,facet;
 uniform float pulse;
 #ifdef SCORE
 // Seven segments, driven directly by the sampled transport. No texture upload
 // or wall clock is needed for replay, scrubbing or a frozen last second.
 int digits(int n){
  if(n==0)return 63;if(n==1)return 6;if(n==2)return 91;if(n==3)return 79;
  if(n==4)return 102;if(n==5)return 109;if(n==6)return 125;if(n==7)return 7;
  if(n==8)return 127;return 111;
 }
 float glyph(vec2 p,int n){
  int mask=digits(n);
  int h=p.y>.53?1:p.y<-.53?8:64;
  int v=p.y>0.?(p.x>0.?2:32):(p.x>0.?4:16);
  vec2 a=vec2(max(abs(p.x)-.351,0.),min(abs(p.y),abs(abs(p.y)-.98)));
  vec2 b=vec2(abs(abs(p.x)-.46),max(abs(abs(p.y)-.49)-.347,0.));
  float dist=min((mask&h)==0?9.:length(a),(mask&v)==0?9.:length(b));
  return 1.-smoothstep(.07,.143,dist)+.53*softGlow(dist*5.);
 }
 vec3 board(vec2 p,vec3 hue){
  int remaining=int(params.w+.5),minutes=remaining/60,seconds=remaining%60;
  float x=abs(p.x);
  bool outer=x>.398;
  int n=p.x<0.?(outer?minutes/10:minutes%10):(outer?seconds%10:seconds/10);
  float numeral=glyph(vec2((p.x-sign(p.x)*(outer?.616:.222))*4.7,p.y*1.94),n)*step(.071,x)*step(x,.817);
  float colon=softGlow(length(vec2(p.x*2.16,abs(p.y)-.21))*16.);
  float rail=min(1.-abs(p.y),2.17*(1.-x));
  float token=softGlow((abs(p.y)-.772)*51.)*step(abs(fract(p.x*13.)-.5),.22);
  return vec3(.018,.008,.045)+hue*(.09+.63*softGlow((rail-.069)*41.)+.38*token)+
   mix(hue,vec3(1.),.69)*(numeral+colon*1.76);
 }
 #endif
 void main(){
  float kind=floor(params.x+.5),time=params.z,phase=params.y;
  vec3 hue=tint.rgb,col;
  float alpha=tint.a;
  vec2 p=st*2.-1.;
  vec3 n=normalize(facet),v=normalize(sight);
  float rim=pow(max(0.,1.-abs(dot(n,v))),2.3);
  float key=max(0.,dot(n,normalize(vec3(-.34,.71,.52))));
  float spot=pow(max(0.,dot(reflect(-v,n),normalize(vec3(.69,.46,.52)))),17.);
  #ifdef SCORE
  if(kind==3.)col=board(p,hue);
  else col=.052*hue+.087*rim;
  #elif defined(HALO)
  float r=length(p),a=atan(p.y,p.x);
  float streak=pow(.5+.5*sin(4.*a+time*2.4),3.);
  float filament=softGlow((r-.845)*124.);
  float bracket=smoothstep(.41,.475,abs(fract(a*2.546+.16*time)-.5));
  alpha*=min(1.,filament*(.42+.71*streak)+bracket*softGlow((r-.786)*142.));
  col=hue*1.37+vec3(.43*streak);
  #else
  if(kind==0.)col=.021+.057*hue+.093*rim+.047*key+vec3(.46*spot);
  else if(kind==1.)col=vec3(.42,.38,.52)+.21*hue+vec3(.59*rim+spot);
  else if(kind==2.)col=hue*(.77+pulse*.29)+vec3(.32*rim+.43*key);
  else if(kind==5.){
   vec3 silk=mix(hue,vec3(.32,.15,.84),.87*fract(phase*.682));
   col=silk*(.31+.68*key+.49*rim)+vec3(.089*key+.78*spot)+vec3(.63,.33,.4)*rim;
  }else if(kind==6.){
   col=hue*(.19+.62*key+rim*.38)+vec3(.31,.67,1.)*(.19+.38*spot+.14*sin(phase*2.71+time));
  }else if(kind==7.){
   float box=max(abs(p.x)*2.42,abs(p.y+.248)*1.86);
   float gloss=softGlow((p.x+.22*p.y+.56)*12.);
   alpha*=.18+.68*softGlow((box-1.)*15.)+.23*gloss;
   col=mix(vec3(.63,.76,1.),hue,.35);
  }else if(kind==8.)col=mix(hue,vec3(1.),.67)*(1.37+.58*pulse);
  else{
   float flare=softGlow(length(p)*6.)*(.84+.46*cos(phase+time*3.)+.37*pulse);
   alpha*=flare;col=hue*1.76;
  }
  #endif
  if(alpha<.012)discard;
  gl_FragColor=vec4(col,alpha);
  #include <colorspace_fragment>
 }`;
