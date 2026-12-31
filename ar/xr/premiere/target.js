import {DesktopTarget,makeProgram,tone,extract} from '../objects/stage/desktop-target.js';

const filter=`#version 300 es
precision highp float;
uniform highp sampler2D image;
in vec2 uv;out vec4 result;
vec3 at(vec2 d){return texture(image,uv+d).rgb;}
void main(){
 vec2 p=.5/vec2(textureSize(image,0));
 vec2 b=vec2(p.x,-p.y);
 vec3 diag=at(p)+at(-p)+at(b)+at(-b);
 #ifdef UPSAMPLE
 vec2 x=vec2(2.*p.x,0.),y=vec2(0.,2.*p.y);
 result=vec4((at(x)+at(-x)+at(y)+at(-y)+2.*diag)/12.,1.);
 #else
 result=vec4((4.*at(vec2(0.))+diag)*.125,1.);
 #endif
}`;

// The upward pass adds to each level in-place by fixed-function blending.
// No texture is ever read and written in the same pass.
export class PremiereTarget extends DesktopTarget{
 allocatePyramid(){
  const {gl,shaders}=this;
  let w=this.width,h=this.height;
  this.pyramid=[];
  for(let i=0;i<5;i++){
   w=Math.ceil(w/2);h=Math.ceil(h/2);
   const target=this.makeBuffer(w,h,gl.RGBA16F);
   if(!target)return false;
   this.pyramid.push(target);
  }
  this.ping=this.pyramid[0];
  shaders.extract??=makeProgram(gl,extract.replace('xy)*4','xy)*2').replace('y<4','y<2').replace('x<4','x<2'),['threshold','knee']);
  shaders.down??=makeProgram(gl,filter,[]);
  shaders.up??=makeProgram(gl,filter.replace('precision highp float;','#define UPSAMPLE\nprecision highp float;'),[]);
  shaders.tone??=makeProgram(gl,tone,['glow','exposure','strength','whiteBalance']);
  return true;
 }
 finishStage({bloom=true,bloomStrength=.34,exposure=1,threshold=.67,knee=.38,whiteBalance=[1,1,1],scissor=null}={}){
  this.lightWrap=null;
  if(!this.hdr)return;
  const {gl,linear,pyramid:p,shaders}=this;
  this.prepare();
  const draw=()=>gl.drawArrays(gl.TRIANGLES,0,3);
  if(bloom){
   const hi=this.pass(p[0],linear,shaders.extract);
   gl.uniform1f(hi.threshold,threshold);gl.uniform1f(hi.knee,knee);draw();
   for(let i=1;i<p.length;i++){this.pass(p[i],p[i-1],shaders.down);draw();}
   gl.enable(gl.BLEND);gl.blendEquation(gl.FUNC_ADD);
   gl.blendColor(.78,.78,.78,1);gl.blendFunc(gl.CONSTANT_COLOR,gl.ONE);
   for(let i=p.length-2;i>=0;i--){this.pass(p[i],p[i+1],shaders.up);draw();}
   gl.disable(gl.BLEND);gl.blendColor(0,0,0,0);
   this.lightWrap={texture:p[0].texture,strength:.29};
  }
  const u=this.pass(this.display,linear,shaders.tone);
  if(scissor){gl.enable(gl.SCISSOR_TEST);gl.scissor(scissor.x,scissor.y,scissor.width,scissor.height);}
  gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,p[0].texture);
  gl.uniform1i(u.glow,1);gl.uniform1f(u.strength,bloom?bloomStrength:0);gl.uniform1f(u.exposure,exposure);
  if(u.whiteBalance)gl.uniform3fv(u.whiteBalance,whiteBalance);
  draw();
  if(scissor)gl.disable(gl.SCISSOR_TEST);
  this.endPasses();
 }
 releaseHDR(){
  for(const b of this.pyramid??[])this.deleteBuffer(b);
  this.pyramid=null;this.lightWrap=null;this.ping=null;
  super.releaseHDR();
 }
}
