import * as T from '../../../vendor/three/build/three.module.min.js';
import {displayGLSL} from './display.js';
import {createGrounding} from './grounding.js';
import {lensGLSL} from './lens.js';

// Matches SUN_AZIMUTH_DEG=26, SUN_ELEVATION_DEG=72 in build-sponza-courtyard.py
const SUN_DIR=new T.Vector3(
 Math.cos(72*Math.PI/180)*Math.sin(26*Math.PI/180),
 Math.sin(72*Math.PI/180),
 Math.cos(72*Math.PI/180)*Math.cos(26*Math.PI/180)
).normalize();

const LIGHTMAP_SCALE=5.0;

const DUAL_UV_VERTEX=`
 attribute vec2 uv1;
 varying vec2 vUv0;
 varying vec2 vUv1;
 varying vec3 vWorldPos;
 varying vec3 vWorldNormal;
 void main(){
  vUv0=uv;
  vUv1=uv1;
  vec4 wp=modelMatrix*vec4(position,1.);
  vWorldPos=wp.xyz;
  vWorldNormal=normalize(mat3(modelMatrix)*normal);
  gl_Position=projectionMatrix*viewMatrix*wp;
 }`;

const DUAL_UV_FRAGMENT=lensGLSL+displayGLSL+`
 uniform sampler2D uMap;
 uniform sampler2D uNormalMap;
 uniform sampler2D uLightmap;
 uniform vec3 uTint;
 uniform vec3 uSunDir;
 uniform float uAlbedoGain;
 uniform float uRoughness;
 uniform float uNormalScale;
 uniform float uLightmapScale;
 uniform float gain;
 varying vec2 vUv0;
 varying vec2 vUv1;
 varying vec3 vWorldPos;
 varying vec3 vWorldNormal;

 vec3 perturbNormal(vec3 N,vec3 pos,vec2 uv,vec3 mapN,float scale){
  vec3 dp1=dFdx(pos);
  vec3 dp2=dFdy(pos);
  vec2 duv1=dFdx(uv);
  vec2 duv2=dFdy(uv);
  vec3 dp2perp=cross(dp2,N);
  vec3 dp1perp=cross(N,dp1);
  vec3 T=dp2perp*duv1.x+dp1perp*duv2.x;
  vec3 B=dp2perp*duv1.y+dp1perp*duv2.y;
  float invMax=inversesqrt(max(dot(T,T),dot(B,B))+1e-8);
  mat3 tbn=mat3(T*invMax,B*invMax,N);
  vec3 n=normalize(vec3(mapN.xy*scale,max(.1,mapN.z)));
  return normalize(tbn*n);
 }

 float ggxSpec(vec3 N,vec3 V,vec3 L,float rough){
  float ndl=max(dot(N,L),0.);
  float ndv=max(dot(N,V),.001);
  if(ndl<=0.)return 0.;
  vec3 H=normalize(L+V);
  float ndh=max(dot(N,H),0.);
  float vdh=max(dot(V,H),0.);
  float a=rough*rough;
  float a2=a*a;
  float denom=ndh*ndh*(a2-1.)+1.;
  float D=a2/(3.14159265*denom*denom+1e-6);
  float k=(rough+1.)*(rough+1.)*.125;
  float G=(ndv/(ndv*(1.-k)+k))*(ndl/(ndl*(1.-k)+k));
  float F=.04+.96*pow(1.-vdh,5.);
  return (D*G*F)/(4.*ndv*ndl+1e-4)*ndl;
 }

 void main(){
  if(insideLens())discard;
  vec3 albedo=texture2D(uMap,vUv0).rgb*uTint*uAlbedoGain;
  vec3 irradiance=texture2D(uLightmap,vUv1).rgb*uLightmapScale;

  vec3 Ng=normalize(vWorldNormal)*(gl_FrontFacing?1.:-1.);
  vec3 mapN=texture2D(uNormalMap,vUv0).xyz*2.-1.;
  vec3 N=perturbNormal(Ng,vWorldPos,vUv0,mapN,uNormalScale);
  vec3 V=normalize(cameraPosition-vWorldPos);

  // Extract shadow-exact sunlight mask directly from the Cycles irradiance lightmap
  float irrLum=dot(irradiance,vec3(.2126,.7152,.0722));
  float sunVis=smoothstep(.55,1.85,irrLum);

  // High-frequency UV0 normal micro-relief modulated cleanly by lightmap irradiance
  float ndlGeo=max(.20,dot(Ng,uSunDir));
  float ndlDet=max(0.,dot(N,uSunDir));
  float sunRelief=clamp(ndlDet/ndlGeo,.72,1.30);
  float skyRelief=clamp(.90+.15*(N.y-Ng.y),.86,1.15);
  float microRelief=mix(skyRelief,sunRelief,sunVis*.52);

  // Physically-grounded view-dependent micro-specular so marble & limestone gleam in VR
  float rough=clamp(uRoughness,.20,.95);
  float sunSpecTerm=ggxSpec(N,V,uSunDir,rough);
  vec3 sunSpec=vec3(1.,.93,.80)*sunSpecTerm*sunVis*1.45;

  // Soft Mediterranean sky & warm stone grazing sheen (noticeable on polished marble floor)
  float fresnel=pow(1.-max(dot(N,V),0.),4.);
  float gloss=clamp(1.-rough,0.,1.);
  vec3 skySpec=mix(vec3(.78,.88,1.),vec3(1.,.92,.78),.45)*fresnel*gloss*gloss*(.04+.10*min(irrLum,1.6));

  // Calibrated exposure matching Blender AgX reference without washing out sunlit marble veins
  vec3 sceneLinear=(albedo*irradiance*microRelief+sunSpec+skySpec)*.82;
  gl_FragColor=vec4(displayRGB(sceneLinear*gain),1.);
 }`;

