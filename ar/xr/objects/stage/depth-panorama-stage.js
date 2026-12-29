import * as T from '../../../vendor/three/build/three.module.min.js';
import {upload} from './assets.js';
import {displayGLSL} from './display.js';
import {createGrounding} from './grounding.js';
import {lensGLSL} from './lens.js';

const NATIVE_FACE_SIZE=4096;

// Explicit literal URLs keep offline PICO bundling deterministic and load
// native 4096x4096x6 real-photography cubemaps directly with zero downsampling.
const STAGE_CONFIGS=Object.freeze({
 'royal-palace-3d':{
  name:'王宫广场 · 30K 深景',
  tripodHeight:1.55,
  exposure:1.0,
  faceUrls:[
   new URL('../../../content/environments/royal-palace/px.jpg',import.meta.url),
   new URL('../../../content/environments/royal-palace/nx.jpg',import.meta.url),
   new URL('../../../content/environments/royal-palace/py.jpg',import.meta.url),
   new URL('../../../content/environments/royal-palace/ny.jpg',import.meta.url),
   new URL('../../../content/environments/royal-palace/pz.jpg',import.meta.url),
   new URL('../../../content/environments/royal-palace/nz.jpg',import.meta.url)
  ],
  grounding:{
   left:[.62,.78,.98],
   right:[1.,.90,.72],
   key:[.18,.78,-.60],
   strength:.80
  }
 },
 'mirrored-hall-3d':{
  name:'镜厅舞殿 · 30K 深景',
  tripodHeight:1.55,
  exposure:1.0,
  faceUrls:[
   new URL('../../../content/environments/mirrored-hall/px.jpg',import.meta.url),
   new URL('../../../content/environments/mirrored-hall/nx.jpg',import.meta.url),
   new URL('../../../content/environments/mirrored-hall/py.jpg',import.meta.url),
   new URL('../../../content/environments/mirrored-hall/ny.jpg',import.meta.url),
   new URL('../../../content/environments/mirrored-hall/pz.jpg',import.meta.url),
   new URL('../../../content/environments/mirrored-hall/nz.jpg',import.meta.url)
  ],
  grounding:{
   left:[.96,.84,.64],
   right:[.94,.96,1.],
   key:[.78,.42,-.46],
   strength:.78
  }
 }
});

// Passing un-normalized (stagePos - tripod) lets WebGL perspective-correctly
// interpolate the exact 3D surface point across grazing floor/wall triangles,
// then normalizing in the fragment shader recovers the bit-exact original camera
// ray with zero UV seams and true 6DoF stereo parallax in 1 draw call.
// Transforming via (stageInverse * modelMatrix) automatically de-quantizes
// KHR_mesh_quantization / meshopt node transforms while remaining invariant to
// stageRoot placement in WebXR rooms.
const SHELL_VERTEX=`
 uniform mat4 stageInverse;
 uniform float uTripodHeight;
 varying vec3 vFromTripod;
 void main(){
  vec3 stagePos=(stageInverse*modelMatrix*vec4(position,1.)).xyz;
  vFromTripod=stagePos-vec3(0.,uTripodHeight,0.);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
 }`;

const SHELL_FRAGMENT=lensGLSL+displayGLSL+`
 varying vec3 vFromTripod;
 uniform samplerCube landscape;
 uniform float gain,exposure;
 vec3 sceneLight(vec3 c){
  vec3 cc=clamp(c,vec3(0.),vec3(.965));
  vec3 a=2.51-2.43*cc,b=.59*cc-.03;
  return max(vec3(0.),(b+sqrt(max(vec3(0.),b*b+.56*a*cc)))/(2.*a));
 }
 void main(){
  if(insideLens())discard;
  vec3 ray=normalize(vFromTripod);
  vec3 c=sceneLight(texture(landscape,ray,-.35).rgb)*exposure;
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
   float broad=exp(-r2*4.8)*.30;
   float core=exp(-r2*18.)*.20;
   alpha=uShadowFallback*(broad+core);
  }
  alpha*=uShadowAlpha*clamp(gain,0.,1.);
  if(alpha<.002)discard;
  gl_FragColor=vec4(.014,.016,.018,alpha);
 }`;

