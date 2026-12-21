import {solarSky} from './snow-sky.js';

export const snowLight=solarSky+`
 uniform vec4 uRitual;
 uniform sampler2D powder,grainMap,fissureMap,iceNormal;
 const vec3 sunGold=vec3(1.,.514,.194);
 vec3 skyFill(){
  return mix(vec3(.009,.021,.052),vec3(.146,.221,.374),lightLevel);
 }
 float shine(vec3 q,vec3 atlas){
  #ifdef RIDGE_LUT
  float delta=ridgeSun.z-atlas.b*horizonRange;
  #else
  float delta=atan(sun.y,length(sun.xz))-atlas.b*horizonRange;
  #endif
  float edge=.024+.64*min(.04,fwidth(delta));
  #ifdef RIDGE_LUT
  return ridgeVisibility(skyline,q,sun)*smoothstep(-edge,edge,delta);
  #else
  return sunVisibleAt(skyline,q,sun)*smoothstep(-edge,edge,delta);
  #endif
 }
 vec3 powderLight(vec3 v,vec3 n,vec3 pack,vec3 atlas,float amount,float radius,float varN){
  vec3 bounced=skyFill()*(.55+.45*atlas.g);
  float cosine=max(0.,dot(n,sun));
  float back=pow(max(0.,dot(-v,sun)),6.);
  float fringe=back*(1.-max(0.,dot(v,n)))*(.15+.85*pack.b);
  float sparkle=microGlints(p.xz/.006,n,v,sun,.897,radius);
  float rough=mix(.17,.61,pack.g);
  vec3 direct=sunGold*(1.15*cosine+.047+.12*ggx(n,v,sun,rough,varN)+sparkle*1.9);
  direct+=vec3(1.,.615,.309)*fringe*.49;
  float roll=.75+.22*max(0.,n.y)+.25*dot(n,normalize(vec3(-1.,0.,.6)));
  return (bounced*(.66+.4*pack.r)*roll+direct*amount*.75)*(.47+.53*atlas.r);
 }
`;

