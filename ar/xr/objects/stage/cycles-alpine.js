import * as T from '../../../vendor/three/build/three.module.min.js';
import {displayGLSL} from './display.js';
import {createGrounding} from './grounding.js';
import {lensGLSL} from './lens.js';

const SHADOW_VERTEX=`
 varying vec2 vLocal;
 void main(){
  vLocal=vec2(position.x,-position.y);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
 }`;

const SHADOW_FRAGMENT=lensGLSL+`
 varying vec2 vLocal;
 uniform vec2 base;
 uniform vec4 uContactBody;
 uniform vec3 uContactLeft,uContactRight;
 uniform float gain,uShadowAlpha,uShadowFallback;
 float footSpot(vec2 p,vec3 foot){
  if(foot.z<=0.)return 0.;
  vec2 d=(p-foot.xy)*uContactBody.z;
  vec2 q=d*mix(vec2(9.5,7.5),vec2(19.,12.5),foot.z);
  return foot.z*exp2(-dot(q,q));
 }
 void main(){
  if(insideLens())discard;
  vec2 p=base+vLocal;
  float alpha=0.;
  if(uContactBody.w>.001){
   vec2 q=(p-uContactBody.xy)*uContactBody.z;
   vec2 b=q*vec2(4.4,5.8);
   float body=exp2(-dot(b,b));
   float foot=max(footSpot(p,uContactLeft),footSpot(p,uContactRight));
   alpha=uContactBody.w*(1.-(1.-.42*body)*(1.-.62*foot));
  }else if(uShadowFallback>.001){
   float r2=dot(vLocal,vLocal);
   float broad=exp(-r2*4.6)*.34;
   float core=exp(-r2*17.)*.22;
   alpha=uShadowFallback*(broad+core);
  }
  alpha*=uShadowAlpha*clamp(gain,0.,1.);
  if(alpha<.002)discard;
  gl_FragColor=vec4(.022,.030,.018,alpha);
 }`;

function patchUnlitMaterial(material,uniforms,isTransparent){
 material.onBeforeCompile=shader=>{
  Object.assign(shader.uniforms,{
   gain:uniforms.gain,
   viewport:uniforms.viewport,
   inverseProjection:uniforms.inverseProjection,
   center:uniforms.center,
   axis:uniforms.axis,
   radius:uniforms.radius
  });
  shader.fragmentShader='uniform float gain;\n'+lensGLSL+displayGLSL+shader.fragmentShader
   .replace('#include <opaque_fragment>',`
    if(insideLens())discard;
    vec3 c0=clamp(outgoingLight,vec3(0.),vec3(.96));
    vec3 ac=2.51-2.43*c0,bc=.59*c0-.03;
    vec3 scene=(bc+sqrt(max(vec3(0.),bc*bc+.56*ac*c0)))/(2.*ac);
    outgoingLight=displayLinear(scene*gain);
    ${isTransparent?'diffuseColor.a*=clamp(gain,0.,1.);':''}
    #include <opaque_fragment>`)
   .replace('#include <dithering_fragment>',`
    gl_FragColor.rgb+=displayNoise()*step(.0001,gain)*mix(1./1800.,1./255.,stageSDR());`);
 };
 material.customProgramCacheKey=()=>isTransparent?'cycles-alpine-blend':'cycles-alpine-opaque';
 material.needsUpdate=true;
}

export async function buildCyclesAlpine(layers,assets,signal){
 signal?.throwIfAborted?.();
 const {back,uniforms,renderer}=layers;
 // Crisp alpine daylight rig: warm high-right sun key + cool sky fill + meadow bounce.
 const grounding=createGrounding({
  id:'cycles-alpine',
  left:[.78,.90,1.],
  right:[1.,.95,.82],
  key:[.42,.84,.34],
  strength:.78
 });
 const uShadowAlpha={value:1};
 const uShadowFallback={value:0};
 Object.assign(uniforms,grounding.uniforms);

 // Stage GLB is exported directly in Y-up meters with clean meadow floor centered at y = 0.
 assets.scene.position.set(0,0,0);
 assets.scene.rotation.set(0,0,0);
 assets.scene.updateMatrixWorld(true);

 const maxAniso=Math.min(8,renderer?.capabilities?.getMaxAnisotropy?.()||1);
 const patched=new Set();
 assets.scene.traverse(obj=>{
  if(!obj.isMesh)return;
  const isSky=obj.name==='AlpineSkyDome';
  if(isSky){
   // gltf-transform mesh quantization stores radius (~250m) in node.scale.
   // Keep radius ~195m (< TheatreCamera.far=220m), drop slightly below horizon,
   // and draw first with depthWrite/depthTest off so mountains & terrain always
   // cover the sky seamlessly with zero horizon slit.
   obj.scale.multiplyScalar(.78);
   obj.position.y-=14;
   obj.renderOrder=-10;
   obj.frustumCulled=false;
  }
  const mats=Array.isArray(obj.material)?obj.material:[obj.material];
  for(const mat of mats){
   if(!mat)continue;
   const isTransparent=Boolean(mat.transparent);
   if(isSky){
    mat.depthWrite=false; // @pipeline-static
    mat.depthTest=false; // @pipeline-static
   }
   if(mat.map){
    mat.map.colorSpace=T.SRGBColorSpace;
    mat.map.anisotropy=maxAniso;
    mat.map.needsUpdate=true;
   }
   if(mat.alphaTest>0){
    mat.side=T.DoubleSide;
   }
   if(!patched.has(mat)){
    patched.add(mat);
    patchUnlitMaterial(mat,uniforms,isTransparent);
   }
  }
 });

 const shadowGeo=new T.PlaneGeometry(2.8,2.8);
 const shadowMat=new T.ShaderMaterial({
  uniforms:{...uniforms,uShadowAlpha,uShadowFallback},
  vertexShader:SHADOW_VERTEX,
  fragmentShader:SHADOW_FRAGMENT,
  transparent:true,
  depthWrite:false,
  polygonOffset:true,
  polygonOffsetFactor:-1,
  polygonOffsetUnits:-1
 });
 const shadowMesh=new T.Mesh(shadowGeo,shadowMat);
 shadowMesh.name='Dancer contact shadow';
 shadowMesh.rotation.x=-Math.PI*.5;
 shadowMesh.position.set(0,.004,0);
 shadowMesh.renderOrder=2;
 shadowMesh.frustumCulled=false;
 back.add(shadowMesh);

 return {
  grounding,
  eye(){},
  update(state,scene,blend){
   grounding.reset();
   const reveal=state?.reveal??1;
   back.visible=reveal>.001;
   uniforms.gain.value*=reveal;
   const additive=blend==='additive';
   uShadowAlpha.value=additive?0:1;
   const hasRuntime=Array.isArray(scene?.motions);
   uShadowFallback.value=hasRuntime||additive?0:Math.min(1,reveal);
   shadowMesh.position.set(uniforms.base.value.x,.004,uniforms.base.value.y);
  },
  dispose(){
   shadowMesh.removeFromParent();
   shadowGeo.dispose();
   shadowMat.dispose();
  }
 };
}
