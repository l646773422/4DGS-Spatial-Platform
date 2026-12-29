import * as T from '../../../vendor/three/build/three.module.min.js';
import {CUBE_FACES,cubemapFaceSizes,loadCubemapFaceBytes,loadEnvironmentCatalog} from '../vr-environment.js';
import {upload} from './assets.js';
import {displayGLSL} from './display.js';
import {createGrounding,groundingGLSL} from './grounding.js';
import {lensGLSL} from './lens.js';
import {shadowGLSL,shadowReceiver} from './sun-shadow.js';
import {windGLSL} from './wind-field.js';

const DEFAULT_CUBEMAP='grasslands-sunset';
const BLADE_TUFTS=2000;
const BLADES_PER_TUFT=6;
const BLADE_COUNT=BLADE_TUFTS*BLADES_PER_TUFT;
const GRASS_INNER_R=0.25;
const GRASS_OUTER_R=9.5;

// Per-environment lighting & meadow tuning in stage-local coordinates (after yawOffset).
// Sun directions point FROM origin TOWARD the sun in stage-local space.
const MEADOW_PRESETS=Object.freeze({
 'grasslands-sunset':{
  sunDir:[0.28,0.16,-0.95],
  sunColor:[1.42,0.78,0.32],
  hazeColor:[0.62,0.46,0.32],
  hazeStrength:0.20,
  rimLeft:[0.42,0.52,0.78],
  rimRight:[1.0,0.62,0.26],
  grassHeight:1.0,
  dryMix:0.38,
  windScale:1.0,
  shadowReach:6.5,
 },
 'lilienstein':{
  sunDir:[-0.86,0.48,0.02],
  sunColor:[1.18,1.06,0.86],
  hazeColor:[0.46,0.58,0.72],
  hazeStrength:0.16,
  rimLeft:[0.48,0.74,0.96],
  rimRight:[1.0,0.90,0.68],
  grassHeight:1.05,
  dryMix:0.18,
  windScale:0.9,
  shadowReach:5.0,
 },
 'alps-peak':{
  sunDir:[-0.36,0.56,-0.74],
  sunColor:[1.12,1.04,0.92],
  hazeColor:[0.48,0.62,0.78],
  hazeStrength:0.20,
  rimLeft:[0.44,0.68,0.98],
  rimRight:[0.98,0.92,0.78],
  grassHeight:0.92,
  dryMix:0.24,
  windScale:0.85,
  shadowReach:5.0,
 },
 'sunset-lake':{
  sunDir:[-0.72,0.15,-0.68],
  sunColor:[1.38,0.68,0.24],
  hazeColor:[0.58,0.38,0.24],
  hazeStrength:0.26,
  rimLeft:[0.32,0.46,0.76],
  rimRight:[1.0,0.58,0.22],
  grassHeight:0.78,
  dryMix:0.65,
  windScale:1.05,
  shadowReach:6.8,
 },
 'snow-sunrise':{
  sunDir:[-0.64,0.16,-0.75],
  sunColor:[1.24,0.76,0.36],
  hazeColor:[0.46,0.54,0.68],
  hazeStrength:0.16,
  rimLeft:[0.38,0.60,0.92],
  rimRight:[1.0,0.66,0.32],
  grassHeight:0.0,
  dryMix:0.75,
  windScale:0.7,
  shadowReach:6.5,
 },
});

function normalizeVec3(v){
 const len=Math.hypot(v[0],v[1],v[2])||1;
 return [v[0]/len,v[1]/len,v[2]/len];
}

// Deterministic mulberry32 PRNG so meadow clump layout never jitters across reloads.
function createRng(seed){
 let s=seed>>>0;
 return ()=>{
  s=(s+0x6D2B79F5)>>>0;
  let t=Math.imul(s^(s>>>15),1|s);
  t=(t+Math.imul(t^(t>>>7),61|t))^t;
  return ((t^(t>>>14))>>>0)/4294967296;
 };
}

