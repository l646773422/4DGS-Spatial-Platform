// Pigment loss and gold follow the surface. The lamp-black pools also
// depend on the distance to each wick, in metres above the pavement.
const wall=`
 #ifdef GROTTO_FRESCO
  varying float soot;
 #endif
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec2 layers=tile*vec2(2.,1.);
  vec3 base=texture2D(baseMap,tile).rgb;
  vec4 age=texture2D(dataMap,tile);
  vec4 film=texture2D(dataMap,p.xy*.21+p.zy*vec2(.341,.053));
  vec3 clay=texture2D(bumpMap,layers).rgb;
  vec3 n=bumpNormal(clay,.69);
  float ochre=.84+.29*clay.r+.19*colourRidge(layers*20.);
  #ifdef GROTTO_FRESCO
  float smoke=soot;
  #else
  float smoke=0.;
  for(int i=0;i<12;i++){
   vec3 q=p-wick[i].xyz;
   float height=max(.23,q.y);
   if(height>2.64||q.y<-.22)continue;
   float side=length(q.xz)/(.36+height*.387);
   smoke+=bell(side)*smoothstep(-.22,.46,q.y)*(1.-smoothstep(1.16,2.64,height));
  }
  #endif
  float lead=min(1.,age.g*1.14);
  float salt=smoothstep(.05,.57,age.a)*(1.-smoothstep(.07,.63,p.y+.18*film.r));
  float peel=clamp(.78*age.r+.46*film.r,0.,1.);
  float edge=smoothstep(.12,.41,peel)*(1.-smoothstep(.48,.83,peel));
  vec3 tone=mix(base*vec3(.92,.966,1.14),vec3(.23,.17,.14),lead);
  tone=mix(tone,vec3(.305,.195,.112)*ochre,smoothstep(.28,.68,peel));
  tone=mix(tone,vec3(.441,.352,.264),.64*salt);
  tone*=1.-(.61*smoke+.12)*age.b;
  tone=mix(tone,vec3(.249,.171,.118),.18+.26*age.b);
  vec2 scratches=layers*vec2(241.,46.);
  float contrast=cellContrast(scratches),scuff=.32;
  if(stageDetail>=1.&&contrast>0.)scuff=mix(.32,ridgeNoise(scratches),contrast);
  tone*=(.65+.49*clay.g-.48*edge)*(.86+.33*scuff);
  vec3 c=tone*enclosure(n,atlas);
  vec2 q=(tile-vec2(.501,.408))*vec2(2.,1.);
  float halo=softLine(length(q)-.094,.0025);
  float radius=glintRadius(goldCell()),varN=normalVariance(n);
  if(halo*theatreCues.z>.001){
   vec3 along=tan0.xyz*q.y+vec3(0.,q.x,0.);
   float roll=bell((q.x+.138-gesture.x*.32)*19.)*step(.001,gesture.x);
   c=mix(c,goldLeaf(v,n,along,peel,roll*.78+.21*theatreCues.z,radius,varN),halo*theatreCues.z);
  }
  return c;
 }
`;

const niche=`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec2 q=vec2(p.x,p.y-1.61);
  float r=length(q);
  vec2 uv=q*.346;
  vec3 plaster=texture2D(bumpMap,uv).rgb;
  vec4 age=texture2D(dataMap,uv);
  vec3 n=bumpNormal(plaster,.54);
  float a=atan(q.x,q.y);
  float feather=sin(32.*a+r*7.);
  float rays=softLine(r-1.3+.14*feather,.019)+softLine(r-1.289,.008);
  float field=smoothstep(1.342,1.401,r);
  float halo=length(q-vec2(0.,.599));
  vec3 tint=mix(vec3(.389,.235,.121),vec3(.161,.042,.026),field);
  tint=mix(tint,vec3(.076,.193,.154),smoothstep(1.68,1.72,r));
  tint=mix(tint,vec3(.377,.239,.135),.68*(1.-smoothstep(.55,.69,halo)));
  tint=mix(tint,vec3(.37,.248,.129),age.r);
  tint*=.89-.17*age.b+.37*plaster.r+.14*clamp(rays,0.,1.)+.048*feather;
  tint*=.81+.26*colourRidge(uv*8.6)+.17*colourRidge(uv*48.);
  float door=windowOnWall();
  return tint*(enclosure(n,atlas)*.39+daylight*door*(.43+.31*max(0.,dot(n,sun))));
 }
`;

