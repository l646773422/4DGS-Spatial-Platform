import * as T from '../../../vendor/three/build/three.module.min.js';
import {CUBE_FACES,cubemapFaceSizes,loadCubemapFaceBytes,loadEnvironmentCatalog} from '../vr-environment.js';
import {upload} from './assets.js';
import {displayGLSL} from './display.js';
import {createGrounding,groundingGLSL} from './grounding.js';
import {lensGLSL} from './lens.js';

async function loadCube(renderer,env,size,signal){
 const faces=[],cube=new T.CubeTexture(faces);
 cube.name='Snow Sunrise';cube.userData.faceSize=size;
 cube.colorSpace=T.SRGBColorSpace;
 cube.anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy()||1);
 try{
  for(const face of CUBE_FACES){
   const bytes=await loadCubemapFaceBytes(env,face,signal);
   signal.throwIfAborted();
   const options=size===env.resources.faces[face].size?{}:{resizeWidth:size,resizeHeight:size,resizeQuality:'high'};
   faces.push(await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}),options));
   signal.throwIfAborted();
  }
  cube.needsUpdate=true;
  await upload(renderer,signal,()=>renderer.initTexture(cube));
  signal.throwIfAborted();
  return cube;
 }catch(error){
  cube.dispose();
  throw error;
 }finally{
  // Keep dimensions for the resource ledger after releasing decoded pixels.
  for(const face of faces)face.close();
 }
}

const vertexShader=`
 uniform mat4 inverseProjection,stageInverse;
 varying vec3 localRay;
 void main(){
  vec4 q=inverseProjection*vec4(position.xy,1.,1.);
  localRay=mat3(stageInverse)*transpose(mat3(viewMatrix))*q.xyz;
  gl_Position=vec4(position.xy,1.,1.);
 }`;

const fragmentShader=lensGLSL+displayGLSL+groundingGLSL+`
 varying vec3 localRay;
 uniform mat4 stageInverse,projectionMatrix;
 uniform samplerCube landscape;
 uniform vec2 turn;
 uniform float gain,tripodHeight,exposure;

 // The photograph already has a display curve. Undo the stage's ACES fit
 // once in linear RGB, so the HDR composite and Direct use the same exposure.
 vec3 sceneLight(vec3 c){
  vec3 a=2.51-2.43*c,b=.59*c-.03;
  return (b+sqrt(b*b+.56*a*c))/(2.*a);
 }
 void main(){
  vec3 eye=(stageInverse*vec4(cameraPosition,1.)).xyz;
  vec3 d=normalize(localRay);
  float distance=-eye.y/min(d.y,-.002);
  vec3 hit=eye+distance*d;
  float floorWeight=(1.-smoothstep(-.035,-.003,d.y))*step(.02,eye.y);
  float weight=floorWeight*(1.-smoothstep(5.5,24.,length(hit.xz)));
  vec3 ray=mix(d,normalize(hit-vec3(0.,tripodHeight,0.)),weight);
  ray.xz=mat2(turn.x,turn.y,-turn.y,turn.x)*ray.xz;
  vec3 c=sceneLight(texture(landscape,ray,-.35).rgb)*exposure;
  if(insideLens())discard;
  gl_FragDepth=1.;
  if(d.y<-.002&&eye.y>.02){
   // localRay has view-space z = -1 before rotation. Intersect the same
   // y=0 plane for depth and contact without another draw or a finite deck.
   float z=eye.y/localRay.y;
   gl_FragDepth=clamp(.5-.5*(projectionMatrix[2].z+projectionMatrix[3].z/z),0.,1.);
   c=groundDancer(c,hit.xz);
  }
  gl_FragColor=vec4(displayRGB(c*gain),1.);
 }`;

export async function buildSnowSunrise({back,uniforms,renderer,ownTexture},assets,signal){
 const env=(await loadEnvironmentCatalog(signal)).find(item=>item.id===assets.cubemap);
 if(env?.kind!=='cubemap'||env.ground!=='grounded')throw Error('Missing grounded snow environment');
 const {primarySize,fallbackSize}=cubemapFaceSizes(env,renderer.capabilities.maxCubemapSize);
 let cube;
 try{
  cube=await loadCube(renderer,env,primarySize,signal);
 }catch(error){
  if(signal.aborted||!fallbackSize)throw error;
  cube=await loadCube(renderer,env,fallbackSize,signal);
 }
 ownTexture(cube);
 signal.throwIfAborted();
 assets.ledger.downloadBytes=Object.values(env.resources.faces).reduce((n,f)=>n+f.bytes,0);
 const grounding=createGrounding({id:assets.entry.id,left:[0,0,0],right:[0,0,0],strength:.72});
 Object.assign(uniforms,grounding.uniforms,{
  stageInverse:{value:new T.Matrix4()},landscape:{value:cube},
  turn:{value:new T.Vector2(Math.cos(env.yawOffset),Math.sin(env.yawOffset))},
  tripodHeight:{value:env.tripodHeight},exposure:{value:env.exposure}
 });
 const geometry=new T.BufferGeometry();
 geometry.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
 const sky=new T.Mesh(geometry,new T.ShaderMaterial({uniforms,vertexShader,fragmentShader}));
 sky.frustumCulled=false;sky.name='Grounded snow';sky.renderOrder=-1;
 back.add(sky);
 return {grounding,update(state,{stageRoot}){
  grounding.reset();
  uniforms.stageInverse.value.fromArray(stageRoot.matrix).invert();
  back.visible=state.reveal>.001;
  uniforms.gain.value*=state.reveal;
 }};
}
