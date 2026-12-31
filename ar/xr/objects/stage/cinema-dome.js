import * as T from '../../../vendor/three/build/three.module.min.js';
import {upload} from './assets.js';
import {displayGLSL} from './display.js';
import {createGrounding} from './grounding.js';
import {lensGLSL} from './lens.js';
import {actorShadowGLSL} from './actor-shadow-glsl.js';

// Explicit literal URLs keep offline PICO bundling deterministic and load
// native 4096x4096 faces directly with zero downsampling.
const VISTA_FACE_URLS=[
 new URL('../../../content/environments/cycles-vista/px.jpg',import.meta.url),
 new URL('../../../content/environments/cycles-vista/nx.jpg',import.meta.url),
 new URL('../../../content/environments/cycles-vista/py.jpg',import.meta.url),
 new URL('../../../content/environments/cycles-vista/ny.jpg',import.meta.url),
 new URL('../../../content/environments/cycles-vista/pz.jpg',import.meta.url),
 new URL('../../../content/environments/cycles-vista/nz.jpg',import.meta.url)
];

const NATIVE_FACE_SIZE=4096;

// Must match the organic shoreline contour used by tools/stages/build-cinema-dome.py
// so the outer shore skirt fades cleanly into the Cycles mirror lake with zero hard ring.
const SHORE_FADE_GLSL=`
 float shoreRadiusFactor(vec2 xz){
  float a=atan(xz.y,xz.x);
  return 1.0+0.055*sin(a*3.0+0.4)+0.038*cos(a*5.0-1.1)+0.022*sin(a*7.0+2.0);
 }
`;

const SKY_VERTEX=`
 uniform mat4 inverseProjection,stageInverse;
 varying vec3 localRay;
 void main(){
  vec4 q=inverseProjection*vec4(position.xy,1.,1.);
  localRay=mat3(stageInverse)*transpose(mat3(viewMatrix))*q.xyz;
  gl_Position=vec4(position.xy,1.,1.);
 }`;

