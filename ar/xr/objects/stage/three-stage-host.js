import * as T from '../../../vendor/three/build/three.module.min.js';
import {viewSpaceLens} from '../../../gaussian-renderer.js';
import {bindNative,isXRFramebuffer,resetSharedState,selectColorOutput} from '../../../spatial/gl-state.js';
import {createGraybox} from './graybox.js';

// Three r170 normally flags shaders on first draw. A never-drawn material
// can be replaced by a live motif edit before then. Attached shaders stay
// available for asynchronous link diagnostics until the program is released.
function releaseShaders(gl,program){
 gl.deleteShader(program.vertexShader);
 gl.deleteShader(program.fragmentShader);
}

// No XRManager, animation loop, resize or canvas ownership. All calls borrowing
// the XRWebGLLayer framebuffer are synchronous, including compile submission.
export class ThreeStageHost {
 constructor(gl,{canary=null,production=false,desktop=false}={}){
  this.production=production;this.desktop=desktop;
  this.gl=gl;
  this.canary=canary;
  resetSharedState(gl,this.canaryUnits); // r170 uploads placeholder textures in its constructor.
  // WebGLState in the pinned r170 creates one 1px fallback per target.
  // They stay bound after the constructor and renderer.dispose() omits them.
  // Unit zero is empty on entry, so no actor or compositor texture can be
  // captured here. Read these bindings once, never during a render pass.
  const fallbackTargets=[gl.TEXTURE_2D,gl.TEXTURE_CUBE_MAP,gl.TEXTURE_2D_ARRAY,gl.TEXTURE_3D];
  gl.activeTexture(gl.TEXTURE0);
  for(const target of fallbackTargets)gl.bindTexture(target,null);
  const renderer=this.renderer=new T.WebGLRenderer({canvas:gl.canvas,context:gl,antialias:false,alpha:true});
  gl.activeTexture(gl.TEXTURE0);
  this.placeholders=[gl.TEXTURE_BINDING_2D,gl.TEXTURE_BINDING_CUBE_MAP,gl.TEXTURE_BINDING_2D_ARRAY,gl.TEXTURE_BINDING_3D]
   .map(key=>gl.getParameter(key)).filter(Boolean);
  for(const target of fallbackTargets)gl.bindTexture(target,null);
  renderer.autoClear=false;
  renderer.outputColorSpace=T.SRGBColorSpace;
  renderer.toneMapping=T.NoToneMapping;
  // Compile diagnostics run once per new program, never per frame.
  renderer.debug.checkShaderErrors=production;
  if(production)renderer.debug.onShaderError=this.shaderError.bind(this);
  renderer.info.autoReset=false;
  // r170 setPixelRatio calls setSize even for a no-op. The initial ratio is 1.
  if(renderer.getPixelRatio()!==1)renderer.setPixelRatio(1);
  const rt=this.xrRT=new T.WebGLRenderTarget(1,1,{depthBuffer:false,generateMipmaps:false});
  rt.isXRRenderTarget=true;
  rt.texture.colorSpace=T.SRGBColorSpace;
  rt.scissorTest=true;
  const camera=this.camera=new T.Camera();
  camera.matrixAutoUpdate=camera.matrixWorldAutoUpdate=false;
  if(!production)this.box=createGraybox();
  this.hasOpaqueDepth=true;
  this.warmups=new Map();
  this.warmed=false;
 }

 async load(id,signal,config){
  const {buildSet}=await import('./stage-set.js');
  signal.throwIfAborted();
  this.id=id;
  const set=await buildSet(id,this.renderer,signal,{desktop:this.desktop,config});
  if(signal.aborted||this.disposed){set.dispose();throw new DOMException('Stale stage','AbortError');}
  this.box=set;
 }

