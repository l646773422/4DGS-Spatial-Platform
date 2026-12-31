import * as T from '../../../vendor/three/build/three.module.min.js';
import {displayGLSL} from './display.js';
import {createGrounding} from './grounding.js';
import {lensGLSL} from './lens.js';
import {actorShadowGLSL} from './actor-shadow-glsl.js';

// Data-driven lighting & grounding presets for all 9 SpatialSystemEnv reused stages.
export const SPATIAL_ENV_RIGS=Object.freeze({
 'yangshuo-karst':{left:[.76,.88,1.],right:[1.,.93,.76],key:[.42,.80,.42],strength:.76,shadow:[.018,.026,.022],cast:.34,waterTint:[.76,.86,.84]},
 'xiata-ancient-path':{left:[.78,.90,1.],right:[1.,.95,.82],key:[.42,.84,.34],strength:.78,shadow:[.020,.028,.018],cast:.42,waterTint:[.82,.88,.90]},
 'art-gallery':{left:[.60,.78,.96],right:[.94,.90,.82],key:[.22,.90,.36],strength:.68,shadow:[.010,.012,.016],cast:.24,waterTint:[.78,.82,.90]},
 'heidu-mountain':{left:[.78,.80,.90],right:[1.,.86,.72],key:[.46,.72,.52],strength:.76,shadow:[.016,.016,.022],cast:.46,waterTint:[.80,.78,.82]},
 'coastal-retreat':{left:[.82,.86,.92],right:[.98,.92,.84],key:[.30,.86,.40],strength:.74,shadow:[.022,.022,.024],cast:.28,waterTint:[.84,.88,.90]},
 'beachfront-cinema':{left:[.64,.74,.96],right:[1.,.80,.56],key:[.44,.72,.52],strength:.76,shadow:[.016,.014,.018],cast:.38,waterTint:[.82,.76,.74]},
 'madagascar-island':{left:[.74,.76,.92],right:[1.,.78,.50],key:[.52,.66,.54],strength:.82,shadow:[.026,.018,.013],cast:.48,waterTint:[.92,.78,.64]},
 'seychelles-beach':{left:[.76,.92,1.],right:[1.,.96,.84],key:[.36,.88,.30],strength:.82,shadow:[.022,.028,.034],cast:.44,waterTint:[.78,.92,.96]},
 'minimalist-black':{left:[.78,.82,.90],right:[.92,.92,.96],key:[.18,.94,.28],strength:.64,shadow:[.008,.009,.012],cast:.20,waterTint:[.84,.86,.90]}
});

const SHADOW_VERTEX=`
 varying vec2 vLocal;
 void main(){
  vLocal=vec2(position.x,-position.y);
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
 }`;

const SHADOW_FRAGMENT=lensGLSL+`
 varying vec2 vLocal;
 uniform vec2 base,uCastDir;
 uniform vec4 uContactBody;
 uniform vec3 uContactLeft,uContactRight,uShadowTint;
 uniform float gain,uShadowAlpha,uShadowFallback,uCastStrength,uActorShadowEnabled;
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
   // Soft directional cast shadow elongated away from the scene's key sun azimuth
   vec2 cOff=q-uCastDir*.20;
   vec2 cDir=normalize(uCastDir+vec2(1e-5,0.));
   vec2 cPerp=vec2(-cDir.y,cDir.x);
   vec2 cLobe=vec2(dot(cOff,cDir)*3.2,dot(cOff,cPerp)*5.8);
   float castShadow=uCastStrength*exp2(-dot(cLobe,cLobe));
   alpha=uContactBody.w*(1.-(1.-.42*body)*(1.-.64*foot)*(1.-castShadow));
  }else if(uShadowFallback>.001){
   float r2=dot(vLocal,vLocal);
   float broad=exp(-r2*4.6)*.34;
   float core=exp(-r2*17.)*.22;
   vec2 cOff=vLocal-uCastDir*.22;
   float castFb=uCastStrength*.38*exp(-dot(cOff,cOff)*5.2);
   alpha=uShadowFallback*(broad+core+castFb);
  }
  float edgeFade=1.-smoothstep(1.35,2.4,length(vLocal));
  alpha*=edgeFade*uShadowAlpha*clamp(gain,0.,1.);
  if(alpha<.002)discard;
  gl_FragColor=vec4(uShadowTint,alpha);
 }`;