const SKY_FRAGMENT=lensGLSL+displayGLSL+`
 varying vec3 localRay;
 uniform samplerCube landscape;
 uniform float gain;
 vec3 sceneLight(vec3 c){
  vec3 cc=clamp(c,vec3(0.),vec3(.96));
  vec3 a=2.51-2.43*cc,b=.59*cc-.03;
  return max(vec3(0.),(b+sqrt(max(vec3(0.),b*b+.56*a*cc)))/(2.*a));
 }
 void main(){
  if(insideLens())discard;
  vec3 ray=normalize(localRay);
  vec3 c=sceneLight(texture(landscape,ray,-.35).rgb);
  gl_FragDepth=1.;
  gl_FragColor=vec4(displayRGB(c*gain),1.);
 }`;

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
 uniform float gain,uShadowAlpha,uShadowFallback,uActorShadowEnabled;
 float footSpot(vec2 p,vec3 foot){
  if(foot.z<=0.)return 0.;
  vec2 d=(p-foot.xy)*uContactBody.z;
  vec2 q=d*mix(vec2(9.5,7.5),vec2(19.,12.5),foot.z);
  return foot.z*exp2(-dot(q,q));
 }
 void main(){
  if(insideLens()||uActorShadowEnabled>.5)discard;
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
   float broad=exp(-r2*4.8)*.32;
   float core=exp(-r2*18.)*.20;
   alpha=uShadowFallback*(broad+core);
  }
  alpha*=uShadowAlpha*clamp(gain,0.,1.);
  if(alpha<.002)discard;
  gl_FragColor=vec4(.014,.017,.018,alpha);
 }`;

async function decodeVistaCube(renderer,size,signal){
 const faces=[],cube=new T.CubeTexture(faces);
 cube.name='Cycles 16K Alpine Mirror Lake';
 cube.userData.faceSize=size;
 cube.colorSpace=T.SRGBColorSpace;
 cube.generateMipmaps=true;
 cube.minFilter=T.LinearMipmapLinearFilter;
 cube.magFilter=T.LinearFilter;
 cube.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy()||1);
 let totalBytes=0;
 try{
  for(const url of VISTA_FACE_URLS){
   const response=await fetch(url,{signal,mode:'same-origin',redirect:'error'});
   if(!response.ok)throw new Error('Cycles vista HTTP '+response.status+': '+url.pathname);
   const bytes=await response.arrayBuffer();
   totalBytes+=bytes.byteLength;
   signal?.throwIfAborted?.();
   // Never downsample when the GPU supports 4096x4096 (PICO & desktop both support 4096+).
   const bitmap=size>=NATIVE_FACE_SIZE
    ?await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}))
    :await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}),{resizeWidth:size,resizeHeight:size,resizeQuality:'high'});
   faces.push(bitmap);
   signal?.throwIfAborted?.();
  }
  cube.needsUpdate=true;
  await upload(renderer,signal,()=>renderer.initTexture(cube));
  signal?.throwIfAborted?.();
  return {cube,totalBytes};
 }catch(error){
  cube.dispose();
  throw error;
 }finally{
  for(const face of faces)face.close();
 }
}

function patchForegroundMaterial(material,uniforms,isShoreFade){
 material.onBeforeCompile=shader=>{
  Object.assign(shader.uniforms,{
   gain:uniforms.gain,
   stageInverse:uniforms.stageInverse,
   viewport:uniforms.viewport,
   inverseProjection:uniforms.inverseProjection,
   center:uniforms.center,
   axis:uniforms.axis,
   radius:uniforms.radius,
   uActorShadowEnabled:uniforms.uActorShadowEnabled,
   uActorShadowSunTex:uniforms.uActorShadowSunTex,
   uActorShadowBlur1:uniforms.uActorShadowBlur1,
   uActorShadowBlur2:uniforms.uActorShadowBlur2,
   uActorAoTex:uniforms.uActorAoTex,
   uActorShadowVP:uniforms.uActorShadowVP,
   uActorShadowNadirBounds:uniforms.uActorShadowNadirBounds,
   uActorShadowFadeParams:uniforms.uActorShadowFadeParams,
   uActorShadowTint:uniforms.uActorShadowTint,
   uActorShadowParams:uniforms.uActorShadowParams,
   uActorShadowGroundY:uniforms.uActorShadowGroundY
  });
  shader.vertexShader='uniform mat4 stageInverse;\nvarying vec3 vStagePos;\n'+shader.vertexShader
   .replace('#include <begin_vertex>','#include <begin_vertex>\n vStagePos=(stageInverse*modelMatrix*vec4(transformed,1.)).xyz;');
  shader.fragmentShader='varying vec3 vStagePos;\n'+(isShoreFade?SHORE_FADE_GLSL:'')+
   'uniform float gain;\n'+lensGLSL+displayGLSL+actorShadowGLSL+shader.fragmentShader
    .replace('#include <opaque_fragment>',`
     if(insideLens())discard;
     vec3 c0=clamp(outgoingLight,vec3(0.),vec3(.96));
     vec3 ac=2.51-2.43*c0,bc=.59*c0-.03;
     vec3 scene=max(vec3(0.),(bc+sqrt(max(vec3(0.),bc*bc+.56*ac*c0)))/(2.*ac));
     scene=applyLuminaActorShadow(scene,vStagePos);
     outgoingLight=displayLinear(scene*gain);
     ${isShoreFade?`
     float sr=length(vStagePos.xz)/shoreRadiusFactor(vStagePos.xz);
     float edgeAlpha=1.-smoothstep(6.75,8.35,sr);
     diffuseColor.a*=edgeAlpha*clamp(gain,0.,1.);
     if(diffuseColor.a<.004)discard;`:''}
     #include <opaque_fragment>`)
    .replace('#include <dithering_fragment>',`
     gl_FragColor.rgb+=displayNoise()*step(.0001,gain)*mix(1./1800.,1./255.,stageSDR());`);
 };
 material.customProgramCacheKey=()=>isShoreFade?'cinema-dome-shore-fade-sh':'cinema-dome-opaque-sh';
 material.needsUpdate=true;
}

