import * as T from '../../../vendor/three/build/three.module.min.js';
import {reliefGLSL} from './display.js';
import {naturalLightGLSL} from './natural-light.js';

// Call inside upload(). The set owns the attachment before the first GL
// command so cancellation and shader errors take the same disposal path.
export function renderMap(layers,name,width,height,fragment,uniforms,format=T.RGBAFormat,type=T.UnsignedByteType){
 const target=layers.ownTarget(new T.WebGLRenderTarget(width,height,{
  format,type,wrapS:T.RepeatWrapping,depthBuffer:false,generateMipmaps:false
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
