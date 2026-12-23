// Pigment loss and gold follow the surface. The lamp-black pools also
// depend on the distance to each wick, in metres above the pavement.
const wall=`
 #ifdef GROTTO_FRESCO
  varying float soot;
 #endif
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec2 layers=tile*vec2(2.,1.);
  mediump vec3 base=texture2D(baseMap,tile).rgb;
  mediump vec4 age=texture2D(dataMap,tile);
  mediump vec3 clay=texture2D(bumpMap,layers).rgb;
  mediump float ochre=.906+.29*clay.r;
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
  mediump float lead=min(1.,age.g*1.14);
  mediump float peel=clamp(.84*age.r+.4*clay.r,0.,1.);
  mediump float edge=smoothstep(.12,.41,peel)*(1.-smoothstep(.48,.83,peel));
  mediump vec3 tone=mix(base*vec3(.92,.966,1.14),vec3(.23,.17,.14),lead);
  tone=mix(tone,vec3(.305,.195,.112)*ochre,smoothstep(.28,.68,peel));
  tone*=1.-(.61*smoke+.12)*age.b;
  tone=mix(tone,vec3(.249,.171,.118),.18+.26*age.b);
  tone*=.63+.474*clay.g-.464*edge;
  vec3 c=tone*enclosure(n0,atlas);
  vec2 q=(tile-vec2(.501,.408))*vec2(2.,1.);
  float halo=softLine(length(q)-.094,.0025);
  if(halo*theatreCues.z>.001){
   float roll=bell((q.x+.138-gesture.x*.32)*19.)*step(.001,gesture.x);
   c=mix(c,vec3(.59,.364,.108)*(.19+.78*roll)*(1.-.7*peel),halo*theatreCues.z);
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
  mediump vec4 age=texture2D(dataMap,uv);
  vec3 n=bumpNormal(plaster,.54);
  float a=atan(q.x,q.y);
  float feather=sin(32.*a+r*7.);
  float rays=softLine(r-1.3+.14*feather,.019)+softLine(r-1.289,.008);
  float field=smoothstep(1.342,1.401,r);
  float halo=length(q-vec2(0.,.599));
  mediump vec3 tint=mix(vec3(.389,.235,.121),vec3(.161,.042,.026),field);
  tint=mix(tint,vec3(.076,.193,.154),smoothstep(1.68,1.72,r));
  tint=mix(tint,vec3(.377,.239,.135),.68*(1.-smoothstep(.55,.69,halo)));
  tint=mix(tint,vec3(.37,.248,.129),age.r);
  tint*=.89-.17*age.b+.37*plaster.r+.14*clamp(rays,0.,1.)+.048*feather;
  tint*=.88+.15*plaster.g;
  float door=windowOnWall();
  return tint*(enclosure(n,atlas)*.39+daylight*door*(.43+.31*max(0.,dot(n,sun))));
 }
`;

const lacquer=`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 n=n0;
  mediump vec4 age=texture2D(dataMap,tile);
  mediump float grain=age.g;
  mediump vec3 tone=mix(paint,vec3(.133,.071,.042),.24+.43*age.r+.21*age.b);
  float sweep=step(4.93,p.y)*ceilingGold();
  vec3 soft=vec3(1.,.726,.395)*(.123+.137*sweep)*theatreCues.z;
  vec3 c=tone*(enclosure(n,atlas)+soft)*(.672+.32*grain);
  return c+soft*(.06+.12*abs(n.y));
 }
`;

const relief=`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 n=bumpNormal(texture2D(bumpMap,tile*.88).rgb,.31);
  mediump vec4 age=texture2D(dataMap,tile);
  mediump vec3 mineral=mix(paint,vec3(.174,.096,.055),.19+age.r*.52+.173*age.b);
  float ceiling=step(5.,p.y);
  vec3 side=normalize(vec3(.65,-.47,.54));
  float incident=max(.0,dot(n,side));
  float glow=theatreCues.z*(.118+.342*incident)+ceilingGold()*ceiling*(.118+.432*incident);
  mediump vec3 light=enclosure(n,atlas)+daylight*glow;
  if(p.z< -5.7)light+=daylight*windowOnWall()*.22;
  return mineral*(.27+.73*atlas.r)*light*(.77+.29*age.g);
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
  mediump vec3 base=mix(sea,iron,inset*.77);
  float fillet=max(softLine(diamond-.48,.008),softLine(diamond-.412,.004));
  mediump vec3 colour=mix(base,vec3(.102,.173,.12),smoothstep(.46,.58,diamond));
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
  mediump vec3 texel=texture2D(bumpMap,coordinate).rgb;
  mediump vec3 lattice=paintedSilk(q*(slope?.985:2.617),texel);
  vec2 crop=vec2(u/7.21+.5,.275-clamp(h*.279,.005,.27));
  mediump vec3 band=texture2D(baseMap,crop).rgb;
  float frieze=slope?1.-smoothstep(.941,.956,h):0.;
  mediump vec3 tone=mix(lattice,.8*band,frieze);
  tone*=.76+.36*texel.r;
  mediump float dusty=.75+.16*texel.g;
  float glow=.071*theatreCues.x+.156*theatreCues.z+.29*ceilingGold();
  mediump vec3 light=enclosure(n0,atlas)+daylight*glow;
  return tone*light*dusty*(.31+.69*atlas.r);
 }
`;

