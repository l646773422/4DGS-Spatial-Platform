import * as T from '../../../vendor/three/build/three.module.min.js';
import {upload} from './assets.js';
import {displayGLSL} from './display.js';
import {createGrounding} from './grounding.js';
import {lensGLSL} from './lens.js';

const NATIVE_FACE_SIZE=4096;
const LIGHTMAP_SCALE=4.0;
// Frames alps-peak's gleaming sunlit snow-capped alpine peak cleanly dead-center
// inside the U-shaped conifer valley pass through our -Z spruce forest window,
// while our right-flank 3D dark spruces naturally mask distant horizon roofs.
const YAW_OFFSET=1.62;
// Exact unit sun vector matching alps-peak at yawOffset = +1.62 rad (+92.8 deg)
// and Blender Cycles OptiX sun direction (front-left high, 43.6 deg elevation).
const SUN_DIR=new T.Vector3(-0.6046,0.6896,-0.3987).normalize();
const SUN_COLOR=new T.Vector3(1.0,0.95,0.84);
const HAZE_COLOR=new T.Vector3(0.46,0.62,0.86);

const ALPS_FACE_URLS=[
 new URL('../../../content/environments/alps-peak/px.jpg',import.meta.url),
 new URL('../../../content/environments/alps-peak/nx.jpg',import.meta.url),
 new URL('../../../content/environments/alps-peak/py.jpg',import.meta.url),
 new URL('../../../content/environments/alps-peak/ny.jpg',import.meta.url),
 new URL('../../../content/environments/alps-peak/pz.jpg',import.meta.url),
 new URL('../../../content/environments/alps-peak/nz.jpg',import.meta.url)
];

const SCENE_LIGHT_GLSL=`
 vec3 sceneLight(vec3 c){
  vec3 cc=clamp(c,vec3(0.),vec3(.965));
  vec3 a=2.51-2.43*cc,b=.59*cc-.03;
  return max(vec3(0.),(b+sqrt(max(vec3(0.),b*b+.56*a*cc)))/(2.*a));
 }`;

// ---------------------------------------------------------------------------
// Layer 4: Full Native 4096x4096x6 Real-Photography Alps Cubemap Sky/Mountains
// ---------------------------------------------------------------------------
const SKY_VERTEX=`
 uniform mat4 inverseProjection,stageInverse;
 varying vec3 localRay;
 void main(){
  vec4 q=inverseProjection*vec4(position.xy,1.,1.);
  localRay=mat3(stageInverse)*transpose(mat3(viewMatrix))*q.xyz;
  gl_Position=vec4(position.xy,1.,1.);
 }`;

const SKY_FRAGMENT=lensGLSL+displayGLSL+SCENE_LIGHT_GLSL+`
 varying vec3 localRay;
 uniform samplerCube landscape;
 uniform vec2 turn;
 uniform float gain,exposure;
 void main(){
  if(insideLens())discard;
  vec3 ray=normalize(localRay);
  ray.xz=mat2(turn.x,turn.y,-turn.y,turn.x)*ray.xz;
  vec3 c=sceneLight(texture(landscape,ray,-.35).rgb)*exposure;
  gl_FragDepth=1.;
  gl_FragColor=vec4(displayRGB(c*gain),1.);
 }`;

// ---------------------------------------------------------------------------
// Layer 1: Dual-UV 4-Layer Height-Blended 2K PBR Terrain x Cycles GI Lightmap
// ---------------------------------------------------------------------------
const TERRAIN_VERTEX=`
 attribute vec2 uv1;
 attribute vec4 color;
 uniform mat4 stageInverse;
 varying vec2 vUv0;
 varying vec2 vUv1;
 varying vec4 vSplat;
 varying vec3 vStagePos;
 varying vec3 vStageNormal;
 void main(){
  vUv0=uv;
  vUv1=uv1;
  vSplat=color;
  mat4 toStage=stageInverse*modelMatrix;
  vStagePos=(toStage*vec4(position,1.)).xyz;
  vStageNormal=normalize(mat3(toStage)*normal);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
 }`;