 // This view never owns a GL name. Detach immediately after Pass A.
 borrowTexture(texture,slot){
  if(!this[slot]){
   const view=this[slot]=new T.Texture();
   view.isRenderTargetTexture=true;
   view.generateMipmaps=false;view.flipY=false;
   view.minFilter=view.magFilter=T.LinearFilter;
   if(!this.detachOnLoss){
    this.detachOnLoss=()=>this.detachBorrowedTextures();
    this.gl.canvas.addEventListener('webglcontextlost',this.detachOnLoss);
   }
  }
  this.renderer.properties.get(this[slot]).__webglTexture=texture;
  this.borrowing=true;
  return this[slot];
 }
 borrowReflection(texture){return this.borrowTexture(texture,'reflectionView');}
 borrowShadow(texture){
  this.box.shadow.bind(this.borrowTexture(texture,'shadowView'));
 }
 detachBorrowedTextures(){
  if(!this.borrowing)return;
  this.borrowing=false;
  if(this.reflectionView)this.renderer.properties.remove(this.reflectionView);
  if(this.shadowView)this.renderer.properties.remove(this.shadowView);
  this.box?.shadow?.bind(null);
  this.box?.setReflection?.(null);
 }

 shaderError(ctx,program,vertex,fragment){
  if(this.error)return;
  const record=this.renderer.info.programs.find(item=>item.program===program);
  const error=Error([ctx.getProgramInfoLog(program),ctx.getShaderInfoLog(vertex),ctx.getShaderInfoLog(fragment)]
   .filter(Boolean).join('\n')||'Stage shader compilation failed');
  error.context={stage:'shader-link',stageId:this.id,frameId:this.frameId,pass:this.pass,eye:this.eye,
   programId:record?.id,programName:record?.name,variant:this.variant};
  this.error=error;
 }
 diagnostics(){
  const {render,memory}=this.renderer.info;
  return {id:this.id??'probe',ready:this.warmed===true,calls:render.calls,triangles:render.triangles,
   stageTarget:this.stageTarget,stageExperiments:this.box?.experiments,
   geometries:memory.geometries,textures:memory.textures,ledger:this.box?.ledger,lastProgram:this.lastProgram};
 }

 update(frame,scene,blend){
  this.frameId=frame.frameId;
  const {renderer,xrRT,box}=this;
  renderer.info.reset();
  // Pinned r170's compileAsync schedules an uncancellable poll that may
  // outlive a disposed material. Only poll programs owned by this live host.
  if(!this.warmed&&this.warmups.size>=2){
   this.warmed=true;
   for(const programs of this.warmups.values()){
    for(const program of programs){
     if(!renderer.info.programs.includes(program)||program.isReady())programs.delete(program);
    }
    if(programs.size)this.warmed=false;
   }
  }
  xrRT.width=frame.framebufferWidth;
  xrRT.height=frame.framebufferHeight;
  this.lens=blend==='alpha-blend'&&scene.lens?.opacity!==0?scene.lens:null;
  this.active=!!scene.stageRoot;
  if(this.active)box.update(scene.stageRoot,blend,scene.probe,frame.time,scene);
  this.hasOpaqueDepth=this.active&&box.hasOpaqueDepth!==false;
 }

 get canaryUnits(){
  if(!this.canary)return 0;
  return this.units??=this.gl.getParameter(this.gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS);
 }

 pollute(index,fb){
  if(!this.canary)return;
  // Poison a previous pass instead of changing the runtime's draw buffer.
  // Verify the real XR target and keep poisoning owned targets in place.
  if(isXRFramebuffer(fb))fb=this.canaryTarget??=this.gl.createFramebuffer();
  this.canary.pollute(index,fb);
 }

 native(index,fb,view,vao){
  this.pollute(index,fb);
  bindNative(this.gl,fb,view.viewport,vao,this.canaryUnits);
  this.canary?.verify(index,fb,view,vao);
 }

