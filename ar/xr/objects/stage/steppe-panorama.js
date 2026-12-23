import {alpineGLSL} from './sky-bake.js';

// A cylindrical radiance strip. Spend more of the strip on the low hills
// and 3.8x the usual azimuth resolution around the three felt tents.
export const stripMapping=`
 const float campCentre=-.525,campWidth=.237,extra=2.8;
 const float arc=2.*PI_N+2.*campWidth*extra;
 vec2 stripUV(float az,float slope){
  float at=az+PI_N+extra*clamp(az-campCentre+campWidth,0.,2.*campWidth);
  float v=slope<.124?(slope+.036)/.32:.5+(slope-.124)/.78;
  return vec2(at/arc,v);
 }
`;

// Only evaluated once during load. RGB is premultiplied full-day radiance,
// A is silhouette coverage. The live pass applies the moving daylight.
export const panorama=stripMapping+alpineGLSL+`
 uniform sampler2D altai,aerial;
 uniform highp sampler2D skyline;
 uniform vec3 sun;
 vec4 layer(vec4 c,vec3 colour,float coverage){
  return mix(c,vec4(colour,1.),coverage);
 }
 vec3 pasture(vec2 spot,float high,float depth){
  float field=textureLod(aerial,spot*.035,1.8).g;
  float swath=rockNoise(spot*vec2(.064,.125)+field);
  float dry=smoothstep(.26,.92,.61*swath+.46*field+.26*high);
  vec3 hue=mix(vec3(.062,.104,.049),vec3(.244,.228,.103),dry);
  hue*=.72+.27*high+.29*rockNoise(spot*.48+high*vec2(2.6,8.))+.12*rockNoise(spot*3.);
  return mix(hue,vec3(.353,.446,.48),clamp(depth*.0033+.07-.07*high,0.,.79));
 }
 vec4 hill(vec4 c,vec2 dir,float az,float slope,float radius,float row){
  float h=profileHeight(skyline,row,az)+.065*(.65+profileHeight(skyline,3.,az));
  float y=radius*slope,edge=max(.04,.00085*radius);
  if(y>h+edge)return c;
  float high=clamp((y+1.)/max(.1,h+1.),0.,1.);
  vec2 spot=dir*radius*(.57+.43*high);
  vec3 field=pasture(spot,high,radius);
  return layer(c,field,1.-smoothstep(-edge,edge,y-h));
 }
 float campHeight(float az){
  return 1.44+2.7*bell((az+.52)/.24)+.25*sin(az*16.)+.15*sin(az*34.);
 }
 vec4 ger(vec4 c,vec3 d,float angle,float radius,float seed){
  vec3 floorAt=vec3(76.*sin(angle),campHeight(angle)-.13,-76.*cos(angle));
  vec2 ahead=normalize(floorAt.xz),right=vec2(-ahead.y,ahead.x);
  float t=76./max(.01,dot(ahead,d.xz));
  vec3 q=d*t-floorAt;
  float x=dot(q.xz,right)/radius,y=q.y/radius;
  // Projected azimuth and elevation include the plume and four shadow radii.
  if(abs(x-.43)>5.48||y<-.31||y>2.65)return c;
  float aa=max(.013,t*.00068/radius);
  float smokeHeight=y-.85;
  float phase=seed;
  float smokeX=x-.52*smokeHeight-.08*sin(5.*y-phase)-.04*sin(19.*y-2.*phase);
  float swirl=rockNoise(vec2(7.*x,smokeHeight*4.-phase));
  float smoke=bell(smokeX/max(.04,.047+.19*smokeHeight))*(.34+.71*swirl);
  smoke*=smoothstep(-.04,.2,smokeHeight)*(1.-smoothstep(.24,1.8,smokeHeight));
  float plume=smoke*.31;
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
  float key=.83;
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
  vec3 tent=felt*(vec3(.237,.312,.441)+key*vec3(1.,.78,.48)*(.43+1.07*amount))*(.48+.52*smoothstep(.0,.136,y));
  tent*=.69+.31*curve+.21*seam;
  vec2 shadow=vec2((x-.43)/1.37,(y+.025)/.069);
  float shadowMul=1.-.71*bell(length(shadow));
  vec3 body=mix(tent,vec3(.222,.311,.375),.18);
  c=layer(c,vec3(.768,.789,.748),plume);
  c.rgb*=shadowMul;
  return layer(c,body,coverage);
 }
 vec4 panoramaAt(vec2 st){
  float at=st.x*arc-PI_N;
  float az=at-extra*clamp((at-campCentre+campWidth)/(1.+extra),0.,2.*campWidth);
  float slope=st.y<.5?st.y*.32-.036:.124+(st.y-.5)*.78;
  vec2 dir=vec2(sin(az),-cos(az));
  float h=profileHeight(skyline,2.,az)*1.27;
  float u=az*.15915494309+.5;
  float highland=smoothstep(21.,58.,h);
  h+=highland*10.4*arete(u,5.);
  float y=slope*400.;
  float t=clamp(y/max(.01,h),.019,.981);
  float edge=.24;
  vec2 uv=vec2(az*.15915494+.5,1.-t);
  vec3 data=pow(textureLod(altai,uv,0.).rgb,vec3(.4545));
  // Break the Altai snowline into folded, wind-scoured rock and bright
  // shoulders. Keep the pasture, tents and live sunrise sweep independent.
  float flow=u+.012*(1.-t)*sin(az*19.)+.0016*(data.r-.5);
  float fold=spur(flow,147.,17.)+.47*spur(flow,391.,29.)+.21*spur(flow,937.,31.);
  float facet=smoothstep(-.08,.08,fold);
  float snow=smoothstep(.49,.81,t+.32*data.r-.1-highland*.58*abs(fold));
  vec3 rock=vec3(.067,.121,.209)*(.48+.69*data.b);
  vec3 crest=rock+mix(vec3(.305,.41,.52),vec3(.85,.723,.55),data.g)*snow;
  crest*=1.+highland*(.54*(facet-.57)-.24*abs(fold));
  crest+=highland*vec3(.24,.19,.13)*exp2(-65.*(1.-t));
  float fog=clamp(.69-.42*t+.05*smoothstep(.04,.39,dot(sun.xz,dir)),.24,.82);
  vec3 peaks=mix(crest,vec3(.242,.347,.497),fog);
  vec4 c=layer(vec4(0.),peaks,1.-smoothstep(-edge,edge,y-h));
  c=hill(c,dir,az,slope,150.,1.);
  float base=campHeight(az),level=slope*76.;
  if(level<base+.08){
   float high=clamp(level/base,0.,1.);
   vec3 grass=pasture(dir*76.*(.31+.69*high),high,76.);
   grass*=.85+.21*rockNoise(vec2(az*91.,level*4.52));
   c=layer(c,grass,1.-smoothstep(-.08,.08,level-base));
  }
  if(abs(az-campCentre)<.4&&slope<.19){
   vec3 d=vec3(dir.x,slope,dir.y);
   c=ger(c,d,-.637,2.76,.7);
   c=ger(c,d,-.409,3.07,3.1);
   c=ger(c,d,-.516,3.62,1.345);
  }
  c=hill(c,dir,az,slope,46.,0.);
  // Premultiply after encoding. Bilinear taps across a silhouette should
  // not introduce a dark outline against the live sky.
  return vec4(sqrt(c.rgb*(.8*c.a)),c.a);
 }
`;
