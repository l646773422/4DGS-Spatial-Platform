import * as T from '../../../vendor/three/build/three.module.min.js';
import {solarSky} from './snow-sky.js';

export const snowLight=solarSky+`
 uniform vec4 uRitual;
 uniform float blowingSnow;
 uniform sampler2D powder,grainMap,fissureMap,iceNormal;
 const mediump vec3 sunGold=vec3(1.,.514,.194);
 mediump vec3 skyFill(){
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
  float local=smoothstep(-edge,edge,delta);
  if(local<=0.)return 0.;
  // The 7 m circle sees the settled solar disc clear all three ridges.
  if(ridgeSun.w>0.&&ridgeSun.z>.067&&q.y>=-.35&&dot(q.xz,q.xz)<=49.)return local;
  return ridgeVisibility(skyline,q,sun)*local;
  #else
  return sunVisibleAt(skyline,q,sun)*smoothstep(-edge,edge,delta);
  #endif
 }
 // Snow and ice share a GGX lobe, the half vector and the crystal
 // footprint. Keep the half vector and GGX denominator at full precision.
 float snowSpec(vec3 n,vec3 v,vec3 h,float rough,float varN,float radius,vec2 gains){
  float nh=dot(n,h),nl=max(0.,dot(n,sun)),nv=max(.025,dot(n,v));
  float a2=min(1.,rough*rough+specularKernel(varN));
  float d=1.+sq(max(0.,nh))*(a2-1.);
  float k=.5*sqrt(a2);
  float spec=min(30.,nl*a2/(12.56637*d*d*mix(nv,1.,k)*mix(nl,1.,k)));
  float sparkle=0.;
  if(stageDetail>=1.&&radius<2.05){
   vec2 uv=p.xz/.006;
   float seed=hash21(floor(uv));
   if(seed>.897){
    vec2 q=fract(uv)-.5;
    float flash=bell((nh-seed)*39.);
    sparkle=smoothstep(.897,1.,seed)*flash*(1.-smoothstep(.64,2.05,radius))*exp2(-12.96*dot(q,q));
   }
  }
  return dot(gains,vec2(spec,sparkle));
 }
 mediump vec3 powderLight(vec3 v,vec3 n,mediump vec3 pack,mediump vec3 atlas,float amount,float radius,float varN){
  mediump float roll=.75+.22*max(0.,n.y)+.25*dot(n,normalize(vec3(-1.,0.,.6)));
  mediump vec3 c=skyFill()*(.55+.45*atlas.g)*(.66+.4*pack.r)*roll;
  if(amount>0.){
   float cosine=max(0.,dot(n,sun));
   float back=max(0.,dot(-v,sun));
   mediump float fringe=sq(back*back*back)*(1.-max(0.,dot(v,n)))*(.15+.85*pack.b);
   float spec=snowSpec(n,v,normalize(sun+v),mix(.17,.61,pack.g),varN,radius,vec2(.12,1.9));
   mediump vec3 direct=sunGold*(1.15*cosine+.047+spec)+vec3(1.,.615,.309)*fringe*.49;
   c+=direct*(amount*.75);
  }
  return c*(.47+.53*atlas.r);
 }
`;