const gilt=`
 vec3 finishSurface(vec3 v,vec3 atlas){
  mediump vec4 age=texture2D(dataMap,tile*.415);
  vec3 n=bumpNormal(texture2D(bumpMap,tile*.857).rgb,.272);
  float ceiling=step(5.,p.y);
  float light=mix(.34*theatreCues.x+.66*theatreCues.z,ceilingGold(),ceiling);
  float burnish=smoothstep(.34,.95,age.b);
  float wave=bell(3.4*(p.x+2.7-5.4*theatreCues.z))*theatreCues.z;
  float wear=clamp(.51*age.r+.38*burnish+.16+.12*age.g,0.,1.);
  vec3 leaf=goldLeaf(v,n,wear,.72*light+.68*wave);
  float contour=clamp(.43+.76*abs(dot(n,normalize(vec3(.64,-.44,.51)))),.32,1.);
  vec3 lit=enclosure(n,atlas)+vec3(.464,.353,.214)*light;
  return leaf*(paint+.47)*(lit+daylight*.353*light)*contour*(.38+.62*atlas.r);
 }
`;

const bronze=`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 n=bumpNormal(texture2D(bumpMap,tile).rgb,.26);
  mediump vec4 age=texture2D(dataMap,tile);
  float oxide=smoothstep(.18,.96,age.b*.61+age.r*.28+.19*age.g);
  vec3 tarnish=mix(paint,vec3(.064,.114,.088),oxide);
  vec3 pool=enclosure(n,atlas);
  vec3 sheen=reflectionProbe(v,n,.27)*(.18+.28*schlick(.23,dot(n,v)))*lightLevel;
  float rim=pow(1.-clamp(abs(dot(n,v)),0.,1.),3.);
  vec3 patina=(tarnish+.051)*(.42*pool+1.47*sheen);
  return patina+flame*rim*(.025*pool+.055*sheen)+daylight*.037*pow(max(0.,dot(n,normalize(v+sun))),32.)*lightLevel;
 }
`;

export const carving=`
 // Store signed distance so the narrow incised lines survive bilinear filtering.
 // At 32 petals each arc covers about seven texels of the floor map.
 float lotusDistance(vec2 point,float r){
  float theta=atan(point.y,point.x);
  float x=abs(fract(theta*(16./PI_N)+.5)-.5)*.374;
  float y=abs(r-1.895);
  float width=.115*(1.-smoothstep(.025,.182,y));
  float petal=max(x-width,y-.18);
  return clamp(.5+4.*petal,0.,1.);
 }
 float contactShadow(vec2 point,float r,float deck){
  float contact=1.-.48*bell((r-2.19)/.074)*(1.-deck);
  if(r>2.17){
   vec2 mirrored=vec2(abs(point.x),point.y);
   float nearest=4.;
   for(int i=1;i<12;i+=2){
    vec2 offset=mirrored-wick[i].xz;
    nearest=min(nearest,dot(offset,offset));
   }
   contact*=(1.-.87*exp2(-nearest*26.))*(1.-.51*exp2(-nearest*6.7));
   vec2 foot=max(abs(mirrored-vec2(2.28,-5.66))-vec2(.331,.39),0.);
   contact*=1.-.82*exp2(-dot(foot,foot)*26.);
  }
  return contact;
 }
`;