function patchSkyMaterial(material,uniforms){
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
    #include <opaque_fragment>`)
   .replace('#include <dithering_fragment>',`
    gl_FragColor.rgb+=displayNoise()*step(.0001,gain)*mix(1./1800.,1./255.,stageSDR());`);
 };
 material.customProgramCacheKey=()=>'sponza-courtyard-sky';
 material.needsUpdate=true;
}

function makeDualUvMaterial(srcMat,uniforms,maxAniso){
 const map=srcMat.map;
 const normalMap=srcMat.normalMap;
 const lightmap=srcMat.emissiveMap;
 if(map){
  map.colorSpace=T.SRGBColorSpace;
  map.wrapS=T.RepeatWrapping;
  map.wrapT=T.RepeatWrapping;
  map.anisotropy=maxAniso;
  map.needsUpdate=true;
 }
 if(normalMap){
  normalMap.colorSpace=T.NoColorSpace;
  normalMap.wrapS=T.RepeatWrapping;
  normalMap.wrapT=T.RepeatWrapping;
  normalMap.anisotropy=maxAniso;
  normalMap.needsUpdate=true;
 }
 if(lightmap){
  lightmap.colorSpace=T.SRGBColorSpace;
  lightmap.wrapS=T.ClampToEdgeWrapping;
  lightmap.wrapT=T.ClampToEdgeWrapping;
  lightmap.anisotropy=Math.min(4,maxAniso);
  lightmap.needsUpdate=true;
 }
 const tint=srcMat.color?srcMat.color.clone():new T.Color(1,1,1);
 const albedoGain=Number(srcMat.userData?.albedoGain??1);
 const normalScale=srcMat.normalScale?.x??1;
 const mat=new T.ShaderMaterial({
  name:srcMat.name+'_DualUV',
  vertexShader:DUAL_UV_VERTEX,
  fragmentShader:DUAL_UV_FRAGMENT,
  side:srcMat.side,
  uniforms:{
   uMap:{value:map},
   uNormalMap:{value:normalMap},
   uLightmap:{value:lightmap},
   uTint:{value:tint},
   uSunDir:{value:SUN_DIR},
   uAlbedoGain:{value:albedoGain},
   uRoughness:{value:srcMat.roughness??0.65},
   uNormalScale:{value:normalScale},
   uLightmapScale:{value:LIGHTMAP_SCALE},
   gain:uniforms.gain,
   viewport:uniforms.viewport,
   inverseProjection:uniforms.inverseProjection,
   center:uniforms.center,
   axis:uniforms.axis,
   radius:uniforms.radius
  }
 });
 return mat;
}

export async function buildSponzaCourtyard(layers,assets,signal){
 signal?.throwIfAborted?.();
 const {back,uniforms,renderer}=layers;

 // Mediterranean afternoon courtyard rig: cool azure atrium sky fill + warm golden sun key.
 // NO flickering dancer floor shadow quad — grounding rim lighting on the 4DGS dancer only!
 const grounding=createGrounding({
  id:'sponza-courtyard',
  left:[.76,.88,1.],
  right:[1.,.92,.76],
  key:[SUN_DIR.x,SUN_DIR.y,SUN_DIR.z],
  strength:.80
 });
 Object.assign(uniforms,grounding.uniforms);

 // Stage GLB is exported directly in Y-up meters with dead-flat marble courtyard floor at y = 0.
 assets.scene.position.set(0,0,0);
 assets.scene.rotation.set(0,0,0);
 assets.scene.updateMatrixWorld(true);

 const maxAniso=Math.min(16,renderer?.capabilities?.getMaxAnisotropy?.()||1);
 const converted=new Map();

 assets.scene.traverse(obj=>{
  if(!obj.isMesh)return;
  const isSky=obj.name==='SponzaSkyDome'||obj.material?.name?.includes('SkyDome');
  if(isSky){
   // Exported at r = 140m (< TheatreCamera.far = 220m); draw first with depth off
   // so the two-story stone atrium & terracotta roof frame the blue sky seamlessly.
   obj.renderOrder=-10;
   obj.frustumCulled=false;
   const mat=obj.material;
   if(mat&&!converted.has(mat)){
    mat.depthWrite=false; // @pipeline-static
    mat.depthTest=false; // @pipeline-static
    mat.side=T.DoubleSide;
    if(mat.map){
     mat.map.colorSpace=T.SRGBColorSpace;
     mat.map.anisotropy=maxAniso;
     mat.map.needsUpdate=true;
    }
    patchSkyMaterial(mat,uniforms);
    converted.set(mat,mat);
   }
   return;
  }

  const swap=mat=>{
   if(!mat)return mat;
   if(converted.has(mat))return converted.get(mat);
   const next=mat.map&&mat.normalMap&&mat.emissiveMap&&obj.geometry?.attributes?.uv1
    ?makeDualUvMaterial(mat,uniforms,maxAniso)
    :mat;
   converted.set(mat,next);
   return next;
  };
  obj.material=Array.isArray(obj.material)?obj.material.map(swap):swap(obj.material);
 });

 return {
  grounding,
  eye(){},
  update(state){
   grounding.reset();
   const reveal=state?.reveal??1;
   back.visible=reveal>.001;
   uniforms.gain.value*=reveal;
  },
  dispose(){}
 };
}
