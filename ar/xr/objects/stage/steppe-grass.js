import {weather} from './steppe-weather.js';

export const steppeLight=weather+`
 uniform sampler2D clay,clayN,prairie,prairieN,aerial;
 float terrainSun(vec3 atlas){
  vec2 d=vec2(.66/2048.,.29/2048.);
  float height=asin(sun.y);
  float width=.033+.35*min(.12,fwidth(atlas.b));
  vec2 pair=vec2(texture2D(lightMap,lightUV+d).b,texture2D(lightMap,lightUV-d).b);
  if(stageDetail<1.)return .1+.9*dot(smoothstep(vec2(-width),vec2(width),vec2(height)-pair*horizonRange),vec2(.5));
  vec4 angle=vec4(pair,texture2D(lightMap,lightUV+vec2(d.y,-d.x)).b,texture2D(lightMap,lightUV-vec2(d.y,-d.x)).b);
  vec4 visible=smoothstep(vec4(-width),vec4(width),vec4(height)-angle*horizonRange);
  return .1+.9*dot(visible,vec4(.25));
 }
 vec3 fieldLight(vec3 n,vec3 atlas,float cloud){
  float light=max(.03,dot(n,sun));
  vec3 sky=steppeDiffuse()*(.24+.76*atlas.g);
  return (sky+amber*cloud*(.072+1.71*light))*(.46+.54*atlas.r);
 }
 float windCrest(vec2 pos){
  float d=length(pos-uContactBody.xy);
  float ripple=gesture.x*bell((d-gesture.x*4.7)/.74);
  return (wave(pos,clock)+.84*ripple)*airMotion;
 }
 vec3 velvet(vec3 tint,vec3 v,vec3 n,float cloud,float wind){
  vec3 bent=normalize(n+wind*vec3(.54,.0,.36));
  float back=max(0.,dot(-v,sun));
  float edge=1.-clamp(dot(n,v),0.,1.);
  float sheen=pow(edge,3.)*(.38+.59*back);
  float light=max(.0,dot(sun,bent));
  return tint*(steppeDiffuse()+cloud*amber*(.62+1.47*light))*(.94+.136*wind)+
   vec3(.536,.477,.177)*(.076+.38*cloud)*sheen*(1.+.31*wind);
 }
`;

