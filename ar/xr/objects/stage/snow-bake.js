import * as T from '../../../vendor/three/build/three.module.min.js';
import {upload} from './assets.js';
import {renderMap} from './sky-bake.js';

// One strip per radius, in metres. Keeping the 46, 90 and 180 m surfaces
// separate lets both eyes use the authored skyline for parallax and AA.
// Spend 3x the angular resolution on the valley and the two sun dogs.
export const snowMapping=`
 const float valley=.88,arc=2.*PI_N+4.*valley;
 vec2 ridgeUV(float az,float y,vec3 strip){
  float s=.5+(az+2.*clamp(az,-valley,valley))/arc;
  float t=strip.x+.5+clamp((y+.5)/strip.z,0.,1.)*(strip.y-1.);
  return vec2(s,t/576.);
 }
 const vec3 nearStrip=vec3(0.,96.,6.25);
 const vec3 midStrip=vec3(96.,160.,18.);
 const vec3 farStrip=vec3(256.,320.,60.);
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
  float y=(row-strip.x-.5)/(strip.y-1.)*strip.z-.5;
  float a=(st.x-.5)*arc;
  float az=a-2.*clamp(a/3.,-valley,valley);
  float h=profileHeight(skyline,ring,az);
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

export async function bakeSnow(layers,signal){
 const {renderer,uniforms:{relief,cragStone,skyline}}=layers;
 let ridgeAtlas,cirrusMap;
 await upload(renderer,signal,()=>{
  ridgeAtlas=renderMap(layers,'Snowfield ridges',Math.min(6144,renderer.capabilities.maxTextureSize),576,
   rock,{relief,cragStone,skyline});
 });
 globalThis.premiere?.trace?.step('snowfield-ridges');
 await upload(renderer,signal,()=>{
  cirrusMap=renderMap(layers,'Snowfield cirrus',2048,1536,cirrus,{},T.RGFormat);
 });
 globalThis.premiere?.trace?.step('snowfield-cirrus');
 return {ridgeAtlas,cirrusMap};
}
