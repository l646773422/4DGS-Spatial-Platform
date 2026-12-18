import * as T from '../../../vendor/three/build/three.module.min.js';
import {additive} from './lens.js';
import {displayGLSL} from './display.js';

const vertex=`
 attribute vec4 seed;
 uniform float seconds,punch;
 varying vec2 q;
 varying float shimmer,tint;
 void main(){
  float id=float(gl_InstanceID);
  float t=seconds,phase=id*2.173;
  vec4 mv;
  #ifdef PENDANT
   float s=-position.y;
   float wind=.061*sin(.97*t+.46*seed.x)+.024*cos(1.63*t+.72*seed.z+id*.42);
   vec3 p=position;
   p.y*=seed.w;
   p.xz+=s*seed.w*vec2(wind,.038*sin(1.17*t+phase-.44*s));
   mv=modelViewMatrix*vec4(seed.xyz+p,1.);
   q=vec2(s,position.x);
   shimmer=.64+.28*sin(.83*t+phase)+.09*punch;
   tint=.5+.5*normal.x;
  #elif defined(FOG)
   vec3 p=seed.xyz;
   p.x+=sin(t*.26+phase)*.27;
   p.y+=.037*cos(t*.47+phase);
   mv=modelViewMatrix*vec4(p,1.);
   mv.xy+=position.xy*vec2(seed.w,.85);
   q=uv;
   shimmer=phase;
   tint=seed.x<0.?.15:.85;
  #else
   float age=fract(seed.z+t*(.048+.017*seed.y));
   float a=seed.x*6.283185+.047*t;
   float r=1.27+2.35*seed.w;
   vec3 p=vec3(sin(a)*r,3.3*age+.084*cos(.56*t+phase),cos(a)*r*.66-1.77);
   p.x+=.12*sin(t*.75+phase);
   mv=modelViewMatrix*vec4(p,1.);
   mv.xy+=position.xy*(.024+.079*seed.y);
   float blink=.5+.5*cos(phase+.98*t+.47*sin(.78*t+seed.z));
   float gate=smoothstep(.02,.19,age)*(1.-smoothstep(.78,1.,age));
   shimmer=gate*(.16+.86*blink*blink)*smoothstep(.43,1.21,abs(p.x));
   q=uv*2.-1.;
   tint=seed.y;
  #endif
  gl_Position=projectionMatrix*mv;
 }`;

const fragment=`
 #ifdef PENDANT
  uniform vec4 viewport;
  ${displayGLSL}
 #endif
 uniform float seconds,gain,level;
 uniform sampler2D grainMap;
 varying vec2 q;
 varying float shimmer,tint;
 void main(){
  vec3 gold=vec3(1.,.514,.147);
  #ifdef PENDANT
   float wire=1.-smoothstep(.66,.73,q.x);
   float stone=smoothstep(.78,.89,q.x)*(1.-smoothstep(.96,1.,q.x));
   vec3 c=gold*(.39+.75*tint+.31*wire);
   c+=vec3(2.9,1.24,.32)*stone*(.37+.96*tint);
   gl_FragColor=vec4(displayRGB(c*shimmer*gain*level),1.);
  #elif defined(FOG)
   vec2 uv=vec2(q.x*.92-.017*seconds+shimmer,q.y*.44+.05*shimmer);
   float veil=texture2D(grainMap,uv).b;
   float detail=texture2D(grainMap,uv*1.76+vec2(.026*seconds,.008*seconds)).b;
   float y=q.y-.48+.35*(veil-.5);
   float w=smoothstep(.0,.28,q.x)*(1.-smoothstep(.72,1.,q.x));
   float mist=w*exp2(-y*y*34.)*smoothstep(.31,.74,.68*veil+.32*detail);
   vec3 c=mix(vec3(.19,.19,.32),vec3(.52,.24,.14),tint);
   gl_FragColor=vec4(c*gain,mist*.15*level);
  #else
   float radius=dot(q,q);
   float glint=exp2(-radius*64.);
   float star=exp2(-122.*abs(q.x*q.y)-5.6*radius);
   float halo=exp2(-radius*6.);
   vec3 c=gold*(2.1*glint+.21*star*tint+.16*halo);
   gl_FragColor=vec4(c*gain,shimmer*level);
  #endif
  #ifndef PENDANT
   #include <colorspace_fragment>
  #endif
 }`;

export function arenaAtmosphere(back,u,anchors){
 function batch(name,base,seeds,kind,order){
  const g=new T.InstancedBufferGeometry();
  g.index=base.index;g.attributes=base.attributes;
  g.setAttribute('seed',new T.InstancedBufferAttribute(new Float32Array(seeds.flat()),4));
  g.instanceCount=seeds.length;
  const material=new T.ShaderMaterial({uniforms:{...u,level:{value:0}},
   vertexShader:vertex,fragmentShader:fragment,defines:{[kind]:1},
   ...(kind==='PENDANT'?{}:additive)});
  const mesh=new T.Mesh(g,material);
  mesh.frustumCulled=false;mesh.name=name;mesh.renderOrder=order;
  back.add(mesh);return mesh;
 }
 const profile=[[0,-1],[.022,-.924],[.038,-.88],[.029,-.824],[.008,-.794],[.012,-.75],
  [.005,-.72],[.005,-.39],[.016,-.36],[.005,-.33],[.005,0]];
 // Put a centre drop into every arch before allocating the secondary strands.
 const ordered=anchors.slice().sort((a,b)=>b[3]-a[3]);
 const pendants=batch('Gold pendants',new T.LatheGeometry(profile.map(p=>new T.Vector2(...p)),6),ordered,'PENDANT',2);
 const mist=batch('Stage mist',new T.PlaneGeometry(1,1),[
  [-2.13,.19,-1.69,3.49],[1.96,.25,-1.6,3.03],[.29,.11,-2.46,3.58],
  [2.68,.026,-.14,2.6],[-2.83,.069,.27,2.94]
 ],'FOG',23);
 let seed=17811;
 const random=()=>(seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296;
 const seeds=Array.from({length:132},()=>[random(),random(),random(),random()]);
 const dust=batch('Gold motes',new T.PlaneGeometry(1,1),seeds,'MOTE',24);
 return (wings,edge,state,still)=>{
  const lite=state.quality==='lite';
  pendants.material.uniforms.level.value=wings;
  pendants.visible=wings>.01;
  pendants.geometry.instanceCount=lite?8:ordered.length;
  mist.material.uniforms.level.value=edge*(.78+.21*u.chorus.value);
  mist.visible=edge>.01&&!lite&&state.effects?.beams!==false;
  dust.material.uniforms.level.value=edge*(1.-.76*u.hold.value);
  dust.visible=edge>.01&&!lite&&state.effects?.particles!==false;
  dust.geometry.instanceCount=still?36:seeds.length;
 };
}
