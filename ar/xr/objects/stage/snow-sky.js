export const solarSky=`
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
  float fog=.6+.4*rockNoise(xz*vec2(.25,.97));
  float w=1.-smoothstep(5.,9.6,abs(xz.x-.176*xz.y)+fog*.55);
  w*=1.-smoothstep(-24.,-8.,xz.y);
  vec3 sky=mix(vec3(.012,.023,.058),vec3(.168,.236,.364),lightLevel);
  float glitter=exp2(-abs(ray.x-sun.x)*45.)*(.36+.64*fog)*theatreCues.x*w;
  vec3 snow=sky*(.77+.23*fog)+vec3(.92,.44,.161)*(.17+.57*lightLevel)*sunward*fog;
  return snow+vec3(1.,.69,.31)*glitter;
 }
`;

export const snowSky=solarSky+`
 uniform sampler2D relief,cragStone;
 float cirrus(vec3 d){
  if(d.y<.02)return 0.;
  vec2 q=d.xz/max(.07,d.y+.097);
  q=vec2(q.x+.54*q.y,q.y-.54*q.x);
  q+=vec2(clock*.006,0.)*airMotion;
  q+=.67*vec2(rockNoise(q*1.18),rockNoise(q*.84-.53));
  float a=rockNoise(q*.82);
  float b=rockNoise(q*vec2(1.31,4.25)+a*2.7);
  float c=rockNoise(q*vec2(7.1,18.)+b*1.29);
  return smoothstep(.54,.87,.49*a+.32*b+.19*c)*smoothstep(.02,.16,d.y);
 }
 vec3 heavens(vec3 d,float g,float aa){
  float day=theatreCues.w,back=smoothstep(.2,.93,d.z);
  vec3 c=snowSkyRadiance(d);
  float cloud=cirrus(d);
  if(cloud>0.){
   float needles=ridgeNoise(d.xz*vec2(21.,68.)/max(.09,d.y+.13));
   cloud*=.46+.68*needles;
  }
  c=mix(c,mix(vec3(.081,.039,.076),vec3(.89,.448,.199),day),
        .46*cloud*mix(.25,1.,smoothstep(-.8,.86,dot(sun,d))));
  vec3 venus=vec3(.14,.055,.064)*bell((d.y-.104)/.064);
  c+=venus*back*(1.-theatreCues.z*.72);
  c=mix(c,vec3(.012,.019,.047),back*(1.-day)*(1.-smoothstep(.035,.11,d.y)));
  if(d.z>.87){
   vec3 moon=normalize(vec3(.17365,.052-.022*day,.98481));
   vec2 q=vec2(dot(d-moon,vec3(.98481,0.,-.17365)),d.y-moon.y)/.0053;
   float m=length(q);
   float face=.6+.24*rockNoise(q*3.)+.16*rockNoise(q*9.);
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

 #ifdef NOISE_LUT
 vec4 ridgeFootprint(vec2 delta){
  delta.x-=2.*PI_N*round(delta.x/(2.*PI_N));
  vec2 face=abs(delta)*vec2(149.,1.37);
  // The erode warp stays behind coverage rejection. Bound its two
  // octaves by the maximum slope of cubic interpolation on [0,1].
  vec2 warp=min(vec2(1.),1.5*(face.x+face.y)*vec2(1.,1.31));
  return vec4(abs(delta)*vec2(957.,4.6)+warp,face*3.21);
 }
 #endif
 void ridge(inout vec4 acc,vec3 eye,vec3 d,float ring,float r,vec2 range){
  float len=max(length(d.xz),.00001);
  vec2 hit=ringHit(eye.xz,d.xz/len,r);
  float az=hit.x,h=profileHeight(skyline,ring,az);
  float y=eye.y+hit.y*d.y/len;
  float px=max(.003,.82*fwidth(h-y));
  vec2 bedding=vec2(az*(2.4+ring*1.4),y*.099+sin(az*17.)*.15);
  vec2 dx=dFdx(bedding),dy=dFdy(bedding);
  #ifdef NOISE_LUT
   vec4 sx=ridgeFootprint(dFdx(vec2(az,y))),sy=ridgeFootprint(dFdy(vec2(az,y)));
  #endif
  float cover=(1.-smoothstep(-px,px,y-h))*smoothstep(-.43,.26,y);
  if(acc.a>=1.||cover<=0.||d.y>=.48)return;
  float t=clamp(y/max(.03,h),.025,.978);
  vec2 faceCoord=vec2(az*149.,y*1.37);
  vec2 erode=vec2(rockNoise(faceCoord+5.213),rockNoise(faceCoord*1.31));
  vec2 uv=vec2(az*.15915494309+.5,1.-(range.x+range.y*t))+(erode-.5)*vec2(.00076,.0047);
  vec3 detail=pow(max(vec3(0.),textureLod(relief,uv,0.).rgb),vec3(.455));
  float strata=textureGrad(cragStone,bedding+erode*.071,dx,dy).g;
  #ifdef NOISE_LUT
   float chips=colourSample(vec2(az*957.,y*4.6)+erode,sx.xy,sy.xy).x;
   float grainFine=colourSample(faceCoord*3.21,sx.zw,sy.zw).x;
  #else
   float chips=rockNoise(vec2(az*957.,y*4.6)+erode);
   float grainFine=rockNoise(faceCoord*3.21);
  #endif
  float grain=clamp(.64*sqrt(strata)+.42*chips,0.,1.);
  float snow=smoothstep(.28,.91,detail.r+.73*(grain-.47)),face=detail.g;
  float azSun=acos(clamp(cos(az+.17453),-1.,1.));
  float glow=smoothstep(-.052,.015,sun.y+(ring-1.)*.045);
  float fine=.18+abs(erode.y-.5)*.77+.22*grainFine;
  float slope=clamp(.42+(.5-face)*sign(sin(az+.17453))*1.55+.14*(grain-.36),0.,1.);
  float summit=smoothstep(.49,.98,t+.047*fine);
  float raking=glow*smoothstep(.51,.865,.58*slope+.25*summit+.17*detail.b+.13*theatreCues.z);
  vec3 ice=mix(vec3(.017,.034,.088),vec3(.105,.175,.327),lightLevel);
  vec3 stone=mix(ice*vec3(.16,.193,.25),ice,snow);
  vec3 crag=stone*(.135+.83*detail.b+.34*slope+.19*fine);
  crag+=vec3(.767,.285,.092)*raking*(.28+.83*snow)*(.59+.31*detail.b+.26*fine);
  float closeSun=exp2(-azSun*4.1);
  float centre=1.-smoothstep(.052,.226,abs(az));
  float haze=clamp(.043+.071*ring+.26*(1.-t)+.23*centre+.16*closeSun,.06,.91);
  vec3 veil=mix(vec3(.013,.027,.069),vec3(.176,.245,.39),theatreCues.w)+
   vec3(1.,.377,.127)*(.07+.57*theatreCues.w)*closeSun;
  crag=mix(crag*(.71+.68*grain),veil,haze);
  crag+=vec3(1.,.383,.078)*exp2(-length(sun-d)*14.)*(.082+.91*theatreCues.w);
  acc+=vec4(crag,1.)*((1.-acc.a)*cover);
 }

 vec3 landscape(vec3 eye,vec3 d){
  float g=length(d-sun),aa=max(.00023,fwidth(g)*.56);
  // Keep all three derivative sites uniform. Only shading depends on earlier coverage.
  vec4 acc=vec4(0.);
  ridge(acc,eye,d,0.,46.,vec2(0.,.25));
  ridge(acc,eye,d,1.,90.,vec2(.25,.25));
  ridge(acc,eye,d,2.,180.,vec2(.5,.5));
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
