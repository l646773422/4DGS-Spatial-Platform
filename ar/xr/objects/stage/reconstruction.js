import * as T from '../../../vendor/three/build/three.module.min.js';
import {opaqueDisplayGLSL} from './display.js';

// Shared rendering mechanism. The building itself defines the propagation
// coordinates and order. The normal program has no kill instruction.
const wave=`
 uniform float assembly;
 uniform vec3 lineTint;
 varying float scanDistance;
 vec3 assemble(vec3 color){
  float edge=assembly*1.25-scanDistance;
  if(edge<0.)discard;
  float intensity=1.-smoothstep(.002,.15,edge);
  float fringe=1.-smoothstep(.002,.02,edge);
  return mix(color,lineTint*(.12+fringe*1.53),intensity)+lineTint*exp(-edge*32.)*.52;
 }`;

export function reconstruction(mesh,space,axis,bias,color,frontOnly=false,steadyGeometry){
 const scanGeometry=mesh.geometry;
 // For a partitioned surface, the first program shades every region.
 // Draw its scan variant across the original index range in one pass.
 const steady=mesh.material,stable=Array.isArray(steady)?steady[0]:steady,authoredSide=stable.side;
 const variant=stable.clone();
 // A cut through a closed mesh can still reveal its inside. Never
 // propagate steady-state culling to the discard-capable scan program.
 variant.side=authoredSide;
 if(frontOnly&&authoredSide===T.DoubleSide)stable.side=T.FrontSide;
 if(stable.isShaderMaterial)variant.uniforms=stable.uniforms;
 const assembly={value:0},direction={value:new T.Vector4(...axis,bias)};
 const tint={value:new T.Color(color)};
 variant.customProgramCacheKey=()=>stable.customProgramCacheKey()+'-rebuild';
 variant.onBeforeCompile=(shader,renderer)=>{
  stable.onBeforeCompile(shader,renderer);
  Object.assign(shader.uniforms,{assembly,lineTint:tint,assemblyGuide:direction,assemblyMatrix:space});
  shader.vertexShader='uniform vec4 assemblyGuide;uniform mat4 assemblyMatrix;varying float scanDistance;\n'+
   shader.vertexShader.replace(/void\s+main\s*\(\s*(?:void)?\s*\)\s*\{/,opening=>opening+`
    vec3 site=(assemblyMatrix*modelMatrix*vec4(position,1.)).xyz;
    scanDistance=clamp(dot(assemblyGuide,vec4(length(site.xz),site.y,site.x,1.)),.001,1.);`);
  shader.fragmentShader=wave+shader.fragmentShader;
  if(stable.isShaderMaterial){
   shader.fragmentShader=shader.fragmentShader.replace('vec4(c*gain,1.)','vec4(assemble(c)*gain,1.)')
    // ANGLE D3D11 can lose the result of a discard-capable function nested in displayRGB.
    .replace('gl_FragColor=vec4(displayRGB(c*gain','c=assemble(c); gl_FragColor=vec4(displayRGB(c*gain');
  }else{
   const output=shader.fragmentShader.includes(opaqueDisplayGLSL)?opaqueDisplayGLSL:'#include <opaque_fragment>';
   shader.fragmentShader=shader.fragmentShader.replace(output,'outgoingLight=assemble(outgoingLight);\n'+output);
  }
 };
 // Compile the inactive variant together with the steady mesh and retain it
 // in the scene inventory for disposal even when interrupted mid-wave.
 const reserve=new T.Mesh(scanGeometry,variant);
 reserve.visible=false;
 mesh.add(reserve);
 if(steadyGeometry)mesh.geometry=steadyGeometry;
 return progress=>{
  mesh.visible=progress>0;
  assembly.value=progress;
  const scanning=progress>0&&progress<1;
  mesh.material=scanning?variant:steady;
  if(steadyGeometry)mesh.geometry=scanning?scanGeometry:steadyGeometry;
 };
}


// During a venue reveal, preserve each mesh's authored reconstruction wave.
// A reality switch also removes each zone in its own window without rewinding time.
export function applyWaves(waves,state){
 for(const {zone,start,length,apply} of waves){
  const layer=zone<2?'edge':zone<4?'wings':'far';
  const built=state.zones?state.built:state.reveal;
  if(state.theatreCues){
   // In the theatre preset the complete set is lit in place, even in lite mode.
   apply(built>0&&(state.zones?.[layer]??1)>0?1:0);
   continue;
  }
  const amount=T.MathUtils.clamp((built-start)/length,0,1);
  apply(amount*(state.zones?.[layer]??1));
 }
}

export function zoneState(state,layer){
 return state.zones?{...state,reveal:state.built*state.zones[layer]}:state;
}

