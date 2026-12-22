import * as T from '../../../vendor/three/build/three.module.min.js';
import {upload} from './assets.js';
import {reliefGLSL} from './display.js';
import {naturalLightGLSL} from './natural-light.js';
import {panorama} from './steppe-panorama.js';

// The noise volume is transient. Filtering the same continuous field for
// density and self-shadow avoids a second, unrelated pattern on the clouds.
function vapour(){
 let seed=9361;
 const data=Uint8Array.from({length:64**3},()=>((seed=Math.imul(seed,1664525)+1013904223)>>>24));
 const texture=new T.Data3DTexture(data,64,64,64);
 texture.format=T.RedFormat;
 texture.magFilter=texture.minFilter=T.LinearFilter;
 texture.wrapS=texture.wrapT=texture.wrapR=T.RepeatWrapping;
 texture.needsUpdate=true;
 return texture;
}

const clouds=`
 uniform highp sampler3D vapour;
 uniform sampler2D cumulus;
 uniform vec3 sun;
 varying vec2 st;
 float puff(vec3 p){
  vec3 f=fract(p);
  return textureLod(vapour,(floor(p)+f*f*(3.-2.*f)+.5)/64.,0.).r;
 }
 // Kilometres. A broad flat condensation base, then smaller turrets
 // rising through the top. The KTX field steers the moisture, not the edge.
 float density(vec3 p){
  float h=(p.y-.6)/.38;
  vec2 uv=(p.xz-sun.xz*(.6/sun.y))*vec2(1.,-1.)/3.03+.5;
  float moisture=textureLod(cumulus,uv,4.1).r;
  vec3 q=p*vec3(2.5,3.8,3.9)+vec3(5.9,6.3,11.);
  q.xz=mat2(.8,.6,-.6,.8)*q.xz;
  q+=.48*(textureLod(vapour,q.zxy*.024,0.).rrr-.5);
  float body=.47*puff(q)+.23*puff(2.21*q.zxy)+.14*puff(5.2*q.yzx)
   +.095*puff(12.6*q)+.065*puff(30.3*q.zxy);
  float envelope=.305*h*h+.24*(1.-smoothstep(-.06,.17,h));
  float sunward=1.-smoothstep(.14,.48,length(p.xz-p.y*sun.xz/sun.y));
  return smoothstep(.515,.686,body+.175*(moisture-.55)-envelope-.17*sunward);
 }
 void main(){
  float az=(st.x-.5)*2.*PI_N;
  float elevation=max(.088,sin(st.y*PI_N*.5));
  vec3 d=vec3(sin(az),0.,-cos(az))*sqrt(1.-elevation*elevation);
  d.y=elevation;
  vec3 stepRay=d/elevation;
  float ds=.41/42.;
  vec3 p=stepRay*(.578+ds*(.38+.24*hash21(gl_FragCoord.xy)));
  vec3 colour=vec3(0.);
  float trans=1.;
  for(int i=0;i<42;i++){
   float m=density(p);
   if(m>.001){
    float shadow=.91*density(p+.055*sun)+.63*density(p+.155*sun)+.31*density(p+.27*sun);
    float scatter=exp2(-4.3*shadow);
    float height=clamp((p.y-.6)*3.6,0.,1.);
    float light=.03+.69*scatter+.38*height;
    vec3 albedo=mix(vec3(.186,.282,.426),vec3(1.26,1.165,1.015),light);
    float opacity=1.-exp2(-m*ds*28./elevation);
    colour+=trans*opacity*albedo;
    trans*=1.-opacity;
    if(trans<.006)break;
   }
   p+=stepRay*ds;
  }
  float fade=smoothstep(.087,.267,d.y);
  gl_FragColor=vec4(sqrt(colour*(.5*fade)),(1.-trans)*fade);
 }
`;

function renderMap(layers,name,width,height,fragment,uniforms){
 const target=layers.ownTarget(new T.WebGLRenderTarget(width,height,{
  wrapS:T.RepeatWrapping,depthBuffer:false,generateMipmaps:false
 }));
 target.texture.name=name;
 const {renderer}=layers;
 const geometry=new T.BufferGeometry();
 geometry.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
 const material=new T.ShaderMaterial({
  name,uniforms,depthTest:false,depthWrite:false,
  vertexShader:`varying vec2 st;
   void main(){st=position.xy*.5+.5;gl_Position=vec4(position.xy,0.,1.);}`,
  fragmentShader:reliefGLSL+naturalLightGLSL+fragment
 });
 const scene=new T.Scene(),quad=new T.Mesh(geometry,material);
 quad.frustumCulled=false;
 scene.add(quad);
 try{
  renderer.setRenderTarget(target);
  renderer.render(scene,new T.Camera());
 }finally{
  renderer.setRenderTarget(null);
  geometry.dispose();material.dispose();
 }
 return {value:target.texture};
}

export async function bakeSteppe(layers,signal,direction){
 const {renderer,uniforms:{altai,aerial,skyline,cumulus}}=layers;
 const sun={value:direction};
 let land,sky;
 await upload(renderer,signal,()=>{
  land=renderMap(layers,'Steppe skyline',4096,352,panorama,{altai,aerial,skyline,sun});
 });
 globalThis.premiere?.trace?.step('steppe-skyline');
 await upload(renderer,signal,()=>{
  const noise=vapour();
  try{
   sky=renderMap(layers,'Steppe clouds',2304,576,clouds,{cumulus,sun,vapour:{value:noise}});
  }finally{noise.dispose();}
 });
 globalThis.premiere?.trace?.step('steppe-clouds');
 return {horizonMap:land,cloudMap:sky};
}
