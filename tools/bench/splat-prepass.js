import {gaussianVertex,gaussianFragment} from '../../ar/gaussian-renderer.js';

const columns=1024;

const projectionVertex=`#version 300 es
 void main(){
  gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,0.,1.);
 }`;

// Project once per source ID in texture order. The quad still uses the actor's sorted ID buffer.
function projectionFragment(){
 const corner=gaussianVertex.indexOf('vec2 corner=');
 const color=gaussianVertex.indexOf('vec3 rgb=cc.rgb;',corner);
 if(corner<0||color<0)throw Error('Gaussian shader split changed');
 const source=gaussianVertex.slice(0,corner)+'projected=clip; ellipse=vec4(axis1,axis2);\n'+gaussianVertex.slice(color);
 return source.replace('#version 300 es','#version 300 es\n#define SOG_QUANTIZED')
  .replace('layout(location=0) in uint aId;',`
   uint aId;
   uniform uint count;
   layout(location=0) out vec4 projected;
   layout(location=1) out vec4 ellipse;`)
  .replace('out vec2 vUV;out vec4 vColor;','layout(location=2) out vec4 vColor;')
  .replace('vUV=vec2(0.);vColor=vec4(0.);gl_Position=vec4(2.,2.,2.,1.);',`
   projected=vec4(0.);ellipse=vec4(0.);vColor=vec4(0.);
   aId=uint(gl_FragCoord.y)*${columns}u+uint(gl_FragCoord.x);
   if(aId>=count)return;`);
}

const quadVertex=`#version 300 es
 precision highp float;
 precision highp int;
 layout(location=0) in uint aId;
 uniform highp sampler2D centers,ellipses,colors;
 uniform vec2 uSize;
 out vec2 vUV;
 out vec4 vColor;
 void main(){
  ivec2 at=ivec2(int(aId%${columns}u),int(aId/${columns}u));
  vec4 clip=texelFetch(centers,at,0);
  if(clip.w<=0.){gl_Position=vec4(2.,2.,2.,1.);vColor=vec4(0.);vUV=vec2(0.);return;}
  vec4 axes=texelFetch(ellipses,at,0);
  vColor=texelFetch(colors,at,0);
  float support=sqrt(max(0.,log(255.*vColor.a)));
  vUV=vec2((gl_VertexID&1)==0?-support:support,(gl_VertexID&2)==0?-support:support);
  vec2 offset=(vUV.x*axes.xy+vUV.y*axes.zw)/uSize*2.;
  gl_Position=vec4(clip.xy+offset*clip.w,clip.zw);
 }`;

export function createPrepass(actor,slot){
 const count=slot.active;
 const r=actor.renderer,gl=r.gl,rows=Math.ceil(slot.count/columns);
 const direct={program:r.ensureSogProgram(),uniforms:r.sogUniforms};
 const grid=r._compileProgram(projectionVertex,[...Object.keys(direct.uniforms),'count'],projectionFragment());
 const maps=['centers','ellipses','colors'];
 const quad=r._compileProgram(quadVertex,[...maps,'uSize','uOpacity'],gaussianFragment);
 gl.useProgram(grid.program);
 gl.uniform1ui(grid.uniforms.count,slot.count);
 gl.useProgram(quad.program);
 maps.forEach((name,i)=>gl.uniform1i(quad.uniforms[name],i));

 const storage=gl.createFramebuffer(),textures=[];
 const dispose=()=>{
  textures.forEach(t=>gl.deleteTexture(t));
  gl.deleteFramebuffer(storage);
 };
 gl.bindFramebuffer(gl.FRAMEBUFFER,storage);
 gl.activeTexture(gl.TEXTURE0);
 gl.drawBuffers(maps.map((_,i)=>{
  const texture=gl.createTexture(),attachment=gl.COLOR_ATTACHMENT0+i;
  textures.push(texture);
  gl.bindTexture(gl.TEXTURE_2D,texture);
  gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA32F,columns,rows);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,attachment,gl.TEXTURE_2D,texture,0);
  return attachment;
 }));
 if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE){
  dispose();
  throw Error('Three RGBA32F draw buffers required');
 }
 const instanced=gl.drawArraysInstanced;
 function draw(projection,view,frame,target){
  if(frame.slot!==slot||frame.fx||!target.depthTest||target.accumulation!=='direct')
   throw Error('The prepass probe requires a fixed Direct pose without animated effects');
  const {x,y,width,height}=target.viewport;
  let submitted=false;
  function project(mode,first,vertices,instances){
   if(submitted||mode!==gl.TRIANGLE_STRIP||first!==0||vertices!==4||instances!==count)
    throw Error('Unexpected Gaussian draw');
   submitted=true;
   gl.bindFramebuffer(gl.FRAMEBUFFER,storage);
   gl.viewport(0,0,columns,rows);
   gl.disable(gl.BLEND);gl.disable(gl.DEPTH_TEST);gl.disable(gl.SCISSOR_TEST);
   gl.bindVertexArray(null);
   gl.drawArrays(gl.TRIANGLES,0,3);

   gl.bindFramebuffer(gl.FRAMEBUFFER,target.framebuffer);
   gl.viewport(x,y,width,height);
   gl.enable(gl.BLEND);gl.enable(gl.DEPTH_TEST);gl.enable(gl.SCISSOR_TEST);
   gl.useProgram(quad.program);
   gl.uniform2f(quad.uniforms.uSize,width,height);
   gl.uniform1f(quad.uniforms.uOpacity,frame.opacity);
   for(let i=0;i<textures.length;i++){
    gl.activeTexture(gl.TEXTURE0+i);
    gl.bindTexture(gl.TEXTURE_2D,textures[i]);
   }
   gl.bindVertexArray(slot.vao);
   instanced.call(gl,mode,first,vertices,count);
  }
  // Only the private probe context is intercepted. drawView still binds real sorted IDs,
  // decoded textures, matrices, camera position and effect uniforms for each eye.
  try{
   r.sogProgram=grid.program;r.sogUniforms=grid.uniforms;
   gl.drawArraysInstanced=project;
   actor.drawView(projection,view,frame,target);
   if(!submitted)throw Error('Missing SOG submission');
  }finally{
   gl.drawArraysInstanced=instanced;
   r.sogProgram=direct.program;r.sogUniforms=direct.uniforms;
  }
 }
 return {draw,dispose,columns,rows,bytes:columns*rows*maps.length*16};
}
