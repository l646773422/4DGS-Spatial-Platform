// DRAW_BUFFERi belongs to the bound framebuffer. Blink filters drawBuffers
// against JS-visible attachments, which an opaque XRWebGLLayer never has.
// Even [COLOR_ATTACHMENT0] can silently become NONE. Leave routing on the
// runtime's FBO untouched, including in the debug state canary.
const xrFramebuffers=new WeakSet();
export function registerXRFramebuffer(fb){
 if(fb)xrFramebuffers.add(fb);
}
export function isXRFramebuffer(fb){return xrFramebuffers.has(fb);}
export function selectColorOutput(gl,fb){
 if(!isXRFramebuffer(fb))gl.drawBuffers([fb?gl.COLOR_ATTACHMENT0:gl.BACK]);
}

// Pixel storage and sampler bindings survive WebGLRenderer.resetState().
export function resetUnpackState(gl){
 gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER,null);
 gl.bindBuffer(gl.PIXEL_PACK_BUFFER,null);
 gl.pixelStorei(gl.UNPACK_ALIGNMENT,4);
 gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
 gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);
 gl.pixelStorei(gl.UNPACK_ROW_LENGTH,0);
 gl.pixelStorei(gl.UNPACK_SKIP_ROWS,0);
 gl.pixelStorei(gl.UNPACK_SKIP_PIXELS,0);
 gl.pixelStorei(gl.UNPACK_IMAGE_HEIGHT,0);
 gl.pixelStorei(gl.UNPACK_SKIP_IMAGES,0);
 gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL,gl.BROWSER_DEFAULT_WEBGL);
}

export function resetSharedState(gl,canaryUnits=0){
 resetUnpackState(gl);
 // Only the state canary installs non-null sampler objects.
 for(let i=0;i<canaryUnits;i++)gl.bindSampler(i,null);
 gl.activeTexture(gl.TEXTURE0);
 gl.bindVertexArray(null);
 gl.bindBuffer(gl.ARRAY_BUFFER,null);
 gl.useProgram(null);
 gl.disable(gl.RASTERIZER_DISCARD);
 gl.disable(gl.SAMPLE_COVERAGE);
 gl.depthRange(0,1);
}

export function bindNative(gl,fb,v,vao,canaryUnits){
 resetSharedState(gl,canaryUnits);
 gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
 selectColorOutput(gl,fb);
 gl.viewport(v.x,v.y,v.width,v.height);
 gl.scissor(v.x,v.y,v.width,v.height);
 gl.enable(gl.SCISSOR_TEST);
 gl.bindVertexArray(vao);
 gl.disable(gl.STENCIL_TEST);
 gl.disable(gl.POLYGON_OFFSET_FILL);
 gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
 gl.disable(gl.CULL_FACE);
 gl.frontFace(gl.CCW);
 gl.cullFace(gl.BACK);
 gl.colorMask(true,true,true,true);
 gl.clearDepth(1);
 gl.depthMask(true);
 gl.depthFunc(gl.LESS);
 gl.enable(gl.DEPTH_TEST);
 gl.enable(gl.BLEND);
 gl.blendEquationSeparate(gl.FUNC_ADD,gl.FUNC_ADD);
 gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
}

export function gpuError(message,glError,stage,target={}){
 const error=new Error(message);
 const {slotId,frameIndex,uploadGen}=target;
 error.context={stage,glError,slotId,frameIndex,uploadGen,
  lastCompletedStep:globalThis.__xrRecorder?.frames?.lastCompletedStep};
 return error;
}

// Only for cold allocation/upload diagnostics. Never silently drain another pass's error.
export function checkPendingError(gl,allocation){
 const error=gl.getError();
 if(error!==gl.NO_ERROR)throw gpuError('Pre-existing WebGL error before allocation or depth probe: '+error,
  error,allocation?'before-allocation':'before-depth-probe',allocation);
}
