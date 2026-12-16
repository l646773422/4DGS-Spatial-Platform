import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive} from './lens.js';
import {softGlowGLSL} from './soft-glow.js';

// The yoke of each fixture follows the same axis as its shaft. All sixteen
// heads, their beams and the two overhead rails are four physical batches.
const vertex=`
 uniform float seconds,punch;
 uniform vec3 rig;
 varying vec3 viewN,eye;
 varying vec2 local;
 varying float flash,phase;
 void main(){
  float id=float(gl_InstanceID);
  float a=(id/(rig.z-1.)-.5)*3.87;
  float u=sin(a),v=cos(a);
  vec3 anchor=vec3(u*rig.x,rig.y,-v*rig.x);
  float pan=.36*sin(seconds*.97+id*2.04);
  vec3 target=vec3(u*(1.64+.68*sin(seconds*.87+id*.41))+pan,.12,-1.21-.79*cos(id*2.19));
  vec3 axis=normalize(anchor-target);
  vec3 right=normalize(cross(axis,vec3(0.,0.,1.)));
  mat3 basis=mat3(right,axis,cross(right,axis));
  phase=id*.72;
  flash=.29+.76*punch+.6*pow(.5+.5*cos(phase*2.1-seconds*3.57),4.);
  vec3 p=position;
  local=uv;
  #ifdef SHAFT
  float fall=1.-uv.y;
  p=vec3(uv.x-.5,0.,0.)*(.26+1.32*fall)+vec3(0.,-.18-fall*length(anchor-target),0.);
  #else
  local=vec2(position.y,length(position.xz));
  #endif
  vec4 mv=modelViewMatrix*vec4(anchor+basis*p,1.);
  viewN=normalMatrix*basis*normal;
  eye=-mv.xyz;
  gl_Position=projectionMatrix*mv;
 }`;
const fragment=softGlowGLSL+`
 uniform float gain,levels,hold;
 varying vec3 viewN,eye;
 varying vec2 local;
 varying float flash,phase;
 void main(){
  vec3 hue=mix(vec3(.69,.074,.94),vec3(1.,.11,.36),.5+.5*cos(phase*4.));
  #ifdef SHAFT
   float x=abs(local.x-.5),y=local.y;
   float haze=exp(-x*x*15.)*smoothstep(.08,.73,y);
   float flare=softGlow(x*6.)*softGlow((y-.99)*49.);
   vec3 c=mix(hue,vec3(1.),.34)*(.066*haze+1.14*flare);
   gl_FragColor=vec4(c*flash*gain,levels*(1.-.79*hold));
  #else
   vec3 n=normalize(viewN);
   float edge=pow(1.-abs(dot(n,normalize(eye))),2.);
   float rim=softGlow((local.x+.145)*114.);
   float diode=(1.-smoothstep(-.179,-.171,local.x))*step(local.y,.119);
   vec3 c=vec3(.021,.017,.047)+edge*(.051+.11*hue)+hue*.67*rim;
   c+=mix(hue,vec3(1.),.78)*diode*(1.68+flash);
   c+=hue*softGlow((local.x-.067)*196.)*.28;
   gl_FragColor=vec4(c*gain*levels,1.);
  #endif
  #include <colorspace_fragment>
 }`;

export function arenaLights(back,u,{radius,height,heads}){
 const part=(label,g,beam)=>{
  const material=new T.ShaderMaterial({
   uniforms,vertexShader:vertex,fragmentShader:fragment,side:T.DoubleSide,
   ...(beam?{...additive,defines:{SHAFT:1}}:{})
  });
  material.forceSinglePass=true;
  const instanced=new T.InstancedBufferGeometry();
  instanced.attributes=g.attributes;instanced.index=g.index;instanced.instanceCount=heads;
  const mesh=new T.Mesh(instanced,material);
  mesh.name=label;mesh.renderOrder=beam?21:1;mesh.frustumCulled=false;
  back.add(mesh);return mesh;
 };
 const uniforms={...u,levels:{value:0},rig:{value:new T.Vector3(radius,height,heads)}};
 const shape=[[0,-.184],[.119,-.184],[.136,-.174],[.142,-.134],[.126,-.106],[.102,.143],[.069,.17],[0,.17]];
 const lamp=part('Arena spotlights',new T.LatheGeometry(shape.map(p=>new T.Vector2(...p)),16),false);
 const cones=part('Arena light shafts',new T.PlaneGeometry(1,1),true);
 const metal=new T.MeshBasicMaterial({color:0x42244d});
 const rails=[0,.23].map(dy=>{
  const g=new T.TorusGeometry(radius,.039,6,88,3.95).rotateZ((Math.PI-3.95)/2).rotateX(-Math.PI/2);
  const rail=new T.Mesh(g,metal);rail.position.y=height+.13+dy;back.add(rail);return rail;
 });
 return (fade,enabled)=>{
  uniforms.levels.value=fade;
  for(const rail of rails)rail.visible=fade>.11;
  lamp.visible=fade>.016;
  cones.visible=lamp.visible&&enabled;
 };
}