const TERRAIN_FRAGMENT=lensGLSL+displayGLSL+SCENE_LIGHT_GLSL+`
 varying vec2 vUv0;
 varying vec2 vUv1;
 varying vec4 vSplat;
 varying vec3 vStagePos;
 varying vec3 vStageNormal;

 uniform sampler2D uAlbedo0,uAlbedo1,uAlbedo2,uAlbedo3;
 uniform sampler2D uNormal0,uNormal1,uNormal2,uNormal3;
 uniform sampler2D uLightmap;
 uniform samplerCube landscape;
 uniform mat4 stageInverse;
 uniform vec2 turn;
 uniform vec3 uSunDir,uSunColor,uHazeColor;
 uniform float gain,exposure,uLightmapScale;

 float hash21(vec2 p){
  vec3 q=fract(p.xyx*vec3(.1031,.1030,.0973));
  q+=dot(q,q.yzx+33.33);
  return fract((q.x+q.y)*q.z);
 }
 float vnoise(vec2 p){
  vec2 i=floor(p),f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash21(i),hash21(i+vec2(1.,0.)),f.x),
             mix(hash21(i+vec2(0.,1.)),hash21(i+1.),f.x),f.y);
 }

 void main(){
  if(insideLens())discard;

  float distOrigin=length(vStagePos.xz);
  // Anti-tiling macro organic variation (breaks any far-field repetition)
  float macroA=vnoise(vStagePos.xz*.15+vec2(3.1,-1.7));
  float macroB=vnoise(vStagePos.xz*.048+vec2(-4.2,2.8));
  float macroVar=mix(.84,1.16,.58*macroA+.42*macroB);

  // Sample all 4 razor-sharp 2K PBR albedos (linear RGB) and 1K tangent normals
  vec2 uv0=vUv0;
  vec2 uv1t=vUv0*.89+vec2(.17,.31);
  vec2 uv2t=vUv0*.96+vec2(.41,.13);
  vec2 uv3t=vUv0*1.04+vec2(.23,.67);

  vec3 a0=texture2D(uAlbedo0,uv0).rgb;
  // Far-field anti-tiling rotated tap on dominant alpine grass layer
  if(distOrigin>6.5){
   vec2 uvRot=mat2(.80,-.60,.60,.80)*uv0*.58+vec2(.37,.71);
   float farTap=smoothstep(6.5,20.,distOrigin)*.42;
   a0=mix(a0,texture2D(uAlbedo0,uvRot).rgb,farTap);
  }
  vec3 a1=texture2D(uAlbedo1,uv1t).rgb;
  vec3 a2=texture2D(uAlbedo2,uv2t).rgb;
  vec3 a3=texture2D(uAlbedo3,uv3t).rgb;

  vec3 n0=texture2D(uNormal0,uv0).rgb*2.-1.;
  vec3 n1=texture2D(uNormal1,uv1t).rgb*2.-1.;
  vec3 n2=texture2D(uNormal2,uv2t).rgb*2.-1.;
  vec3 n3=texture2D(uNormal3,uv3t).rgb*2.-1.;

  // Height-modulated 4-layer splat blending (crisp clover/soil/pebble transitions, zero linear mush!)
  vec4 w=max(vSplat,vec4(0.));
  float wSum=max(w.r+w.g+w.b+w.a,1e-4);
  w/=wSum;

  // Micro-height proxy from real albedo detail + normal steepness
  float h0=clamp(dot(a0,vec3(.25,.65,.10))*2.2+.15*macroA,0.,1.);
  float h1=clamp(dot(a1,vec3(.30,.50,.20))*1.9+.12*(1.-macroA),0.,1.);
  float h2=clamp(dot(a2,vec3(.45,.45,.10))*2.1,0.,1.);
  float h3=clamp(dot(a3,vec3(.35,.35,.30))*2.4+.12*(1.-n3.z),0.,1.);

  vec4 biased=w+vec4(h0,h1,h2,h3)*.34*step(.002,w);
  float cutoff=max(max(biased.r,biased.g),max(biased.b,biased.a))-.17;
  vec4 bw=max(biased-cutoff,vec4(0.));
  bw/=max(bw.r+bw.g+bw.b+bw.a,1e-4);

  vec3 albedo=(a0*bw.r+a1*bw.g+a2*bw.b+a3*bw.a)*macroVar;
  vec3 nTS=normalize(n0*bw.r+n1*bw.g+n2*bw.b+n3*bw.a);

  // Orthonormal world-space tangent frame on heightfield terrain (zero derivative noise!)
  vec3 N=normalize(vStageNormal);
  vec3 Tvec=normalize(vec3(1.,0.,0.)-N*N.x);
  vec3 Bvec=cross(N,Tvec);
  // Subtle micro-relief attenuation only far away so near 1m ground stays razor-sharp
  float normStrength=mix(1.18,.45,smoothstep(10.,34.,distOrigin));
  vec3 Ndetail=normalize(Tvec*(nTS.x*normStrength)+Bvec*(-nTS.y*normStrength)+N*max(nTS.z,.15));

  // Cycles OptiX GI Lightmap on UV1 (linear irradiance in [0, 4.0])
  vec3 lm=texture2D(uLightmap,vUv1).rgb*uLightmapScale;
  float lmLum=dot(lm,vec3(.299,.587,.114));
  float sunMask=smoothstep(.45,1.25,lmLum);

  // Energy-conserving directional micro-relief from tiled 1K normal maps!
  float ndotlGeom=max(dot(N,uSunDir),.22);
  float ndotlDet=max(dot(Ndetail,uSunDir),.04);
  float relief=mix(1.,clamp(ndotlDet/ndotlGeom,.52,1.48),sunMask*.62);
  float skyMicro=.90+.10*clamp(Ndetail.y,0.,1.);

  vec3 eyeStage=(stageInverse*vec4(cameraPosition,1.)).xyz;
  vec3 V=normalize(eyeStage-vStagePos);
  vec3 H=normalize(uSunDir+V);
  float fresnel=pow(1.-max(dot(Ndetail,V),0.),4.);
  float spec=pow(max(dot(Ndetail,H),0.),26.)*(.04+.10*fresnel)*sunMask;

  vec3 terrainLin=albedo*lm*relief*skyMicro+uSunColor*spec;

  // Subtle physical alpine aerial depth before dissolving into the real 4096x6 cubemap meadow
  float hazeAmt=smoothstep(22.,41.,distOrigin)*.065;
  terrainLin=mix(terrainLin,uHazeColor*.42,hazeAmt);

  // Seamless outer dissolve (r = 22..40m) into real 4096x6 alps-peak valley meadow!
  vec3 d=normalize(vStagePos-eyeStage);
  vec3 ray=d;
  ray.xz=mat2(turn.x,turn.y,-turn.y,turn.x)*ray.xz;
  vec3 farPhoto=sceneLight(texture(landscape,ray,-.25).rgb)*exposure;
  float rEdge=distOrigin+2.4*(macroB-.5);
  float dissolve=smoothstep(22.0,39.5,rEdge);
  vec3 c=mix(terrainLin,farPhoto,dissolve);

  gl_FragColor=vec4(displayRGB(c*gain),1.);
 }`;