function patchUnlitMaterial(material,uniforms,{
 isTransparent,isAdditive,isSky,water,flipbook,uStageInv,
 bump1,bump2,envPano,waterMask,waterTint
}){
 const waterMode=water&&typeof water==='object'?water.mode:null;
 const receiveShadow=!isSky&&!isAdditive&&!flipbook;
 const hasStagePos=waterMode==='box-pano'||waterMode==='twilight-sea';
 material.onBeforeCompile=shader=>{
  Object.assign(shader.uniforms,{
   gain:uniforms.gain,
   clock:uniforms.clock,
   viewport:uniforms.viewport,
   inverseProjection:uniforms.inverseProjection,
   center:uniforms.center,
   axis:uniforms.axis,
   radius:uniforms.radius,
   dancerMap:uniforms.dancerMap??{value:null},
   dancerGain:uniforms.dancerGain??{value:0},
   uWaterReflTint:{value:new T.Vector3(...(waterTint||[.84,.88,.90]))},
   uStageInv
  });
  if(receiveShadow){
   Object.assign(shader.uniforms,{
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
  }

  if(flipbook){
   shader.uniforms.uFlipTiles={value:new T.Vector2(flipbook.cols||4,flipbook.rows||4)};
   shader.uniforms.uFlipRate={value:Number(flipbook.rate??0.1)};
   shader.uniforms.uFlipColor={value:new T.Vector4(...(flipbook.color||[.0904,.123,.1708,.87]))};
  }

  if(waterMode==='yangshuo'){
   shader.uniforms.uBump1={value:bump1};
   shader.uniforms.uBump2={value:bump2};
   shader.uniforms.uWaterMask={value:waterMask};
   shader.uniforms.uMainTile={value:new T.Vector4(...(water.mainTile||[400,200,-1,2]))};
   shader.uniforms.uDetailTile={value:new T.Vector4(...(water.detailTile||[120,120,-1,1.5]))};
   shader.uniforms.uWaterParams={value:new T.Vector4(
    Number(water.mainScale??0.7),
    Number(water.detailScale??0.4),
    Number(water.baseNoise??0.02),
    Number(water.atten??500.0)
   )};
   shader.vertexShader=`attribute vec2 uv1;\nvarying vec2 vWaterUv1;\nvarying float vViewDepth;\n${receiveShadow?'uniform mat4 uStageInv;\nvarying vec3 vStagePos;\n':''}`+shader.vertexShader
    .replace('#include <begin_vertex>',`#include <begin_vertex>\nvWaterUv1=uv1;`)
    .replace('#include <project_vertex>',`#include <project_vertex>\nvViewDepth=-mvPosition.z;${receiveShadow?'\nvStagePos=(uStageInv*(modelMatrix*vec4(transformed,1.))).xyz;':''}`);
  }else if(waterMode==='box-pano'||waterMode==='twilight-sea'){
   shader.vertexShader=`uniform mat4 uStageInv;\nvarying vec3 vStagePos;\nvarying vec3 vStageCam;\n`+shader.vertexShader
    .replace('#include <project_vertex>',`#include <project_vertex>
     vec4 spWorld=modelMatrix*vec4(transformed,1.);
     vStagePos=(uStageInv*spWorld).xyz;
     vStageCam=(uStageInv*vec4(cameraPosition,1.)).xyz;`);
   shader.uniforms.uWaterShift={value:new T.Vector3(...(water.shift||[0,0,0]))};
   if(waterMode==='box-pano'){
    shader.uniforms.uBump1={value:bump1};
    shader.uniforms.uBump2={value:bump2};
    shader.uniforms.uEnvPano={value:envPano};
    shader.uniforms.uWaveTile1={value:new T.Vector4(...(water.tiling1||[.06,.1]),...(water.speed1||[.01,.1]))};
    shader.uniforms.uWaveTile2={value:new T.Vector4(...(water.tiling2||[.08,.08]),...(water.speed2||[0,-.02]))};
    shader.uniforms.uWaveDist={value:new T.Vector4(
     Number(water.dist1??0.2),
     Number(water.dist2??0.03),
     Number(water.falloff??35.0),
     Number(water.proxyDist??0.4)
    )};
    shader.uniforms.uEnvIntensity={value:Number(water.envIntensity??0.8)};
    shader.uniforms.uProbePos={value:new T.Vector3(...(water.probePos||[0,1.85,0]))};
    shader.uniforms.uBoxMin={value:new T.Vector3(...(water.boxMin||[-100,-98.15,-208]))};
    shader.uniforms.uBoxMax={value:new T.Vector3(...(water.boxMax||[100,101.85,118]))};
   }
  }else if(receiveShadow){
   shader.vertexShader=`uniform mat4 uStageInv;\nvarying vec3 vStagePos;\n`+shader.vertexShader
    .replace('#include <project_vertex>',`#include <project_vertex>\nvStagePos=(uStageInv*(modelMatrix*vec4(transformed,1.))).xyz;`);
  }

  let decls='uniform float gain;\nuniform float clock;\n';
  if(receiveShadow&&!hasStagePos)decls+='varying vec3 vStagePos;\n';
  if(flipbook){
   decls+='uniform vec2 uFlipTiles;\nuniform float uFlipRate;\nuniform vec4 uFlipColor;\n';
  }
  if(waterMode==='yangshuo'){
   decls+=`
    varying vec2 vWaterUv1;
    varying float vViewDepth;
    uniform sampler2D uBump1,uBump2,uWaterMask,dancerMap;
    uniform float dancerGain;
    uniform vec3 uWaterReflTint;
    uniform vec4 uMainTile,uDetailTile,uWaterParams;
   `;
  }else if(waterMode==='box-pano'){
   decls+=`
    varying vec3 vStagePos,vStageCam;
    uniform vec3 uWaterShift,uProbePos,uBoxMin,uBoxMax,uWaterReflTint;
    uniform vec4 uWaveTile1,uWaveTile2,uWaveDist;
    uniform float uEnvIntensity,dancerGain;
    uniform sampler2D dancerMap;
    ${bump1?'uniform sampler2D uBump1;':''}
    ${bump2?'uniform sampler2D uBump2;':''}
    ${envPano?'uniform sampler2D uEnvPano;':''}
    vec3 boxProjectDir(vec3 refl,vec3 posOS,vec3 probePos,vec3 bMin,vec3 bMax){
     vec3 bMinMax=mix(bMin,bMax,step(vec3(0.),refl));
     vec3 rSafe=mix(refl,vec3(1e-5),lessThan(abs(refl),vec3(1e-5)));
     vec3 t=(bMinMax-posOS)/rSafe;
     float tMin=min(min(t.x,t.y),t.z);
     return refl*tMin+(posOS-probePos);
    }
    vec2 dirToPanoUv(vec3 d){
     float u=atan(d.x,${water.panoForwardNegZ?'-d.z':'d.z'})*0.15915494+0.5;
     float v=0.5-asin(clamp(d.y,-1.,1.))*0.31830989;
     return vec2(u,v);
    }
   `;
  }else if(waterMode==='twilight-sea'){
   decls+=`
    varying vec3 vStagePos,vStageCam;
    uniform vec3 uWaterShift;
    float seaHash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
    float seaNoise(vec2 p){
     vec2 i=floor(p),f=fract(p);
     f=f*f*(3.-2.*f);
     return mix(mix(seaHash(i),seaHash(i+vec2(1.,0.)),f.x),
                mix(seaHash(i+vec2(0.,1.)),seaHash(i+vec2(1.,1.)),f.x),f.y);
    }
   `;
  }

  let frag=decls+lensGLSL+displayGLSL+(receiveShadow?actorShadowGLSL:'')+shader.fragmentShader;

  if(flipbook&&material.map){
   // Exact port of Seychelles 37.shader_origin_mtlx.data animated flipbook palm shadow
   frag=frag.replace(
    '#include <map_fragment>',
    `#ifdef USE_MAP
     float totalF=uFlipTiles.x*uFlipTiles.y;
     float fPos=fract(clock*uFlipRate)*totalF;
     float f0=floor(fPos);
     float f1=mod(f0+1.,totalF);
     float fMix=fract(fPos);
     vec2 cellUv=clamp(vMapUv,vec2(.006),vec2(.994));
     vec2 uv0=(vec2(mod(f0,uFlipTiles.x),floor(f0/uFlipTiles.x))+cellUv)/uFlipTiles;
     vec2 uv1=(vec2(mod(f1,uFlipTiles.x),floor(f1/uFlipTiles.x))+cellUv)/uFlipTiles;
     float s0=texture2D(map,uv0,-0.12).r;
     float s1=texture2D(map,uv1,-0.12).r;
     float shMask=1.-mix(s0,s1,fMix);
     diffuseColor.rgb=uFlipColor.rgb;
     diffuseColor.a=uFlipColor.a*shMask;
    #endif`
   );
  }else if(waterMode==='yangshuo'&&material.map&&bump1&&bump2&&waterMask){
   // Exact port of YangShuo 11.shader_origin_mtlx.data dual-layer masked river water
   frag=frag.replace(
    '#include <map_fragment>',
    `#ifdef USE_MAP
     float atten=clamp(1.-(vViewDepth/uWaterParams.w-0.4),0.,1.);
     vec4 wMask=texture2D(uWaterMask,vWaterUv1);
     float tFlow=clock*0.05;
     vec2 uvN1=vWaterUv1*uMainTile.xy+fract(uMainTile.zw*tFlow);
     vec2 uvN2=vWaterUv1*uDetailTile.xy+fract(uDetailTile.zw*tFlow);
     vec3 n1=texture2D(uBump1,uvN1).xyz*2.-1.;
     vec3 n2=texture2D(uBump2,uvN2).xyz*2.-1.;
     float sc1=uWaterParams.x*atten;
     float sc2=uWaterParams.y*atten*wMask.g;
     vec3 nSum=normalize(vec3(n1.xy*sc1,max(n1.z,.01))+vec3(n2.xy*sc2,max(n2.z,.01)));
     vec2 wUv=clamp(vMapUv+nSum.xy*(uWaterParams.z*(1.-wMask.r)),vec2(.002),vec2(.998));
     vec4 sampledDiffuseColor=texture2D(map,wUv,-0.25);
     diffuseColor*=sampledDiffuseColor;
     if(dancerGain>.001){
      vec2 rUv=(gl_FragCoord.xy-viewport.xy)/max(viewport.zw,vec2(1.))+nSum.xy*vec2(.022,.042);
      vec4 ghost=texture2D(dancerMap,clamp(rUv,vec2(.002),vec2(.998)));
      vec3 gRgb=ghost.rgb/max(ghost.a,.002);
      vec3 reflCol=pow(clamp(gRgb,vec3(0.),vec3(1.)),vec3(2.2))*uWaterReflTint;
      float rVis=(1.-wMask.r)*(1.-smoothstep(10.,28.,vViewDepth))*.72*dancerGain;
      diffuseColor.rgb=mix(diffuseColor.rgb,reflCol,clamp(ghost.a*rVis,0.,.76));
     }
    #endif`
   );
  }else if(waterMode==='box-pano'){
   // Exact port of Madagascar 85.shader_origin_mtlx.data & CoastalRetreat 18.shader_origin_mtlx.data
   const useSeToU3d=Boolean(water.seToU3D);
   const hasProxy=Boolean(water.hasProxy&&material.map);
   const hasEnv=Boolean(water.hasEnv&&envPano);
   frag=frag.replace(
    '#include <map_fragment>',
    `
     vec3 posOS=vStagePos-uWaterShift;
     vec3 camOS=vStageCam-uWaterShift;
     vec3 viewOS=normalize(camOS-posOS);
     ${useSeToU3d?'vec3 posRef=vec3(-posOS.x,posOS.y,posOS.z); vec3 viewRef=vec3(-viewOS.x,viewOS.y,viewOS.z);':'vec3 posRef=posOS; vec3 viewRef=viewOS;'}
     float wFall=clamp(1.-smoothstep(0.,uWaveDist.z,length(camOS-posOS)),0.,1.);
     vec2 pXZ=posRef.xz;
     vec3 nAcc=vec3(0.,0.,1.);
     ${bump1?`
      vec3 bn1=texture2D(uBump1,pXZ*uWaveTile1.xy+uWaveTile1.zw*clock).xyz*2.-1.;
      float d1=uWaveDist.x*wFall;
      nAcc=vec3(bn1.xy*d1,max(bn1.z,.01));
     `:''}
     ${bump2?`
      vec3 bn2=texture2D(uBump2,pXZ*uWaveTile2.xy+uWaveTile2.zw*clock).xyz*2.-1.;
      float d2=uWaveDist.y*wFall;
      nAcc+=vec3(bn2.xy*d2,max(bn2.z,.01));
     `:''}
     vec3 nNorm=normalize(nAcc);
     vec3 nWorld=vec3(nNorm.x,nNorm.z,nNorm.y);
     vec3 waterCol=vec3(0.);
     float waterAlpha=1.;
     float shoreMask=0.;
     ${hasEnv?`
      vec3 reflDir=reflect(-viewRef,nWorld);
      vec3 boxDir=normalize(boxProjectDir(reflDir,posRef,uProbePos,uBoxMin,uBoxMax));
      vec2 panoUv=dirToPanoUv(boxDir);
      vec3 envCol=texture2D(uEnvPano,panoUv).rgb*uEnvIntensity;
      waterCol+=envCol;
     `:''}
     ${hasProxy?`
      vec2 proxyUv=vMapUv+nWorld.xz*uWaveDist.w;
      vec4 proxyTex=texture2D(map,proxyUv,-0.25);
      shoreMask=proxyTex.a;
      ${hasEnv?'waterCol=mix(waterCol,proxyTex.rgb,proxyTex.a);':'waterCol=proxyTex.rgb; waterAlpha=proxyTex.a;'}
     `:''}
     if(dancerGain>.001){
      vec2 rUv=(gl_FragCoord.xy-viewport.xy)/max(viewport.zw,vec2(1.))+nWorld.xz*vec2(.028,.052);
      vec4 ghost=texture2D(dancerMap,clamp(rUv,vec2(.002),vec2(.998)));
      vec3 gRgb=ghost.rgb/max(ghost.a,.002);
      vec3 reflCol=pow(clamp(gRgb,vec3(0.),vec3(1.)),vec3(2.2))*uWaterReflTint;
      float fres=.28+.72*pow(1.-clamp(viewOS.y,0.,1.),3.);
      float distFade=1.-smoothstep(9.,34.,length(camOS-posOS));
      float rVis=fres*distFade*(1.-shoreMask*.85)*dancerGain;
      waterCol=mix(waterCol,reflCol,clamp(ghost.a*rVis,0.,.78));
     }
     diffuseColor=vec4(waterCol,waterAlpha);
    `
   );
  }else if(waterMode==='twilight-sea'){
   // Seamless world-space twilight sea for BeachfrontCinema (zero UV seams)
   frag=frag.replace(
    '#include <map_fragment>',
    `
     vec3 posOS=vStagePos-uWaterShift;
     vec3 camOS=vStageCam-uWaterShift;
     vec3 vDir=normalize(camOS-posOS);
     float fres=pow(1.-clamp(vDir.y,0.,1.),3.5);
     vec2 wP=posOS.xz*0.18;
     float r1=seaNoise(wP+vec2(clock*0.18,-clock*0.12));
     float r2=seaNoise(wP*2.4+vec2(-clock*0.24,clock*0.15));
     float rip=(r1*0.6+r2*0.4)-0.5;
     vec3 deepCol=vec3(0.014,0.018,0.028);
     vec3 midCol=vec3(0.028,0.033,0.045);
     vec3 horCol=vec3(0.068,0.060,0.058);
     vec3 seaCol=mix(deepCol,midCol,clamp(fres*1.2+rip*0.08,0.,1.));
     seaCol=mix(seaCol,horCol,smoothstep(0.55,1.0,fres+rip*0.05));
     diffuseColor=vec4(seaCol,1.);
    `
   );
  }else if(material.map){
   // Crisp VR mipmap bias matching source MaterialX MipmapBiasImage (-0.35)
   frag=frag.replace(
    '#include <map_fragment>',
    `#ifdef USE_MAP
     vec4 sampledDiffuseColor=texture2D(map,vMapUv,-0.35);
     diffuseColor*=sampledDiffuseColor;
    #endif`
   );
  }

  frag=frag
   .replace('#include <opaque_fragment>',`
    if(insideLens())discard;
    vec3 c0=clamp(outgoingLight,vec3(0.),vec3(.96));
    vec3 ac=2.51-2.43*c0,bc=.59*c0-.03;
    vec3 scene=(bc+sqrt(max(vec3(0.),bc*bc+.56*ac*c0)))/(2.*ac);
    ${receiveShadow?'scene=applyLuminaActorShadow(scene,vStagePos);':''}
    outgoingLight=displayLinear(scene*gain);
    ${isAdditive?'outgoingLight*=diffuseColor.a;diffuseColor.a=1.;':''}
    #include <opaque_fragment>`)
   .replace('#include <dithering_fragment>',`
    gl_FragColor.rgb+=displayNoise()*step(.0001,gain)*mix(1./1800.,1./255.,stageSDR());`);
  shader.fragmentShader=frag;
 };
 const wKey=waterMode?`-w_${waterMode}${water.seToU3D?'_u3d':''}${water.panoForwardNegZ?'_nz':''}${water.hasEnv?'_env':''}${water.hasProxy?'_prx':''}`:'';
 const fKey=flipbook?'-flip':'';
 const key=`spatial-env-${isAdditive?'add':isTransparent?'blend':'opaque'}${wKey}${fKey}${receiveShadow?'-sh':''}${material.map?'-map':''}`;
 material.customProgramCacheKey=()=>key;
 material.needsUpdate=true;
}

export function createSpatialEnvBuilder(id){
 const rig=SPATIAL_ENV_RIGS[id];
 if(!rig)throw new Error('Unknown spatial env stage: '+id);
 return async function buildSpatialEnvStage(layers,assets,signal){
  signal?.throwIfAborted?.();
  const {back,uniforms,renderer}=layers;
  const baseGrounding=createGrounding({
   id,
   left:rig.left,
   right:rig.right,
   key:rig.key,
   strength:rig.strength
  });
  let fusionEnabled=true;
  const grounding={
   uniforms:baseGrounding.uniforms,
   reset(){baseGrounding.reset();},
   apply(scene,actor,animation,motion,primary=true){
    const opt=scene?.stageState?.opticsV2?.actorFusion;
    fusionEnabled=opt!==undefined?!!opt:true;
    if(!fusionEnabled){
     animation.stageLight=null;
     return;
    }
    baseGrounding.apply(scene,actor,animation,motion,primary);
   }
  };
  const keyXZLen=Math.hypot(rig.key[0],rig.key[2])||1;
  const uCastDir={value:new T.Vector2(-rig.key[0]/keyXZLen,-rig.key[2]/keyXZLen)};
  const uCastStrength={value:rig.cast??.32};
  const uShadowAlpha={value:1};
  const uShadowFallback={value:0};
  const uShadowTint={value:new T.Vector3(...rig.shadow)};
  const uStageInv={value:new T.Matrix4()};
  Object.assign(uniforms,grounding.uniforms);

  assets.scene.position.set(0,0,0);
  assets.scene.rotation.set(0,0,0);
  assets.scene.updateMatrixWorld(true);

  const maxAniso=Math.min(8,renderer?.capabilities?.getMaxAnisotropy?.()||1);
  const replaced=new Map();
  let flipbookCapture=null;

  // Sort meshes deterministically so sky draws first (-10/-9), opaque draws normally (0),
  // and transparent/feathered backdrop layers draw strictly far-to-near (10..99).
  // Construct fresh immutable MeshBasicMaterial instances so Vulkan pipeline state is never
  // mutated on existing materials (satisfying Adreno primePipelines & test-xr-perf-guards).
  const transparentMeshes=[];
  assets.scene.traverse(obj=>{
   if(!obj.isMesh)return;
   const nodeMeta=obj.userData||{};
   const parentMeta=obj.parent?.userData||{};
   const origMats=Array.isArray(obj.material)?obj.material:[obj.material];
   const matMeta=origMats[0]?.userData||{};
   const isSky=Boolean(nodeMeta.spatialSky||parentMeta.spatialSky||matMeta.spatialSky||/sky/i.test(obj.name));
   const skyLayer=matMeta.spatialSkyLayer??0;
   const dist=Number(nodeMeta.spatialDist??parentMeta.spatialDist??0);

   if(isSky){
    obj.renderOrder=-10+skyLayer;
    obj.frustumCulled=false;
   }

   const nextMats=origMats.map(mat=>{
    if(!mat)return mat;
    const cacheKey=`${mat.uuid}|${isSky?1:0}`;
    if(replaced.has(cacheKey))return replaced.get(cacheKey);
    const mm=mat.userData||{};
    const isAdditive=mm.spatialBlend==='add';
    const water=mm.spatialWater&&typeof mm.spatialWater==='object'?mm.spatialWater:null;
    const flipbook=mm.spatialFlipbook||null;
    const isSoftOverlay=Boolean(mm.spatialSoftOverlay||flipbook);
    const isTransparent=Boolean(mat.transparent)||isAdditive||Boolean(flipbook);

    if(mat.map){
     if(!mat.map.isCompressedTexture){
      mat.map.colorSpace=flipbook?T.NoColorSpace:T.SRGBColorSpace;
     }
     mat.map.anisotropy=maxAniso;
     if(flipbook){
      mat.map.wrapS=T.ClampToEdgeWrapping;
      mat.map.wrapT=T.ClampToEdgeWrapping;
     }
     mat.map.needsUpdate=true;
    }

    // Extract extra MaterialX water textures loaded via standard PBR slots
    let bump1=null,bump2=null,envPano=null,waterMask=null;
    if(water){
     if(water.mode==='yangshuo'){
      bump1=mat.normalMap??null;
      bump2=mat.emissiveMap??null;
      waterMask=mat.aoMap??null;
     }else if(water.mode==='box-pano'){
      bump1=mat.normalMap??null;
      bump2=mat.aoMap??null;
      envPano=mat.emissiveMap??null;
     }
     for(const t of [bump1,bump2,waterMask]){
      if(!t)continue;
      if(!t.isCompressedTexture)t.colorSpace=T.NoColorSpace;
      t.wrapS=T.RepeatWrapping;
      t.wrapT=T.RepeatWrapping;
      t.anisotropy=maxAniso;
      t.needsUpdate=true;
     }
     if(envPano){
      if(!envPano.isCompressedTexture){
       envPano.colorSpace=T.SRGBColorSpace;
       envPano.generateMipmaps=false;
      }
      envPano.wrapS=T.RepeatWrapping;
      envPano.wrapT=T.ClampToEdgeWrapping;
      envPano.minFilter=T.LinearFilter;
      envPano.magFilter=T.LinearFilter;
      envPano.anisotropy=1;
      envPano.needsUpdate=true;
     }
    }

    const opts={
     name:mat.name,
     map:mat.map??null,
     color:mat.color?mat.color.clone():new T.Color(1,1,1),
     opacity:mat.opacity??1,
     transparent:isSky?isAdditive:isTransparent,
     blending:isAdditive?T.AdditiveBlending:T.NormalBlending,
     depthWrite:isSky?false:!(isTransparent||isAdditive),
     depthTest:isSky?isAdditive:true,
     side:(isSky||isTransparent||isAdditive||mat.alphaTest>0)?T.DoubleSide:mat.side,
     alphaTest:(!isSky&&isTransparent&&!isAdditive&&!isSoftOverlay&&mat.alphaTest===0)?.04:(mat.alphaTest??0),
     polygonOffset:Boolean(flipbook),
     polygonOffsetFactor:flipbook?-3:0,
     polygonOffsetUnits:flipbook?-3:0,
     toneMapped:false
    };
    const fresh=new T.MeshBasicMaterial(opts);
    fresh.userData={...mm};
    patchUnlitMaterial(fresh,uniforms,{
     isTransparent:opts.transparent,
     isAdditive,
     isSky,
     water,
     flipbook,
     uStageInv,
     bump1,
     bump2,
     envPano,
     waterMask,
     waterTint:rig.waterTint
    });
    if(flipbook&&mat.map&&!flipbookCapture){
     const box3=new T.Box3().setFromObject(obj);
     const spanX=Math.max(0.5,box3.max.x-box3.min.x);
     const spanZ=Math.max(0.5,box3.max.z-box3.min.z);
     flipbookCapture={
      threeTexture:mat.map,
      cols:flipbook.cols||4,
      rows:flipbook.rows||4,
      rate:Number(flipbook.rate??0.1),
      bounds:new Float32Array([box3.min.x,box3.min.z,1/spanX,1/spanZ])
     };
    }
    replaced.set(cacheKey,fresh);
    return fresh;
   });
   obj.material=Array.isArray(obj.material)?nextMats:nextMats[0];

   if(!isSky&&nextMats.some(m=>m&&(m.transparent||m.userData?.spatialBlend==='add'))){
    transparentMeshes.push({obj,dist});
   }
  });

  // Assign deterministic far-to-near renderOrder to transparent backdrop layers
  transparentMeshes.sort((a,b)=>b.dist-a.dist);
  const nTrans=transparentMeshes.length;
  for(let i=0;i<nTrans;i++){
   const {obj}=transparentMeshes[i];
   const mat=Array.isArray(obj.material)?obj.material[0]:obj.material;
   const boost=mat?.userData?.spatialSoftOverlay?40:10;
   obj.renderOrder=boost+Math.min(28,Math.floor((i/Math.max(1,nTrans))*28));
  }

  const shadowGeo=new T.PlaneGeometry(5.0,5.0);
  const shadowMat=new T.ShaderMaterial({
   uniforms:{...uniforms,uShadowAlpha,uShadowFallback,uShadowTint,uCastDir,uCastStrength},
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

  const stageShadowSource=flipbookCapture?{
   getFlipbook(threeRenderer,clock){
    const glTex=threeRenderer?.properties?.get(flipbookCapture.threeTexture)?.__webglTexture??null;
    if(!glTex)return null;
    return {
     texture:glTex,
     params:new Float32Array([flipbookCapture.cols,flipbookCapture.rows,flipbookCapture.rate,clock||0]),
     bounds:flipbookCapture.bounds,
     stageInv:new Float32Array(uStageInv.value.elements)
    };
   }
  }:null;

  return {
   grounding,
   stageShadowSource,
   onActorShadowActive(active){
    if(active)shadowMesh.visible=false;
    else shadowMesh.visible=fusionEnabled&&uShadowAlpha.value>0.5&&back.visible;
   },
   eye(){},
   update(state,scene,blend){
    grounding.reset();
    const reveal=state?.reveal??1;
    back.visible=reveal>.001;
    back.updateMatrixWorld(false);
    uStageInv.value.copy(back.matrixWorld).invert();
    uniforms.gain.value*=reveal;
    const additive=blend==='additive';
    const optFusion=state?.opticsV2?.actorFusion;
    fusionEnabled=optFusion!==undefined?!!optFusion:true;
    const dynamicShadowActive=(uniforms.uActorShadowEnabled?.value??0)>0.5;
    shadowMesh.visible=fusionEnabled&&!additive&&!dynamicShadowActive&&reveal>.001;
    uShadowAlpha.value=(fusionEnabled&&!additive&&!dynamicShadowActive)?1:0;
    const hasRuntime=Array.isArray(scene?.motions);
    uShadowFallback.value=(!fusionEnabled||dynamicShadowActive||hasRuntime||additive)?0:Math.min(1,reveal);
    shadowMesh.position.set(uniforms.base.value.x,.004,uniforms.base.value.y);
   },
   dispose(){
    shadowMesh.removeFromParent();
    shadowGeo.dispose();
    shadowMat.dispose();
   }
  };
 };
}
