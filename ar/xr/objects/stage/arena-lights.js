import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive} from './lens.js';

// The lens and its shaft aim along the same axis. Project the shaft's cross
// section perpendicular to the eye so a side view never collapses to a line.
const vertex=`
 uniform float seconds,punch,chorus;
 uniform vec4 uRitual;
 uniform mat4 stageInverse;
 attribute vec3 pin;
 uniform float headCount;
 varying vec3 viewN,eye;
 varying vec2 local,deck;
 varying float flash,phase,scarlet;
 void main(){
  float id=float(gl_InstanceID);
  float pair=abs(id-.5*(headCount-1.));
  float side=sign(pin.x);
  scarlet=step(1.45,mod(pair,3.));
  phase=pair*1.63+side*.43;
  float swing=.31*sin(seconds*.59+phase);
  float x=.56+.34*abs(pin.x)+swing+.36*scarlet;
  if(pair<1.)x=1.36+.26*sin(seconds*.48);
  vec3 focus=vec3(side*x,.002,-.61+.69*cos(phase+seconds*.32));
  vec3 axis=normalize(pin-focus);
  vec3 right=normalize(cross(axis,vec3(0.,0.,1.)));
  mat3 basis=mat3(right,axis,cross(right,axis));
  flash=.69+.17*sin(phase*1.22-seconds*1.4)+.16*punch+.11*chorus;
  // All three instanced draws follow the same pin, from the left wing
  // to the right. Only the intensity travels, not the physical lamp aim.
  float distanceToHead=abs(id-mix(-2.,headCount+1.,uRitual.y));
  float chase=1.-smoothstep(0.,2.46,distanceToHead);
  flash*=1.+uRitual.x*(2.3*chase-.55)+.94*uRitual.z;
  vec3 p;
  #if defined(FOOTPRINT)
   local=uv*2.-1.;
   vec2 along=normalize(axis.xz);
   mat2 rotate=mat2(along,vec2(-along.y,along.x));
   deck=focus.xz+rotate*(local*vec2(.93/axis.y,.77));
   p=vec3(deck.x,focus.y,deck.y);
  #elif defined(SHAFT)
   float t=1.-uv.y;
   vec3 viewer=(stageInverse*vec4(cameraPosition,1.)).xyz;
   vec3 crossView=normalize(cross(axis,viewer-pin)+vec3(.00001));
   p=mix(pin-axis*.181,focus,t)+crossView*(uv.x-.5)*(.36+1.69*t);
   local=uv;
  #else
   local=vec2(position.y,length(position.xz));
   p=pin+basis*position;
  #endif
  vec4 mv=modelViewMatrix*vec4(p,1.);
  viewN=normalMatrix*basis*normal;
  eye=-mv.xyz;
  gl_Position=projectionMatrix*mv;
 }`;

const fragment=`
 uniform float gain,levels,hold,seconds;
 uniform sampler2D grainMap;
 varying vec3 viewN,eye;
 uniform vec4 steps;
 varying vec2 local,deck;
 varying float flash,phase,scarlet;
 void main(){
  vec3 hue=mix(vec3(1.,.56,.23),vec3(1.,.049,.024),scarlet);
  #if defined(FOOTPRINT)
   float radius=length(deck);
   float edge=1.-smoothstep(steps.x-.37,steps.x-.25,radius);
   float d=dot(local,local);
   float spot=exp2(-d*5.9)*(1.-smoothstep(.56,1.,d));
   float rough=texture2D(grainMap,deck*vec2(.56,1.63)).r;
   float alpha=edge*spot*levels*flash*(1.-.85*hold)*(.033+.044*rough);
   gl_FragColor=vec4(hue*gain,alpha);
  #elif defined(SHAFT)
   float x=abs(local.x*2.-1.),y=local.y;
   float veil=texture2D(grainMap,vec2(local.x*.38+phase,1.2*y-.058*seconds)).b;
   float feather=1.-smoothstep(.39,1.,x);
   float core=exp2(-x*x*9.);
   float haze=(.26*feather+.68*core)*smoothstep(.01,.44,y)*(.3+.74*y*y);
   float flare=exp2(-13.*x*x-1877.*(1.-y)*(1.-y));
   vec3 c=hue*haze*(.09+.13*veil)+mix(hue,vec3(1.),.27)*flare*1.02;
   gl_FragColor=vec4(c*flash*gain,levels*(1.-.72*hold));
  #else
   vec3 n=normalize(viewN);
   float edge=pow(max(0.,1.-abs(dot(n,normalize(eye)))),2.);
   float rim=1.-smoothstep(.003,.011,abs(local.x+.149));
   float diode=(1.-smoothstep(-.178,-.171,local.x))*step(local.y,.119);
   vec3 c=vec3(.007,.009,.016)+edge*vec3(.083,.066,.058)+vec3(.58,.237,.047)*rim;
   c+=mix(hue,vec3(1.),.29)*diode*(1.46+1.45*flash);
   c+=vec3(.23,.134,.057)*(1.-smoothstep(.003,.009,abs(local.x-.068)));
   gl_FragColor=vec4(c*gain*levels,1.);
  #endif
  #include <colorspace_fragment>
 }`;

export function arenaLights(back,u,pins,classicOpt=false){
 const uniforms={...u,levels:{value:0},headCount:{value:pins.length}};
 const pin=new T.InstancedBufferAttribute(new Float32Array(pins.flat()),3);
 function part(label,g,pass){
  const material=new T.ShaderMaterial({
   // Only the closed lathed heads passed the stereo culling audit.
   uniforms,vertexShader:vertex,fragmentShader:fragment,side:classicOpt&&!pass?T.FrontSide:T.DoubleSide,
   ...(pass?{...additive,defines:{[pass]:1}}:{})
  });
  material.forceSinglePass=true;
  const instanced=new T.InstancedBufferGeometry();
  instanced.attributes=g.attributes;instanced.index=g.index;instanced.instanceCount=pins.length;
  instanced.setAttribute('pin',pin);
  const mesh=new T.Mesh(instanced,material);
  mesh.name=label;mesh.renderOrder=pass?21:1;mesh.frustumCulled=false;
  back.add(mesh);return mesh;
 }
 const shape=[[0,-.184],[.119,-.184],[.136,-.174],[.142,-.134],[.126,-.106],[.102,.143],[.069,.17],[0,.17]];
 const lamp=part('Arena spotlights',new T.LatheGeometry(shape.map(p=>new T.Vector2(...p)),12));
 const cones=part('Arena light shafts',new T.PlaneGeometry(1,1),'SHAFT');
 const spots=part('Stage light pools',new T.PlaneGeometry(1,1),'FOOTPRINT');
 return (fade,enabled)=>{
  uniforms.levels.value=fade;
  lamp.visible=fade>.016;
  cones.visible=spots.visible=lamp.visible&&enabled;
 };
}
