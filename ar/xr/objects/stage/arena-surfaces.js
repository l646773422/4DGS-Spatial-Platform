import {groundingGLSL} from './grounding.js';
import {displayGLSL,filterGLSL} from './display.js';

export const surfaceVertex=`
 attribute float finish;
 varying float alloy;
 varying vec3 p,normalV,eye;
 varying vec2 st;
 uniform mat4 stageInverse;
 #ifdef CLASSIC_OPT
  uniform float seconds;
  varying vec4 radialLight;
 #endif
 void main(){
  vec4 world=modelMatrix*vec4(position,1.);
  p=(stageInverse*world).xyz;
  eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  st=uv;
  #ifdef CLASSIC_OPT
   // The lathe has 112 angular samples per revolution. Interpolate the
   // slow lamps and reflections, leaving the fine brass inlay per pixel.
   float a=(.5-uv.x)*6.28318531;
   radialLight=vec4(.31+.15*cos(7.*a)+.093*sin(17.*a-seconds*.21),
    .55+.32*cos(9.*a+.21*seconds),.56+.38*cos(3.*a),.5+.5*cos(11.*a+.6));
  #endif
  normalV=normal;alloy=finish;
  gl_Position=projectionMatrix*viewMatrix*world;
 }`;

const lighting=filterGLSL+`
 uniform float seconds,punch,chorus,hold,signal,gain;
 uniform vec4 ringSpec,viewport;
 uniform sampler2D grainMap;
 varying vec3 p,normalV,eye;
 varying vec2 st;
 varying float alloy;
 const float tau=6.28318531;
 const vec3 brass=vec3(.95,.473,.151);
 const vec3 amber=vec3(1.,.322,.063);
 const vec3 coral=vec3(1.,.109,.052);
 const vec3 night=vec3(.048,.124,.248);
 float tooth(float x){return abs(fract(x+.5)-.5);}
 float bell(float x,float w){x/=w;return exp2(-x*x);}
 float line(float x,float w,float width){
  float px=max(.00003,width);
  return (1.-smoothstep(w,w+px,abs(x)))*min(1.,w*1.7/px);
 }
 float rand(vec2 x){
  vec3 v=fract(x.xyx*vec3(.1031,.103,.0973));
  v+=dot(v,v.yzx+33.33);
  return fract((v.x+v.y)*v.z);
 }
`;

