// Stage metres projected along sunlight onto the 600 m condensation base.
export const weather=`
 uniform sampler2D cumulus;
 uniform vec4 passage,uRitual,sunSweep;
 const vec3 amber=vec3(1.,.731,.395);
 vec2 solarColumn(){return sun.xz*(600./sun.y);}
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
  #ifdef STEPPE_PASTURE
   // Only the pasture vertices need a moving penumbra. Full light comes
   // from the expanding gap, not the global cue behind its leading edge.
   if(sunSweep.z>.5){
    spill=.012;
    beam*=1.+.42*theatreCues.x*(1.-opening);
   }
  #endif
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
 uniform sampler2D cloudMap;
 uniform vec4 drift;
 vec3 dome(vec3 eye,vec3 d,float az){
  float elevation=asin(clamp(d.y,0.,1.))*.63661977;
  float bearing=abs(fract(az+.5+35./360.)-.5)*2.;
  vec2 lut=vec2(.5+127.*bearing,.5+63.*sqrt(elevation))/vec2(128.,64.);
  vec3 air=textureLod(skyLUT,lut,0.).rgb*vec3(.29,.52,.83);
  float haze=1.-smoothstep(.025,.31,d.y);
  air=mix(air,vec3(.39,.565,.748),haze*.77);
  float solarRadius=length(d-sun);
  float clearing=0.;
  if(solarRadius<.3){
   vec2 q=eye.xz+d.xz*((600.-eye.y)/max(.1,d.y))-solarColumn();
   vec3 ground=vec3(q.x,0.,q.y);
   clearing=cloudGap(ground,sun,passage.x,passage.y)*theatreCues.x;
   if(uRitual.x>0.)clearing=mix(clearing,1.,uRitual.x*cloudGap(ground*.054,sun,uRitual.y,uRitual.z));
  }
  // Drift on the periodic ring. The slower northward component shears
  // the base gently, without motion at the pole or at the horizon.
  float lift=elevation*(1.-elevation)*.05*dot(drift.xy,d.xz);
  vec4 puff=textureLod(cloudMap,vec2(az+.5-drift.z,elevation+lift),0.);
  vec3 clouds=2.*puff.rgb*puff.rgb;
  float age=drift.w;
  float glow=exp2(-solarRadius*6.);
  vec3 rim=vec3(1.,.91,.74)*(puff.a*(1.-puff.a))*(.29+2.86*glow);
  vec3 c=air*(1.-puff.a*(1.-clearing))+(clouds+rim)*(1.-clearing);
  c=mix(vec3(.086,.139,.222)+c*.16,c,age);
  float window=(1.-puff.a*(1.-clearing))*mix(.045,1.,age);
  c+=vec3(1.,.79,.51)*(.53*exp2(-solarRadius*17.)+2.8*exp2(-solarRadius*64.))*window;
  c+=vec3(8.,7.,4.8)*(1.-smoothstep(.004,.0057,solarRadius))*window;
  if(sunSweep.w>.001){
   float edge=4.*puff.a*(1.-puff.a);
   c+=amber*sunSweep.w*glow*(.24+.82*edge+.95*glow);
  }
  return c;
 }
`;