// ---------------------------------------------------------------------------
// Layer 2: Dual-UV Hero Photogrammetry Rocks, Stumps & Logs
// (Original 2K/1K Diffuse + 1K Normal on UV0 x 2K Cycles GI Lightmap on UV1!)
// ---------------------------------------------------------------------------
const PROP_VERTEX=`
 attribute vec2 uv1;
 uniform mat4 stageInverse;
 varying vec2 vUv0;
 varying vec2 vUv1;
 varying vec3 vStagePos;
 varying vec3 vStageNormal;
 void main(){
  vUv0=uv;
  vUv1=uv1;
  mat4 toStage=stageInverse*modelMatrix;
  vStagePos=(toStage*vec4(position,1.)).xyz;
  vStageNormal=normalize(mat3(toStage)*normal);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
 }`;

const PROP_FRAGMENT=lensGLSL+displayGLSL+`
 varying vec2 vUv0;
 varying vec2 vUv1;
 varying vec3 vStagePos;
 varying vec3 vStageNormal;

 uniform sampler2D uAlbedo;
 uniform sampler2D uNormal;
 uniform sampler2D uLightmap;
 uniform mat4 stageInverse;
 uniform vec3 uSunDir,uSunColor,uHazeColor;
 uniform float gain,uLightmapScale;

 // Screen-space cotangent frame for arbitrary photogrammetry UV0 (zero tangent buffer needed!)
 vec3 perturbNormal(vec3 N,vec3 pos,vec2 uv,vec3 nTS){
  vec3 dp1=dFdx(pos);
  vec3 dp2=dFdy(pos);
  vec2 duv1=dFdx(uv);
  vec2 duv2=dFdy(uv);
  vec3 dp2perp=cross(dp2,N);
  vec3 dp1perp=cross(N,dp1);
  vec3 T=dp2perp*duv1.x+dp1perp*duv2.x;
  vec3 B=dp2perp*duv1.y+dp1perp*duv2.y;
  float invmax=inversesqrt(max(dot(T,T),dot(B,B))+1e-8);
  return normalize(mat3(T*invmax,B*invmax,N)*nTS);
 }

 void main(){
  if(insideLens())discard;
  vec3 albedo=texture2D(uAlbedo,vUv0).rgb;
  vec3 nTS=texture2D(uNormal,vUv0).rgb*2.-1.;
  nTS.xy*=1.15;
  nTS=normalize(nTS);

  vec3 N=normalize(vStageNormal);
  vec3 Ndetail=perturbNormal(N,vStagePos,vUv0,nTS);

  vec3 lm=texture2D(uLightmap,vUv1).rgb*uLightmapScale;
  float lmLum=dot(lm,vec3(.299,.587,.114));
  float sunMask=smoothstep(.40,1.20,lmLum);

  float ndotlGeom=max(dot(N,uSunDir),.22);
  float ndotlDet=max(dot(Ndetail,uSunDir),.04);
  float relief=mix(1.,clamp(ndotlDet/ndotlGeom,.48,1.52),sunMask*.65);
  float skyMicro=.88+.12*clamp(Ndetail.y*.5+.5,0.,1.);

  vec3 eyeStage=(stageInverse*vec4(cameraPosition,1.)).xyz;
  vec3 V=normalize(eyeStage-vStagePos);
  vec3 H=normalize(uSunDir+V);
  float fresnel=pow(1.-max(dot(Ndetail,V),0.),4.);
  float spec=pow(max(dot(Ndetail,H),0.),34.)*(.04+.12*fresnel)*sunMask;

  vec3 c=albedo*lm*relief*skyMicro+uSunColor*spec;
  float distOrigin=length(vStagePos.xz);
  c=mix(c,uHazeColor*.38,smoothstep(22.,42.,distOrigin)*.06);

  gl_FragColor=vec4(displayRGB(c*gain),1.);
 }`;

