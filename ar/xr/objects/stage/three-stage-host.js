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
  this.pipelinePrimedKeys=new Set();
  this.primedPipelineDraws=0;
  this.warmed=false;
  this.warmedProgramCount=null;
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
 borrowActorShadow(payload){
  if(!this.box?.setActorShadow)return;
  if(!payload){this.box.setActorShadow(null);return;}
  this.box.setActorShadow({
   ...payload,
   sunMap:this.borrowTexture(payload.sunTex,'actorShadowSunView'),
   blur1Map:this.borrowTexture(payload.blur1Tex,'actorShadowBlur1View'),
   blur2Map:this.borrowTexture(payload.blur2Tex,'actorShadowBlur2View'),
   aoMap:this.borrowTexture(payload.aoTex,'actorShadowAoView')
  });
 }
 detachBorrowedTextures(){
  if(!this.borrowing)return;
  this.borrowing=false;
  if(this.reflectionView)this.renderer.properties.remove(this.reflectionView);
  if(this.shadowView)this.renderer.properties.remove(this.shadowView);
  if(this.actorShadowSunView)this.renderer.properties.remove(this.actorShadowSunView);
  if(this.actorShadowBlur1View)this.renderer.properties.remove(this.actorShadowBlur1View);
  if(this.actorShadowBlur2View)this.renderer.properties.remove(this.actorShadowBlur2View);
  if(this.actorShadowAoView)this.renderer.properties.remove(this.actorShadowAoView);
  this.box?.shadow?.bind(null);
  this.box?.setReflection?.(null);
  this.box?.setActorShadow?.(null);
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
  const programCount=this.renderer.info.programs.length;
  const runtimeCompiles=this.warmedProgramCount==null?0:Math.max(0,programCount-this.warmedProgramCount);
  return {id:this.id??'probe',ready:this.warmed===true,calls:render.calls,triangles:render.triangles,
   stageTarget:this.stageTarget,stageExperiments:this.box?.experiments,
   geometries:memory.geometries,textures:memory.textures,ledger:this.box?.ledger,
   lastProgram:this.lastProgram,programCount,warmedProgramCount:this.warmedProgramCount,runtimeCompiles,
   primedPipelines:this.primedPipelineDraws,pipelinePrimedKeys:[...this.pipelinePrimedKeys]};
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
   if(this.warmed&&this.warmedProgramCount==null){
    this.warmedProgramCount=renderer.info.programs.length;
    this.programCount=this.warmedProgramCount;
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
     // Three r170 keys ShaderMaterial programs by active scene light counts
     // (even when lights:false). Compile both with compileRoot visible (stage
     // lights active) and, for non-stage overlays like openings, with
     // compileRoot hidden so toggling stage visibility never recompiles mid-show.
     const parent=scene===box.A&&box.compileRoot;
     const visible=parent?.visible;
     const compiled=new Set();
     const collect=mats=>{
      for(const mat of mats){
       const program=renderer.properties.get(mat).currentProgram;
       if(program&&!programs.has(program)){
        releaseShaders(gl,program);
        programs.add(program);
       }
       compiled.add(mat);
      }
     };
     try{
      if(parent)parent.visible=true;
      collect(renderer.compile(scene,camera));
      if(parent){
       parent.visible=false;
       for(const child of scene.children){
        if(child!==parent)collect(renderer.compile(child,camera,scene));
       }
      }
     }finally{if(parent)parent.visible=visible;}
    }
    this.warmups.set(key,programs);
    this.warmed=false;
    this.warmedProgramCount=null;
   }
   if(this.error)throw this.error;
   // Do not force a synchronous link by drawing immediately after submitting a new variant.
   if(this.production&&!this.warmed)return;
   // Issue a 1x1 real draw (real colorWriteMask=RGBA, MSAA RenderPass, depth/blend
   // states) for EVERY mesh in this pass once per target variant so ANGLE/Adreno
   // compiles all VkPipelines and uploads all textures/mipmaps behind the loading
   // screen instead of stalling on first visibility (snap, grotto, title, stage).
   if(!this.pipelinePrimedKeys.has(key)){
    this.primePipelines(key,pass,camera,v);
    if(this.error)throw this.error;
   }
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

 primePipelines(key,pass,camera,v){
  const {renderer,gl,xrRT,box}=this;
  const scenes=pass==='A'?[box.A,box.punch]:[box.C];
  const saved=[];
  const restore=()=>{
   for(let i=saved.length-1;i>=0;i--){
    const entry=saved[i];
    entry.obj.visible=entry.visible;
    entry.obj.frustumCulled=entry.frustumCulled;
    if(entry.geo){
     entry.geo.drawRange.start=entry.drawStart;
     entry.geo.drawRange.count=entry.drawCount;
    }
    if(entry.hasInstanceCount)entry.geo.instanceCount=entry.instanceCount;
    if(entry.isInstancedMesh)entry.obj.count=entry.meshCount;
   }
  };
  xrRT.viewport.set(v.x,v.y,1,1);
  xrRT.scissor.set(v.x,v.y,1,1);
  renderer.setRenderTarget(xrRT);
  renderer.setScissorTest(true);
  try{
   for(const scene of scenes){
    saved.length=0;
    scene.traverse(obj=>{
     const geo=obj.geometry;
     const rec={obj,visible:obj.visible,frustumCulled:obj.frustumCulled,geo:null,drawStart:0,drawCount:Infinity,hasInstanceCount:false,instanceCount:0,isInstancedMesh:false,meshCount:0};
     obj.visible=true;
     obj.frustumCulled=false;
     if(geo&&!geo.groups?.length&&geo.drawRange?.count===0){
      const verts=geo.index?geo.index.count:geo.attributes?.position?.count??0;
      if(verts>0){
       rec.geo=geo;rec.drawStart=geo.drawRange.start;rec.drawCount=geo.drawRange.count;
       geo.drawRange.start=0;geo.drawRange.count=Math.min(3,verts);
      }
     }
     if(geo?.isInstancedBufferGeometry&&geo.instanceCount===0){
      rec.geo=rec.geo??geo;rec.drawStart=geo.drawRange.start;rec.drawCount=geo.drawRange.count;
      rec.hasInstanceCount=true;rec.instanceCount=geo.instanceCount;
      geo.instanceCount=1;
     }
     if(obj.isInstancedMesh&&obj.count===0){
      rec.isInstancedMesh=true;rec.meshCount=obj.count;
      obj.count=1;
     }
     saved.push(rec);
    });
    const parent=scene===box.A&&box.compileRoot;
    if(parent)parent.visible=true;
    renderer.render(scene,camera);
    this.primedPipelineDraws++;
    if(parent){
     parent.visible=false;
     renderer.render(scene,camera);
     this.primedPipelineDraws++;
    }
    restore();
   }
  }finally{
   restore();
   gl.colorMask(true,true,true,true);
   gl.depthMask(true);
   gl.clearColor(0,0,0,0);
   gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
   xrRT.viewport.set(v.x,v.y,v.width,v.height);
   xrRT.scissor.set(v.x,v.y,v.width,v.height);
   renderer.setRenderTarget(xrRT);
   renderer.setScissorTest(true);
   this.pipelinePrimedKeys.add(key);
   if(this.warmed){
    this.warmedProgramCount=renderer.info.programs.length;
    this.programCount=this.warmedProgramCount;
   }
  }
 }

 dispose(){
  if(this.disposed)return;
  this.disposed=true;
  if(this.canaryTarget)this.gl.deleteFramebuffer(this.canaryTarget);
  this.detachBorrowedTextures();
  if(this.detachOnLoss)this.gl.canvas.removeEventListener('webglcontextlost',this.detachOnLoss);
  this.shadowView=this.reflectionView=null;
  this.actorShadowSunView=this.actorShadowBlur1View=this.actorShadowBlur2View=this.actorShadowAoView=null;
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
