import * as T from '../../../vendor/three/build/three.module.min.js';
import {upload} from './assets.js';
import {renderMap} from './sky-bake.js';
import {direction,skySlice,sunriseAltitude} from './natural-light.js';

// One strip per radius, in metres. Keeping the 46, 90 and 180 m surfaces
// separate lets both eyes use the authored skyline for parallax and AA.
// Spend 2.4x the angular resolution on the valley and the two sun dogs.
const valley=.88,stretch=1.4;
export const sampleArc=(2*Math.PI+2*stretch*valley)/(1+stretch);
export const snowMapping=`
 const float valley=${valley},stretch=${stretch},arc=2.*PI_N+2.*stretch*valley;
 // Match the vertical scale to the local ridge. A constant-height strip
 // leaves only a few rows for the low paths through the pass. The apron
 // above h covers the footprint of antialiased tips.
 float stripRange(float h,vec3 strip){return min(strip.z,h*1.04+.65);}
 vec2 ridgeUV(float az,float y,float h,vec3 strip){
  float s=.5+(az+stretch*clamp(az,-valley,valley))/arc;
  float t=strip.x+.5+clamp((y+.5)/stripRange(h,strip),0.,1.)*(strip.y-1.);
  return vec2(s,t/416.);
 }
 const vec3 nearStrip=vec3(0.,64.,6.25);
 const vec3 midStrip=vec3(64.,112.,18.);
 const vec3 farStrip=vec3(176.,240.,60.);
`;

export const bedrock=`
 uniform sampler2D relief,cragStone;
 vec2 strataUV(float az,float y,float ring){
  return vec2(az*(2.4+ring*1.4),y*.099+sin(az*17.)*.15);
 }
 vec4 coefficients(float az,float y,float h,float ring,vec2 bedding,vec2 dx,vec2 dy){
  float t=clamp(y/max(.03,h),.025,.978);
  vec2 faceCoord=vec2(az*149.,y*1.37);
  vec2 erode=vec2(rockNoise(faceCoord+5.213),rockNoise(faceCoord*1.31));
  vec2 range=vec2(ring*.25,ring>1.?.5:.25);
  vec2 uv=vec2(az*.15915494309+.5,1.-(range.x+range.y*t))+(erode-.5)*vec2(.00076,.0047);
  vec3 detail=pow(max(vec3(0.),textureLod(relief,uv,0.).rgb),vec3(.455));
  float strata=textureGrad(cragStone,bedding+erode*.071,dx,dy).g;
  float chips=rockNoise(vec2(az*957.,y*4.6)+erode);
  float grain=clamp(.64*sqrt(strata)+.42*chips,0.,1.);
  float snow=smoothstep(.28,.91,detail.r+.73*(grain-.47));
  float fine=.18+abs(erode.y-.5)*.77+.22*rockNoise(faceCoord*3.21);
  float slope=clamp(.42+(.5-detail.g)*sign(sin(az+.17453))*1.55+.14*(grain-.36),0.,1.);
  float summit=smoothstep(.49,.98,t+.047*fine);
  float scale=.71+.68*grain;
  // R/G are the cold stone and snow coefficients. B/A describe the
  // onset and strength of raking light, independent of sun altitude.
  float shade=(.135+.83*detail.b+.34*slope+.19*fine)*scale;
  float onset=.58*slope+.25*summit+.17*detail.b;
  float gold=(.28+.83*snow)*(.59+.31*detail.b+.26*fine)*scale;
  return vec4(shade*(1.-snow)/2.25,shade*snow/2.25,onset,gold/1.75);
 }
`;

const rock=snowMapping+bedrock+`
 uniform highp sampler2D skyline;
 varying vec2 st;
 void main(){
  float row=gl_FragCoord.y;
  float ring=row<midStrip.x?0.:row<farStrip.x?1.:2.;
  vec3 strip=ring==0.?nearStrip:ring==1.?midStrip:farStrip;
  float a=(st.x-.5)*arc;
  float az=a-stretch*clamp(a/(1.+stretch),-valley,valley);
  float h=profileHeight(skyline,ring,az);
  float y=(row-strip.x-.5)/(strip.y-1.)*stripRange(h,strip)-.5;
  vec2 bedding=strataUV(az,y,ring);
  gl_FragColor=coefficients(az,y,h,ring,bedding,dFdx(bedding),dFdy(bedding));
 }
`;

// The two fields use different projections. Only the large billows move.
// Keep their original coordinates for the first ten minutes, then blend
// into the neighbouring period before the repeat boundary.
const cirrus=`
 varying vec2 st;
 float billow(vec2 q){
  q+=.67*vec2(rockNoise(q*1.18),rockNoise(q*.84-.53));
  float a=rockNoise(q*.82);
  float b=rockNoise(q*vec2(1.31,4.25)+a*2.7);
  float c=rockNoise(q*vec2(7.1,18.)+b*1.29);
  return smoothstep(.54,.87,.49*a+.32*b+.19*c);
 }
 void main(){
  vec2 q=st*vec2(25.,20.)-10.;
  float body=billow(q);
  if(q.x>13.5)body=mix(body,billow(q-vec2(25.,0.)),smoothstep(13.5,15.,q.x));
  float needles=ridgeNoise((st-.5)*13.5*vec2(21.,68.));
  gl_FragColor=vec4(body,needles,0.,1.);
 }
`;

