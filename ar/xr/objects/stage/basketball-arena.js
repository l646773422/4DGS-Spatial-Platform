import * as T from '../../../vendor/three/build/three.module.min.js';
import {displayGLSL} from './display.js';
import {createGrounding} from './grounding.js';
import {lensGLSL} from './lens.js';
import {actorShadowGLSL} from './actor-shadow-glsl.js';

// Calibrated Z-up -> Y-up leveling transform from scene-transform.mjs,
// post-leveling floorCenter zeroing, court-axis yaw alignment (u -> +X, v -> -Z),
// and a +2.2 m court-center Z framing offset so StageRoot (0, 0, 0) sits cleanly
// on the open maple basketball key (y = 0.000, >2 m clear of the Jade mat seam)
// with the basketball hoop centered symmetrically ahead of the viewer.
const LEVEL_POS=new T.Vector3(0,1.716786,0);
const LEVEL_QUAT=new T.Quaternion(.747457,.000512,-.000512,-.664309).normalize();
const FLOOR_ZERO=new T.Vector3(.064115,.037,-.347778);
const COURT_YAW=Math.atan2(.462495,.886622);
const STAGE_Z_OFFSET=2.2;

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
   float broad=exp(-r2*4.8)*.34;
   float core=exp(-r2*18.)*.20;
   alpha=uShadowFallback*(broad+core);
  }
  alpha*=uShadowAlpha*clamp(gain,0.,1.);
  if(alpha<.002)discard;
  gl_FragColor=vec4(.016,.015,.013,alpha);
 }`;

function patchUnlitMaterial(material,uniforms,isTransparent,uStageInv){
 material.onBeforeCompile=shader=>{
  Object.assign(shader.uniforms,{
   gain:uniforms.gain,
   viewport:uniforms.viewport,
   inverseProjection:uniforms.inverseProjection,
   center:uniforms.center,
   axis:uniforms.axis,
   radius:uniforms.radius,
   dancerMap:uniforms.dancerMap??{value:null},
   dancerGain:uniforms.dancerGain??{value:0},
   uStageInv,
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
  shader.vertexShader='uniform mat4 uStageInv;\nvarying vec3 vStagePos;\n'+shader.vertexShader
   .replace('#include <project_vertex>',`#include <project_vertex>\nvStagePos=(uStageInv*(modelMatrix*vec4(transformed,1.))).xyz;`);
  shader.fragmentShader='uniform float gain,dancerGain;\nuniform sampler2D dancerMap;\nvarying vec3 vStagePos;\n'+lensGLSL+displayGLSL+actorShadowGLSL+shader.fragmentShader
   .replace('#include <opaque_fragment>',`
    if(insideLens())discard;
    vec3 c0=clamp(outgoingLight,vec3(0.),vec3(.96));
    vec3 ac=2.51-2.43*c0,bc=.59*c0-.03;
    vec3 scene=(bc+sqrt(max(vec3(0.),bc*bc+.56*ac*c0)))/(2.*ac);
    ${!isTransparent?`
    if(dancerGain>.001&&abs(vStagePos.y)<.045){
     vec2 rUv=(gl_FragCoord.xy-viewport.xy)/max(viewport.zw,vec2(1.));
     vec4 ghost=texture2D(dancerMap,clamp(rUv,vec2(.002),vec2(.998)));
     vec3 gRgb=ghost.rgb/max(ghost.a,.002);
     vec3 reflCol=pow(clamp(gRgb,vec3(0.),vec3(1.)),vec3(2.2))*vec3(.96,.88,.78);
     float floorFade=1.-smoothstep(.015,.045,abs(vStagePos.y));
     scene=mix(scene,reflCol,clamp(ghost.a*.20*dancerGain*floorFade,0.,.26));
    }`:''}
    scene=applyLuminaActorShadow(scene,vStagePos);
    outgoingLight=displayLinear(scene*gain);
    ${isTransparent?'diffuseColor.a*=clamp(gain,0.,1.);':''}
    #include <opaque_fragment>`)
   .replace('#include <dithering_fragment>',`
    gl_FragColor.rgb+=displayNoise()*step(.0001,gain)*mix(1./1800.,1./255.,stageSDR());`);
 };
 material.customProgramCacheKey=()=>isTransparent?'basketball-arena-blend-sh':'basketball-arena-opaque-sh';
 material.needsUpdate=true;
}

export async function buildBasketballArena(layers,assets,signal){
 signal?.throwIfAborted?.();
 const {back,uniforms,renderer}=layers;
 const grounding=createGrounding({
  id:'basketball-arena',
  left:[.94,.97,1.],
  right:[1.,.95,.86],
  key:[-.24,.92,.31],
  strength:.78
 });
 const uShadowAlpha={value:1};
 const uShadowFallback={value:0};
 const uStageInv={value:new T.Matrix4()};
 Object.assign(uniforms,grounding.uniforms);

 const yawQuat=new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),COURT_YAW);
 assets.scene.quaternion.copy(yawQuat).multiply(LEVEL_QUAT);
 assets.scene.position.copy(LEVEL_POS).add(FLOOR_ZERO).applyQuaternion(yawQuat);
 assets.scene.position.z+=STAGE_Z_OFFSET;
 assets.scene.updateMatrixWorld(true);

 const maxAniso=Math.min(8,renderer?.capabilities?.getMaxAnisotropy?.()||1);
 const patched=new Set();
 assets.scene.traverse(obj=>{
  if(!obj.isMesh)return;
  // Stow the portable badminton net poles and mesh (X ≈ 0) so the viewer's
  // sightline from z = +4.2 m to the dancer at (0, 0, 0) stays unobstructed.
  if(obj.name==='Net'||obj.name==='Braid'){
   obj.visible=false;
   return;
  }
  const mats=Array.isArray(obj.material)?obj.material:[obj.material];
  for(const mat of mats){
   if(!mat)continue;
   const name=mat.name||obj.name||'';
   const isGlass=name==='Glass';
   const isTransparent=isGlass||mat.transparent;
   if(isGlass){
    mat.transparent=true; // @pipeline-static
    mat.side=T.DoubleSide;
    mat.depthWrite=false; // @pipeline-static
    obj.renderOrder=3;
   }
   if(mat.map)mat.map.anisotropy=maxAniso;
   if(!patched.has(mat)){
    patched.add(mat);
    patchUnlitMaterial(mat,uniforms,isTransparent,uStageInv);
   }
  }
 });

 return {
  grounding,
  update(state,scene,blend){
   grounding.reset();
   const reveal=state?.reveal??1;
   back.visible=reveal>.001;
   back.updateMatrixWorld(false);
   uStageInv.value.copy(back.matrixWorld).invert();
   uniforms.gain.value*=reveal;
  },
  dispose(){}
 };
}
