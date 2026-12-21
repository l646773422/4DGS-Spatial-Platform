import {weather,cumulusSky} from './steppe-weather.js';

export const steppeSky=weather+cumulusSky+`
 uniform sampler2D altai,aerial;
 // In the near-to-far variant rgb is accumulated radiance B and a is
 // transmittance T, i.e. the remaining background contributes T * Cin.
 vec4 layer(vec4 c,vec3 colour,float coverage){
  #ifdef STEPPE_DEFER
   return vec4(c.rgb+c.a*coverage*colour,c.a*(1.-coverage));
  #else
   return vec4(mix(c.rgb,colour,coverage),1.);
  #endif
 }
 struct Peak {vec2 uv,dx,dy;float height,cover;};
 Peak peakHit(vec3 eye,vec3 d){
  float horizontal=max(.0001,length(d.xz));
  vec2 hit=ringHit(eye.xz,d.xz/horizontal,400.);
  float h=profileHeight(skyline,2.,hit.x)*1.27;
  float y=eye.y+d.y*hit.y/horizontal;
  float edge=max(.026,fwidth(y-h));
  float t=clamp(y/max(.01,h),.019,.981);
  vec2 uv=vec2(hit.x*.15915494+.5,1.-t),dx=dFdx(uv),dy=dFdy(uv);
  float cover=1.-smoothstep(-edge,edge,y-h);
  dx.x-=round(dx.x);dy.x-=round(dy.x);
  return Peak(uv,dx,dy,t,d.y>=.42?0.:cover);
 }
 // Keep the textureGrad branches dependent only on their own coverage.
 // Adding a transmittance test here (or on either hill) changes fine
 // derivative quads on ANGLE D3D11 despite the explicit hit gradients.
 vec4 peakBand(vec4 c,Peak hit,vec3 d){
  if(hit.cover<=0.)return c;
  float t=hit.height;
  vec3 data=pow(textureGrad(altai,hit.uv,hit.dx,hit.dy).rgb,vec3(.4545));
  float day=theatreCues.z;
  float snow=smoothstep(.48,.92,t+.31*data.r-.1);
  vec3 rock=vec3(.067,.121,.209)*(.48+.69*data.b);
  float back=smoothstep(.04,.39,dot(sun.xz,d.xz));
  vec3 crest=rock+mix(vec3(.305,.41,.52),vec3(.85,.723,.55),data.g)*snow*day;
  vec3 veil=mix(vec3(.123,.184,.246),vec3(.242,.347,.497),theatreCues.y);
  float fog=clamp(.69-.39*t+.05*back,.24,.82);
  return layer(c,mix(crest,veil,fog),hit.cover);
 }
 vec3 grassland(vec2 spot,float w,float alt,float depth,vec2 dx,vec2 dy){
  float field=textureGrad(aerial,spot*.035,dx*.035,dy*.035).g;
  float shadow=groundWindow(vec3(spot.x,alt,spot.y));
  float grass=rockNoise(spot*vec2(.067,.113)+field);
  float breeze=wave(spot*.163,clock);
  float sunward=dot(normalize(spot),sun.xz);
  float band=smoothstep(.24,.89,.56*grass+.42*field+.196*w+.18*breeze);
  vec3 hue=mix(vec3(.061,.102,.032),vec3(.298,.361,.118),band);
  vec3 c=hue*(steppeDiffuse()+amber*(.82+.32*w+.28*breeze+.17*sunward)*shadow);
  vec3 veil=mix(vec3(.072,.148,.206),vec3(.379,.462,.488),lightLevel);
  return mix(c,veil,clamp(depth*.0033+.07-.07*w,.0,.79));
 }
 struct Field {vec2 spot,dx,dy;float height,y,cover,az;};
 Field hillHit(vec3 eye,vec3 d,float radius,float row){
  float horizontal=max(.0001,length(d.xz));
  vec2 hit=ringHit(eye.xz,d.xz/horizontal,radius);
  vec2 spot=eye.xz+hit.y*d.xz/horizontal;
  float h=profileHeight(skyline,row,hit.x);
  float y=eye.y+hit.y*d.y/horizontal;
  float tuft=.65+profileHeight(skyline,3.,hit.x);
  float blades=hash21(floor(spot*29.));
  float width=length(fwidth(spot));
  h+=tuft*.065;
  float edge=max(.044,fwidth(y-h));
  h+=tuft*.15*(blades-.5)*(1.-smoothstep(.035,.14,width));
  float cover=1.-smoothstep(-edge,edge,y-h);
  float high=clamp((y+1.)/max(.1,h+1.),.0,1.);
  vec2 dx=dFdx(spot),dy=dFdy(spot);
  return Field(spot,dx,dy,high,y,d.y>=.42?0.:cover,hit.x);
 }
 vec4 hills(vec4 c,Field hit,float radius){
  if(hit.cover<=0.)return c;
  float high=hit.height,y=hit.y;
  vec2 spot=hit.spot;
  float scale=.57+.43*high;
  vec3 field=grassland(spot*scale,high,y,radius,hit.dx*scale,hit.dy*scale);
  field*=.79+.24*rockNoise(spot*.48+high*vec2(2.6,8.))+.14*rockNoise(spot*3.+y*17.);
  return layer(c,field,hit.cover);
 }
 float campHeight(float az){
  return 1.44+2.7*bell((az+.52)/.24)+.25*sin(az*16.)+.15*sin(az*34.);
 }
 Field plateauHit(vec3 eye,vec3 d){
  float horizontal=max(.0001,length(d.xz));
  vec2 hit=ringHit(eye.xz,d.xz/horizontal,76.);
  vec2 spot=eye.xz+hit.y*d.xz/horizontal;
  float h=campHeight(hit.x);
  float y=eye.y+hit.y*d.y/horizontal;
  float height=clamp(y/h,.0,1.);
  float edge=max(.056,fwidth(y-h));
  vec2 fieldAt=spot*(.31+.69*height),dx=dFdx(fieldAt),dy=dFdy(fieldAt);
  float cover=1.-smoothstep(-edge,edge,y-h);
  return Field(fieldAt,dx,dy,height,y,d.y>=.42?0.:cover,hit.x);
 }
 vec4 plateau(vec4 c,Field hit){
  if(hit.cover<=0.)return c;
  vec3 field=grassland(hit.spot,hit.height,hit.y,76.,hit.dx,hit.dy);
  field*=.81+.19*rockNoise(vec2(hit.az*91.,hit.y*4.52));
  return layer(c,field,hit.cover);
 }
 vec4 ger(vec4 c,vec3 eye,vec3 d,float angle,float radius,float seed){
  if(c.a<=0.)return c;
  vec3 floorAt=vec3(76.*sin(angle),campHeight(angle)-.13,-76.*cos(angle));
  // Intersect the ray with the projected wall and roof. Their shared
  // tangent plane is fixed at the tent, so head motion has finite parallax.
  vec2 ahead=normalize(floorAt.xz),right=vec2(-ahead.y,ahead.x);
  float t=dot(floorAt.xz-eye.xz,ahead)/max(.01,dot(ahead,d.xz));
  vec3 q=eye+d*t-floorAt;
  float x=dot(q.xz,right)/radius,y=q.y/radius;
  // Projected azimuth and elevation include the plume and four shadow radii.
  if(abs(x-.43)>5.48||y<-.31||y>2.65)return c;
  float aa=max(.018,t*.00115/radius);
  float smokeHeight=y-.85;
  float phase=clock*.49+seed;
  float smokeX=x-.52*smokeHeight-.08*sin(5.*y-phase)-.04*sin(19.*y-2.*phase);
  float swirl=rockNoise(vec2(7.*x,smokeHeight*4.-phase));
  float smoke=bell(smokeX/max(.04,.047+.19*smokeHeight))*(.34+.71*swirl);
  smoke*=smoothstep(-.04,.2,smokeHeight)*(1.-smoothstep(.24,1.8,smokeHeight));
  float plume=smoke*.54*(.39+.61*lightLevel);
  float side=abs(x);
  float curve=sqrt(max(0.,1.-x*x));
  float skirt=.55-.063*curve+.014*cos(4.*seed);
  float top=.55+.35*(1.-min(1.,side))-.027*sin(side*3.14);
  float chimney=max(side-.133,abs(y-.87)-.061);
  float base=-.037*curve;
  float distance=max(max(side-1.,y-top),base-y);
  float coverage=1.-smoothstep(-aa,aa,min(chimney,distance));
  float seam=smoothstep(skirt-aa,skirt+aa,y);
  float edge=abs(y-skirt);
  float tie=1.-smoothstep(.017,.041,min(edge,abs(y-.23+.039*curve)));
  tie=max(tie,.69*(1.-smoothstep(.007,.025,abs(y-.071+.026*curve))));
  tie=max(tie,.49*step(.55,y)*(1.-smoothstep(.004,.037,abs(x*.5-y+.918))));
  float ribs=pow(max(0.,cos(17.*asin(clamp(x,-1.,1.)))),19.);
  vec3 n=normalize(vec3(right.x*x-ahead.x*curve,1.76*seam,right.y*x-ahead.y*curve));
  float key=groundWindow(floorAt);
  float amount=max(0.,dot(n,sun));
  float rough=rockNoise(vec2(x*14.,y*44.)+seed);
  vec3 felt=mix(vec3(.836,.76,.674),vec3(.68,.63,.521),.68*step(2.,seed))*(.81+.26*rough-.176*ribs);
  felt*=1.-.69*tie;
  felt=mix(felt,vec3(.117,.126,.124),.82*(1.-smoothstep(.03,.086,y)));
  float dx=abs(x+.085+.38*cos(3.13*seed));
  float door=(1.-smoothstep(.151,.192,dx))*(1.-smoothstep(.435,.477,y));
  vec3 wood=mix(vec3(.378,.093,.022),vec3(.13,.037,.019),.72*step(.0,sin(dx*51.)));
  felt=mix(felt,wood,door);
  vec3 border=mix(vec3(.036,.075,.124),vec3(.261,.054,.021),step(2.,seed));
  float trim=1.-smoothstep(.04,.069,abs(y-skirt+.046));
  float fret=abs(fract(asin(clamp(x,-1.,1.))*5.)-.5)*.105;
  felt=mix(felt,border,trim*(.82-.33*bell((y-skirt+.069-fret)*97.)));
  felt=mix(felt,vec3(.074,.131,.196),step(.79,y));
  vec3 tent=felt*(steppeDiffuse()+key*amber*(.43+1.07*amount))*(.48+.52*smoothstep(.0,.136,y));
  tent*=.69+.31*curve+.21*seam;
  vec2 shadow=vec2((x-.43)/1.37,(y+.025)/.069);
  float shadowMul=1.-.71*bell(length(shadow));
  vec3 body=mix(tent,vec3(.222,.311,.375),.18);
  #ifdef STEPPE_DEFER
   c=layer(c,body,coverage);
   c.a*=shadowMul; // Pure projection has B=0. It affects the plume too.
   return layer(c,vec3(.768,.789,.748),plume);
  #else
   c=layer(c,vec3(.768,.789,.748),plume);
   c.rgb*=shadowMul;
   return layer(c,body,coverage);
  #endif
 }
 vec3 kite(vec3 c,vec3 eye,vec3 d,float phase){
  float a=mod(clock,30.)*.20944+phase;
  vec3 center=vec3(24.*cos(a)+13.*sin(phase),19.+5.4*sin(a)+3.*phase,-95.+15.*sin(a));
  float t=(center.z-eye.z)/min(-.005,d.z);
  vec2 q=eye.xy+d.xy*t-center.xy;
  float bank=.48*sin(a+.45)+.32*gesture.y*step(0.,gesture.y);
  q=mat2(cos(bank),sin(bank),-sin(bank),cos(bank))*q;
  float wing=abs(q.x);
  float feather=.062*sin(wing*46.)*smoothstep(.69,1.08,wing);
  float flap=.09*sin(a*11.)*smoothstep(.4,.89,sin(a*5.));
  float line=abs(q.y-(.22+flap)*wing+.11*wing*wing+feather);
  float shape=min(max(wing-1.11,line-.104+.052*wing),length(q*vec2(1.,.49))-.112);
  return mix(c,vec3(.039,.038,.041),.92*(1.-smoothstep(-.047,.062,shape)));
 }
 vec3 landscape(vec3 eye,vec3 d){
  // Evaluate every quad derivative before any coverage-dependent shading.
  vec2 q=skyPoint(eye,d)-solarColumn();
  float scale=max(length(dFdx(q)),length(dFdy(q)));
  Peak peak=peakHit(eye,d);
  Field distant=hillHit(eye,d,150.,1.),camp=plateauHit(eye,d),closeHill=hillHit(eye,d,46.,0.);
  vec2 spot=eye.xz-d.xz*(eye.y/min(-.001,d.y)),dx=dFdx(spot),dy=dFdy(spot);
  float r=length(spot);
  bool tents=d.y<.42&&d.z<-.55&&d.x<-.09;
  #ifdef STEPPE_DEFER
   vec4 acc=vec4(0.,0.,0.,1.);
   if(d.y<-.001&&r<67.)acc=layer(acc,grassland(spot,.63,0.,r,dx,dy),1.-smoothstep(44.,67.,r));
   acc=hills(acc,closeHill,46.);
   if(tents){
    acc=ger(acc,eye,d,-.516,3.62,1.345);
    acc=ger(acc,eye,d,-.409,3.07,3.1);
    acc=ger(acc,eye,d,-.637,2.76,.7);
   }
   acc=plateau(acc,camp);
   acc=hills(acc,distant,150.);
   acc=peakBand(acc,peak,d);
   vec3 c=acc.rgb;
   if(acc.a>0.)c+=acc.a*dome(d,q,scale);
  #else
   vec4 acc=vec4(dome(d,q,scale),1.);
   acc=peakBand(acc,peak,d);
   acc=hills(acc,distant,150.);
   acc=plateau(acc,camp);
   if(tents){
    acc=ger(acc,eye,d,-.637,2.76,.7);
    acc=ger(acc,eye,d,-.409,3.07,3.1);
    acc=ger(acc,eye,d,-.516,3.62,1.345);
   }
   acc=hills(acc,closeHill,46.);
   if(d.y<-.001&&r<67.)acc=layer(acc,grassland(spot,.63,0.,r,dx,dy),1.-smoothstep(44.,67.,r));
   vec3 c=acc.rgb;
  #endif
  if(uRitual.w>0.)c+=amber*.116*dawnShaft(eye,d);
  if(d.z<-.6&&d.y>.043){
   c=kite(c,eye,d,.0);
   c=kite(c,eye,d,1.472);
  }
  return c;
 }
`;