// Keep the original scattering curve during dawn. At the final solar
// elevation pre-integrate it in a half-float field concentrated on the sun
// and the horizon. No celestial bodies, cloud motion or flares are frozen.
export const scattering=`
 vec3 scattered(vec3 d){
  float az=acos(clamp(dot(normalize(sun.xz),normalize(d.xz+vec2(1.e-7))),-1.,1.));
  float h=sqrt(max(0.,asin(clamp(d.y,0.,1.))*.63661977));
  vec2 uv=vec2((.5+127.*az/PI_N)/128.,(skyLayer.x*64.+.5+63.*h)/384.);
  vec3 sky=mix(textureLod(skyLUT,uv,0.).rgb,textureLod(skyLUT,uv+vec2(0.,1./6.),0.).rgb,skyLayer.y);
  float nearSun=exp2(-5.*az),day=theatreCues.w;
  vec3 zenith=mix(vec3(.004,.011,.033),vec3(.019,.054,.152),day);
  float over=1.-exp2(-d.y*5.);
  vec3 response=mix(vec3(.76,.69,.79),vec3(.6,.47,.56),day);
  vec3 air=zenith*(.44+.57*over)+sky*response/(1.+sky*vec3(.28,.15,.104));
  air+=nearSun*exp2(-h*6.)*mix(vec3(.27,.066,.025),vec3(.48,.154,.029),day);
  return air;
 }
`;
const altitude=sunriseAltitude(4);
export const steadySun=Float32Array.from(direction(-10,altitude));
const morning=`
 uniform highp sampler2D skyLUT;
 uniform vec2 skyLayer;
 uniform vec3 sun;
 const vec4 theatreCues=vec4(1.);
 `+scattering+`
 void main(){
  vec2 q=(gl_FragCoord.xy-.5)/vec2(319.,191.);
  float a=2.*asin(q.x*q.x),h=q.y*q.y;
  vec2 xz=normalize(sun.xz);
  vec2 dir=mat2(cos(a),sin(a),-sin(a),cos(a))*xz*sqrt(max(0.,1.-h*h));
  gl_FragColor=vec4(scattered(vec3(dir.x,h,dir.y)),1.);
 }
`;

// Pack the camera-independent lake terms. RG stores the shore displacement
// at 16 bits. BA keeps the two dye scales separate for the live detail tier.
const field=`
 varying vec2 st;
 void main(){
  vec2 xz=(st-.5)*4.71;
  float carve=rockNoise(xz*vec2(.86,1.63));
  float feather=rockNoise(xz*vec2(3.6,8.3)+carve*.46);
  float weight=floor((.32*carve+.17*feather)*(65535./.49)+.5);
  vec2 bytes=vec2(floor(weight/256.),mod(weight,256.))/255.;
  gl_FragColor=vec4(bytes,rockNoise(xz*.84),rockNoise(xz*6.));
 }
`;

// Row four of the snowfield skyline is empty. Tabulate the shared 2.49 m
// crest there, before the first upload. The pixel still traces the join at
// the current sun direction, distance and surface height.
export function fillCrest(data){
 const smooth=T.MathUtils.smoothstep;
 for(let i=0;i<2048;i++){
  const a=((i+.5)/2048-.5)*Math.PI*2;
  const x=2.49*Math.sin(a),z=-2.49*Math.cos(a);
  const groove=Math.abs(x-.1736*z+.23*Math.sin(z*2));
  const wedge=smooth(-z,2.25,3.05)*(1-smooth(groove,1.78-.11*z,2.75-.21*z));
  const h=(.048+.019*Math.sin(a*17)+.013*Math.cos(a*11))*(.76+.33*Math.sin(8*a))*(1-wedge);
  data[6144+i]=T.DataUtils.toHalfFloat(h);
 }
}

export async function bakeSnow(layers,signal){
 const {renderer,uniforms:{relief,cragStone,skyline}}=layers;
 fillCrest(skyline.value.image.data);
 let ridgeAtlas,cirrusMap;
 await upload(renderer,signal,()=>{
  ridgeAtlas=renderMap(layers,'Snowfield ridges',Math.min(8192,renderer.capabilities.maxTextureSize),416,
   rock,{relief,cragStone,skyline});
 });
 globalThis.premiere?.trace?.step('snowfield-ridges');
 await upload(renderer,signal,()=>{
  cirrusMap=renderMap(layers,'Snowfield cirrus',2048,1536,cirrus,{},T.RGFormat);
 });
 globalThis.premiere?.trace?.step('snowfield-cirrus');
 const maps={ridgeAtlas,cirrusMap};
 // The probe was built only after the half-float attachment test passed.
 if(layers.A.environment){
  await upload(renderer,signal,()=>{
   const sun={value:steadySun},skyLayer={value:skySlice(altitude)};
   maps.morningMap=renderMap(layers,'Snowfield air',320,192,morning,
    {skyLUT:layers.uniforms.skyLUT,sun,skyLayer},T.RGBAFormat,T.HalfFloatType);
  });
  globalThis.premiere?.trace?.step('snowfield-air');
 }
 if(layers.experiments.noiseLut){
  await upload(renderer,signal,()=>{
   maps.iceField=renderMap(layers,'Snowfield lake',640,640,field,{});
  });
  globalThis.premiere?.trace?.step('snowfield-lake');
 }
 return maps;
}
