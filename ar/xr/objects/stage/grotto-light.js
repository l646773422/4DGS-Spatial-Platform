export const grottoLight=`
 uniform vec4 wick[12];
 uniform float gilding;
 uniform vec4 uRitual;
 float ceilingGold(){return gilding+uRitual.z;}
 uniform sampler2D sand;
 const vec3 daylight=vec3(1.,.92,.8);
 const vec3 flame=vec3(1.,.52,.18);
 #ifdef GROTTO_FRESCO
  uniform highp ivec4 lampZones[48];
 #elif defined(GROTTO_SUBSET)
  uniform int lampIndices[12],lampCount;
 #endif
 vec3 lampPools(vec3 n){
  #ifdef GROTTO_EMPTY
  return vec3(0.);
  #else
  float pool=0.;
  #ifdef GROTTO_FRESCO
  if(p.y>1.01+sqrt(10.32))return vec3(0.);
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
   float falloff=(1.-smoothstep(4.12,10.32,r))/(r+.071);
   float nl=max(.021,dot(n,d)*inversesqrt(r+.001));
   pool+=wick[i].w*falloff*(.062+.94*nl);
  }
  return flame*(.418*pool);
  #endif
 }
 vec3 enclosure(vec3 n,vec3 atlas){
  vec2 bake=4.*atlas.gb*atlas.gb;
  float ao=.36+.64*atlas.r;
  float fill=mix(.063,.41,theatreCues.z);
  vec3 ambient=vec3(.9,.61,.438)*mix(.02,.112,theatreCues.z);
  vec3 bounce=vec3(bake.y,mix(bake.y,bake.x,.66),bake.x);
  return ao*(ambient+fill*bounce+lampPools(n));
 }
 vec3 sunPool(vec3 n){
  float beam=windowLight(p,sun)*theatreCues.x;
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
 vec2 goldCell(){return (p.xy+p.z*vec2(.67,1.21))/.003;}
 vec3 goldLeaf(vec3 v,vec3 n,vec3 brush,float wear,float phase,float radius,float varN){
  vec3 t=normalize(brush-n*dot(brush,n)+vec3(.0001));
  vec3 b=cross(n,t),h=normalize(sun+v);
  float nu=max(.0,dot(n,h));
  vec2 slope2=vec2(.12*.12,.35*.35)+specularKernel(varN);
  float den=sq(dot(t,h))/slope2.x+sq(dot(b,h))/slope2.y+nu*nu;
  float distribution=1./max(.025,PI_N*sqrt(slope2.x*slope2.y)*den*den);
  float grazing=1.-clamp(dot(v,n),0.,1.);
  float metal=distribution*max(.0,dot(sun,n));
  vec3 reflection=reflectionProbe(v,n,.337);
  vec3 leaf=vec3(.58,.35,.08),bole=vec3(.26,.05,.03);
  float flake=microGlints(goldCell(),n,v,sun,.781,radius);
  float lustre=phase*(.228+.19*metal+.34*pow(grazing,3.)+flake*.48);
  vec3 surface=leaf*(.145+lustre+reflection*.34)+daylight*.09*lustre;
  return mix(surface,bole,smoothstep(.372,.791,wear));
 }
`;