const floor=`
 #ifdef GROTTO_FLOOR
 uniform highp sampler2D floorMap;
 uniform float uLampMean;
 #else
 ${carving}
 #endif
 vec3 finishSurface(vec3 v,vec3 atlas){
  mediump vec3 colour=texture2D(baseMap,tile).rgb;
  mediump vec3 texel=texture2D(bumpMap,tile).rgb;
  float r=length(p.xz);
  float deck=step(r,2.177);
  vec3 n=bumpNormal(texel,.68-.27*deck);
  mediump float edge=1.-smoothstep(.0,.6,4.-abs(p.x));
  float grit=smoothstep(.3,.73,edge+.49*texel.g);
  colour=mix(colour,vec3(.381,.226,.128),grit);
  #ifdef GROTTO_FLOOR
  vec4 field=textureLod(floorMap,p.xz/14.+.5,0.);
  float distanceField=field.b,contact=field.g;
  float window=field.a;
  mediump vec3 ambient=caveLight(2.*field.r*uLampMean,atlas);
  #else
  float distanceField=lotusDistance(p.xz,r),contact=contactShadow(p.xz,r,deck);
  float window=windowLight(p,sun);
  mediump vec3 ambient=enclosure(n,atlas);
  #endif
  float line=1.-smoothstep(.032,.083,abs(distanceField-.5));
  float border=1.-smoothstep(.009,.024,abs(abs(r-1.895)-.188));
  float chiselled=max(line,border);
  colour*=.72+.11*texel.r;
  colour=mix(colour,vec3(.24,.089,.025),chiselled*.64);
  float response=gesture.w*(.32+.57*chiselled)*smoothstep(1.49,2.,r)*deck;
  vec3 pool=sunPool(n,window);
  float reflection=.025*pow(max(0.,dot(n,normalize(v+sun))),12.);
  vec3 c=(ambient+pool)*colour+daylight*reflection*pool+vec3(.67,.431,.124)*response;
  return groundDancer(c*contact,p.xz);
 }
`;
const sandStone=`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 n=bumpNormal(texture2D(bumpMap,tile).rgb,.532);
  mediump vec3 stone=texture2D(baseMap,tile).rgb;
  float day=theatreCues.w;
  float sunlit=day*smoothstep(5.55,6.1,p.z)*(.098+.87*max(.0,dot(n,sun)));
  float spill=theatreCues.z*max(.0,-n.z)*.086;
  float rosette=step(length(p.xz),2.251)*gesture.w;
  float grit=stone.r;
  float terrace=.5+.35*n.y;
  float sediment=stone.g;
  float exterior=smoothstep(5.54,6.22,p.z);
  mediump vec3 tone=mix(stone,paint,.32)*(.593+.28*grit+.32*sediment);
  tone*=mix(vec3(.796,.74,.698),vec3(.882,.887,.923),exterior);
  mediump vec3 light=enclosure(n,atlas)+daylight*(spill+sunlit+rosette+.051*day);
  float contact=smoothstep(.1,1.3,length(p.xz)-2.04);
  float drift=(1.-smoothstep(.016,.48,p.y))*smoothstep(3.24,4.,abs(p.x))*(1.-exterior);
  float crest=smoothstep(.014,.66,abs(n.y));
  vec3 strata=mix(vec3(.676,.525,.447),vec3(1.31,1.217,1.14),terrace);
  tone*=mix(vec3(1.),strata*mix(.74,1.09,crest),exterior);
  vec3 haze=vec3(.688,.526,.379)*day;
  return mix(tone*light*(.87+.13*contact)*(1.-.42*drift),haze,.56*smoothstep(7.,17.3,p.z));
 }
`;

const floorSurface={fragment:floor,fields:{floorMap:'GROTTO_FLOOR'}};

export const grottoSurfaces={
 Deck:floorSurface,Pavement:floorSurface,Petals:{fragment:sandStone},
 Dust:{fragment:sandStone},Cliff:{fragment:sandStone},
 Gilt:{fragment:gilt},Bronze:{fragment:bronze},Coffers:{fragment:lacquer},
 Relief:{fragment:relief},Roof:{fragment:vault,double:true},
 Fresco:{fragment:wall},Niche:{fragment:niche},
 Silk:{colourNoise:true,double:true,bend:`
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
   float weave=mix(.5,colourNoise(threads),cellContrast(threads));
   vec3 hue=mix(paint,vec3(.76,.448,.103),hem*.81);
   return hue*(.76+.21*weave)*(enclosure(n,atlas)+daylight*theatreCues.z*(.19+.68*light+.31*sheen));
  }
 `}
};