const frozen=`
 vec3 bankNormal(vec3 micro,float r){
  vec3 n=normalize(vec3((micro.r-.5)*1.12,1.,(micro.g-.5)*1.12));
  return normalize(mix(n,bumpNormal(micro,.56),smoothstep(2.31,2.53,r)));
 }
 // The two UV1 charts end at the bank. Trace their shared crest in
 // metres at the join so padding from either chart cannot break a shadow.
 float bankSun(vec3 atlas,float r){
  float seam=1.-smoothstep(.015,.16,abs(r-2.30));
  if(seam>0.){
   vec2 dir=normalize(sun.xz);
   float b=dot(p.xz,dir);
   float t=sqrt(max(0.,b*b+2.49*2.49-r*r))-b;
   vec2 at=p.xz+t*dir;
   float a=atan(at.x,-at.y);
   float wedge=smoothstep(2.25,3.05,-at.y)*(1.-smoothstep(1.78-.11*at.y,2.75-.21*at.y,
    abs(at.x-.1736*at.y+.23*sin(at.y*2.))));
   float crest=(.048+.019*sin(a*17.)+.013*cos(a*11.))*(.76+.33*sin(8.*a))*(1.-wedge);
   float angle=atan(max(0.,crest-p.y),max(.001,t));
   atlas.b=mix(atlas.b,clamp(angle/horizonRange,0.,1.),seam);
  }
  return shine(p,atlas);
 }
 vec3 lake(vec3 v,vec3 atlas,float light,vec3 ice,vec3 n,vec2 dx,vec2 dy,float radius,float varN,float contrast){
  vec3 ray=refract(-v,vec3(0.,1.,0.),1./1.31);
  vec2 drift=ray.xz/max(.15,-ray.y);
  vec2 uv=p.xz/4.71+.5;
  vec2 pos=uv+drift*.009;
  vec3 mask=textureGrad(fissureMap,pos,dx,dy).rgb;
  float bubble=mask.g;
  if(stageDetail>=1.){
   bubble+=.57*textureGrad(fissureMap,(uv+drift*.023)*1.62+.16,dx*1.62,dy*1.62).g;
   bubble+=.31*textureGrad(fissureMap,(uv+drift*.049)*2.55+.57,dx*2.55,dy*2.55).g;
  }
  float veil=rockNoise(p.xz*.84)+.41*(stageDetail>0.?rockNoise(p.xz*6.):.5);
  vec3 absorption=exp(-vec3(.45,.09,.05)*.35/max(.15,-ray.y));
  vec3 deep=vec3(.008,.043,.077)*(.62+.48*veil);
  deep+=vec3(.085,.17,.21)*(bubble+.27*mask.r);
  vec3 c=deep*absorption*(.19+.81*lightLevel);
  float fres=schlick(.018,dot(v,n));
  vec3 reflectRay=reflect(-v,n);
  vec3 sky=snowSkyRadiance(reflectRay);
  c+=sky*fres*(.26+.27*veil);
  float heating=light*(.72+.32*theatreCues.x);
  float d=length(p.xz-base);
  float ring=gesture.y>=0.?bell((d-2.3*gesture.y)/.15)*airMotion:0.;
  vec3 fracture=normalize(vec3(ice.r+.001,.081,ice.g+.002));
  float gold=pow(max(0.,dot(reflect(-v,fracture),sun)),120.);
  float gleam=pow(max(0.,dot(-v,sun)),10.);
  c+=mask.r*sunGold*heating*(.162+1.1*ring+.85*gold+.24*gleam);
  // A warm pulse travels along the refracted cracks before direct sun.
  if(uRitual.x>0.)c+=vec3(.24,.108,.024)*mask.r*uRitual.x*bell((d-uRitual.y)/.21);
  vec3 h=normalize(v+sun);
  float grains=mix(.5,rockNoise(p.xz*vec2(48.,126.)),contrast);
  float smear=bell(h.x*6.3)*bell(h.z*1.37)*(.32+.68*grains);
  float highlight=ggx(n,v,sun,.08,varN)*.084+.76*smear+microGlints(p.xz/.006,n,v,sun,.897,radius)*2.;
  c+=sunGold*heating*(highlight+.013+.019*grains)*(1.+.26*gesture.w);
  if(dancerGain>0.&&length(p.xz)<2.5){
   vec2 at=(gl_FragCoord.xy-viewport.xy)/viewport.zw+n.xz*.018;
   vec2 spread=vec2(.0014,.0031);
   vec4 actor=.56*textureLod(dancerMap,at,0.)+.22*(textureLod(dancerMap,at-spread,0.)+textureLod(dancerMap,at+spread,0.));
   vec3 image=pow(clamp(actor.rgb/max(.002,actor.a),0.,1.),vec3(2.2));
   c=mix(c,image*absorption*vec3(.89,1.,1.06),min(.76,actor.a*(.57+fres)));
  }
  return c*(.83+.17*atlas.r);
 }
 vec3 frozenBank(vec3 v,vec3 atlas,vec3 fine,float r,float direct,float snow,float tint){
  vec3 micro=texture2D(grainMap,tile).rgb;
  vec3 bank=bankNormal(micro,r);
  vec2 uv=p.xz/4.71+.5,dx=dFdx(uv),dy=dFdy(uv);
  vec3 ice=vec3(0.);
  if(snow<1.)ice=textureGrad(iceNormal,uv,dx,dy).rgb*2.-1.;
  vec2 tilt=ice.rg*.068+(micro.rg-.5)*.056;
  vec3 n=normalize(vec3(tilt.x,1.,tilt.y));
  float iceVar=normalVariance(n),bankVar=normalVariance(bank);
  float radius=glintRadius(p.xz/.006),contrast=cellContrast(p.xz*vec2(48.,126.));
  vec3 c=vec3(0.);
  if(snow<1.)c=lake(v,atlas,direct,ice,n,dx,dy,radius,iceVar,contrast);
  if(snow>0.)c=mix(c,powderLight(v,bank,fine,atlas,direct,radius,bankVar)*tint,snow);
  return c;
 }`;