export const deckFragment=lighting+displayGLSL+groundingGLSL+`
 uniform vec4 steps;
 #ifdef CLASSIC_OPT
 varying vec4 radialLight;
 #endif
 #ifdef PREMIERE
 uniform sampler2D dancerMap;
 uniform float dancerGain;
 #endif
 // Each diagonal stripe splits into two five-stave runs at right angles.
 // The hash stays constant over one complete board, including across a cell boundary.
 vec3 parquet(vec2 q,vec2 dx,vec2 dy,out float rough){
  vec2 tile=floor(q),f=fract(q);
  float i=mod(tile.x-tile.y,10.);
  bool across=i<5.;
  vec2 offset=across?vec2(i,0.):vec2(0.,9.-i);
  vec2 id=tile-offset;
  vec2 board=across?f+offset:(f+offset).yx;
  float cut=rand(id),shade=rand(id+21.);
  vec2 uv=board*vec2(.16,.43)+vec2(cut,shade);
  if(!across){dx=dx.yx;dy=dy.yx;}
  vec4 g=textureGrad(grainMap,uv,dx*vec2(.16,.43),dy*vec2(.16,.43));
  float pores=(.43+.84*g.r+.29*g.a);
  vec2 edge=min(board,vec2(5.,1.)-board);
  float seam=min(edge.x,edge.y);
  vec2 width=abs(dx)+abs(dy);
  float px=edge.x<edge.y?width.x:width.y;
  float groove=line(seam,.007,px);
  vec3 walnut=mix(vec3(.037,.011,.006),vec3(.137,.056,.024),shade);
  walnut*=pores*(across?.83:1.06)*(.87+.18*cut);
  walnut*=1.-.67*groove;
  walnut+=brass*.038*line(seam-.018,.005,px);
  rough=.32+.23*g.g+.18*cut+.15*groove;
  return walnut;
 }
 void main(){
  vec2 x=p.xz;
  float r=length(x);
  float a=(.5-st.x)*tau;
  vec3 view=normalize(eye-p);
  float f=1.-abs(view.y),fres=f*f*f;
  float band=min(min(abs(r-steps.x),abs(r-steps.y)),abs(r-steps.z));
  float tread=fract((-p.y+.0001)/steps.w);
  vec4 g=texture2D(grainMap,x*vec2(.56,1.63));
  float rough=.28+.23*g.g;
  #ifdef CLASSIC_OPT
   vec2 brushUV=vec2(a*1.91,r*7.2);
   vec2 brushX=dFdx(brushUV),brushY=dFdy(brushUV);
   float room=radialLight.x,variation=radialLight.y;
   float hue=radialLight.z,flank=radialLight.w;
  #else
   float room=.31+.15*cos(7.*a)+.093*sin(17.*a-seconds*.21);
   float variation=.55+.32*cos(9.*a+.21*seconds);
   float hue=.56+.38*cos(a*3.),flank=.5+.5*cos(11.*a+.6);
   float brush=.68+.32*(stageDetail>=1.?texture2D(grainMap,vec2(a*1.91,r*7.2)).g:.5);
  #endif
  float glint=bell(view.x+.21,.11)+.61*bell(view.x-.24,.07);
  #ifdef CLASSIC_OPT
   vec3 gold=vec3(0.);
  #else
   vec3 gold=brass*brush*(room+.75*glint+.27*fres);
  #endif
  vec3 c=vec3(.004,.007,.013)+night*(.013+.043*g.b);
  float interior=steps.x-.251;
  vec2 boards=mat2(.7071,-.7071,.7071,.7071)*x/.116;
  vec2 bx=dFdx(boards),by=dFdy(boards);
  float petals=tooth(a*36./tau);
  float key=abs(r-interior-.119)+petals*.117;
  float keyWidth=fwidth(key),radial=fwidth(r),bandWidth=fwidth(band);
  vec2 polishUV=vec2(a*1.92,p.y*4.11),px=dFdx(polishUV),py=dFdy(polishUV);
  if(r<interior){
   vec3 wood=parquet(boards,bx,by,rough);
   float pool=exp2(-.54*dot(x,x));
   c=wood*(.43+.68*pool)+night*(.035+.13*fres);
   c+=vec3(.104,.061,.028)*pool*pool*(.57+.09*punch+.13*chorus);
  }else{
   #ifdef CLASSIC_OPT
    // The nearest band starts at steps.x-.049, outside the parquet.
    float brush=.68+.32*(stageDetail>=1.?textureGrad(grainMap,brushUV,brushX,brushY).g:.5);
    gold=brass*brush*(room+.75*glint+.27*fres);
   #endif
   c+=vec3(.008,.009,.012)*g.a+vec3(.015,.008,.004)*room;
   float seal=line(key-.041,.003,keyWidth)+.54*line(key-.025,.0025,keyWidth);
   c+=gold*seal;
   c+=gold*(line(r-interior-.017,.006,radial)+.72*line(r-interior-.038,.002,radial));
   c+=gold*.42*line(band-.074,.004,bandWidth);
  }
  // Intersect the reflected ray with the real annulus. Broad grazing lobes
  // break up on individual boards and narrow to brushed streaks on the stone.
  vec3 ray=vec3(-view.x,view.y,-view.z);
  float k=(p.z-ringSpec.z)/max(.001,-ray.z);
  vec2 q=p.xy+ray.xy*k-ringSpec.xy;
  float rim=length(q)-ringSpec.w+(.14*g.r-.07)*rough;
  float spread=rough*(.56+.32*fres);
  float spec=.66*bell(rim,.052+spread*.33)+.26*bell(rim,.22+spread*.61);
  spec*=step(0.,k)*step(ray.z,-.04)*(.37+.72*g.a);
  c+=mix(coral,amber,hue)*spec*(.21+.57*fres)*(1.-.52*rough);
  flank*=flank;flank*=flank;
  flank*=flank*smoothstep(.6,2.6,r);
  c+=mix(coral,brass,.37)*flank*(.018+.14*fres);
  if(r>steps.z+.002){
   c*=.39;
   c+=vec3(.041,.003,.006)*bell(r-3.71,.59)*(.31+flank);
   c+=gold*.27*(line(r-3.17,.013,radial)+line(r-3.23,.006,radial));
  }
  if(band<.049){
   float up=1.-smoothstep(.012,.046,band);
   float polish=textureGrad(grainMap,polishUV,px,py).g;
   float mould=bell(tread-.092,.062)+.58*bell(tread-.87,.055);
   vec3 face=vec3(.006,.007,.012)+vec3(.029,.007,.004)*(.48+.52*g.b);
   face+=gold*mould*(.77+.53*polish);
   float lamp=bell(tread-.323,.044)+.094*bell(tread-.327,.18);
   face+=mix(amber,brass,.24)*lamp*variation*(.92+.19*punch);
   c=mix(c,face,up);
   c+=gold*(.83*line(band-.033,.007,bandWidth)+.42*line(band-.046,.0025,bandWidth));
  }
  #ifdef PREMIERE
  if(dancerGain>0.&&r<steps.x-.041){
   vec2 uv=(gl_FragCoord.xy-viewport.xy)/viewport.zw;
   vec2 spread=vec2(.0018,.0047)*rough*(.75+.55*g.a);
   uv+=spread*(g.rg-.5);
   vec4 stamp=textureLod(dancerMap,uv,0.);
   vec3 reflection=pow(clamp(stamp.rgb/max(stamp.a,.002),vec3(0.),vec3(1.)),vec3(2.2));
   float strength=clamp((.47+.58*fres)*(1.16-.42*rough),0.,.72);
   float polish=1.-smoothstep(interior-.31,interior+.18,r);
   c=mix(c,reflection*vec3(1.,.84,.71),stamp.a*strength*polish);
  }
  #endif
  c=groundDancer(c,x);
  gl_FragColor=vec4(displayRGB(c*gain),1.);
 }`;