const lacquer=`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 n=bumpNormal(texture2D(bumpMap,tile).rgb,.301);
  vec4 age=texture2D(dataMap,tile);
  float grain=rockNoise(tile*vec2(31.,4.));
  vec3 tone=mix(paint,vec3(.133,.071,.042),.24+.43*age.r+.21*age.b);
  float sweep=step(4.93,p.y)*ceilingGold();
  vec3 soft=vec3(1.,.726,.395)*(.123+.137*sweep)*theatreCues.z;
  vec3 c=tone*(enclosure(n,atlas)+soft)*(.672+.32*grain);
  return c+reflectionProbe(v,n,.551)*.084*theatreCues.z;
 }
`;

const relief=`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 n=bumpNormal(texture2D(bumpMap,tile*.88).rgb,.31);
  vec4 age=texture2D(dataMap,tile);
  vec3 mineral=mix(paint,vec3(.174,.096,.055),.19+age.r*.52+.173*age.b);
  float ceiling=step(5.,p.y);
  vec3 side=normalize(vec3(.65,-.47,.54));
  float incident=max(.0,dot(n,side));
  float glow=theatreCues.z*(.118+.342*incident)+ceilingGold()*ceiling*(.118+.432*incident);
  vec3 light=enclosure(n,atlas)+daylight*glow;
  if(p.z< -5.7)light+=daylight*windowOnWall()*.22;
  return mineral*(.27+.73*atlas.r)*light*(.77+.29*rockNoise(tile*11.3));
 }
`;

const vault=`
 #ifdef GROTTO_OPT
 uniform highp sampler2D silkMap;
 vec3 paintedSilk(vec2 uv,vec3 plaster){
  return texture2D(silkMap,(uv+plaster.xy*.021)*.5).rgb;
 }
 #else
 vec3 paintedSilk(vec2 uv,vec3 plaster){
  vec2 grid=uv+plaster.xy*.021;
  vec2 cell=fract(grid)-.5;
  vec2 corner=fract(grid+.5)-.5;
  float r=length(cell);
  float az=atan(cell.y,cell.x);
  float inset=mod(dot(floor(grid),vec2(1.)),2.);
  float diamond=abs(cell.x)+abs(cell.y);
  vec3 sea=vec3(.031,.097,.093);
  vec3 iron=vec3(.163,.036,.023);
  vec3 cream=vec3(.47,.298,.121);
  vec3 keyline=vec3(.054,.031,.019);
  vec3 base=mix(sea,iron,inset*.77);
  float fillet=max(softLine(diamond-.48,.008),softLine(diamond-.412,.004));
  vec3 colour=mix(base,vec3(.102,.173,.12),smoothstep(.46,.58,diamond));
  colour=mix(colour,cream,.66*fillet);
  float shape=r-.196-.076*cos(az*8.)-.021*sin(az*16.);
  colour=mix(colour,mix(iron,sea,inset),1.-smoothstep(-.004,.006,shape));
  colour=mix(colour,keyline,softLine(shape,.014));
  colour=mix(colour,cream,.78*softLine(shape-.012,.005));
  float petal=softLine(r-.12-.062*cos(az*8.),.011)+softLine(r-.068,.014);
  colour=mix(colour,vec3(.386,.142,.061),clamp(petal,0.,1.));
  float dr=length(corner),angle=atan(corner.x,corner.y);
  float petalEnd=.103+.051*cos(4.*angle);
  float quatrefoil=softLine(dr-petalEnd,.008)+softLine(dr-.032,.017);
  float anther=softLine(dr-.211,.006)*smoothstep(-.38,.08,cos(angle*16.));
  float bead=softLine(r-.039,.029);
  return mix(colour,cream,clamp(bead+.74*quatrefoil+.57*anther,0.,1.));
 }
 #endif
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 N=gl_FrontFacing?n0:-n0;
  bool slope=abs(N.y)>.41&&abs(N.y)<.987;
  bool flank=abs(N.x)>abs(N.z);
  float u=flank?p.z:p.x;
  float h=(p.y-3.68)*(flank?1.59:2.73);
  vec2 q=slope?vec2(u,h):p.xz;
  vec2 coordinate=q*vec2(.56,.64);
  vec4 age=texture2D(dataMap,coordinate*.42);
  vec3 texel=texture2D(bumpMap,coordinate).rgb;
  vec3 n=bumpNormal(texel,.38);
  vec3 lattice=paintedSilk(q*(slope?.985:2.617),texel);
  vec2 crop=vec2(u/7.21+.5,.275-clamp(h*.279,.005,.27));
  vec3 band=texture2D(baseMap,crop).rgb;
  float frieze=slope?1.-smoothstep(.941,.956,h):0.;
  vec3 tone=mix(lattice,.8*band,frieze);
  tone=mix(tone,vec3(.197,.081,.031),smoothstep(.197,.94,age.r));
  tone*=.802-.211*age.b+.36*texel.r;
  float dusty=.71+.35*colourRidge(q*5.16);
  float glow=.071*theatreCues.x+.156*theatreCues.z+.29*ceilingGold();
  vec3 light=enclosure(n,atlas)+daylight*glow;
  return tone*light*dusty*(.31+.69*atlas.r);
 }
`;