export const deck={fragment:frozen+`
 vec3 finishSurface(vec3 v,vec3 atlas){
  float r=length(p.xz);
  float shade=actorShade(p,sun,7.5);
  float direct=bankSun(atlas,r)*(1.-shade);
  vec3 fine=texture2D(powder,tile).rgb;
  float carve=rockNoise(p.xz*vec2(.86,1.63));
  float feather=rockNoise(p.xz*vec2(3.6,8.3)+carve*.46);
  float rim=smoothstep(1.72,2.35,r+fine.r*.18+.32*carve+.17*feather-.12);
  rim=max(rim,smoothstep(2.12,2.29,r));
  float snow=smoothstep(.38,.79,rim+.27*fine.r-.12);
  vec3 c=frozenBank(v,atlas,fine,r,direct,snow,1.);
  return groundDancer(c,p.xz);
 }`};

export const drifts={colourNoise:true,fragment:frozen+`
 vec3 finishSurface(vec3 v,vec3 atlas){
  float r=length(p.xz);
  vec3 fine=texture2D(dataMap,tile).rgb;
  vec3 drift=texture2D(baseMap,p.xz*.096).rgb;
  float direct=bankSun(atlas,r)*(1.-actorShade(p,sun,7.5));
  float tint=mix(1.,.71+.36*drift.r+.23*drift.b,smoothstep(2.3,3.,r));
  float groove=abs(p.x-.174*p.z+.23*sin(p.z*2.));
  float band=smoothstep(2.3,3.4,-p.z)*(1.-smoothstep(1.55-.115*p.z,2.54-.152*p.z,
           groove+.27*fine.r+.38*drift.b));
  float snow=1.-band*.94;
  vec3 c=frozenBank(v,atlas,fine,r,direct,snow,tint);
  #ifdef NOISE_LUT
   vec2 q=p.xz*vec2(.55,4.6)-vec2(streakTravel,0.);
  #else
   vec2 q=p.xz*vec2(.55,4.6)-vec2(clock*.73,0.);
  #endif
  float streak=colourNoise(q+drift.bb)*colourNoise(q*vec2(.5,1.2));
  c+=vec3(.09,.126,.22)*smoothstep(.32,.69,streak)*gust(clock)*airLight*smoothstep(2.3,2.69,r);
  float crust=colourNoise(p.xz*vec2(.65,4.3));
  float thin=smoothstep(2.72,3.7,r)*(1.-smoothstep(7.,12.,r));
  float edge=1.-smoothstep(.0,.32,abs(1.86-.126*p.z-groove)+.2*drift.b);
  c=mix(c,(c+.31*skyFill())*.83,thin*crust*edge);
  return mix(c,farSnow(p.xz,-v),smoothstep(13.6,21.7,r));
 }`};

export const columns={fragment:`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 n=bumpNormal(texture2D(bumpMap,tile*.38).rgb,.79);
  vec3 stone=texture2D(baseMap,tile*.38).rgb;
  vec3 arm=texture2D(dataMap,tile*.38).rgb;
  vec2 q=tile*.32;
  vec3 fine=texture2D(powder,q).rgb;
  float direct=shine(p,atlas);
  float varN=normalVariance(n),radius=glintRadius(p.xz/.006);
  float wet=.125*ggx(n,v,sun,.49*arm.g+.066,varN);
  vec3 c=(.074+stone*.68)*(skyFill()*(.25+.27*atlas.g)+sunGold*max(0.,dot(n,sun))*direct);
  c+=reflectionProbe(v,n,.68)*.018*lightLevel+wet*sunGold*direct;
  c*=arm.r*(.45+.55*atlas.r);
  float rime=.72*smoothstep(.38,1.26,-n.x+fine.r*.62-.24*rockNoise(p.yz*4.));
  float joint=rockNoise(p.xz*3.+p.y*vec2(.16,1.37));
  float frozen=smoothstep(.57,.84,fine.b*.49+joint*.47+rockNoise(p.xy*4.)*.25);
  rime=max(rime,(.17+.45*max(0.,-n.x))*frozen);
  float cap=smoothstep(.49,.76,n.y+(fine.r-.5)*.54);
  float snow=max(cap,rime*smoothstep(.06,.76,p.y));
  if(snow>0.)c=mix(c,powderLight(v,n,fine,atlas,direct,radius,varN),snow);
  return c+vec3(.012,.024,.033)*smoothstep(.08,.76,p.y)*lightLevel;
 }`};