export const wallFragment=lighting+displayGLSL+`
 void main(){
  vec3 v=normalize(eye-p);
  // Velvet stores the continuous pleat phase on its grid.
  float fold=alloy;
  float shoulder=.5+.5*bandSin(fold+.63+tau*.25);
  float nap=stageDetail>0.?texture2D(grainMap,vec2(st.x*12.,p.y*.38)).g:.5;
  float grazing=1.-abs(dot(v,normalize(normalV)));
  float s2=shoulder*shoulder;
  float light=.16+.35*shoulder+.71*s2*s2*shoulder+.15*grazing*grazing;
  float a=abs(st.x*2.-1.)*(.5*tau-.87);
  float wings=smoothstep(.28,.91,a);
  float wash=.5+.48*cos(14.*a+2.2+.23*sin(seconds*.53));
  float hem=bell(p.y-.45,.73),loft=bell(p.y-2.98,.57);
  vec3 velvet=mix(vec3(.035,.003,.007),vec3(.122,.004,.012),wings);
  vec3 c=velvet*light*(.53+.47*nap)*(.34+.6*hem+.41*loft)*(.64+.58*wash);
  c+=night*(.038+.32*grazing*grazing)*(.25+.66*(1.-wash));
  c+=coral*.12*hem*wash*light*(1.+.17*punch);
  c+=vec3(.039,.012,.001)*loft*light*wash;
  c*=1.-.71*smoothstep(3.4,4.91,p.y);
  gl_FragColor=vec4(displayRGB(c*gain),1.);
 }`;

export const metalFragment=lighting+displayGLSL+`
 void main(){
  vec3 v=normalize(eye-p),n=normalize(normalV);
  float grain=dot(p.xz,vec2(.73,.42));
  vec3 r=reflect(-v,n);
  float e=max(0.,1.-abs(dot(v,n))),edge=e*e*e;
  float light=.12+.74*max(0.,n.y)+.34*abs(dot(n,normalize(vec3(.7,.36,.16))));
  float brush=texture2D(grainMap,vec2(grain,p.y*6.1)).g;
  float stripe=.74*bell(r.y-.56,.09)+.52*bell(r.y+.21,.046);
  float pool=.33+.35*max(0.,n.y)+.27*abs(r.x);
  float rim=.16+.86*edge+stripe;
  float warmth=.81+.26*pool+.057*punch;
  vec3 metal=brass*(rim*light+.037)*(.44+1.03*brush)*warmth;
  metal+=night*(.041+.55*stripe+.34*edge);
  vec3 c;
  if(alloy<.5)c=metal;
  else if(alloy<1.5)c=vec3(.002,.003,.006)+night*(.025+.096*rim)+metal*.017;
  else if(alloy<2.5)c=metal*vec3(.29,.24,.22)+vec3(.012,.005,.005);
  else if(alloy<3.5)c=brass*(1.46+.9*pool);
  else if(alloy<4.5)c=vec3(.033,.004,.009)*(.46+.51*brush)+metal*.019;
  else c=mix(vec3(2.23,.43,.093),vec3(4.16,1.87,.61),1.-smoothstep(.12,1.48,abs(p.x)))*(1.+punch*.13);
  float occlusion=1.-.61*bell(p.y-.27,.17)-.58*bell(p.y-3.34,.22);
  c*=mix(1.,occlusion,smoothstep(4.02,4.62,length(p.xz)));
  c*=1.-.65*smoothstep(4.09,4.82,p.y);
  gl_FragColor=vec4(displayRGB(c*gain),1.);
 }`;

export const haloFragment=lighting+`
 void main(){
  vec2 q=p.xy-ringSpec.xy;
  float d=length(q)-ringSpec.w;
  vec2 dir=normalize(q);
  float flame=.5+dir.x*dir.y*cos(seconds*.36)+.5*(dir.x*dir.x-dir.y*dir.y)*sin(seconds*.36);
  vec3 hue=mix(coral,amber,flame);
  float light=.73+.13*punch+.15*chorus+.13*signal;
  vec3 c=hue*(.18*bell(d,.14)+.054*bell(d,.39));
  c+=brass*.4*bell(d,.052);
  c*=1.-smoothstep(.44,.76,abs(d));
  gl_FragColor=vec4(c*gain,light);
  #include <colorspace_fragment>
 }`;
