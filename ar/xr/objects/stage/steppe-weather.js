// Metres at the nominal 600 m cloud base. The dome rolls the texture
// towards the horizon, where a flat sheet would stretch into a single line.
export const weather=`
 uniform sampler2D cumulus;
 uniform vec4 passage,uRitual;
 const vec3 amber=vec3(1.,.731,.395);
 vec2 solarColumn(){return sun.xz*(600./sun.y);}
 vec2 skyPoint(vec3 eye,vec3 ray){
  vec3 o=vec3(0.,1400.+eye.y,0.);
  float c=dot(o,ray);
  float t=sqrt(max(0.,c*c+4000000.-dot(o,o)))-c;
  // Map the curved cap monotonically and align its solar ray with the
  // ground projection. Interpolating two UV projections folds the sky.
  float reference=1400.*sun.y;
  float scale=(600./sun.y)/(sqrt(reference*reference+2040000.)-reference);
  return eye.xz+ray.xz*t*scale;
 }
 vec4 cloudField(vec2 q,float lod){
  vec2 uv=(q-passage.zw)*vec2(1.,-1.)/3030.+.5;
  vec4 cloud=textureLod(cumulus,uv,lod);
  vec2 r=(q-passage.zw-vec2(626.,-14.))/vec2(118.,267.);
  cloud.rg*=1.-.71*exp2(-dot(r,r));
  return cloud;
 }
 float groundWindow(vec3 p){
  vec2 q=p.xz-p.y*sun.xz/sun.y;
  float opening=cloudGap(p,sun,passage.x,passage.y);
  float cover=cloudField(q,1.6).r;
  float beam=theatreCues.x*(.971-.26*cover*theatreCues.z);
  float spill=mix(.012,.92-.72*cover,theatreCues.z);
  float light=mix(spill,beam,opening);
  if(uRitual.x>0.)light=mix(light,1.,uRitual.x*cloudGap(p,sun,uRitual.y,uRitual.z));
  return light;
 }
 vec3 steppeDiffuse(){
  return mix(vec3(.106,.153,.229),vec3(.237,.312,.441),lightLevel);
 }
`;

export const cumulusSky=`
 // Eye ray and sun shaft in the same ground-projected coordinates as
 // cloudGap(). This predawn shaft lives in the existing horizon pass.
 float dawnShaft(vec3 eye,vec3 d){
  vec2 slope=sun.xz/sun.y;
  vec2 o=(eye.xz-eye.y*slope+vec2(12.*(1.-uRitual.y),0.))*vec2(1.,.72);
  vec2 v=(d.xz-d.y*slope)*vec2(1.,.72);
  float t=clamp(-dot(o,v)/max(.001,dot(v,v)),0.,min(32.,max(0.,eye.y)/max(.001,-d.y)));
  float r=length(o+t*v);
  return uRitual.w*(1.-smoothstep(.55+uRitual.z,1.8+uRitual.z,r))*
   smoothstep(.0,1.6,t)*(1.-smoothstep(5.,15.,eye.y+t*d.y));
 }
 vec3 dome(vec3 d,vec2 q,float scale){
  float altitude=sqrt(max(0.,asin(clamp(d.y,0.,1.))*.63661977));
  float az=acos(clamp(dot(normalize(d.xz+.00001),normalize(sun.xz)),-1.,1.));
  vec2 lut=vec2(.5+127.*az/PI_N,.5+63.*altitude)/vec2(128.,64.);
  vec3 air=textureLod(skyLUT,lut,0.).rgb*vec3(.225,.482,.846);
  vec4 sampleCloud=cloudField(q,clamp(log2(max(.01,scale*.29)),0.,7.));
  float clearingAge=smoothstep(-.91,3.1,solarAge);
  float clearing=cloudGap(vec3(q.x,0.,q.y),sun,passage.x,passage.y)*theatreCues.x;
  if(uRitual.x>0.){
   // Broaden the penumbra at the distant cloud base.
   float gap=cloudGap(vec3(q.x,0.,q.y)*.054,sun,uRitual.y,uRitual.z);
   clearing=mix(clearing,1.,uRitual.x*gap);
  }
  float solarRadius=length(d-sun),glow=exp2(-solarRadius*4.3);
  float haze=1.-smoothstep(.024,.232,d.y);
  float detail=ridgeNoise(q/44.)-.4;
  float mass=clamp(sampleCloud.r*(.86+.36*detail)+.34*detail,0.,1.);
  float weight=mix(.69+.31*mass,mass,clearingAge)*(1.-clearing);
  float thick=mix(.93,sampleCloud.g,clearingAge);
  vec2 slope=sampleCloud.ba*2.-1.;
  vec3 n=vec3(slope.x,-sqrt(max(.03,1.-dot(slope,slope))),slope.y);
  float incidence=max(0.,dot(n,sun));
  float scatter=pow(1.-thick,3.)*(.84+6.1*glow)*smoothstep(.09,.4,mass);
  float lit=.32+.68*clearingAge;
  vec3 shade=mix(vec3(.866,.717,.544),vec3(.124,.18,.263),smoothstep(.15,.93,thick));
  vec3 cloud=shade*(.88+.75*detail)+vec3(1.,.89,.692)*(.52*incidence+.68*scatter+.29*glow);
  vec3 c=mix(air,cloud*lit,smoothstep(.095,.895,weight));
  c=mix(c,vec3(.491,.57,.668)*(.31+.69*clearingAge),haze*.68);
  c+=vec3(.95,.71,.4)*(.68*exp2(-solarRadius*17.)+3.5*exp2(-solarRadius*64.))*(1.-weight);
  c+=vec3(8.,7.,4.8)*(1.-smoothstep(.004,.0057,solarRadius))*(1.-weight);
  return c;
 }
`;