const gilt=`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec4 age=texture2D(dataMap,tile*.415);
  vec3 n=bumpNormal(texture2D(bumpMap,tile*.857).rgb,.272);
  vec3 t=tan0.xyz;
  if(p.z< -5.6)t=vec3(1.61-p.y,p.x,0.);
  if(p.y>5.12)t=vec3(p.z,0.,-p.x);
  float ceiling=step(5.,p.y);
  float light=mix(.34*theatreCues.x+.66*theatreCues.z,ceilingGold(),ceiling);
  float burnish=smoothstep(.34,.95,age.b);
  float wave=bell(3.4*(p.x+2.7-5.4*theatreCues.z))*theatreCues.z;
  float wear=clamp(.51*age.r+.38*burnish+.463*rockNoise(tile*8.7),0.,1.);
  vec3 leaf=goldLeaf(v,n,t,wear,.72*light+.68*wave,glintRadius(goldCell()),normalVariance(n));
  float contour=clamp(.43+.76*abs(dot(n,normalize(vec3(.64,-.44,.51)))),.32,1.);
  vec3 lit=enclosure(n,atlas)+vec3(.464,.353,.214)*light;
  return leaf*(paint+.47)*(lit+daylight*.353*light)*contour*(.38+.62*atlas.r);
 }
`;

const bronze=`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 n=bumpNormal(texture2D(bumpMap,tile).rgb,.26);
  vec4 age=texture2D(dataMap,tile);
  float oxide=smoothstep(.18,.96,age.b*.61+age.r*.28+.19*rockNoise(tile*12.));
  vec3 tarnish=mix(paint,vec3(.064,.114,.088),oxide);
  vec3 pool=enclosure(n,atlas);
  vec3 sheen=reflectionProbe(v,n,.27)*(.18+.28*schlick(.23,dot(n,v)))*lightLevel;
  float rim=pow(1.-clamp(abs(dot(n,v)),0.,1.),3.);
  vec3 patina=(tarnish+.051)*(.42*pool+1.47*sheen);
  return patina+flame*rim*(.025*pool+.055*sheen)+daylight*.037*ggx(n,v,sun,.267,normalVariance(n))*lightLevel;
 }
`;