const frozen=`
 #ifdef ICE_FIELD
 uniform highp sampler2D iceField;
 #endif
 vec3 bankNormal(vec3 micro,float r){
  vec3 n=normalize(vec3((micro.r-.5)*1.12,1.,(micro.g-.5)*1.12));
  #ifdef ICE_DECK
  // The flat lake ends at 2.30 m, before the tangent-space blend.
  return n;
  #else
  return normalize(mix(n,bumpNormal(micro,.56),smoothstep(2.31,2.53,r)));
  #endif
 }
 // The two UV1 charts end at the bank. Trace their shared crest in
 // metres at the join so padding from either chart cannot break a shadow.
 float bankSun(vec3 atlas,float r){
  float dist=abs(r-2.30);
  if(dist<.16){
   float seam=1.-smoothstep(.015,.16,dist);
   vec2 dir=normalize(sun.xz);
   float b=dot(p.xz,dir);
   float t=sqrt(max(0.,b*b+2.49*2.49-r*r))-b;
   vec2 at=p.xz+t*dir;
   float a=atan(at.x,-at.y);
   float crest=profileHeight(skyline,3.,a);
   // The chart saturates at .1 radians. Below that limit the fifth-order
   // atan expansion is within 2e-8 radians of the analytic crest angle.
   float m=min(.101,max(0.,crest-p.y)/max(.001,t));
   float angle=m*(1.+m*m*(-1./3.+m*m*.2));
   atlas.b=mix(atlas.b,clamp(angle/horizonRange,0.,1.),seam);
  }
  return shine(p,atlas);
 }
 vec3 lake(vec3 v,vec3 atlas,float light,vec3 ice,vec3 n,vec2 dx,vec2 dy,float radius,float varN,float contrast,vec2 dye){
  const float eta=1./1.31;
  float path=inversesqrt(1.-eta*eta*(1.-v.y*v.y));
  vec2 drift=-v.xz*(eta*path);
  vec2 uv=p.xz/4.71+.5;
  vec2 pos=uv+drift*.009;
  vec3 mask=textureGrad(fissureMap,pos,dx,dy).rgb;
  mediump float bubble=mask.g;
  if(stageDetail>=1.){
   bubble+=.57*textureGrad(fissureMap,(uv+drift*.023)*1.62+.16,dx*1.62,dy*1.62).g;
   bubble+=.31*textureGrad(fissureMap,(uv+drift*.049)*2.55+.57,dx*2.55,dy*2.55).g;
  }
  #ifdef ICE_FIELD
  float veil=dye.x+.41*(stageDetail>0.?dye.y:.5);
  #else
  float veil=snowNoise(p.xz*.84)+.41*(stageDetail>0.?snowNoise(p.xz*6.):.5);
  #endif
  mediump vec3 absorption=exp(-vec3(.45,.09,.05)*.35*path);
  mediump vec3 deep=vec3(.008,.043,.077)*(.62+.48*veil);
  deep+=vec3(.085,.17,.21)*(bubble+.27*mask.r);
  mediump vec3 c=deep*absorption*(.19+.81*lightLevel);
  float fres=schlick(.018,dot(v,n));
  vec3 reflectRay=reflect(-v,n);
  mediump vec3 sky=snowSkyRadiance(reflectRay);
  c+=sky*fres*(.26+.27*veil);
  float heating=light*(.72+.32*theatreCues.x);
  float d=length(p.xz-base);
  if(heating>0.){
   float ring=gesture.y>=0.?bell((d-2.3*gesture.y)/.15)*airMotion:0.;
   vec3 fracture=normalize(vec3(ice.r+.001,.081,ice.g+.002));
   float gold=pow(max(0.,dot(reflect(-v,fracture),sun)),120.);
   float gleam=pow(max(0.,dot(-v,sun)),10.);
   c+=mask.r*sunGold*heating*(.162+1.1*ring+.85*gold+.24*gleam);
   vec3 h=normalize(v+sun);
   float grains=contrast>0.?mix(.5,rockNoise(p.xz*vec2(48.,126.)),contrast):.5;
   float smear=exp2(-sq(h.x*6.3)-sq(h.z*1.37))*(.32+.68*grains);
   float highlight=snowSpec(n,v,h,.08,varN,radius,vec2(.084,2.))+.76*smear;
   c+=sunGold*heating*(highlight+.013+.019*grains)*(1.+.26*gesture.w);
  }
  // A warm pulse travels along the refracted cracks before direct sun.
  if(uRitual.x>0.)c+=vec3(.24,.108,.024)*mask.r*uRitual.x*bell((d-uRitual.y)/.21);
  if(dancerGain>0.&&length(p.xz)<2.5){
   vec2 at=(gl_FragCoord.xy-viewport.xy)/viewport.zw+n.xz*.018;
   vec2 spread=vec2(.0014,.0031);
   vec4 actor=.56*textureLod(dancerMap,at,0.)+.22*(textureLod(dancerMap,at-spread,0.)+textureLod(dancerMap,at+spread,0.));
   vec3 image=pow(clamp(actor.rgb/max(.002,actor.a),0.,1.),vec3(2.2));
   c=mix(c,image*absorption*vec3(.89,1.,1.06),min(.76,actor.a*(.57+fres)));
  }
  return c*(.83+.17*atlas.r);
 }
 vec3 frozenBank(vec3 v,vec3 atlas,vec3 fine,float r,float direct,float snow,float tint,vec2 dye){
  vec3 micro=texture2D(grainMap,tile).rgb;
  vec3 bank=bankNormal(micro,r);
  // Derive all three footprints from one pair of metre gradients. A
  // pure snow quad never samples ice normals, fissures or reflected sky.
  vec2 dx=dFdx(p.xz),dy=dFdy(p.xz);
  float radius=sqrt(max(dot(dx,dx),dot(dy,dy)))/.006;
  vec3 ice=vec3(0.);
  if(snow<1.)ice=textureGrad(iceNormal,p.xz/4.71+.5,dx/4.71,dy/4.71).rgb*2.-1.;
  vec2 tilt=ice.rg*.068+(micro.rg-.5)*.056;
  vec3 n=normalize(vec3(tilt.x,1.,tilt.y));
  float iceVar=normalVariance(n),bankVar=normalVariance(bank);
  vec3 powderColour=vec3(0.);
  if(snow>0.)powderColour=powderLight(v,bank,fine,atlas,direct,radius,bankVar)*tint;
  if(snow>=1.)return powderColour;
  vec2 width=(abs(dx)+abs(dy))*vec2(48.,126.);
  float contrast=1.-smoothstep(.35,1.,max(width.x,width.y));
  return mix(lake(v,atlas,direct,ice,n,dx/4.71,dy/4.71,radius,iceVar,contrast,dye),powderColour,snow);
 }`;