export const glacier={fragment:`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 n=bumpNormal(texture2D(bumpMap,tile*.31).rgb,.6);
  vec3 powderPack=texture2D(dataMap,tile*.29).rgb;
  vec2 vein=p.xy*vec2(1.4,3.6)+p.z*.9;
  float cloud=rockNoise(vein*.37);
  float layer=ridgeNoise(vein+2.08*cloud);
  float fracture=1.-smoothstep(.092,.34,layer);
  float thickness=clamp(paint.r+.41*powderPack.r+.11*layer,0.,1.);
  vec3 tang=normalize(n+vec3(.051*(cloud-.5),.02*layer,.02*cloud));
  float back=pow(max(0.,dot(-v,sun)),6.);
  float varN=normalVariance(n);
  float rim=schlick(.045,abs(dot(tang,v)))*(1.-.18*smoothstep(.01,.16,specularKernel(varN)));
  vec3 shadow=mix(vec3(.022,.058,.128),vec3(.084,.178,.286),thickness);
  vec3 ice=shadow*(.68+.48*layer+.16*cloud+.43*fracture);
  ice+=vec3(.056,.109,.168)*(.17+.86*max(0.,-n.z)+.44*back+.72*rim);
  ice+=vec3(.73,.335,.118)*max(0.,dot(n,sun))*.52*theatreCues.z;
  float fill=smoothstep(.04,.74,n.y+.45*layer+.42*cloud-.22);
  vec3 bed=powderLight(v,n,powderPack,atlas,theatreCues.z*.64,glintRadius(p.xz/.006),varN);
  vec3 c=mix(ice*(.086+.91*lightLevel),bed,fill*.86);
  c=mix(c,skyFill(),.22+.34*smoothstep(.2,1.5,1.6-p.y));
  return c*(.44+.56*atlas.r);
 }`};

export const bronze={fragment:`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 n=bumpNormal(texture2D(bumpMap,tile).rgb,.25);
  float roughness=texture2D(dataMap,tile).g;
  vec3 env=reflectionProbe(v,n,.21+.13*roughness);
  vec3 dull=mix(paint,vec3(.032,.038,.037),smoothstep(.54,.79,roughness)*.64);
  float spec=ggx(n,v,sun,.16,normalVariance(n));
  return dull*(lightLevel*(.146+.57*env)*atlas.r+sunGold*shine(p,atlas)*(.097+.76*spec));
 }`};

export const crystal={fragment:`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 n=bumpNormal(texture2D(bumpMap,tile).rgb,.18);
  float rough=texture2D(dataMap,tile).r;
  float rim=schlick(.07,abs(dot(n,v)));
  vec3 reflection=reflectionProbe(v,n,.114);
  vec3 ray=refract(-v,n,.764);
  vec3 trans=probeLight(ray,.18);
  vec3 veins=vec3(.068,.117,.204)*rough;
  vec3 c=mix(paint*(.085+skyFill()*.67+min(trans,vec3(1.))*.31),reflection,rim)+veins;
  float spec=min(1.47,ggx(n,v,sun,.056,normalVariance(n)));
  return c*lightLevel+sunGold*shine(p,atlas)*(.24*rim+.87*spec);
 }`};
