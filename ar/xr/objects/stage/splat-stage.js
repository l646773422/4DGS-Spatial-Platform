import * as T from '../../../vendor/three/build/three.module.min.js';
import {identity,multiply} from '../../../spatial/math.js';
import {upload} from './assets.js';
import {displayGLSL} from './display.js';
import {createGrounding} from './grounding.js';
import {lensGLSL} from './lens.js';
import {StaticSplatRenderer} from './static-splat-renderer.js';

const SPLAT_SCENE_URL=new URL('../../../content/stages/splat-stage/premiere/scene.4dv',import.meta.url);

// Horizon-aware sunlit garden sky + shaded earth backdrop behind the 3DGS world.
// Eliminates sky-blue pinholes below the horizon while filling open sky seamlessly.
const backdropVertexShader=`
 uniform mat4 inverseProjection,stageInverse;
 varying vec3 localRay;
 void main(){
  vec4 q=inverseProjection*vec4(position.xy,1.,1.);
  localRay=mat3(stageInverse)*transpose(mat3(viewMatrix))*q.xyz;
  gl_Position=vec4(position.xy,1.,1.);
 }`;

const backdropFragmentShader=lensGLSL+displayGLSL+`
 varying vec3 localRay;
 uniform float gain;
 void main(){
  if(insideLens())discard;
  vec3 d=normalize(localRay);
  vec3 sunDir=normalize(vec3(-0.48,0.44,-0.76));
  float up=clamp(d.y,0.,1.);
  vec3 skyHorizon=vec3(0.56,0.72,0.88);
  vec3 skyZenith=vec3(0.18,0.38,0.68);
  vec3 sky=mix(skyHorizon,skyZenith,pow(up,0.58));
  float sunAmt=max(0.,dot(d,sunDir));
  sky+=vec3(0.52,0.44,0.28)*pow(sunAmt,12.)+vec3(0.16,0.13,0.08)*pow(sunAmt,3.);
  vec3 earthHorizon=vec3(0.055,0.085,0.042);
  vec3 earthNadir=vec3(0.024,0.038,0.020);
  vec3 earth=mix(earthHorizon,earthNadir,clamp(-d.y*2.4,0.,1.));
  float above=smoothstep(-0.04,0.07,d.y);
  vec3 col=mix(earth,sky,above);
  gl_FragColor=vec4(displayRGB(col*gain),1.);
 }`;

// Subtle grounded contact shadow disc on y = 0.002 in Pass A.
const passAShadowVertexShader=`
 varying vec2 vXZ;
 void main(){
  vec4 localPos=vec4(position,1.);
  vXZ=localPos.xz;
  gl_Position=projectionMatrix*modelViewMatrix*localPos;
 }`;

const passAShadowFragmentShader=lensGLSL+`
 varying vec2 vXZ;
 uniform vec4 uContactBody;
 uniform vec3 uContactLeft,uContactRight;
 uniform float uShadowReveal;
 float footWeight(vec2 p,vec3 foot){
  if(foot.z<=0.)return 0.;
  vec2 d=(p-foot.xy)*uContactBody.z;
  vec2 q=d*mix(vec2(10.,8.),vec2(21.,13.),foot.z);
  return foot.z*exp2(-dot(q,q));
 }
 void main(){
  if(insideLens())discard;
  float cov=uContactBody.w*uShadowReveal;
  if(cov<=0.001)discard;
  vec2 q=(vXZ-uContactBody.xy)*uContactBody.z;
  float r2=dot(q,q);
  if(r2>1.)discard;
  vec2 d=q*vec2(4.4,5.8);
  float body=exp2(-dot(d,d));
  float foot=max(footWeight(vXZ,uContactLeft),footWeight(vXZ,uContactRight));
  float shade=(1.-(1.-0.38*body)*(1.-0.58*foot))*cov*(1.-smoothstep(0.65,1.,r2));
  if(shade<0.003)discard;
  gl_FragColor=vec4(0.02,0.03,0.018,shade);
 }`;

// Native WebGL2 contact-shadow quad rendered right after the 3DGS stage splats
// (and before the 4DGS dancer) so the shadow grounds the dancer directly onto the 3DGS floor.
const nativeShadowVS=`#version 300 es
precision highp float;
uniform mat4 uVP;
uniform vec2 uCenter;
uniform float uRadius;
out vec2 vXZ;
void main(){
 vec2 c=vec2((gl_VertexID&1)==0?-1.:1.,(gl_VertexID&2)==0?-1.:1.);
 vec2 xz=uCenter+c*uRadius;
 vXZ=xz;
 gl_Position=uVP*vec4(xz.x,0.002,xz.y,1.);
}`;