// The lake is one plane with affine grain and light charts. Its radial
// subdivisions are useful to the assembly wave. Once built, keep the
// original quantised shoreline vertices and span them from the centre.
function icePlane(mesh){
 const source=mesh.geometry,{index,attributes}=source,{position}=attributes;
 if(!index||index.count!==7920*3||source.groups.length)return;
 mesh.updateWorldMatrix(true,false);
 const v=new T.Vector3(),edge=new Uint8Array(position.count);
 let center=-1,height;
 for(let i=0;i<position.count;i++){
  v.fromBufferAttribute(position,i).applyMatrix4(mesh.matrixWorld);
  height??=v.y;
  if(v.y!==height)return;
  const r=v.x*v.x+v.z*v.z;
  if(r<1e-8)center=i;
  if(r>2.29*2.29)edge[i]=1;
 }
 if(center<0)return;
 const fan=[];
 for(let i=0;i<index.count;i+=3){
  const a=index.getX(i),b=index.getX(i+1),c=index.getX(i+2);
  if(edge[a]&&edge[b])fan.push(center,a,b);
  if(edge[b]&&edge[c])fan.push(center,b,c);
  if(edge[c]&&edge[a])fan.push(center,c,a);
 }
 if(fan.length!==176*3)return;
 const plane=new T.BufferGeometry();
 for(const key of Object.keys(attributes))plane.setAttribute(key,attributes[key]);
 plane.setIndex(fan);
 return plane;
}

export const deck={colourNoise:true,steadyGeometry:icePlane,fields:{iceField:'ICE_FIELD',morningMap:'ICE_AIR'},
 fragment:'#define ICE_DECK\n'+frozen+`
 vec3 finishSurface(vec3 v,vec3 atlas){
  float r=length(p.xz);
  float shade=actorShade(p,sun,7.5);
  float direct=bankSun(atlas,r)*(1.-shade);
  mediump vec3 fine=texture2D(powder,tile).rgb;
  // Even all three noise maxima cannot reach the snow threshold inside 1.35 m.
  vec2 dye=vec2(0.);
  #ifdef ICE_FIELD
  vec4 field=textureLod(iceField,p.xz/4.71+.5,0.);
  dye=field.ba;
  #endif
  float snow=0.;
  if(r>1.35){
   #ifdef ICE_FIELD
   float bias=(256.*field.r+field.g)*(.49/257.);
   #else
   float carve=snowNoise(p.xz*vec2(.86,1.63));
   float feather=snowNoise(p.xz*vec2(3.6,8.3)+carve*.46);
   float bias=.32*carve+.17*feather;
   #endif
   float rim=smoothstep(1.72,2.35,r+fine.r*.18+bias-.12);
   rim=max(rim,smoothstep(2.12,2.29,r));
   snow=smoothstep(.38,.79,rim+.27*fine.r-.12);
  }
  vec3 c=frozenBank(v,atlas,fine,r,direct,snow,1.,dye);
  return groundDancer(c,p.xz);
 }`};

// The channel can reach at most 2.54 - .152*z + .23 from x=.174*z.
// Each bit describes a half-space. Only a bit shared by all three vertices
// proves the entire triangle is dry, even at the extrema of the sine/noise.
function partitionDrifts(mesh,material){
 const {geometry}=mesh,{position}=geometry.attributes,{index}=geometry;
 if(!index||geometry.groups.length)return material;
 mesh.updateWorldMatrix(true,false);
 const vertex=new T.Vector3(),region=new Uint8Array(position.count);
 for(let i=0;i<region.length;i++){
  const {x,z}=vertex.fromBufferAttribute(position,i).applyMatrix4(mesh.matrixWorld);
  region[i]=(z> -2.299?1:0)|(x-.022*z>2.771?2:0)|(-x+.326*z>2.771?4:0);
 }
 const bank=[],field=[];
 for(let i=0;i<index.count;i+=3){
  const a=index.getX(i),b=index.getX(i+1),c=index.getX(i+2);
  const dry=region[a]&region[b]&region[c];
  (dry?field:bank).push(a,b,c);
 }
 if(!field.length||!bank.length)return material;
 index.array.set(bank);index.array.set(field,bank.length);
 index.needsUpdate=true;
 geometry.addGroup(0,bank.length,0);
 geometry.addGroup(bank.length,field.length,1);
 const snow=material.clone();
 snow.uniforms=material.uniforms;
 snow.defines.PURE_DRIFT=1;
 return [material,snow];
}