async function decodeNativeCubemap(renderer,config,size,signal){
 const faces=[],cube=new T.CubeTexture(faces);
 cube.name=config.name;
 cube.userData.faceSize=size;
 cube.colorSpace=T.SRGBColorSpace;
 cube.generateMipmaps=true;
 cube.minFilter=T.LinearMipmapLinearFilter;
 cube.magFilter=T.LinearFilter;
 cube.anisotropy=Math.min(16,renderer.capabilities.getMaxAnisotropy()||1);
 let totalBytes=0;
 try{
  for(const url of config.faceUrls){
   const response=await fetch(url,{signal,mode:'same-origin',redirect:'error'});
   if(!response.ok)throw new Error('Depth panorama HTTP '+response.status+': '+url.pathname);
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

async function createDepthPanoramaStage(stageId,layers,assets={},signal){
 signal?.throwIfAborted?.();
 const config=STAGE_CONFIGS[stageId];
 if(!config)throw new Error('Unknown depth panorama stage: '+stageId);
 const {back,uniforms,renderer,ownTexture}=layers;
 const maxCube=renderer.capabilities.maxCubemapSize||NATIVE_FACE_SIZE;
 const targetSize=Math.min(NATIVE_FACE_SIZE,maxCube);

 let cube,totalBytes=0;
 try{
  const res=await decodeNativeCubemap(renderer,config,targetSize,signal);
  cube=res.cube;
  totalBytes=res.totalBytes;
 }catch(error){
  if(signal?.aborted||targetSize<=2048)throw error;
  const res=await decodeNativeCubemap(renderer,config,2048,signal);
  cube=res.cube;
  totalBytes=res.totalBytes;
 }
 ownTexture?.(cube);
 signal?.throwIfAborted?.();
 if(assets.ledger){
  assets.ledger.downloadBytes=(assets.ledger.downloadBytes??0)+totalBytes;
 }

 const grounding=createGrounding({
  id:assets.entry?.id||stageId,
  ...config.grounding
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
  landscape:{value:cube},
  uTripodHeight:{value:config.tripodHeight},
  exposure:{value:config.exposure}
 });

 const shellMat=new T.ShaderMaterial({
  uniforms,
  vertexShader:SHELL_VERTEX,
  fragmentShader:SHELL_FRAGMENT,
  side:T.FrontSide,
  depthTest:true,
  depthWrite:true
 });

 let boundMeshes=0;
 if(assets?.scene){
  if(!assets.scene.parent)back.add(assets.scene);
  assets.scene.position.set(0,0,0);
  assets.scene.rotation.set(0,0,0);
  assets.scene.scale.set(1,1,1);
  assets.scene.updateMatrixWorld(true);
  assets.scene.traverse(obj=>{
   if(!obj.isMesh)return;
   obj.material=shellMat;
   obj.frustumCulled=false;
   obj.renderOrder=0;
   boundMeshes++;
  });
 }

 // Fallback analytical unit sphere only if stage.glb was omitted in an isolated test harness.
 let fallbackShell=null;
 if(boundMeshes===0){
  const fallbackGeo=new T.SphereGeometry(32,64,32);
  fallbackGeo.scale(-1,1,1);
  fallbackGeo.translate(0,config.tripodHeight,0);
  fallbackShell=new T.Mesh(fallbackGeo,shellMat);
  fallbackShell.name='Fallback Depth Sphere';
  fallbackShell.frustumCulled=false;
  fallbackShell.renderOrder=0;
  back.add(fallbackShell);
 }

 return {
  grounding,
  update(state,scene,blend){
   grounding.reset();
   back.updateMatrixWorld();
   uniforms.stageInverse.value.copy(back.matrixWorld).invert();
   const reveal=state?.reveal??1;
   back.visible=reveal>.001;
   uniforms.gain.value*=reveal;
  },
  eye(){},
  dispose(){
   shellMat.dispose();
   if(fallbackShell){
    fallbackShell.removeFromParent();
    fallbackShell.geometry.dispose();
   }
  }
 };
}

export function buildRoyalPalace3D(layers,assets,signal){
 return createDepthPanoramaStage('royal-palace-3d',layers,assets,signal);
}

export function buildMirroredHall3D(layers,assets,signal){
 return createDepthPanoramaStage('mirrored-hall-3d',layers,assets,signal);
}