async function loadCube(renderer,env,size,signal){
 const faces=[],cube=new T.CubeTexture(faces);
 cube.name=env.name||env.id;
 cube.userData.faceSize=size;
 cube.colorSpace=T.SRGBColorSpace;
 cube.generateMipmaps=true;
 cube.minFilter=T.LinearMipmapLinearFilter;
 cube.magFilter=T.LinearFilter;
 cube.anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy()||1);
 try{
  for(const face of CUBE_FACES){
   const bytes=await loadCubemapFaceBytes(env,face,signal);
   signal?.throwIfAborted();
   const options=size===env.resources.faces[face].size?{}:{resizeWidth:size,resizeHeight:size,resizeQuality:'high'};
   faces.push(await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}),options));
   signal?.throwIfAborted();
  }
  cube.needsUpdate=true;
  await upload(renderer,signal,()=>renderer.initTexture(cube));
  signal?.throwIfAborted();
  return cube;
 }catch(error){
  cube.dispose();
  throw error;
 }finally{
  for(const face of faces)face.close();
 }
}

// Build a single-draw-call instanced geometry of 12,000 fine splayed 3D grass
// blades (60k tris total) clustered in organic meadow tufts over R = 0.25m..9.5m.
function createGrassGeometry(heightScale){
 const geom=new T.InstancedBufferGeometry();
 // 4 vertical levels: 3 quad segments + 1 pointed tip triangle (7 verts, 5 tris).
 // position = (side in [-1..1], t in [0..1], 0)
 const verts=new Float32Array([
  -1,0.00,0,  1,0.00,0,
  -1,0.34,0,  1,0.34,0,
  -1,0.68,0,  1,0.68,0,
   0,1.00,0,
 ]);
 const indices=[
  0,1,2, 1,3,2,
  2,3,4, 3,5,4,
  4,5,6,
 ];
 geom.setAttribute('position',new T.BufferAttribute(verts,3));
 geom.setIndex(indices);

 const origins=new Float32Array(BLADE_COUNT*4);
 const styles=new Float32Array(BLADE_COUNT*4);
 const rng=createRng(0x4D454144);
 const golden=Math.PI*(3-Math.sqrt(5));

 let k=0;
 for(let t=0;t<BLADE_TUFTS;t++){
  const u=(t+0.5)/BLADE_TUFTS;
  // Importance-sampled radius: lush continuous meadow density around dancer & foreground
  // (0.25m..5.5m), tapering organically out to 9.5m into the 20K photographic grass.
  let r;
  if(u<0.09){
   r=GRASS_INNER_R+(1.0-GRASS_INNER_R)*Math.sqrt(u/0.09);
  }else if(u<0.74){
   r=1.0+(5.4-1.0)*Math.pow((u-0.09)/0.65,0.76);
  }else{
   r=5.4+(GRASS_OUTER_R-5.4)*Math.pow((u-0.74)/0.26,0.90);
  }
  const theta=t*golden+(rng()-0.5)*0.26;
  const cx=Math.cos(theta)*r;
  const cz=Math.sin(theta)*r;

  // Inner clearing stays ankle-low so dancer's shoes & contact shadow stay clean;
  // outer rim tapers smoothly to 0 so there is zero hard circular grass cutoff.
  const innerEnv=T.MathUtils.smoothstep(r,GRASS_INNER_R,1.25);
  const outerEnv=1-T.MathUtils.smoothstep(6.2,GRASS_OUTER_R,r);
  const clumpHeight=(0.065+0.165*innerEnv)*(0.72+0.56*rng())*outerEnv*heightScale;
  const clumpDry=Math.pow(rng(),1.5);

  for(let b=0;b<BLADES_PER_TUFT;b++){
   const spread=(0.012+0.055*rng())*(0.60+0.50*innerEnv);
   const ba=(b/BLADES_PER_TUFT)*Math.PI*2+(rng()-0.5)*0.65;
   const bx=cx+Math.cos(ba)*spread;
   const bz=cz+Math.sin(ba)*spread;
   // Occasional taller seed-stalk blade breaks silhouette monotony naturally.
   const stalk=rng()>0.88?1.32:1.0;
   const h=Math.max(0.025,clumpHeight*(0.72+0.48*rng())*stalk);
   // Fine natural grass width near camera, widening slightly in far ring to prevent aliasing.
   const distWidth=1+0.75*T.MathUtils.smoothstep(3.2,8.8,r);
   const w=(0.0068+0.0062*rng())*distWidth;

   origins[k*4]=bx;
   origins[k*4+1]=bz;
   origins[k*4+2]=h;
   origins[k*4+3]=w;

   styles[k*4]=ba+(rng()-0.5)*0.7;
   // Natural outward splay/arch (0.45..1.10) avoids stiff vertical spikes.
   styles[k*4+1]=0.45+0.65*rng();
   styles[k*4+2]=rng()*Math.PI*2;
   styles[k*4+3]=Math.min(1,Math.max(0,clumpDry+(rng()-0.5)*0.30));
   k++;
  }
 }
 geom.setAttribute('aOrigin',new T.InstancedBufferAttribute(origins,4));
 geom.setAttribute('aStyle',new T.InstancedBufferAttribute(styles,4));
 geom.instanceCount=BLADE_COUNT;
 geom.boundingSphere=new T.Sphere(new T.Vector3(0,0.4,0),GRASS_OUTER_R+1.0);
 return geom;
}

