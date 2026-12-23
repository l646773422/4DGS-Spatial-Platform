// Shared by live vertex lighting, the load-time floor map and the opt-out path.
export const lampFalloff=`
 float lampFalloff(vec3 d,vec3 n,float r){
   float falloff=(1.-smoothstep(4.12,10.32,r))/(r+.071);
   float nl=max(.021,dot(n,d)*inversesqrt(r+.001));
   return falloff*(.062+.94*nl);
 }
`;

const pools=lampFalloff+`
 uniform vec4 wick[12];
 #ifdef GROTTO_FRESCO
  uniform highp ivec4 lampZones[48];
 #elif defined(GROTTO_SUBSET)
  uniform int lampIndices[12],lampCount;
 #endif
 float lampPools(vec3 p,vec3 n){
  #ifdef GROTTO_EMPTY
  return 0.;
  #else
  float pool=0.;
  #ifdef GROTTO_FRESCO
  if(p.y>1.01+sqrt(10.32))return 0.;
  int slab=int(clamp(floor(p.z/1.5)+4.,0.,7.));
  int zone=(slab*2+int(p.x>=0.))*3;
  for(int j=0;j<12;j++){
   int i=lampZones[zone+j/4][j%4];
   if(i<0)break;
  #elif defined(GROTTO_SUBSET)
  for(int j=0;j<lampCount;j++){
   int i=lampIndices[j];
  #else
  for(int i=0;i<12;i++){
  #endif
   vec3 d=wick[i].xyz-p;
   float r=dot(d,d);
   if(r>10.32||wick[i].w<=0.)continue;
   pool+=wick[i].w*lampFalloff(d,n,r);
  }
  return .418*pool;
  #endif
 }
`;

// All lamps have the same spectrum, so interpolate only intensity.
export const lampVertex=`
 #ifdef GROTTO_VERTEX
 varying float vLampPool;
 ${pools}
 #endif
`;

export const grottoLight=`
 uniform float gilding;
 uniform vec4 uRitual;
 float ceilingGold(){return gilding+uRitual.z;}
 const vec3 daylight=vec3(1.,.92,.8);
 const vec3 flame=vec3(1.,.52,.18);
 #ifdef GROTTO_VERTEX
  varying float vLampPool;
 #elif !defined(GROTTO_OPT)
  ${pools}
 #endif
 mediump vec3 caveLight(mediump float pool,mediump vec3 atlas){
  mediump vec2 bake=4.*atlas.gb*atlas.gb;
  mediump float ao=.36+.64*atlas.r;
  mediump float fill=mix(.063,.41,theatreCues.z);
  mediump vec3 ambient=vec3(.9,.61,.438)*mix(.02,.112,theatreCues.z);
  mediump vec3 bounce=vec3(bake.y,mix(bake.y,bake.x,.66),bake.x);
  return ao*(ambient+fill*bounce+flame*pool);
 }
 #ifdef GROTTO_VERTEX
 vec3 enclosure(vec3 n,vec3 atlas){return caveLight(vLampPool,atlas);}
 #elif !defined(GROTTO_OPT)
 vec3 enclosure(vec3 n,vec3 atlas){return caveLight(lampPools(p,n),atlas);}
 #endif
 vec3 sunPool(vec3 n,float window){
  float beam=window*theatreCues.x;
  #ifdef GROTTO_OPT
   if(beam==0.)return vec3(0.);
  #endif
  float direct=beam*(1.-.88*actorShade(p,sun,4.1));
  vec3 open=daylight*direct*(.14+1.74*max(.0,dot(sun,n)));
  return open;
 }
 // A low strip of light coming through the door casts onto the niche.
 // Project the same captured silhouette onto the upright receiver. The
 // higher, steeply inclined window beam terminates on the floor.
 float shadowPlay(){
  if(uContactBody.w<=0.)return 0.;
  float stretch=1.41;
  vec3 samplePoint=vec3((p.x+.97)/stretch,(p.y-.191)/stretch,0.);
  if(mappedSun<.5){
   vec2 q=(samplePoint.xy-vec2(uContactBody.x,.5/uContactBody.z))*uContactBody.z;
   return .51*uContactBody.w*exp2(-dot(q*q,vec2(52.,4.9)));
  }
  vec2 uv=.5+.5*(shadowClip*vec4(samplePoint,1.)).xy;
  return uContactBody.w*shadowCoverage(uv,.0089);
 }
 float windowOnWall(){
  vec2 q=(p.xy-vec2(-.58,1.28))/vec2(2.13,2.28);
  return (1.-smoothstep(.21,1.26,dot(q,q)))*theatreCues.x*(1.-.96*shadowPlay());
 }
 vec3 goldLeaf(vec3 v,vec3 n,float wear,float phase){
  float nh=max(0.,dot(n,normalize(sun+v)));
  float metal=pow(nh,44.)*max(.0,dot(sun,n));
  float grazing=1.-clamp(dot(v,n),0.,1.);
  vec3 reflection=reflectionProbe(v,n,.337);
  vec3 leaf=vec3(.58,.35,.08),bole=vec3(.26,.05,.03);
  float lustre=phase*(.228+1.25*metal+.34*grazing*grazing*grazing);
  vec3 surface=leaf*(.145+lustre+reflection*.34)+daylight*.09*lustre;
  return mix(surface,bole,smoothstep(.372,.791,wear));
 }
`;