const grassFloor=`
 vec3 finishSurface(vec3 v,vec3 atlas){
  float r=length(p.xz);
  float wind=windCrest(p.xz);
  vec2 earth=tile*1.32;
  float pebble=rockNoise(p.xz*vec2(9.,15.));
  vec2 offset=vec2(rockNoise(p.xz*.67),rockNoise(p.xz*.44+.124));
  vec2 tuft=tile*1.72+offset*.24;
  vec3 turf=texture2D(prairie,tuft).rgb;
  vec3 view=texture2D(aerial,p.xz*.041).rgb;
  float blade=turf.g-turf.r;
  float cover=smoothstep(.97,2.82,r+.47*pebble+1.16*offset.g+3.5*blade-.53);
  cover=max(cover,smoothstep(2.12,2.42,r));
  float dry=colourNoise(p.xz*.32+view.gb);
  #ifdef NOISE_LUT
   vec4 patchUV=p.xzxz*vec4(.214,.48,1.9,4.6)+wind*vec4(.53,.53,.61,.61);
   vec4 patchX=dFdx(patchUV),patchY=dFdy(patchUV);
  #endif
  vec2 ex=dFdx(earth),ey=dFdy(earth),tx=dFdx(tuft),ty=dFdy(tuft);
  vec3 normalTex=vec3(0.);
  if(cover<1.)normalTex=textureGrad(clayN,earth,ex,ey).rgb;
  if(cover>0.)normalTex=mix(normalTex,textureGrad(prairieN,tuft,tx,ty).rgb,cover);
  vec3 n=bumpNormal(normalTex,mix(.56,.42,cover));
  float varN=normalVariance(n);
  float shine=groundWindow(p)*terrainSun(atlas);
  float direct=shine*(1.-.776*actorShade(p,sun,4.1));
  vec2 stalk=mat2(.879,.477,-.477,.879)*p.xz*vec2(38.,21.)+offset*4.11+wind*vec2(1.46,.33);
  stalk+=vec2(.61*rockNoise(p.xz*16.),.71*rockNoise(p.zx*14.37));
  float width=length(fwidth(stalk));
  vec3 c=vec3(0.);
  if(cover<1.){
   vec3 grain=textureGrad(dataMap,earth,ex,ey).rgb;
   vec3 soil=textureGrad(clay,earth,ex,ey).rgb;
   c=soil*vec3(1.21,1.18,1.16)*fieldLight(n,atlas,direct)*(.5+.5*grain.r);
   c+=amber*ggx(n,v,sun,.54+.41*grain.g,varN)*.21*direct;
  }
  if(cover>0.){
   #ifdef NOISE_LUT
    float patches=colourSample(patchUV.xy,patchX.xy,patchY.xy).x;
    float patchHeight=colourSample(patchUV.zw,patchX.zw,patchY.zw).x;
   #else
    float patches=rockNoise(p.xz*vec2(.214,.48)+.53*wind);
    float patchHeight=rockNoise(p.xz*vec2(1.9,4.6)+wind*.61);
   #endif
   float vein=smoothstep(.12,.78,pebble*.26+.24*dry+.26*patches+.46*view.g+.19*wind);
   vec3 leaves=mix(vec3(.024,.098,.039),vec3(.226,.298,.072),vein);
   leaves*=.18+4.57*turf.g+.65*view.g;
   leaves+=vec3(.039,.048,.019)*smoothstep(.01,.16,blade);
   float seeds=hash21(floor(stalk));
   vec2 blades=fract(stalk)-.5+.45*(vec2(seeds,hash21(floor(stalk)*3.11))-.5);
   vec2 shape=vec2((blades.x+(.248+seeds*.53)*blades.y)*8.,blades.y*3.81);
   float grainPatch=bell(length(shape))*(1.-smoothstep(.54,1.14,width));
   float soft=1.-smoothstep(.48,1.31,width);
   leaves*=.82+(.21*seeds+.47*grainPatch)*soft;
   leaves+=vec3(.094,.064,.012)*smoothstep(.31,.77,dry)*patchHeight*.73;
   leaves*=.67+.47*patchHeight+.142*wind;
   c=mix(c,velvet(leaves,v,n,direct,wind)*(.35+.65*atlas.r),cover);
  }
  float tracks=1.-smoothstep(.02,.36,abs(r-2.27-.18*sin(p.x*6.)-.16*dry));
  c*=1.-.115*tracks*pebble;
  vec3 haze=mix(vec3(.076,.122,.146),vec3(.237,.331,.182),lightLevel);
  c=mix(c,haze,.36*smoothstep(8.,21.8,r));
  return groundDancer(c,p.xz);
 }
`;
export const grassFloorSurface={colourNoise:true,fragment:grassFloor};

export const blades={double:true,bend:`
 vec3 bend(){
  float strength=wave(p.xz,clock);
  float d=length(p.xz-uContactBody.xy);
  float ring=gesture.x*exp2(-pow(abs(d-gesture.x*4.7)*1.4,2.));
  vec3 wind=vec3(.055*strength,-.019*abs(strength),.021*strength);
  return tile.y*tile.y*airMotion*(wind+ring*vec3(.071,-.024,.026));
 }
`,fragment:`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 normal=normalize(gl_FrontFacing?n0:-n0);
  float wind=windCrest(p.xz);
  float cloud=groundWindow(p)*(.23+.77*horizon(atlas));
  float transmission=max(0.,dot(-v,sun));
  vec3 n=normalize(mix(vec3(.0,1.,.0),normal,.28));
  vec3 inner=mix(vec3(.055,.116,.016),paint*.48,.54);
  vec3 c=velvet(inner,v,n,cloud,wind);
  float vein=1.-smoothstep(.094,.514,abs(tile.x-.54));
  c+=paint*cloud*amber*transmission*(.19+.24*tile.y);
  c*=.86+.321*vein+.27*tile.y*tile.y;
  return c*(.54+.53*tile.y)*(.76+.24*atlas.r);
 }
`};