const sceneLightGLSL=`
 // Invert the ACES Filmic curve baked into the 16K/20K cubemap faces so
 // HDR bloom and direct SDR output share linear radiance.
 vec3 sceneLight(vec3 c){
  vec3 cc=clamp(c,vec3(0.),vec3(0.996));
  vec3 a=2.51-2.43*cc,b=.59*cc-.03;
  return max(vec3(0.),(b+sqrt(max(vec3(0.),b*b+.56*a*cc)))/(2.*a));
 }
`;

const panoramaVertexShader=`
 uniform mat4 inverseProjection,stageInverse;
 varying vec3 localRay;
 void main(){
  vec4 q=inverseProjection*vec4(position.xy,1.,1.);
  localRay=mat3(stageInverse)*transpose(mat3(viewMatrix))*q.xyz;
  gl_Position=vec4(position.xy,1.,1.);
 }`;

const panoramaFragmentShader=lensGLSL+displayGLSL+groundingGLSL+shadowGLSL+sceneLightGLSL+`
 varying vec3 localRay;
 uniform mat4 stageInverse,projectionMatrix;
 uniform samplerCube landscape;
 uniform vec2 turn;
 uniform vec3 uSunDir,uHazeColor;
 uniform float gain,tripodHeight,exposure,uHazeStrength,uBowlRadius,uBowlBlend;

 // Polynomial smooth-min blends the flat y=0 floor seamlessly into the enclosing
 // spherical dome so ray elevation stays strictly monotonic with zero pinch seam.
 float smin(float a,float b,float k){
  float h=clamp(.5+.5*(b-a)/k,0.,1.);
  return mix(b,a,h)-k*h*(1.-h);
 }

 void main(){
  if(insideLens())discard;
  vec3 eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  vec3 d=normalize(localRay);
  vec3 tripod=vec3(0.,tripodHeight,0.);

  // Intersect enclosing dome sphere centered at tripod.
  vec3 oc=eye-tripod;
  float b=dot(oc,d);
  float cEq=dot(oc,oc)-uBowlRadius*uBowlRadius;
  float tDome=-b+sqrt(max(0.,b*b-cEq));

  // Intersect flat floor y=0 for downward rays and smooth-min into a gentle bowl.
  float tFloor=(d.y<-.0005&&eye.y>.02)?(-eye.y/d.y):1e5;
  float tBowl=smin(tFloor,tDome,uBowlBlend);
  vec3 bowlHit=eye+tBowl*d;
  vec3 ray=normalize(bowlHit-tripod);
  ray.xz=mat2(turn.x,turn.y,-turn.y,turn.x)*ray.xz;

  vec3 c=sceneLight(texture(landscape,ray,-.35).rgb)*exposure;

  // Subtle atmospheric horizon mist softens the far meadow transition.
  float farDist=length(bowlHit.xz);
  float haze=uHazeStrength*smoothstep(14.,38.,farDist)*exp(-max(0.,d.y)*11.);
  c=mix(c,uHazeColor*exposure,haze);

  gl_FragDepth=1.;
  if(d.y<-.002&&eye.y>.02){
   float z=eye.y/localRay.y;
   gl_FragDepth=clamp(.5-.5*(projectionMatrix[2].z+projectionMatrix[3].z/z),0.,1.);
   vec3 floorHit=eye+(-eye.y/d.y)*d;
   float shade=actorShade(floorHit,uSunDir,6.2)*(1.-smoothstep(6.,14.,length(floorHit.xz)));
   c*=(1.-.54*shade);
   c=groundDancer(c,floorHit.xz);
  }
  gl_FragColor=vec4(displayRGB(c*gain),1.);
 }`;