// ---------------------------------------------------------------------------
// Layer 3: Cycles Linear Vertex-Lit Dark Alpine Spruce Forest & Ferns
// ---------------------------------------------------------------------------
const FOLIAGE_VERTEX=`
 attribute vec4 color;
 uniform mat4 stageInverse;
 varying vec2 vUv;
 varying vec3 vCol;
 varying vec3 vStagePos;
 void main(){
  vUv=uv;
  vCol=color.rgb;
  vStagePos=(stageInverse*modelMatrix*vec4(position,1.)).xyz;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
 }`;

const FOLIAGE_FRAGMENT=lensGLSL+displayGLSL+`
 varying vec2 vUv;
 varying vec3 vCol;
 varying vec3 vStagePos;
 uniform sampler2D uMap;
 uniform vec3 uHazeColor;
 uniform float gain,uAlphaTest,uBoost;
 void main(){
  if(insideLens())discard;
  vec4 tex=texture2D(uMap,vUv);
  if(uAlphaTest>0.&&tex.a<uAlphaTest)discard;
  vec3 c=tex.rgb*vCol*uBoost;
  float distOrigin=length(vStagePos.xz);
  float haze=smoothstep(24.,44.,distOrigin)*.055;
  c=mix(c,uHazeColor*.32,haze);
  gl_FragColor=vec4(displayRGB(c*gain),1.);
 }`;