export async function buildCinemaDome(layers,assets={},signal){
 signal?.throwIfAborted?.();
 const {back,uniforms,renderer,ownTexture}=layers;
 const maxCube=renderer.capabilities.maxCubemapSize||NATIVE_FACE_SIZE;
 const targetSize=Math.min(NATIVE_FACE_SIZE,maxCube);

 let cube,totalBytes=0;
 try{
  const res=await decodeVistaCube(renderer,targetSize,signal);
  cube=res.cube;
  totalBytes=res.totalBytes;
 }catch(error){
  if(signal?.aborted||targetSize<=2048)throw error;
  const res=await decodeVistaCube(renderer,2048,signal);
  cube=res.cube;
  totalBytes=res.totalBytes;
 }
 ownTexture?.(cube);
 signal?.throwIfAborted?.();
 if(assets.ledger){
  assets.ledger.downloadBytes=(assets.ledger.downloadBytes??0)+totalBytes;
 }

 const grounding=createGrounding({
  id:assets.entry?.id||'cinema-dome',
  left:[.58,.78,.98],
  right:[1.,.86,.62],
  key:[.72,.54,.44],
  strength:.82
 });
 const uShadowAlpha={value:1};
 const uShadowFallback={value:0};

 uniforms.viewport??={value:new T.Vector4(0,0,1,1)};
 uniforms.inverseProjection??={value:new T.Matrix4()};
 uniforms.radius??={value:0};
 uniforms.center??={value:new T.Vector3()};
 uniforms.axis??={value:new T.Vector3(0,0,1)};
 uniforms.clock??={value:0};
 uniforms.gain??={value:1};
 uniforms.base??={value:new T.Vector2()};

 Object.assign(uniforms,grounding.uniforms,{
  stageInverse:{value:new T.Matrix4()},
  landscape:{value:cube}
 });

 // Full-screen native 4096x6 vista skybox (zero floor-projection distortion).
 const skyGeo=new T.BufferGeometry();
 skyGeo.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
 const skyMat=new T.ShaderMaterial({
  uniforms,
  vertexShader:SKY_VERTEX,
  fragmentShader:SKY_FRAGMENT,
  depthTest:false,
  depthWrite:false
 });
 const skyMesh=new T.Mesh(skyGeo,skyMat);
 skyMesh.frustumCulled=false;
 skyMesh.name='Cycles 16K Vista Sky';
 skyMesh.renderOrder=-1;
 back.add(skyMesh);

 // Mount Cycles-baked photogrammetry foreground terrace & boulders GLB at y = 0.
 const maxAniso=Math.min(8,renderer?.capabilities?.getMaxAnisotropy?.()||1);
 const patched=new Set(),clonedMats=[];
 if(assets?.scene){
  if(!assets.scene.parent)back.add(assets.scene);
  assets.scene.position.set(0,0,0);
  assets.scene.rotation.set(0,0,0);
  assets.scene.scale.set(1,1,1);
  assets.scene.updateMatrixWorld(true);
  assets.scene.traverse(obj=>{
   if(!obj.isMesh)return;
   const objName=(obj.name||'').toLowerCase();
   const fade=objName.includes('shore')||objName.includes('fade');
   const applyMat=mat=>{
    if(!mat)return mat;
    // Always clone for the outer shore skirt (traversal-order independent) so TerraceInner
    // stays 100% opaque with hardware depthWrite while sharing the same 4K GPU texture!
    const target=fade?mat.clone():mat;
    if(fade)clonedMats.push(target);
    if(fade){
     target.transparent=true; // @pipeline-static
     target.depthWrite=false; // @pipeline-static
     obj.renderOrder=1;
    }else{
     target.transparent=false; // @pipeline-static
     target.depthWrite=true; // @pipeline-static
     obj.renderOrder=0;
    }
    if(target.map){
     target.map.anisotropy=maxAniso;
     target.map.colorSpace=T.SRGBColorSpace;
    }
    if(!patched.has(target)){
     patched.add(target);
     patchForegroundMaterial(target,uniforms,fade);
    }
    return target;
   };
   if(Array.isArray(obj.material))obj.material=obj.material.map(applyMat);
   else obj.material=applyMat(obj.material);
  });
 }

 // Dancer contact shadow plane cleanly at y = 0.004 m above the flat central clearing.
 const shadowGeo=new T.PlaneGeometry(2.6,2.6);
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
  onActorShadowActive(active){
   if(active)shadowMesh.visible=false;
   else shadowMesh.visible=uShadowAlpha.value>0.5&&back.visible;
  },
  update(state,scene,blend){
   grounding.reset();
   const stageRoot=scene?.stageRoot;
   if(stageRoot?.matrix)uniforms.stageInverse.value.fromArray(stageRoot.matrix).invert();
   else uniforms.stageInverse.value.identity();
   const reveal=state?.reveal??1;
   back.visible=reveal>.001;
   uniforms.gain.value*=reveal;
   const additive=blend==='additive';
   const dynamicShadowActive=(uniforms.uActorShadowEnabled?.value??0)>0.5;
   shadowMesh.visible=!additive&&!dynamicShadowActive&&reveal>.001;
   uShadowAlpha.value=(additive||dynamicShadowActive)?0:1;
   const hasRuntime=Array.isArray(scene?.motions);
   uShadowFallback.value=(hasRuntime||additive||dynamicShadowActive)?0:Math.min(1,reveal);
   shadowMesh.position.set(uniforms.base.value.x,.004,uniforms.base.value.y);
  },
  dispose(){
   skyMesh.removeFromParent();
   skyGeo.dispose();
   skyMat.dispose();
   shadowMesh.removeFromParent();
   shadowGeo.dispose();
   shadowMat.dispose();
   for(const m of clonedMats)m.dispose();
  }
 };
}