const floor=`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 colour=texture2D(baseMap,tile).rgb;
  vec3 texel=texture2D(bumpMap,tile).rgb;
  vec3 data=texture2D(dataMap,tile).rgb;
  float r=length(p.xz);
  float deck=step(r,2.177);
  vec3 n=bumpNormal(texel,.68-.27*deck);
  float edge=1.-smoothstep(.0,.6,4.-abs(p.x));
  float grit=smoothstep(.3,.73,edge+.49*rockNoise(p.xz*2.1));
  vec3 sandGrain=texture2D(sand,p.xz*.73).rgb;
  colour=mix(colour,sandGrain,grit);
  float theta=atan(p.z,p.x);
  float cut=softLine(r-1.713,.008)+softLine(r-2.076,.015);
  vec2 q=vec2((fract(theta*12.732395+.5)-.5)*1.58,(r-1.905)*5.93);
  float petal=softLine(abs(q.x)-(.036+.24*sin(PI_N*.5*(1.-q.y))),.035);
  float emboss=clamp(petal+softLine(q.x,.012),0.,1.)*(1.-smoothstep(.89,1.,abs(q.y)));
  float wear=rockNoise(p.xz*8.57);
  float chiselled=clamp(emboss+cut,0.,1.)*smoothstep(.13,.46,wear);
  float rough=.37+.36*data.g;
  colour*=.69+.31*data.r;
  colour=mix(colour,vec3(.256,.097,.033),chiselled*.69);
  float response=gesture.w*(.32+.57*chiselled)*smoothstep(1.49,2.,r)*deck;
  #ifdef GROTTO_OPT
  vec3 pool=sunPool(n);
  vec3 light=enclosure(n,atlas)+pool;
  #else
  vec3 light=enclosure(n,atlas)+sunPool(n);
  #endif
  float reflection=ggx(n,v,sun,rough,normalVariance(n))*.251;
  #ifdef GROTTO_OPT
  vec3 c=light*colour+daylight*reflection*pool+vec3(.67,.431,.124)*response;
  #else
  vec3 c=light*colour+daylight*reflection*sunPool(n)+vec3(.67,.431,.124)*response;
  #endif
  float contact=1.-.48*bell((r-2.19)/.074)*(1.-deck);
  if(r>2.17){
   vec2 mirrored=vec2(abs(p.x),p.z);
   float nearest=4.;
   for(int i=1;i<12;i+=2){
    vec2 offset=mirrored-wick[i].xz;
    nearest=min(nearest,dot(offset,offset));
   }
   contact*=(1.-.87*exp2(-nearest*26.))*(1.-.51*exp2(-nearest*6.7));
   vec2 foot=max(abs(mirrored-vec2(2.28,-5.66))-vec2(.331,.39),0.);
   contact*=1.-.82*exp2(-dot(foot,foot)*26.);
  }
  return groundDancer(c*contact,p.xz);
 }
`;
const sandStone=`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 n=bumpNormal(texture2D(bumpMap,tile).rgb,.532);
  vec3 stone=texture2D(baseMap,tile).rgb;
  if(!gl_FrontFacing)n=-n;
  float day=theatreCues.w;
  float sunlit=day*smoothstep(5.55,6.1,p.z)*(.098+.87*max(.0,dot(n,sun)));
  float spill=theatreCues.z*max(.0,-n.z)*.086;
  float rosette=step(length(p.xz),2.251)*gesture.w;
  float grit=rockNoise((p.xz+p.y*.32)*7.82);
  float terrace=rockNoise(vec2(.8*p.z,3.46*p.y+.32*p.x));
  float sediment=rockNoise(vec2(p.z*1.06,p.y*6.36+cos(p.z*2.)*.29));
  float exterior=smoothstep(5.54,6.22,p.z);
  vec3 tone=mix(stone,paint,.32)*(.593+.28*grit+.32*sediment);
  tone*=mix(vec3(.796,.74,.698),vec3(.882,.887,.923),exterior);
  vec3 light=enclosure(n,atlas)+daylight*(spill+sunlit+rosette+.051*day);
  float contact=smoothstep(.1,1.3,length(p.xz)-2.04);
  float drift=(1.-smoothstep(.016,.48,p.y))*smoothstep(3.24,4.,abs(p.x))*(1.-exterior);
  float crest=smoothstep(.014,.66,abs(n.y));
  vec3 strata=mix(vec3(.676,.525,.447),vec3(1.31,1.217,1.14),terrace);
  tone*=mix(vec3(1.),strata*mix(.74,1.09,crest),exterior);
  vec3 haze=vec3(.688,.526,.379)*day;
  return mix(tone*light*(.87+.13*contact)*(1.-.42*drift),haze,.56*smoothstep(7.,17.3,p.z));
 }
`;

export const grottoSurfaces={
 Deck:{fragment:floor},Pavement:{fragment:floor},Petals:{fragment:sandStone},
 Dust:{fragment:sandStone},Cliff:{fragment:sandStone,double:true},
 Gilt:{fragment:gilt,double:true},Bronze:{fragment:bronze,double:true},Coffers:{fragment:lacquer},
 Relief:{fragment:relief,double:true},Roof:{fragment:vault,double:true,colourNoise:true},
 Fresco:{fragment:wall,colourNoise:true},Niche:{fragment:niche,colourNoise:true},
 Silk:{double:true,bend:`
  vec3 bend(){
   float f=tile.y;
   float a=sin(3.14159*f);
   float flow=wave(p.xz,clock);
   float turn=sin(3.46*clock+17.*f+tile.x*2.65);
   float side=sign(p.x);
   float answer=abs(gesture.z)*(.56+.44*side*sign(gesture.z));
   return airMotion*a*vec3(.117*flow-side*.42*answer,.063*turn+.187*answer,.084*flow);
  }
 `,fragment:`
  vec3 finishSurface(vec3 v,vec3 atlas){
   vec3 n=normalize(gl_FrontFacing?n0:-n0);
   float light=.35+.65*abs(dot(sun,n));
   float hem=softLine(abs(tile.x-.5)-.416,.013);
   float sheen=pow(1.-clamp(abs(dot(n,v)),0.,1.),3.);
   vec2 threads=tile*vec2(38.,476.);
   float weave=mix(.5,rockNoise(threads),cellContrast(threads));
   vec3 hue=mix(paint,vec3(.76,.448,.103),hem*.81);
   return hue*(.76+.21*weave)*(enclosure(n,atlas)+daylight*theatreCues.z*(.19+.68*light+.31*sheen));
  }
 `}
};
