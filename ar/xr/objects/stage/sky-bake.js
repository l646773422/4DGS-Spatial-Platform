import * as T from '../../../vendor/three/build/three.module.min.js';
import {reliefGLSL} from './display.js';
import {naturalLightGLSL} from './natural-light.js';

// Draw four sub-texel samples in a rotated grid, only during venue load.
// Each stage supplies panoramaAt(uv) in its own encoding.
export function renderPanorama(layers,name,height,fragment,uniforms){
 const width=layers.renderer.capabilities.maxTextureSize>=4096?4096:2048;
 height*=width/4096;
 const bake=fragment+`
  varying vec2 st;
  void main(){
   const vec2 pixel=1./vec2(${width}.,${height}.);
   vec2 a=vec2(.375,.125)*pixel,b=vec2(-.125,.375)*pixel;
   gl_FragColor=.25*(panoramaAt(st+a)+panoramaAt(st-a)+panoramaAt(st+b)+panoramaAt(st-b));
  }`;
 return renderMap(layers,name,width,height,bake,uniforms,T.RGBAFormat,T.UnsignedByteType,true);
}

// atan jumps by a full turn at the back. Differentiate along the shorter
// arc so a quad across that boundary doesn't select the coarsest mip.
export const panoramaGLSL=`
 // Compute both gradients before any pixel takes the sky-only branch.
 // A partial quad at the strip boundary otherwise sees undefined UVs
 // and samples the coarsest mip on Adreno.
 vec4 panoramaSample(sampler2D image,vec2 uv,bool inStrip){
  vec2 dx=dFdx(uv),dy=dFdy(uv);
  dx.x-=round(dx.x);
  dy.x-=round(dy.x);
  if(!inStrip)return vec4(0.);
  return textureGrad(image,uv,dx,dy);
 }
`;

// Fractional, periodic ridgelines. Each octave forms straight flanks
// between knots, with a different saddle pattern on each mountain ring.
export const alpineGLSL=`
 float spur(float u,float cells,float seed){
  float x=u*cells;
  vec2 knot=mod(floor(x)+vec2(0.,1.),cells);
  return mix(hash21(vec2(knot.x,seed)),hash21(vec2(knot.y,seed)),fract(x))-.5;
 }
 float arete(float u,float ring){
  return spur(u,229.,ring+4.)+.52*spur(u,541.,ring+9.)
    +.28*spur(u,1153.,ring+15.)+.13*spur(u,2371.,ring+19.);
 }
`;

// Call inside upload(). The set owns the attachment before the first GL
// command so cancellation and shader errors take the same disposal path.
export function renderMap(layers,name,width,height,fragment,uniforms,format=T.RGBAFormat,type=T.UnsignedByteType,mipmaps=false){
 const target=layers.ownTarget(new T.WebGLRenderTarget(width,height,{
  format,type,wrapS:T.RepeatWrapping,depthBuffer:false,generateMipmaps:mipmaps,
  minFilter:mipmaps?T.LinearMipmapLinearFilter:T.LinearFilter,magFilter:T.LinearFilter,
  anisotropy:mipmaps?Math.min(4,layers.renderer.capabilities.getMaxAnisotropy()||1):1
 }));
 target.texture.name=name;
 const {renderer}=layers;
 const geometry=new T.BufferGeometry();
 geometry.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
 const material=new T.ShaderMaterial({
  name,uniforms,depthTest:false,depthWrite:false,
  vertexShader:`varying vec2 st;
   void main(){st=position.xy*.5+.5;gl_Position=vec4(position.xy,0.,1.);}`,
  fragmentShader:reliefGLSL+naturalLightGLSL+fragment
 });
 const scene=new T.Scene(),quad=new T.Mesh(geometry,material);
 quad.frustumCulled=false;
 scene.add(quad);
 try{
  renderer.setRenderTarget(target);
  renderer.render(scene,new T.Camera());
 }finally{
  renderer.setRenderTarget(null);
  geometry.dispose();material.dispose();
 }
 return {value:target.texture};
}