export const stones={fragment:`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 n=bumpNormal(texture2D(bumpMap,tile*.34).rgb,.76);
  vec3 stone=texture2D(baseMap,tile*.34).rgb;
  float rough=texture2D(dataMap,tile*.34).g;
  float key=groundWindow(p)*(.21+.79*horizon(atlas));
  vec3 c=(paint*.76+stone*.63)*(fieldLight(n,atlas,key)+steppeDiffuse()*.22);
  return c+amber*key*ggx(n,v,sun,.38+rough*.49,normalVariance(n))*.11;
 }
`};
export const larch={fragment:`
 vec3 finishSurface(vec3 v,vec3 atlas){
  float band=rockNoise(tile*vec2(64.,4.1));
  vec3 n=bumpNormal(texture2D(bumpMap,tile).rgb,.28);
  float key=groundWindow(p);
  return (.63+.61*band)*paint*(fieldLight(n,atlas,key)+.54*steppeDiffuse());
 }
`};

export const banners={double:true,bend:`
 vec3 bend(){
  float f=tile.y,wind=wave(p.xz,clock);
  float flap=sin(6.1*clock-10.*f+p.x*3.61);
  float fold=sin(4.72*clock+9.5*tile.x-7.*tile.y);
  float lift=gust(clock)*.093+gesture.x*.152;
  return f*airMotion*vec3(lift+.034*wind,lift*.48+.013*fold,.031*flap+.022*fold+.12*wind);
 }
`,fragment:`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec2 st=tile-.5;
  vec2 hem=abs(st);
  float border=softLine(max(hem.x,hem.y)-.42,.0084)+softLine(max(hem.x,hem.y)-.376,.0042);
  float wearFold=rockNoise(vec2(31.*st.x,5.8*st.y));
  float ink=softLine(length(st*vec2(1.,1.18))-.198,.0061);
  float flower=softLine(length(st)-.113-.047*cos(atan(st.y,st.x)*7.),.013);
  float wear=texture2D(baseMap,tile*.4).g;
  float weave=bandSin(tile.x*224.)*bandSin(tile.y*316.);
  float medallion=softLine(length(st*vec2(1.,1.18))-.226,.009);
  float spoke=softLine(sin(8.*atan(st.y,st.x))*.108,.007)*step(length(st),.219);
  float dye=clamp(.025+.22*border+.21*(medallion+spoke+flower+ink)+.096*wearFold+.21*wear,0.,.72);
  vec3 pigment=mix(paint,vec3(.76,.608,.37),dye);
  vec3 surface=normalize(cross(dFdx(p),dFdy(p)));
  vec3 orient=dot(n0,surface)<0.?-n0:n0;
  vec3 n=normalize(.26*surface+.74*orient+vec3(.26,-.15,.09)*(wearFold-.56));
  float key=groundWindow(p);
  float crease=sin(13.*tile.x+2.4*tile.y+2.7*wave(p.xz,clock));
  float sunlight=.32+.78*abs(dot(n,sun));
  return pigment*(steppeDiffuse()+amber*key*sunlight)*(.73+.48*wear+.082*weave+.15*crease)*(.79+.21*atlas.r);
 }
`};

export const wheel={fragment:`
 vec3 finishSurface(vec3 v,vec3 atlas){
  float patina=rockNoise(tile*23.);
  vec3 n=bumpNormal(texture2D(bumpMap,tile).rgb,.24);
  float rough=.186+.264*patina;
  float key=groundWindow(p);
  float hl=ggx(n,v,sun,rough,normalVariance(n));
  vec3 metal=mix(paint,vec3(.057,.163,.14),.78*smoothstep(.56,.88,patina));
  vec3 edge=reflectionProbe(v,n,rough);
  return metal*(.137+.36*edge*lightLevel+key*amber*(.134+.54*hl+.65*max(dot(n,sun),0.)))*(.61+.39*atlas.r);
 }
`};
