import * as T from '../../../vendor/three/build/three.module.min.js';
export const lensGLSL=`
 uniform vec3 center,axis;
 uniform vec4 viewport;
 uniform mat4 inverseProjection;
 uniform float radius;
 bool insideLens(){
  if(radius<=.0001)return false;
  vec2 ndc=2.*(gl_FragCoord.xy-viewport.xy)/viewport.zw-1.;
  vec4 ray=inverseProjection*vec4(ndc,1.,1.);
  float d=dot(ray.xyz,axis);
  if(abs(d)<1e-6)return false;
  float t=dot(center,axis)/d;
  return t>0.&&length(ray.xyz*t-center)<radius;
 }`;
export const additive={
 transparent:true,depthWrite:false,blending:T.CustomBlending,
 blendEquation:T.AddEquation,blendSrc:T.SrcAlphaFactor,blendDst:T.OneFactor,
 blendSrcAlpha:T.ZeroFactor,blendDstAlpha:T.OneFactor
};

export function pointCaps(gl){
 const caps=new T.Vector2(23,58);
 if(gl){
  const [min,max]=gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE);
  caps.set(16,24).clampScalar(min,max);
 }
 return {value:caps};
}

export function punchPass(uniforms){
 const punch=new T.Scene();
 const cut=new T.Mesh(new T.PlaneGeometry(2,2),new T.ShaderMaterial({
  uniforms,depthTest:true,depthFunc:T.AlwaysDepth,depthWrite:true,blending:T.NoBlending,
  vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
  fragmentShader:lensGLSL+`
   void main(){
    if(!insideLens())discard;
    gl_FragColor=vec4(0.);gl_FragDepth=1.;
   }`
 }));
 cut.frustumCulled=false;
 punch.add(cut);
 return punch;
}