const grassVertexShader=windGLSL+sceneLightGLSL+`
 attribute vec4 aOrigin;
 attribute vec4 aStyle;
 uniform samplerCube landscape;
 uniform vec2 turn;
 uniform vec4 uContactBody;
 uniform float clock,tripodHeight,exposure,uWindScale,uMeadowReveal;
 varying float vTip,vSide,vDry,vDist;
 varying vec3 vWorldPos,vNormal,vGroundRad,vSkyRad;

 void main(){
  vec2 rootXZ=aOrigin.xy;
  float h=aOrigin.z*uMeadowReveal;
  float w=aOrigin.w;
  float side=position.x;
  float t=position.y;
  float yaw=aStyle.x;
  float lean=aStyle.y;
  float phase=aStyle.z;
  float dry=aStyle.w;

  // Blade local frame on XZ plane.
  vec2 fwd=vec2(cos(yaw),sin(yaw));
  vec2 right=vec2(-fwd.y,fwd.x);

  // Taper width to a natural sharp tip.
  float halfW=w*0.5*pow(max(0.,1.-t),0.72);
  float bendAmt=h*lean*t*t;

  // Multi-frequency breeze + subtle flutter + gentle parting near the dancer's feet.
  float wField=wave(rootXZ,clock)*uWindScale;
  float flutter=0.016*sin(clock*3.4+phase+t*2.2)*uWindScale;
  vec2 windXZ=vec2(0.085,0.048)*wField+fwd*flutter;

  vec2 fromBody=rootXZ-uContactBody.xy;
  float bodyDist=length(fromBody);
  vec2 partDir=bodyDist>0.01?(fromBody/bodyDist):fwd;
  float partAmt=uContactBody.w*(1.-smoothstep(0.18,0.68,bodyDist))*0.14;

  vec2 dispXZ=fwd*bendAmt+(windXZ+partDir*partAmt)*(t*t);
  float droopY=0.22*dot(dispXZ,dispXZ)/max(0.08,h);

  vec3 localPos=vec3(
   rootXZ.x+right.x*(side*halfW)+dispXZ.x,
   max(0.,h*t-droopY),
   rootXZ.y+right.y*(side*halfW)+dispXZ.y
  );

  // Analytical curved blade normal with V-fold cross-section for sunlight catch.
  vec3 tangentY=normalize(vec3(2.*dispXZ.x,max(0.08,h),2.*dispXZ.y));
  vec3 bladeFace=normalize(cross(vec3(right.x,0.,right.y),tangentY));
  vec3 n=normalize(bladeFace+vec3(right.x,0.,right.y)*(side*0.36)+vec3(0.,0.28,0.));

  // Sample blurred panorama cubemap under the blade root AND mid-field meadow
  // so foreground blades over bare soil patches stay lushly harmonized with the grass.
  vec3 gRay=normalize(vec3(rootXZ.x,-tripodHeight,rootXZ.y));
  gRay.xz=mat2(turn.x,turn.y,-turn.y,turn.x)*gRay.xz;
  vec3 midRay=normalize(vec3(rootXZ.x,-0.36*tripodHeight,rootXZ.y));
  midRay.xz=mat2(turn.x,turn.y,-turn.y,turn.x)*midRay.xz;
  vec3 localGround=sceneLight(textureLod(landscape,gRay,4.8).rgb)*exposure;
  vec3 midGround=sceneLight(textureLod(landscape,midRay,5.4).rgb)*exposure;
  vGroundRad=mix(localGround,max(localGround,midGround),0.55);
  vSkyRad=sceneLight(textureLod(landscape,vec3(0.,1.,0.),6.0).rgb)*exposure;

  vTip=t;
  vSide=side;
  vDry=dry;
  vDist=length(rootXZ);
  vWorldPos=localPos;
  vNormal=n;

  gl_Position=projectionMatrix*modelViewMatrix*vec4(localPos,1.);
 }`;