 draw(pass,view,fb,linear=false){
  if(!this.active){this.detachBorrowedTextures();return;}
  if(!fb)throw new Error('A borrowed WebGL framebuffer is required');
  this.pass=pass;this.eye=view.eye;
  const {renderer,gl,xrRT,camera,box}=this;
  const v=view.viewport;
  camera.matrixWorld.fromArray(view.matrix);
  camera.matrixWorldInverse.fromArray(view.viewMatrix);
  camera.projectionMatrix.fromArray(view.projection);
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  const lens=viewSpaceLens(view.viewMatrix,this.lens);
  box.eye(view,lens,camera.projectionMatrixInverse);
  if(pass==='C')this.pollute(2,fb);
  renderer.resetState();
  resetSharedState(gl,this.canaryUnits);
  xrRT.texture.colorSpace=linear?T.LinearSRGBColorSpace:T.SRGBColorSpace;
  renderer.setRenderTargetFramebuffer(xrRT,fb);
  try{
   xrRT.viewport.set(v.x,v.y,v.width,v.height);
   xrRT.scissor.copy(xrRT.viewport);
   renderer.setRenderTarget(xrRT);
   renderer.setScissorTest(true);
   selectColorOutput(gl,fb);
   // Query the bound Pass A target only on first use / replacement. The XR
   // layer's antialias flag alone says nothing about its sample count.
   if(pass==='A'){
    this.sampleCache??=new WeakMap();
    if(!this.sampleCache.has(fb)){
     const kind=this.desktop?(linear?'desktop-hdr':'desktop-sdr'):isXRFramebuffer(fb)?'xr-layer':'offscreen';
     let sampleBuffers=null,samples=null;
     try{
      sampleBuffers=gl.getParameter(gl.SAMPLE_BUFFERS);
      samples=gl.getParameter(gl.SAMPLES);
     }catch{} // Keep unavailable counts distinct from single-sample.
     this.sampleCache.set(fb,Object.freeze({kind,sampleBuffers,samples,
      multisampled:sampleBuffers==null||samples==null?null:sampleBuffers===1&&samples>1}));
    }
    this.stageTarget=this.sampleCache.get(fb);
   }
   if(pass==='C')this.canary?.verify(2,fb,view,null);
   // Compile per output colour space, under the actual borrowed target.
   // No framebuffer or XRFrame escapes the synchronous draw.
   const key=this.variant=pass+(linear?'Linear':'Display');
   if(!this.warmups.has(key)){
    const programs=new Set();
    for(const scene of pass==='A'?[box.A,box.punch]:[box.C]){
     // Include the stage lights in the cold compilation even when the first
     // cue hides the building. Three counts lights with traverseVisible.
     const parent=scene===box.A&&box.compileRoot;
     const visible=parent?.visible;
     let materials;
     try{
      if(parent)parent.visible=true;
      materials=renderer.compile(scene,camera);
     }finally{if(parent)parent.visible=visible;}
     for(const mat of materials){
      const program=renderer.properties.get(mat).currentProgram;
      if(program&&!programs.has(program)){
       releaseShaders(gl,program);
       programs.add(program);
      }
     }
    }
    this.warmups.set(key,programs);
    this.warmed=false;
   }
   if(this.error)throw this.error;
   // Do not force a synchronous link by drawing immediately after submitting a new variant.
   if(this.production&&!this.warmed)return;
   renderer.render(box[pass],camera);
   if(pass==='A'&&lens&&!this.error)renderer.render(box.punch,camera);
   if(this.error)throw this.error;
   const programs=renderer.info.programs;
   if(this.production&&programs.length!==this.programCount){
    this.programCount=programs.length;
    const program=programs[programs.length-1];
    this.lastProgram={count:this.programCount,frameId:this.frameId,pass,eye:view.eye,variant:key,
     programId:program?.id,programName:program?.name};
    globalThis.__xrRecorder?.mark?.('stage-programs',this.lastProgram);
   }
  }finally{
   this.detachBorrowedTextures();
   renderer.setRenderTargetFramebuffer(xrRT,undefined);
   // Drop the WebGLState framebuffer cache as well as the RT properties.
   renderer.resetState();
  }
 }

 dispose(){
  if(this.disposed)return;
  this.disposed=true;
  if(this.canaryTarget)this.gl.deleteFramebuffer(this.canaryTarget);
  this.detachBorrowedTextures();
  if(this.detachOnLoss)this.gl.canvas.removeEventListener('webglcontextlost',this.detachOnLoss);
  this.shadowView=this.reflectionView=null;
  // Include variants created outside the warm-up passes.
  if(!this.gl.isContextLost())for(const entry of this.renderer.info.programs)releaseShaders(this.gl,entry);
  this.box?.dispose();this.warmups?.clear();
  this.renderer.properties.remove(this.xrRT);
  this.renderer.dispose();
  if(!this.gl.isContextLost())for(const texture of this.placeholders)this.gl.deleteTexture(texture);
  this.placeholders.length=0;
  // Never dispose an external render target or forceContextLoss here.
 }
}