const nativeShadowFS=`#version 300 es
precision mediump float;
in vec2 vXZ;
uniform vec4 uContactBody;
uniform vec3 uContactLeft,uContactRight;
uniform float uShadowReveal;
out vec4 outColor;
float footWeight(vec2 p,vec3 foot){
 if(foot.z<=0.)return 0.;
 vec2 d=(p-foot.xy)*uContactBody.z;
 vec2 q=d*mix(vec2(10.,8.),vec2(21.,13.),foot.z);
 return foot.z*exp2(-dot(q,q));
}
void main(){
 float cov=uContactBody.w*uShadowReveal;
 if(cov<=0.001)discard;
 vec2 q=(vXZ-uContactBody.xy)*uContactBody.z;
 float r2=dot(q,q);
 if(r2>1.)discard;
 vec2 d=q*vec2(4.4,5.8);
 float body=exp2(-dot(d,d));
 float foot=max(footWeight(vXZ,uContactLeft),footWeight(vXZ,uContactRight));
 float shade=(1.-(1.-0.40*body)*(1.-0.60*foot))*cov*(1.-smoothstep(0.65,1.,r2));
 if(shade<0.003)discard;
 outColor=vec4(vec3(0.02,0.03,0.018)*shade,shade);
}`;

function createNativeShadowPass(gl){
 const program=gl.createProgram();
 for(const [type,src] of [[gl.VERTEX_SHADER,nativeShadowVS],[gl.FRAGMENT_SHADER,nativeShadowFS]]){
  const sh=gl.createShader(type);
  gl.shaderSource(sh,src);
  gl.compileShader(sh);
  if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS)){
   const log=gl.getShaderInfoLog(sh);
   gl.deleteShader(sh);gl.deleteProgram(program);
   throw new Error(`Splat contact shadow compile failed: ${log}`);
  }
  gl.attachShader(program,sh);
  gl.deleteShader(sh);
 }
 gl.linkProgram(program);
 if(!gl.getProgramParameter(program,gl.LINK_STATUS)){
  const log=gl.getProgramInfoLog(program);
  gl.deleteProgram(program);
  throw new Error(`Splat contact shadow link failed: ${log}`);
 }
 const vao=gl.createVertexArray();
 const u={
  uVP:gl.getUniformLocation(program,'uVP'),
  uCenter:gl.getUniformLocation(program,'uCenter'),
  uRadius:gl.getUniformLocation(program,'uRadius'),
  uContactBody:gl.getUniformLocation(program,'uContactBody'),
  uContactLeft:gl.getUniformLocation(program,'uContactLeft'),
  uContactRight:gl.getUniformLocation(program,'uContactRight'),
  uShadowReveal:gl.getUniformLocation(program,'uShadowReveal'),
 };
 return {
  draw(projection,viewMatrix,stageMatrix,groundingUniforms,reveal){
   const body=groundingUniforms.uContactBody.value;
   if(!(body[3]*reveal>0.001)||!(body[2]>0))return;
   const vp=multiply(projection,multiply(viewMatrix,stageMatrix));
   const radius=Math.max(0.9,1.15/body[2]);
   gl.enable(gl.DEPTH_TEST);
   gl.depthFunc(gl.LESS);
   gl.depthMask(false);
   gl.disable(gl.CULL_FACE);
   gl.enable(gl.BLEND);
   gl.blendEquation(gl.FUNC_ADD);
   gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
   gl.useProgram(program);
   gl.uniformMatrix4fv(u.uVP,false,vp);
   gl.uniform2f(u.uCenter,body[0],body[1]);
   gl.uniform1f(u.uRadius,radius);
   gl.uniform4fv(u.uContactBody,body);
   gl.uniform3fv(u.uContactLeft,groundingUniforms.uContactLeft.value);
   gl.uniform3fv(u.uContactRight,groundingUniforms.uContactRight.value);
   gl.uniform1f(u.uShadowReveal,reveal);
   gl.bindVertexArray(vao);
   gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
   gl.bindVertexArray(null);
   gl.depthMask(true);
  },
  dispose(){
   if(!gl.isContextLost()){
    gl.deleteVertexArray(vao);
    gl.deleteProgram(program);
   }
  },
 };
}