const grassFragmentShader=lensGLSL+displayGLSL+groundingGLSL+shadowGLSL+`
 uniform mat4 stageInverse;
 uniform vec3 uSunDir,uSunColor,uHazeColor;
 uniform float gain,exposure,uDryMix,uHazeStrength;
 varying float vTip,vSide,vDry,vDist;
 varying vec3 vWorldPos,vNormal,vGroundRad,vSkyRad;

 void main(){
  if(insideLens())discard;
  vec3 eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  vec3 V=normalize(eye-vWorldPos);
  vec3 N=normalize(gl_FrontFacing?vNormal:-vNormal);

  // Root-to-tip photographic color ramp anchored to the underlying panorama pixel.
  float ao=mix(0.66,1.38,pow(vTip,0.62));
  vec3 dryTint=mix(vec3(1.0),vec3(1.28,1.08,0.68),vDry*uDryMix*smoothstep(0.18,0.95,vTip));
  vec3 base=vGroundRad*ao*dryTint;

  // Subtle central rib crease adds crisp micro-contrast at close range.
  base*=(0.94+0.09*(1.-abs(vSide)));

  float shade=actorShade(vWorldPos,uSunDir,5.5);
  float lit=1.-0.68*shade;

  // Wrap diffuse + golden backlit translucent rim glow + grazing sun sheen.
  float wrap=clamp((dot(N,uSunDir)+0.52)/1.52,0.,1.);
  float back=pow(max(0.,dot(-V,uSunDir)),2.6);
  float sss=(0.28+0.88*back)*smoothstep(0.20,0.96,vTip);
  vec3 H=normalize(V+uSunDir);
  float spec=pow(max(0.,dot(N,H)),20.)*0.18*vTip;

  vec3 c=base*(0.82+0.34*wrap*lit);
  c+=base*uSunColor*(0.62*sss+spec)*lit;
  c+=vSkyRad*0.055*vTip*max(0.,N.y);

  // Match panorama ground shadow near the feet while softening slightly up the blade.
  vec3 grounded=groundDancer(c,vWorldPos.xz);
  c=mix(grounded,c,0.35*vTip);

  // Outer perimeter harmonizes directly into the photographic ground radiance.
  float blendOut=smoothstep(6.2,9.4,vDist);
  c=mix(c,vGroundRad*(1.-0.45*shade),blendOut*0.55);

  gl_FragColor=vec4(displayRGB(c*gain),1.);
 }`;

