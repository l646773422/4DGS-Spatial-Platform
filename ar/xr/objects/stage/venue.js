import {gateDetail} from './detail.js';
import {displayGLSL,filterGLSL,opaqueDisplayGLSL} from './display.js';
import * as T from '../../../vendor/three/build/three.module.min.js';
import {createGrounding,groundingGLSL} from './grounding.js';
import {reconstruction,applyWaves} from './reconstruction.js';

// The imported transform includes Meshopt dequantisation, so all surface
// coordinates are reconstructed in the authored metre space, not raw GLB units.
const vertex=`
 uniform mat4 stageInverse;
 varying vec3 p,paint;
 void main(){
  vec4 w=modelMatrix*vec4(position,1.);
  p=(stageInverse*w).xyz;
  paint=color.rgb;
  gl_Position=projectionMatrix*viewMatrix*w;
 }`;
const common=filterGLSL+`
 uniform mat4 stageInverse;
 uniform vec4 viewport,music,theatreCues;
 uniform float clock,beat,gain,impact;
 varying vec3 p,paint;
 const float tau=6.28318530718;
 float hatch(float x){return abs(fract(x+.5)-.5);}
 float line(float d,float w){
  float px=max(.0001,fwidth(d));
  return (1.-smoothstep(w,w+px,abs(d)))*min(1.,w*1.9/px);
 }
 float fineTicks(float phase,float w){
  float contrast=1.-smoothstep(.24,.5,fwidth(phase));
  return mix(2.*w,line(hatch(phase),w),contrast);
 }
 float bell(float d,float w){d/=w;return exp2(-d*d);}
 float grain(vec2 x){
  vec3 v=fract(x.xyx*vec3(.1031,.103,.0973));
  v+=dot(v,v.yzx+33.33);
  return fract((v.x+v.y)*v.z);
 }
 float stone(vec2 p){
  vec2 v=floor(p),q=fract(p);q=q*q*(3.-2.*q);
  return mix(mix(grain(v),grain(v+vec2(1,0)),q.x),mix(grain(v+vec2(0,1)),grain(v+1.),q.x),q.y);
 }
`;

function painted(uniforms,fragment,deck){
 return new T.ShaderMaterial({
  uniforms:{...uniforms},vertexShader:vertex,vertexColors:true,
  defines:uniforms.shortForm?{PREMIERE:1}:{},
  fragmentShader:(uniforms.shortForm?'uniform vec4 shortForm,uFootWake;uniform float responseAge,floorLight,replySide,downbeat;\n':'')+common+displayGLSL+(deck?groundingGLSL:'')+fragment+`
  void main(){
   vec3 c=surface();
   float hdrNoise=displayNoise()*step(.0001,gain)*(1./1800.);
   gl_FragColor=vec4(displayRGB(c*gain,hdrNoise),1.);
  }`
 });
}

function porcelain(mat,uniforms,style){
 mat.envMapIntensity=style.environment;
 mat.onBeforeCompile=shader=>{
  gateDetail(shader,uniforms);
  const {gain,viewport,stageInverse,music,clock}=uniforms;
  Object.assign(shader.uniforms,{gain,viewport,stageInverse,music,clock,theatreCues:uniforms.theatreCues});
  shader.vertexShader='varying vec3 sitePos;uniform mat4 stageInverse;\n'+shader.vertexShader.replace(
   '#include <project_vertex>',`sitePos=(stageInverse*modelMatrix*vec4(transformed,1.)).xyz;
   #include <project_vertex>`);
  shader.fragmentShader='uniform float gain,clock;uniform vec4 viewport,music,theatreCues;varying vec3 sitePos;\n'+displayGLSL+shader.fragmentShader
   .replace('#include <aomap_fragment>',`
    #ifdef USE_AOMAP
     vec3 atlas=texture2D(aoMap,vAoMapUv,1.1).rgb;
     float shade=.59+.41*atlas.r;
     vec2 area=4.*atlas.gb*atlas.gb;
     reflectedLight.indirectDiffuse+=diffuseColor.rgb*vec3(area.y,mix(area.y,area.x,.54),area.x)*.34;
     reflectedLight.indirectDiffuse*=shade;
     reflectedLight.indirectSpecular*=shade;
    #endif`)
   .replace('#include <opaque_fragment>',`
    float grazing=1.-clamp(abs(dot(normal,normalize(vViewPosition))),0.,1.);
    ${style.coat}
    outgoingLight*=gain;
    ${opaqueDisplayGLSL}`)
   .replace('#include <dithering_fragment>',`
    gl_FragColor.rgb+=displayNoise()*step(.0001,gain)*mix(1./1800.,1./255.,stageSDR());`);
 };
 mat.customProgramCacheKey=()=>style.id+'-baked';
}

export function assembleVenue(layers,assets,style){
 const {A,back,uniforms}=layers;
 const grounding=createGrounding(style);
 Object.assign(uniforms,grounding.uniforms,{music:{value:new T.Vector4()},impact:{value:0},stageInverse:{value:new T.Matrix4()}});
 const meshes=[];
 assets.scene.traverse(o=>{if(o.isMesh)meshes.push(o);});
 const waves=[],materials=new Set();
 for(const m of meshes){
  const {zone,finish}=m.userData;
  const deck=finish==='Deck';
  if(style.material)m.material=style.material(m,uniforms);
  else if(deck||finish==='Glow'||style.surfaces?.[finish]){
   const fragment=deck?style.deck:style.surfaces?.[finish]??style.glow;
   m.material=painted(uniforms,fragment,deck);
   if(deck&&style.deckDefines)Object.assign(m.material.defines,style.deckDefines);
  }else if(!materials.has(m.material)){
   materials.add(m.material);
   porcelain(m.material,uniforms,style);
  }
  const [start,length,axis,bias]=style.windows[zone];
  const geometry=style.surfaces?.[finish]?.steadyGeometry?.(m);
  const apply=reconstruction(m,uniforms.stageInverse,axis,bias,style.edge,false,geometry);
  waves.push({zone,start,length,apply});
 }
 const lights=style.lights.map(([color,gain,xyz])=>{
  const lamp=new T.DirectionalLight(color,gain);
  lamp.position.fromArray(xyz);back.add(lamp,lamp.target);return lamp;
 });
 A.environmentIntensity=style.environment;
 const extras=style.dress(back,uniforms,meshes,lights);
 return {grounding,shadow:style.shadow,eye:extras?.eye,update(state,scene,blend){
  const {clock,stageRoot}=scene;
  grounding.reset();
  uniforms.stageInverse.value.fromArray(stageRoot.matrix).invert();
  uniforms.music.value.set(clock.bass,clock.mid,clock.high,clock.onset);
  uniforms.impact.value=state.pulse;
  uniforms.clock.value=scene.intro?.reducedMotion?0:scene.evaluated?.tide?.flowTime??clock.scoreTimeMain??clock.time;
  back.visible=state.reveal>.001;
  applyWaves(waves,state);
  extras.update(state,scene,blend);
 }};
}