export async function buildSplatStage({back,uniforms,renderer},assets,signal){
 let buffer=assets?.splatBuffer??null;
 if(!buffer){
  const res=await fetch(SPLAT_SCENE_URL,{signal,mode:'same-origin',redirect:'error'});
  if(!res.ok)throw new Error(`3DGS stage HTTP ${res.status}: ${SPLAT_SCENE_URL.pathname}`);
  buffer=await res.arrayBuffer();
  signal?.throwIfAborted();
 }
 if(assets?.ledger)assets.ledger.downloadBytes=buffer.byteLength;

 let splat=null;
 let nativeShadow=null;
 try{
  await upload(renderer,signal,()=>{
   const gl=renderer.getContext();
   splat=new StaticSplatRenderer(gl,buffer);
   nativeShadow=createNativeShadowPass(gl);
  });
  signal?.throwIfAborted();
 }catch(error){
  nativeShadow?.dispose();
  splat?.dispose();
  throw error;
 }

 const grounding=createGrounding({
  id:assets?.entry?.id??'splat-stage',
  left:[0.58,0.74,0.92],
  right:[1.0,0.84,0.58],
  key:[-0.48,0.78,0.40],
  strength:0.65,
 });
 const shadowReveal={value:1};
 Object.assign(uniforms,grounding.uniforms,{
  stageInverse:{value:new T.Matrix4()},
  uShadowReveal:shadowReveal,
 });

 // Pass A sky/earth backdrop (depthWrite=false so depth stays 1.0 for 3DGS stage).
 const skyGeo=new T.BufferGeometry();
 skyGeo.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
 const skyMat=new T.ShaderMaterial({
  uniforms,
  vertexShader:backdropVertexShader,
  fragmentShader:backdropFragmentShader,
  depthWrite:false,
  depthTest:false,
 });
 const sky=new T.Mesh(skyGeo,skyMat);
 sky.frustumCulled=false;
 sky.name='Splat stage backdrop';
 sky.renderOrder=-1;
 back.add(sky);

 // Subtle grounded contact shadow disc on y = 0.002 in Pass A.
 const discGeo=new T.CircleGeometry(2.2,48);
 discGeo.rotateX(-Math.PI/2);
 const discMat=new T.ShaderMaterial({
  uniforms,
  vertexShader:passAShadowVertexShader,
  fragmentShader:passAShadowFragmentShader,
  transparent:true,
  depthWrite:false,
  depthTest:true,
 });
 const disc=new T.Mesh(discGeo,discMat);
 disc.position.y=0.002;
 disc.name='Splat contact shadow';
 disc.renderOrder=2;
 back.add(disc);

 const stageMatrix=identity();
 let stageReveal=1;
 let activeLens=null;

 return {
  grounding,
  update(state,scene,blend){
   grounding.reset();
   if(scene.stageRoot?.matrix){
    stageMatrix.set(scene.stageRoot.matrix);
    uniforms.stageInverse.value.fromArray(scene.stageRoot.matrix).invert();
   }
   stageReveal=Math.max(0,Math.min(1,state.reveal??1));
   shadowReveal.value=stageReveal;
   activeLens=blend==='alpha-blend'&&scene.lens?.opacity!==0?scene.lens:null;
   back.visible=stageReveal>0.001;
   uniforms.gain.value*=stageReveal;
  },
  drawNativeBackground(gl,view,fb){
   if(!splat||stageReveal<=0.001)return;
   splat.draw(gl,view.projection,view.viewMatrix,stageMatrix,view.viewport,fb,{
    opacity:1,
    reveal:stageReveal,
    lens:activeLens,
    eye:view.eye??'mono',
    depthTest:true,
   });
   nativeShadow?.draw(view.projection,view.viewMatrix,stageMatrix,grounding.uniforms,stageReveal);
  },
  splatMetrics(){
   return splat?{
    count:splat.count,
    visibleCount:splat.visibleCount,
    shCoeffs:splat.shCoeffs,
    textureBytes:splat.textureBytes,
    bufferBytes:splat.bufferBytes,
    lastSortMs:splat.lastSortMs,
    lastDrawMs:splat.lastDrawMs,
    sortCount:splat.sortCount,
   }:null;
  },
  dispose(){
   nativeShadow?.dispose();nativeShadow=null;
   splat?.dispose();splat=null;
  },
 };
}