export async function buildPanoramaMeadow({back,uniforms,renderer,ownTexture},assets={},signal){
 const envId=assets.cubemap||DEFAULT_CUBEMAP;
 const env=(await loadEnvironmentCatalog(signal)).find(item=>item.id===envId);
 if(env?.kind!=='cubemap'||env.ground!=='grounded'){
  throw Error(`Missing grounded cubemap environment: ${envId}`);
 }
 const {primarySize,fallbackSize}=cubemapFaceSizes(env,renderer.capabilities.maxCubemapSize);
 let cube;
 try{
  cube=await loadCube(renderer,env,primarySize,signal);
 }catch(error){
  if(signal?.aborted||!fallbackSize)throw error;
  cube=await loadCube(renderer,env,fallbackSize,signal);
 }
 ownTexture?.(cube);
 signal?.throwIfAborted();
 if(assets.ledger){
  assets.ledger.downloadBytes=Object.values(env.resources.faces).reduce((n,f)=>n+f.bytes,0);
 }

 const preset=MEADOW_PRESETS[envId]||MEADOW_PRESETS[DEFAULT_CUBEMAP];
 const sunDir=normalizeVec3(preset.sunDir);
 const stageId=assets.entry?.id||'panorama-meadow';
 const grounding=createGrounding({
  id:stageId,
  left:preset.rimLeft,
  right:preset.rimRight,
  key:sunDir,
  strength:.82,
 });
 const shadow=shadowReceiver(uniforms,sunDir);

 uniforms.viewport??={value:new T.Vector4(0,0,1,1)};
 uniforms.inverseProjection??={value:new T.Matrix4()};
 uniforms.radius??={value:0};
 uniforms.center??={value:new T.Vector3()};
 uniforms.axis??={value:new T.Vector3(0,0,1)};
 uniforms.clock??={value:0};
 uniforms.gain??={value:1};

 Object.assign(uniforms,grounding.uniforms,{
  stageInverse:{value:new T.Matrix4()},
  landscape:{value:cube},
  turn:{value:new T.Vector2(Math.cos(env.yawOffset),Math.sin(env.yawOffset))},
  tripodHeight:{value:env.tripodHeight},
  exposure:{value:env.exposure},
  uSunDir:{value:new T.Vector3(...sunDir)},
  uSunColor:{value:new T.Vector3(...preset.sunColor)},
  uHazeColor:{value:new T.Vector3(...preset.hazeColor)},
  uHazeStrength:{value:preset.hazeStrength},
  uDryMix:{value:preset.dryMix},
  uWindScale:{value:preset.windScale},
  uMeadowReveal:{value:1},
  uBowlRadius:{value:38.0},
  uBowlBlend:{value:22.0},
 });

 const skyGeom=new T.BufferGeometry();
 skyGeom.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
 const skyMat=new T.ShaderMaterial({
  uniforms,
  vertexShader:panoramaVertexShader,
  fragmentShader:panoramaFragmentShader,
 });
 const sky=new T.Mesh(skyGeom,skyMat);
 sky.frustumCulled=false;
 sky.name='Panorama Meadow Sky';
 sky.renderOrder=-1;
 back.add(sky);

 let grass=null;
 if(preset.grassHeight>0.01){
  const grassGeom=createGrassGeometry(preset.grassHeight);
  const grassMat=new T.ShaderMaterial({
   uniforms,
   vertexShader:grassVertexShader,
   fragmentShader:grassFragmentShader,
   side:T.DoubleSide,
  });
  grass=new T.Mesh(grassGeom,grassMat);
  grass.frustumCulled=false;
  grass.name='Meadow Foreground Grass';
  grass.renderOrder=0;
  back.add(grass);
 }

 return {
  grounding,
  shadow,
  update(state,{stageRoot}){
   grounding.reset();
   if(stageRoot?.matrix)uniforms.stageInverse.value.fromArray(stageRoot.matrix).invert();
   else uniforms.stageInverse.value.identity();
   const rev=state.reveal??1;
   back.visible=rev>.001;
   uniforms.uMeadowReveal.value=Math.min(1,Math.max(0.001,rev));
   uniforms.gain.value*=rev;
   if(grass)grass.visible=rev>.001;
  },
 };
}
