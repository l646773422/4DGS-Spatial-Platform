import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive} from './lens.js';
import {softGlowGLSL} from './soft-glow.js';

// The two wings share a single geometry and draw. Their stage-space folds
// provide parallax even when the viewer moves away from the centre seat.
function pair(back,name,shell,fragmentShader){
 const plane=new T.PlaneGeometry(1,1,shell?44:1,shell?18:1);
 const g=new T.InstancedBufferGeometry();
 g.index=plane.index;g.attributes=plane.attributes;g.instanceCount=2;
 const uniforms={seconds:{value:0},power:{value:0},peak:{value:0}};
 const material=new T.ShaderMaterial({
  ...additive,side:T.DoubleSide,uniforms,defines:shell?{NAUTILUS:1}:{},
  vertexShader:`
   varying vec2 coord;
   varying float side;
   void main(){
    side=float(gl_InstanceID)*2.-1.;
    coord=uv*2.-1.;
    #ifdef NAUTILUS
    float angle=coord.x*.97+.29;
    float scallop=cos(coord.x*32.);
    float r=uv.y*(1.68+.072*scallop);
    vec3 p=vec3(side*(2.57+sin(angle)*r),.35+cos(angle)*r,
     -1.96+.31*r*r+.07*scallop*uv.y);
    #else
    vec3 p=vec3(side*2.62+coord.x*.87,1.44+coord.y*.87,-2.12+side*coord.x*.18);
    #endif
    gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
   }`,
  fragmentShader:softGlowGLSL+`
   varying vec2 coord;
   varying float side;
   uniform float seconds,power,peak;
  `+fragmentShader
 });
 material.forceSinglePass=true;
 const mesh=new T.Mesh(g,material);
 mesh.name=name;mesh.renderOrder=31;mesh.frustumCulled=false;back.add(mesh);
 return (seconds,power,peak)=>{
  mesh.visible=power>.001;
  uniforms.seconds.value=seconds;uniforms.power.value=power;uniforms.peak.value=peak;
 };
}

const nacre=`
 void main(){
  float radius=coord.y*.5+.5;
  float ribs=.5+.5*cos(coord.x*32.);
  float ridges=softGlow(2.8*(1.-ribs));
  float outline=softGlow(79.*min(1.-abs(coord.x),1.-radius));
  float bands=softGlow(15.*(fract(radius*15.+ribs*.13)-.5));
  float surf=softGlow(13.*(fract(radius-seconds*.22)-.5));
  vec3 c=mix(vec3(.018,.39,.76),vec3(.11,1.,.75),ribs*.42+radius*.5);
  c*=.033+.28*outline+.17*ridges+.11*bands+.14*surf+.27*peak*surf;
  c+=vec3(.99,.76,.63)*(.59*exp(-radius*16.)+.26*outline*bands);
  gl_FragColor=vec4(c,power);
  #include <colorspace_fragment>
 }`;

const instrument=`
 void main(){
  float r=length(coord),a=atan(coord.y,coord.x);
  float teeth=abs(fract(a*9.549297+.5)-.5);
  float major=abs(fract(a*1.909859+.5)-.5);
  float zero=softGlow(73.*(r-.89))+.34*softGlow(87.*(r-.68));
  float ticks=(.43*softGlow(18.*teeth)+softGlow(19.*major))*smoothstep(.75,.8,r)*(1.-smoothstep(.84,.86,r));
  float heading=(1.-peak)*(.64+sin(seconds*.83)*.53);
  float scale=side<0.?.61:.86;
  vec2 q=vec2(cos(heading),sin(heading));
  float mark=softGlow(76.*dot(coord,vec2(-q.y,q.x)))*step(.0,dot(coord,q))*step(r,scale);
  float crosshair=softGlow(97.*min(abs(coord.x),abs(coord.y)))*step(.16,r)*step(r,.98);
  float pin=softGlow(64.*length(coord-q*scale));
  vec3 brass=vec3(1.,.5,.16),ice=vec3(.23,.92,1.);
  vec3 c=side<0.?brass*(.42*zero+.87*ticks)+ice*(.58*mark+pin):
   ice*(.19*zero+.34*crosshair+.48*softGlow(80.*(r-.18)))+brass*(pin*2.+.57*mark);
  c+=brass*peak*(.21*zero+.96*exp(-abs(coord.y)*34.)*step(r,.94));
  gl_FragColor=vec4(c,power);
  #include <colorspace_fragment>
 }`;

export function createInstruments(back,u){
 const dial=pair(back,'Meridian sights',false,instrument);
 return (state,scene)=>{
  const a=scene.evaluated?.alignment;
  const lit=scene.blueprint?.schemaVersion>=2&&scene.clock.time>=scene.line.awakenAtSec;
  dial(scene.intro?.reducedMotion?0:u.clock.value,lit?state.reveal*(.52+.37*(a?.mix??0)):0,a?.mix??0);
 };
}

export function createTide(back,u){
 const shell=pair(back,'Nacre wings',true,nacre);
 const geometry=new T.BufferGeometry(),positions=[];
 for(let i=0;i<52;i++)positions.push(2*Math.PI*i/52,(i*.618034)%1,(i*.2917)%1);
 geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
 const uniforms={foot:u.uContactBody,viewport:u.viewport,age:{value:0},opacity:{value:0},still:{value:0}};
 const bubbles=new T.Points(geometry,new T.ShaderMaterial({
  ...additive,uniforms,vertexShader:`
   uniform vec4 foot,viewport;
   uniform float age,still;
   varying float weight;
   void main(){
    float t=max(0.,age-.085*position.z);
    float a=position.x,r=.24+t*(.56+.28*position.y);
    vec2 base=foot.xy+vec2(cos(a),sin(a))*r;
    float height=.036+t*(.58+.7*position.z)*(1.-.72*still);
    vec4 p=modelViewMatrix*vec4(base.x,height,base.y,1.);
    gl_Position=projectionMatrix*p;
    gl_PointSize=clamp((.051+.092*position.y)*viewport.w*projectionMatrix[1][1]/max(1.,-p.z),3.,43.);
    weight=.5+.49*position.z;
   }`,
  fragmentShader:softGlowGLSL+`
   uniform float opacity;
   varying float weight;
   void main(){
    vec2 uv=gl_PointCoord*2.-1.;
    float d=length(uv);
    float core=softGlow(21.*(d-.55));
    float glint=exp(-length(uv+vec2(.24,.3))*8.);
    vec3 light=vec3(.2,1.,.88)*core+vec3(.94,.99,1.)*glint;
    gl_FragColor=vec4(light,opacity*weight*(1.-smoothstep(.68,.96,d)));
    #include <colorspace_fragment>
   }`
 }));
 bubbles.name='Release bubbles';bubbles.renderOrder=35;bubbles.frustumCulled=false;back.add(bubbles);
 return (state,scene)=>{
  const tide=scene.evaluated?.tide;
  shell(u.clock.value,tide?state.reveal*(.81-.47*state.hold):0,tide?.ring??0);
  const power=(tide?.ring??0)*state.reveal;
  bubbles.visible=power>.001&&state.effects.particles;
  if(!bubbles.visible)return;
  uniforms.age.value=tide.bubbleAge;uniforms.opacity.value=power;
  uniforms.still.value=scene.intro.reducedMotion?1:0;
 };
}
