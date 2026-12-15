// Debug only. Exercise actual poisoned state, then inspect each boundary before drawing.
export function createCanary(gl){
 const sampler=gl.createSampler(),pbo=gl.createBuffer(),vao=gl.createVertexArray();
 const units=gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS);
 const hits=[0,0,0,0],failures=[];
 let enabled=true;
 const slots=[
  ['draw FBO',gl.DRAW_FRAMEBUFFER_BINDING,(_,fb)=>fb],
  ['read FBO',gl.READ_FRAMEBUFFER_BINDING,(_,fb)=>fb],
  ['draw buffer',gl.DRAW_BUFFER0,()=>gl.COLOR_ATTACHMENT0],
  ['viewport',gl.VIEWPORT,v=>[v.x,v.y,v.width,v.height]],
  ['scissor',gl.SCISSOR_BOX,v=>[v.x,v.y,v.width,v.height]],
  ['scissor test',gl.SCISSOR_TEST,()=>true],
  ['VAO',gl.VERTEX_ARRAY_BINDING,(_v,_fb,expected)=>expected],
  ['array buffer',gl.ARRAY_BUFFER_BINDING,()=>null],
  ['pack buffer',gl.PIXEL_PACK_BUFFER_BINDING,()=>null],
  ['unpack buffer',gl.PIXEL_UNPACK_BUFFER_BINDING,()=>null],
  ['alignment',gl.UNPACK_ALIGNMENT,()=>4],
  ['flip',gl.UNPACK_FLIP_Y_WEBGL,()=>false],
  ['premultiply',gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,()=>false],
  ['row length',gl.UNPACK_ROW_LENGTH,()=>0],
  ['skip rows',gl.UNPACK_SKIP_ROWS,()=>0],
  ['skip pixels',gl.UNPACK_SKIP_PIXELS,()=>0],
  ['image height',gl.UNPACK_IMAGE_HEIGHT,()=>0],
  ['skip images',gl.UNPACK_SKIP_IMAGES,()=>0],
  ['conversion',gl.UNPACK_COLORSPACE_CONVERSION_WEBGL,()=>gl.BROWSER_DEFAULT_WEBGL],
  ['active texture',gl.ACTIVE_TEXTURE,()=>gl.TEXTURE0],
  ['samplers',()=>[0,5,units-1].map(i=>{
    gl.activeTexture(gl.TEXTURE0+i);const s=gl.getParameter(gl.SAMPLER_BINDING);
    gl.activeTexture(gl.TEXTURE0);return s;
   }),()=>[null,null,null]],
  ['rasterizer',gl.RASTERIZER_DISCARD,()=>false],
  ['color mask',gl.COLOR_WRITEMASK,()=>[true,true,true,true]],
  ['depth write',gl.DEPTH_WRITEMASK,()=>true],
  ['depth func',gl.DEPTH_FUNC,()=>gl.LESS],
  ['depth range',gl.DEPTH_RANGE,()=>[0,1]],
  ['blend equations',[gl.BLEND_EQUATION_RGB,gl.BLEND_EQUATION_ALPHA],()=>[gl.FUNC_ADD,gl.FUNC_ADD]],
  ['blend factors',[gl.BLEND_SRC_RGB,gl.BLEND_DST_RGB,gl.BLEND_SRC_ALPHA,gl.BLEND_DST_ALPHA],
   (_v,_fb,_vao,k)=>k===2?[gl.ONE,gl.ZERO,gl.ONE,gl.ZERO]:[gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA]],
  ['enables',[gl.BLEND,gl.DEPTH_TEST,gl.CULL_FACE,gl.STENCIL_TEST,gl.POLYGON_OFFSET_FILL,gl.SAMPLE_COVERAGE],
   (_v,_fb,_vao,k)=>[k!==2,k!==2,false,false,false,false]],
  ['face & clear',[gl.FRONT_FACE,gl.CULL_FACE_MODE,gl.DEPTH_CLEAR_VALUE],()=>[gl.CCW,gl.BACK,1]]
 ];
 function pollute(index,fb){
  if(!enabled)return;
  gl.bindFramebuffer(gl.FRAMEBUFFER,fb);gl.drawBuffers([gl.NONE]);
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  gl.viewport(1,2,5,6);gl.scissor(2,1,3,4);gl.disable(gl.SCISSOR_TEST);
  gl.bindVertexArray(vao);
  for(const target of [gl.ARRAY_BUFFER,gl.PIXEL_PACK_BUFFER,gl.PIXEL_UNPACK_BUFFER])gl.bindBuffer(target,pbo);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
  for(const key of [gl.UNPACK_FLIP_Y_WEBGL,gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,gl.UNPACK_ROW_LENGTH,
   gl.UNPACK_SKIP_ROWS,gl.UNPACK_SKIP_PIXELS,gl.UNPACK_IMAGE_HEIGHT,gl.UNPACK_SKIP_IMAGES])gl.pixelStorei(key,1);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL,gl.NONE);
  gl.activeTexture(gl.TEXTURE5);
  for(const i of [0,5,units-1])gl.bindSampler(i,sampler);
  for(const key of [gl.RASTERIZER_DISCARD,gl.STENCIL_TEST,gl.CULL_FACE,gl.POLYGON_OFFSET_FILL,gl.SAMPLE_COVERAGE])gl.enable(key);
  for(const key of [gl.BLEND,gl.DEPTH_TEST])index===2?gl.enable(key):gl.disable(key);
  gl.colorMask(false,false,false,false);gl.depthMask(false);gl.depthFunc(gl.NEVER);gl.depthRange(.2,.4);
  gl.blendEquationSeparate(gl.FUNC_SUBTRACT,gl.FUNC_REVERSE_SUBTRACT);
  gl.blendFuncSeparate(gl.ZERO,gl.ONE,gl.ZERO,gl.ONE);
  gl.frontFace(gl.CW);gl.cullFace(gl.FRONT);gl.clearDepth(.25);
 }
 function verify(k,fb,view,expected){
  if(!enabled)return;
  hits[k]++;
  for(const [name,key,want] of slots){
   const value=typeof key==='function'?key():Array.isArray(key)?key.map(x=>gl.getParameter(x)):gl.getParameter(key);
   const target=want(view.viewport,fb,expected,k);
   if(Array.isArray(target)?!value||target.length!==value.length||target.some((v,i)=>v!==value[i]):value!==target)
    failures.push([k,view.eye,name,String(value),String(target)]);
  }
  const error=gl.getError();if(error)failures.push([k,view.eye,'GL',error]);
  if(failures.length)throw Error('Canary '+JSON.stringify(failures));
 }
 return {pollute,verify,report:()=>({slots:slots.length,hits,failures}),
  stop(){enabled=false;gl.deleteSampler(sampler);gl.deleteBuffer(pbo);gl.deleteVertexArray(vao);}};
}