async function decodeAlpsCube(renderer,size,signal){
 const faces=[],cube=new T.CubeTexture(faces);
 cube.name='Alps Peak 4096x6';
 cube.userData.faceSize=size;
 cube.colorSpace=T.SRGBColorSpace;
 cube.generateMipmaps=true;
 cube.minFilter=T.LinearMipmapLinearFilter;
 cube.magFilter=T.LinearFilter;
 cube.anisotropy=Math.min(16,renderer.capabilities.getMaxAnisotropy()||1);
 let totalBytes=0;
 try{
  for(const url of ALPS_FACE_URLS){
   const response=await fetch(url,{signal,mode:'same-origin',redirect:'error'});
   if(!response.ok)throw new Error('Alps cubemap HTTP '+response.status+': '+url.pathname);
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

function tuneTex(tex,aniso,isSRGB,repeat=false){
 if(!tex)return null;
 tex.colorSpace=isSRGB?T.SRGBColorSpace:T.NoColorSpace;
 tex.anisotropy=aniso;
 if(repeat){
  tex.wrapS=T.RepeatWrapping;
  tex.wrapT=T.RepeatWrapping;
 }
 tex.needsUpdate=true;
 return tex;
}

export async function buildXiataValley(layers,assets={},signal){
 signal?.throwIfAborted?.();
 const {back,uniforms,renderer,ownTexture}=layers;
 const maxCube=renderer.capabilities.maxCubemapSize||NATIVE_FACE_SIZE;
 const targetSize=Math.min(NATIVE_FACE_SIZE,maxCube);

 let cube,totalBytes=0;
 try{
  const res=await decodeAlpsCube(renderer,targetSize,signal);
  cube=res.cube;
  totalBytes=res.totalBytes;
 }catch(error){
  if(signal?.aborted||targetSize<=2048)throw error;
  const res=await decodeAlpsCube(renderer,2048,signal);
  cube=res.cube;
  totalBytes=res.totalBytes;
 }
 ownTexture?.(cube);
 signal?.throwIfAborted?.();
 if(assets.ledger){
  assets.ledger.downloadBytes=(assets.ledger.downloadBytes??0)+totalBytes;
 }

 // Alpine daylight rig matching alps-peak sun at yawOffset = +1.62 rad (front-left high).
 // Keep grounding rim lighting on the 4DGS dancer ONLY — ZERO flickering floor shadow quad!
 const grounding=createGrounding({
  id:assets.entry?.id||'xiata-valley',
  left:[1.0,0.95,0.84],
  right:[0.74,0.88,1.0],
  key:[-0.60,0.69,-0.40],
  strength:0.78
 });

 const stageInverse={value:new T.Matrix4()};
 const turn={value:new T.Vector2(Math.cos(YAW_OFFSET),Math.sin(YAW_OFFSET))};
 const exposure={value:1.0};
 const uSunDir={value:SUN_DIR.clone()};
 const uSunColor={value:SUN_COLOR.clone()};
 const uHazeColor={value:HAZE_COLOR.clone()};
 const uLightmapScale={value:LIGHTMAP_SCALE};

 uniforms.viewport??={value:new T.Vector4(0,0,1,1)};
 uniforms.inverseProjection??={value:new T.Matrix4()};
 uniforms.center??={value:new T.Vector3()};
 uniforms.axis??={value:new T.Vector3(0,0,1)};
 uniforms.radius??={value:0};
 uniforms.gain??={value:1};
 Object.assign(uniforms,grounding.uniforms,{stageInverse,landscape:{value:cube},turn,exposure});

 // Layer 4: Fullscreen native 4096x6 real-photography snow-capped Alps cubemap
 const skyGeo=new T.BufferGeometry();
 skyGeo.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
 const skyMat=new T.ShaderMaterial({
  uniforms:{
   viewport:uniforms.viewport,
   inverseProjection:uniforms.inverseProjection,
   center:uniforms.center,
   axis:uniforms.axis,
   radius:uniforms.radius,
   gain:uniforms.gain,
   stageInverse,
   landscape:{value:cube},
   turn,
   exposure
  },
  vertexShader:SKY_VERTEX,
  fragmentShader:SKY_FRAGMENT,
  depthWrite:false,
  depthTest:false
 });
 const skyMesh=new T.Mesh(skyGeo,skyMat);
 skyMesh.name='AlpsPeakSky4096';
 skyMesh.frustumCulled=false;
 skyMesh.renderOrder=-10;
 back.add(skyMesh);

 // Collect embedded 4-layer terrain PBR textures from XiataTexCarrier, then hide carrier
 const maxAniso=Math.min(16,renderer?.capabilities?.getMaxAnisotropy?.()||1);
 const layerAlbedos=new Array(4).fill(null);
 const layerNormals=new Array(4).fill(null);
 const createdMaterials=[];

 if(assets.scene){
  assets.scene.position.set(0,0,0);
  assets.scene.rotation.set(0,0,0);
  assets.scene.updateMatrixWorld(true);

  assets.scene.traverse(obj=>{
   if(!obj.isMesh)return;
   const mats=Array.isArray(obj.material)?obj.material:[obj.material];
   if(obj.name.startsWith('XiataTexCarrier')){
    for(const m of mats){
     if(!m?.name)continue;
     const match=/^XiataLayer([0-3])$/.exec(m.name);
     if(match){
      const idx=Number(match[1]);
      layerAlbedos[idx]=tuneTex(m.map,maxAniso,true,true);
      layerNormals[idx]=tuneTex(m.normalMap,maxAniso,false,true);
     }
    }
    obj.visible=false;
    obj.frustumCulled=false;
   }
  });

  const sharedBase={
   viewport:uniforms.viewport,
   inverseProjection:uniforms.inverseProjection,
   center:uniforms.center,
   axis:uniforms.axis,
   radius:uniforms.radius,
   gain:uniforms.gain,
   stageInverse,
   uSunDir,
   uSunColor,
   uHazeColor,
   uLightmapScale
  };

  const replacedPropMats=new Map();

  assets.scene.traverse(obj=>{
   if(!obj.isMesh||!obj.visible)return;
   const mats=Array.isArray(obj.material)?obj.material:[obj.material];
   const nextMats=mats.map(m=>{
    if(!m)return m;
    const name=m.name||'';

    // Layer 1: Dual-UV 4-Layer Height-Blended 2K PBR Terrain
    if(name==='XiataTerrainDualUV'){
     const lmTex=tuneTex(m.emissiveMap,maxAniso,true,false);
     const a0=layerAlbedos[0]||tuneTex(m.map,maxAniso,true,true);
     const n0=layerNormals[0]||tuneTex(m.normalMap,maxAniso,false,true);
     const sm=new T.ShaderMaterial({
      name:'XiataTerrainShader',
      uniforms:{
       ...sharedBase,
       uAlbedo0:{value:a0},
       uAlbedo1:{value:layerAlbedos[1]||a0},
       uAlbedo2:{value:layerAlbedos[2]||a0},
       uAlbedo3:{value:layerAlbedos[3]||a0},
       uNormal0:{value:n0},
       uNormal1:{value:layerNormals[1]||n0},
       uNormal2:{value:layerNormals[2]||n0},
       uNormal3:{value:layerNormals[3]||n0},
       uLightmap:{value:lmTex},
       landscape:{value:cube},
       turn,
       exposure
      },
      vertexShader:TERRAIN_VERTEX,
      fragmentShader:TERRAIN_FRAGMENT,
      vertexColors:false
     });
     createdMaterials.push(sm);
     return sm;
    }

    // Layer 2: Dual-UV Hero Photogrammetry Rocks, Stumps & Logs
    if(name.startsWith('HeroProp_')){
     if(replacedPropMats.has(m))return replacedPropMats.get(m);
     const sm=new T.ShaderMaterial({
      name:name+'_DualUV',
      uniforms:{
       ...sharedBase,
       uAlbedo:{value:tuneTex(m.map,maxAniso,true,false)},
       uNormal:{value:tuneTex(m.normalMap,maxAniso,false,false)},
       uLightmap:{value:tuneTex(m.emissiveMap,maxAniso,true,false)}
      },
      vertexShader:PROP_VERTEX,
      fragmentShader:PROP_FRAGMENT
     });
     replacedPropMats.set(m,sm);
     createdMaterials.push(sm);
     return sm;
    }

    // Layer 3: Dark Alpine Spruce Boughs, Trunks & Forest Ferns (linear vertex GI)
    if(name==='FirBoughsUnlitMask'||name==='FirTrunksUnlit'||name==='ForestFernsUnlit'){
     if(replacedPropMats.has(m))return replacedPropMats.get(m);
     const isMask=name==='FirBoughsUnlitMask';
     const isDouble=isMask||name==='ForestFernsUnlit';
     const sm=new T.ShaderMaterial({
      name:name+'_Linear',
      uniforms:{
       viewport:uniforms.viewport,
       inverseProjection:uniforms.inverseProjection,
       center:uniforms.center,
       axis:uniforms.axis,
       radius:uniforms.radius,
       gain:uniforms.gain,
       stageInverse,
       uHazeColor,
       uMap:{value:tuneTex(m.map,maxAniso,true,false)},
       uAlphaTest:{value:isMask?0.40:0.0},
       uBoost:{value:isMask?1.55:(name==='ForestFernsUnlit'?1.45:1.40)}
      },
      vertexShader:FOLIAGE_VERTEX,
      fragmentShader:FOLIAGE_FRAGMENT,
      side:isDouble?T.DoubleSide:T.FrontSide,
      vertexColors:false
     });
     replacedPropMats.set(m,sm);
     createdMaterials.push(sm);
     return sm;
    }

    return m;
   });
   obj.material=Array.isArray(obj.material)?nextMats:nextMats[0];
  });
 }

 return {
  grounding,
  eye(){},
  update(state,scene){
   grounding.reset();
   if(scene?.stageRoot?.matrix){
    stageInverse.value.fromArray(scene.stageRoot.matrix).invert();
   }else{
    stageInverse.value.identity();
   }
   const reveal=state?.reveal??1;
   back.visible=reveal>.001;
   uniforms.gain.value*=reveal;
  },
  dispose(){
   skyMesh.removeFromParent();
   skyGeo.dispose();
   skyMat.dispose();
   for(const m of createdMaterials)m.dispose();
  }
 };
}
