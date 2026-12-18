// The desktop linear target is tone mapped after bloom. Direct needs the
// same curve here, before sRGB conversion. Dither stays fixed per eye.
export const displayGLSL=`
 float stageSDR(){return step(.3,linearToOutputTexel(vec4(.25)).r);}
 float displayNoise(){
  return fract(52.982*fract(dot(gl_FragCoord.xy-viewport.xy,vec2(.06711056,.00583715))))-.5;
 }
 vec3 displayLinear(vec3 radiance){
  vec3 c=max(radiance,vec3(0.));
  vec3 aces=clamp((c*(2.51*c+.03))/(c*(2.43*c+.59)+.14),0.,1.);
  return mix(radiance,aces,stageSDR());
 }
 vec3 displayRGB(vec3 radiance){
  vec3 c=displayLinear(max(radiance,vec3(0.)));
  return max(vec3(0.),linearToOutputTexel(vec4(c,1.)).rgb+displayNoise()*stageSDR()/255.);
 }
 vec3 displayRGB(vec3 radiance,float hdrNoise){
  if(stageSDR()>0.)return displayRGB(radiance);
  return linearToOutputTexel(vec4(radiance,1.)).rgb+hdrNoise;
 }
`;

// Three handles the output transfer after opaque_fragment on standard materials.
export const opaqueDisplayGLSL=`outgoingLight=displayLinear(outgoingLight);
 #include <opaque_fragment>`;

export const filterGLSL=`
 uniform float stageDetail;
 float cellContrast(vec2 cells){
  vec2 width=fwidth(cells);
  return 1.-smoothstep(.35,1.,max(width.x,width.y));
 }
 float bandSin(float phase){
  return sin(phase)*(1.-smoothstep(1.57,3.14159,fwidth(phase)));
 }
`;

export const reliefGLSL=filterGLSL+`
 float hash21(vec2 p){
  vec3 q=fract(p.xyx*vec3(.1031,.103,.0973));
  q+=dot(q,q.yzx+33.33);
  return fract((q.x+q.y)*q.z);
 }
 float rockNoise(vec2 p){
  vec2 i=floor(p),f=fract(p);
  f*=f*(3.-2.*f);
  return mix(mix(hash21(i),hash21(i+vec2(1.,0.)),f.x),
             mix(hash21(i+vec2(0.,1.)),hash21(i+1.),f.x),f.y);
 }
 float sq(float x){return x*x;}
 float bell(float x){return exp2(-x*x);}
 float glintRadius(vec2 uv){return max(length(dFdx(uv)),length(dFdy(uv)));}
 float microGlints(vec2 uv,vec3 n,vec3 v,vec3 light,float rarity,float radius){
  if(stageDetail<1.)return 0.;
  float attenuation=1.-smoothstep(.64,2.05,radius);
  float crystalSeed=hash21(floor(uv));
  float intensity=smoothstep(rarity,1.,crystalSeed);
  vec3 h=normalize(light+v);
  float flash=bell((dot(h,n)-crystalSeed)*39.);
  return intensity*flash*attenuation*bell(length(fract(uv)-.5)*3.6);
 }
 float ridgeNoise(vec2 p){
  float f=0.;
  mat2 m=mat2(1.71,1.19,-1.19,1.71);
  for(int i=0;i<4;i++){f+=abs(rockNoise(p)-.5)*exp2(-float(i));p=m*p;}
  return f;
 }
 float softLine(float d,float w){
  float px=max(1e-5,fwidth(d));
  return (1.-smoothstep(w,w+px,abs(d)))*min(1.,1.8*w/px);
 }
`;