export const drifts={colourNoise:true,fields:{morningMap:'ICE_AIR'},partition:partitionDrifts,fragment:frozen+`
 vec3 finishSurface(vec3 v,vec3 atlas){
  float r=length(p.xz);
  mediump vec3 fine=texture2D(dataMap,tile).rgb;
  mediump vec3 drift=texture2D(baseMap,p.xz*.096).rgb;
  float direct=bankSun(atlas,r)*(1.-actorShade(p,sun,7.5));
  float tint=mix(1.,.71+.36*drift.r+.23*drift.b,smoothstep(2.3,3.,r));
  float groove=abs(p.x-.174*p.z+.23*sin(p.z*2.));
  #ifdef PURE_DRIFT
  vec3 bank=bankNormal(texture2D(grainMap,tile).rgb,r);
  vec3 c=powderLight(v,bank,fine,atlas,direct,glintRadius(p.xz/.006),normalVariance(bank))*tint;
  #else
  float band=smoothstep(2.3,3.4,-p.z)*(1.-smoothstep(1.55-.115*p.z,2.54-.152*p.z,
           groove+.27*fine.r+.38*drift.b));
  float snow=1.-band*.94;
  vec3 c=frozenBank(v,atlas,fine,r,direct,snow,tint,vec2(0.));
  #endif
  #ifdef NOISE_LUT
   vec2 q=p.xz*vec2(.55,4.6)-vec2(streakTravel,0.);
  #else
   vec2 q=p.xz*vec2(.55,4.6)-vec2(clock*.73,0.);
  #endif
  float streak=colourNoise(q+drift.bb)*colourNoise(q*vec2(.5,1.2));
  c+=vec3(.09,.126,.22)*smoothstep(.32,.69,streak)*blowingSnow*smoothstep(2.3,2.69,r);
  float thin=smoothstep(2.72,3.7,r)*(1.-smoothstep(7.,12.,r));
  float edge=1.-smoothstep(.0,.32,abs(1.86-.126*p.z-groove)+.2*drift.b);
  if(thin*edge>0.)c=mix(c,(c+.31*skyFill())*.83,thin*snowNoise(p.xz*vec2(.65,4.3))*edge);
  if(r>13.6)c=mix(c,farSnow(p.xz,-v),smoothstep(13.6,21.7,r));
  return c;
 }`};

export const columns={colourNoise:true,fragment:`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 n=bumpNormal(texture2D(bumpMap,tile*.38).rgb,.79);
  vec3 stone=texture2D(baseMap,tile*.38).rgb;
  vec3 arm=texture2D(dataMap,tile*.38).rgb;
  vec2 q=tile*.32;
  mediump vec3 fine=texture2D(powder,q).rgb;
  float direct=shine(p,atlas);
  float varN=normalVariance(n),radius=glintRadius(p.xz/.006);
  float wet=.125*ggx(n,v,sun,.49*arm.g+.066,varN);
  vec3 c=(.074+stone*.68)*(skyFill()*(.25+.27*atlas.g)+sunGold*max(0.,dot(n,sun))*direct);
  c+=reflectionProbe(v,n,.68)*.018*lightLevel+wet*sunGold*direct;
  c*=arm.r*(.45+.55*atlas.r);
  float rime=.72*smoothstep(.38,1.26,-n.x+fine.r*.62-.24*snowNoise(p.yz*4.));
  float joint=snowNoise(p.xz*3.+p.y*vec2(.16,1.37));
  float frozen=smoothstep(.57,.84,fine.b*.49+joint*.47+snowNoise(p.xy*4.)*.25);
  rime=max(rime,(.17+.45*max(0.,-n.x))*frozen);
  float cap=smoothstep(.49,.76,n.y+(fine.r-.5)*.54);
  float snow=max(cap,rime*smoothstep(.06,.76,p.y));
  if(snow>0.)c=mix(c,powderLight(v,n,fine,atlas,direct,radius,varN),snow);
  return c+vec3(.012,.024,.033)*smoothstep(.08,.76,p.y)*lightLevel;
 }`};

export const glacier={colourNoise:true,fragment:`
 vec3 finishSurface(vec3 v,vec3 atlas){
  vec3 n=bumpNormal(texture2D(bumpMap,tile*.31).rgb,.6);
  vec3 powderPack=texture2D(dataMap,tile*.29).rgb;
  vec2 vein=p.xy*vec2(1.4,3.6)+p.z*.9;
  float cloud=snowNoise(vein*.37);
  float layer=colourRidge(vein+2.08*cloud);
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
