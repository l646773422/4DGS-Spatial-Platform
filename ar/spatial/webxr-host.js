import {timestamp} from './error-detail.js';
import {rayFromMatrix,distance} from './math.js';
import {registerXRFramebuffer} from './gl-state.js';
import {readHandJoints} from './hand-joints.js';
import {RoomAnchor} from './room-anchor.js';
import {SpaceProProbe,PROBE_OPTIONAL_FEATURES,PROBE_DEPTH_SENSING} from './space-pro-probe.js';

export function xrLayerOptions(params,accumulation,{defaultAntialias=false,defaultFoveation=null}={}){
 const msaa=params.get('xrMsaa');
 const antialias=msaa==='1'?true:msaa==='0'?false:defaultAntialias===true;
 const raw=params.get('foveation')?.trim();
 const value=raw==='off'?0:raw?Number(raw):NaN;
 const fixedFoveation=value>=0&&value<=1?value:defaultFoveation;
 return {accumulation,antialias,fixedFoveation};
}

function configureFoveation(layer,value){
 const supported='fixedFoveation' in layer;
 if(supported&&value!=null){
  try{layer.fixedFoveation=value;}
  catch(error){return {supported,actual:layer.fixedFoveation??null,error:error.name};}
 }
 return {supported,actual:layer.fixedFoveation??null};
}

// The runtime can request lower fill cost before our timing window is full.
// Agree on a single stereo ratio before getViewport locks the native views.
function followViewportHint(views,record){
 if(record.viewportScalingUnavailable||!views.length)return;
 let ratio=1;
 for(const view of views){
  const value=view.recommendedViewportScale;
  if(!Number.isFinite(value)||value<=0||value>1||typeof view.requestViewportScale!=='function')return;
  ratio=Math.min(ratio,value);
 }
 if(ratio===(record.requestedViewportScale??1))return;
 try{
  for(const view of views)view.requestViewportScale(ratio);
  record.requestedViewportScale=ratio;
 }catch{
  // Some runtimes expose the method on layers that cannot be resized.
  for(const view of views)try{view.requestViewportScale(1);}catch{}
  record.viewportScalingUnavailable=true;
 }
}

// Owns the session, reference space, raw XR objects and framebuffer lifetime.
// Consumers receive plain frame snapshots; render targets stay in this family.
export class WebXRSessionHost{
 constructor(canvas,state,callbacks={},options={}){
  if(typeof options.rendererFactory!=='function')throw new Error('A compatible graphics binding is required');
  this.options=options;
  this.pressedInputs=new Set();this.cancelledInputs=new Set();
  this.canvas=canvas;this.state=state;this.callbacks=callbacks;this.serial=0;this.planeIds=new WeakMap();this.inputIds=new WeakMap();this.id=0;this.phase='idle';this.rafId=null;this.contextLost=false;this.consecutiveFrameErrors=0;
  this.onContextLost=event=>{
   event.preventDefault();
   this.contextLost=true;
   const error=new Error('WebGL 上下文丢失，请重新进入。');
   error.context=this.contextLoss(event.statusMessage);
   if(this.phase==='stopping')this.state.secondary('webgl-context',error);
   else this.stop('contextlost',error,'webgl-context');
  };
  this.onContextRestored=()=>{this.contextLost=false;globalThis.__xrRecorder?.mark?.('webgl-context-restored',null,true);};
  this.bindCanvas(canvas);
 }
 contextLoss(statusMessage){
  const recorder=globalThis.__xrRecorder;
  return {statusMessage:statusMessage||'',phase:this.phase,lastAllocation:recorder?.lastAllocation??null,
   lastCompletedStep:recorder?.frames?.lastCompletedStep??null};
 }
 bindCanvas(canvas){
  this.canvas=canvas;
  canvas.addEventListener('webglcontextlost',this.onContextLost);
  canvas.addEventListener('webglcontextrestored',this.onContextRestored);
 }
 ensureHealthyCanvas(){
  if(!this.contextLost&&!this.gl?.isContextLost?.())return;
  this.rotateCanvas();
 }
 rotateCanvas(){
  const old=this.canvas;
  if(old){
   old.removeEventListener('webglcontextlost',this.onContextLost);
   old.removeEventListener('webglcontextrestored',this.onContextRestored);
  }
  if(old&&typeof old.cloneNode==='function'){
   const fresh=old.cloneNode(false);
   old.parentNode?.replaceChild(fresh,old);
   this.bindCanvas(fresh);
  }else if(old){
   this.bindCanvas(old);
  }
  this.gl=null;
  this.contextLost=false;
 }
 releaseGlContext(){
  this.ensureHealthyCanvas();
  const gl=this.gl;
  this.gl=null;
  if(!gl)return;
  // The compositor may still be releasing its layer after the XR end event.
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  gl.useProgram(null);
 }
 async start(mode='full',sessionMode='immersive-ar'){
  if(this.phase!=='idle')return;this.phase='starting';const serial=++this.serial;
  const request={requiredFeatures:mode==='full'?['local-floor','plane-detection']:[],optionalFeatures:mode==='full'?['hand-tracking','dom-overlay']:['local-floor','plane-detection','hand-tracking','dom-overlay'],domOverlay:{root:document.getElementById('overlay')}};
  const premiere=mode==='premiere';
  const hands=mode==='hands'||mode==='room'||premiere;
  if(premiere){
   // The show is placed from the viewer on local-floor. On PICO even an
   // optional plane request can transfer the foreground to Room Capture.
   request.requiredFeatures=['local-floor'];
   request.optionalFeatures=['hand-tracking'];
   delete request.domOverlay;
  }else if(hands){
   request.requiredFeatures=['local-floor','hand-tracking'];
   request.optionalFeatures=sessionMode==='immersive-ar'&&!this.options.skipOptionalPlanes?['plane-detection']:[];
   delete request.domOverlay;
  }
  if(mode==='room'){
   request.requiredFeatures.push('plane-detection','anchors');request.optionalFeatures=[];
  }
  if(this.options.probeDiagnostics&&!hands){
   for(const feature of PROBE_OPTIONAL_FEATURES)if(!request.optionalFeatures.includes(feature))request.optionalFeatures.push(feature);
   request.depthSensing=PROBE_DEPTH_SENSING;
  }
  const record=this.state.begin(mode,{requiredFeatures:request.requiredFeatures,optionalFeatures:request.optionalFeatures});
  record.sessionMode=sessionMode;record.runId=globalThis.__xrRecorder?.runId;this.callbacks.change?.();
  let session;
  try{
   // Invoked before the first await: retains the original button's user activation.
   session=await navigator.xr.requestSession(sessionMode,request);
   if(serial!==this.serial){
    try{await session.end();}catch(error){this.state.secondary('late-session-end',error,record);}
    if(this.state.current===record&&this.phase==='stopping')this.ended(this.session);
    return;
   }
   this.session=session;
   session.addEventListener('end',()=>{
    if(this.session!==session)return;
    record.nativeEnd={...timestamp(),phase:this.phase,frameId:record.frames,visibility:record.visibility};
    this.ended(session);
   });
   this.callbacks.trace?.mark('session-granted',{planes:request.optionalFeatures.includes('plane-detection'),
    anchors:request.optionalFeatures.includes('anchors')});
   record.enabledFeatures=session.enabledFeatures?Array.from(session.enabledFeatures):null;
   record.environmentBlendMode=session.environmentBlendMode||'unreported';record.visibility=session.visibilityState;
   record.domOverlay=session.domOverlayState?.type||null;
   record.roomCapture={available:!premiere&&typeof session.initiateRoomCapture==='function',requested:false,busy:false,status:'idle'};
   this.ensureHealthyCanvas();
   // Float needs a single-sample source for the eye-depth blit.
   const antialias=this.options.antialias===true&&(this.options.accumulation??'direct')==='direct';
   const stencil=this.options.stencil===true;
   this.gl=this.canvas.getContext('webgl2',{alpha:true,antialias:false,stencil,xrCompatible:true,powerPreference:'high-performance'});if(!this.gl||this.gl.isContextLost())throw new Error('此浏览器无法创建 WebGL2 上下文。');
   await this.gl.makeXRCompatible();if(!this.owns(session,serial))return;
   const nativeScale=this.options.renderScale==='native'
    ?(typeof XRWebGLLayer!=='undefined'&&typeof XRWebGLLayer.getNativeFramebufferScaleFactor==='function'
     ?XRWebGLLayer.getNativeFramebufferScaleFactor(session):1)
    :Number(this.options.renderScale??1);
   const renderScale=Number.isFinite(nativeScale)&&nativeScale>0?nativeScale:1;
   this.layer=new XRWebGLLayer(session,this.gl,{alpha:true,depth:true,antialias,stencil,
    ignoreDepthValues:sessionMode==='immersive-ar'&&this.options.ignoreDepthValues===true,framebufferScaleFactor:renderScale});
   const fixedFoveation=configureFoveation(this.layer,this.options.fixedFoveation);
   const layerAntialias=this.layer.antialias??null;
   let targetFrameRate=null;
   const desiredRate=this.options.targetFrameRate??(premiere?72:null);
   if(desiredRate&&typeof session.updateTargetFrameRate==='function'){
    const rates=session.supportedFrameRates?Array.from(session.supportedFrameRates):null;
    if(!rates||rates.includes(desiredRate)){
     try{await session.updateTargetFrameRate(desiredRate);targetFrameRate=session.frameRate??desiredRate;}
     catch{}
     if(!this.owns(session,serial))return;
    }
   }
   record.layerOptions={stencil,antialias:layerAntialias??antialias,renderScale,layerAntialias,fixedFoveation,
    frameRate:session.frameRate??null,targetFrameRate};
   this.callbacks.trace?.mark('layer-ready',{renderScale,layerAntialias,fixedFoveation,frameRate:session.frameRate??null,targetFrameRate});
   session.updateRenderState({baseLayer:this.layer,depthNear:.05,depthFar:220});
   if(this.options.probeDiagnostics)this.probe=new SpaceProProbe(session,this.layer,renderScale,record,this.state,this.callbacks.change);
   try{this.reference=await session.requestReferenceSpace('local-floor');record.referenceSpace='local-floor';}
   catch(error){if(mode==='full'||hands)throw error;this.reference=await session.requestReferenceSpace('local');record.referenceSpace='local';this.state.event('reference-fallback',{to:'local',reason:error.message});}
   if(!this.owns(session,serial))return;
   this.viewerSpace=await session.requestReferenceSpace('viewer');
   if(!this.owns(session,serial))return;
   this.sessionSerial=serial;this.spaceVersion=0;record.spaceId=`webxr-${serial}-0`;
   if(mode==='room')this.roomAnchor=new RoomAnchor(session,this.options.roomHandle);
   this.reference.addEventListener('reset',()=>{
    if(this.session!==session)return;
    if(this.roomAnchor){this.roomAnchor.base=null;this.callbacks.hidden?.();}
    else this.invalidateSpace('reference-reset');
   });
   session.addEventListener('visibilitychange',()=>{
    if(this.session!==session)return;
    record.visibility=session.visibilityState;this.probe?.onVisibility(record.visibility);this.state.event('visibility',{value:record.visibility});
    this.callbacks.trace?.mark('xr-visibility');
    if(record.visibility==='hidden'||(premiere&&record.visibility==='visible-blurred')){
     this.cancelInputs();this.renderer?.suspend?.();this.callbacks.hidden?.();
    }
    this.callbacks.change?.();
   });
   session.addEventListener('inputsourceschange',event=>{
    if(this.session!==session)return;
    for(const source of event.removed||[]){this.cancelInput(source);this.cancelledInputs.delete(source);}
    this.state.event('inputs-changed',{count:session.inputSources.length});
   });
   const eventInput=event=>{
    const reference=this.roomAnchor?.offset??this.reference;
    const input=this.input(event.frame,event.inputSource,false,reference),viewer=event.frame.getPose(this.viewerSpace,reference);
    return {input,planes:this.planes(event.frame,reference),viewer:viewer?Array.from(viewer.transform.matrix):null};
   };
   session.addEventListener('selectstart',event=>{
    if(this.phase!=='running'||event.frame.session!==this.session||record.roomCapture.busy)return;
    this.cancelledInputs.delete(event.inputSource);this.pressedInputs.add(event.inputSource);
    try{const {input,planes,viewer}=eventInput(event);this.state.event('select-start',{sourceId:input.id,kind:input.kind});this.callbacks.press?.(input,planes,viewer);}catch(error){this.state.error('input-start',error);this.cancelInput(event.inputSource);}this.callbacks.change?.();
   });
   session.addEventListener('selectend',event=>{
    if(this.phase!=='running'||event.frame.session!==this.session)return;this.pressedInputs.delete(event.inputSource);
    try{const {input}=eventInput(event);this.state.event('select-end',{sourceId:input.id,kind:input.kind});this.callbacks.release?.(input);}catch(error){this.state.error('input-end',error);this.cancelledInputs.add(event.inputSource);this.cancelInput(event.inputSource);}this.callbacks.change?.();
   });
   session.addEventListener('select',event=>{
    if(this.phase!=='running'||event.frame.session!==this.session||record.roomCapture.busy||this.cancelledInputs.has(event.inputSource)||!Array.from(session.inputSources).includes(event.inputSource))return;
    // Input-event frames disallow getViewerPose(); getPose(viewerSpace, ref)
    // gives a valid same-event viewer transform without borrowing an old XRFrame.
    try{const {input,planes,viewer}=eventInput(event);record.selects++;this.state.event('select',{sourceId:input.id,kind:input.kind,ray:!!input.ray});this.callbacks.select?.(input,planes,viewer);}
    catch(error){this.state.error('input',error);}this.callbacks.change?.();
   });
   if(premiere&&this.options.prepareRenderer){
    await this.options.prepareRenderer();
    if(!this.owns(session,serial))return;
   }
   this.renderer=this.options.rendererFactory(this.gl);record.webgl={version:this.gl.getParameter(this.gl.VERSION),renderer:this.gl.getParameter(this.gl.RENDERER),alpha:this.gl.getContextAttributes()?.alpha};
   globalThis.__xrRecorder?.captureGl?.(this.gl);
   globalThis.__xrRecorder?.mark?.('xr-session-started',{mode,sessionMode,renderScale,framebuffer:[this.layer.framebufferWidth,this.layer.framebufferHeight],blendMode:record.environmentBlendMode,features:record.enabledFeatures},true);
   this.phase='running';this.intervals=[];this.lastTime=null;this.lastUi=0;this.consecutiveFrameErrors=0;
   this.state.event('session-started',{mode,referenceSpace:record.referenceSpace,enabledFeatures:record.enabledFeatures,blendMode:record.environmentBlendMode});
   this.callbacks.ready?.(this.renderer.api??null);
   const evidence=this.callbacks.evidence?.();
   let firstFrameError;
   const active=()=>this.session===session&&this.phase==='running';
   const tick=(time,native)=>{
    if(this.session!==session||this.phase!=='running')return;
    this.rafId=null;
    record.lastRenderedViews=0;
    try{
     if(this.pendingLayer&&(!session.renderState?.baseLayer||session.renderState.baseLayer===this.pendingLayer)){
      this.layer=this.pendingLayer;
      this.pendingLayer=null;
      registerXRFramebuffer(this.layer.framebuffer);
      record.framebuffer={width:this.layer.framebufferWidth,height:this.layer.framebufferHeight};
      if(record.layerOptions){
       record.layerOptions.layerAntialias=this.layer.antialias??null;
       record.layerOptions.antialias=this.layer.antialias??record.layerOptions.antialias;
      }
      this.renderer?.onLayerReconfigured?.();
     }
     record.frames++;
     const predicted=native.predictedDisplayTime??time;
     evidence?.begin(record.frames,predicted,session.visibilityState);
     // Some PICO visibility transitions deliver an invalid XR timestamp close
     // to minus system uptime. Keep genuine stalls in the performance timeline.
     if(premiere&&(!Number.isFinite(time)||time<0)){
      record.invalidTimestamps=(record.invalidTimestamps??0)+1;
      time=Math.max(this.lastTime??0,performance.now());
     }
     if(this.lastTime!==null){this.intervals.push(time-this.lastTime);if(this.intervals.length>180)this.intervals.shift();}this.lastTime=time;
     const anchored=this.roomAnchor?.referenceFor(native,this.reference,()=>{
      const list=this.planes(native,this.reference,false);
      return this.options.findRoomFloor?this.options.findRoomFloor(list):list.find(this.options.isRoomFloor);
     });
     const reference=anchored??this.reference;
     let renderedViews=0;
     const viewer=native.getViewerPose(reference);record.tracking=!!viewer;record.emulatedPosition=viewer?.emulatedPosition??null;
     evidence?.pose(!!viewer);
     if(viewer&&session.visibilityState!=='hidden'){
      if(premiere&&session.visibilityState==='visible')followViewportHint(viewer.views,record);
      const views=Array.from(viewer.views,view=>{const viewport=this.layer.getViewport(view);return{eye:view.eye,projection:Array.from(view.projectionMatrix),viewMatrix:Array.from(view.transform.inverse.matrix),matrix:Array.from(view.transform.matrix),viewport:viewport?{x:viewport.x,y:viewport.y,width:viewport.width,height:viewport.height}:null};});
      const planes=record.roomCapture.busy?[]:this.planes(native,reference);
      const inputs=record.roomCapture.busy||(premiere&&session.visibilityState!=='visible')?[]:
       Array.from(session.inputSources,source=>this.input(native,source,hands||!!this.probe,reference));
      this.probe?.sample(native,reference,this.layer,views,planes,inputs);
      const display=premiere&&(!Number.isFinite(predicted)||predicted<0)?time:predicted;
      const frame={frameId:record.frames,time,evidence,visibility:session.visibilityState,environmentBlendMode:record.environmentBlendMode,
       framebufferWidth:this.layer.framebufferWidth,framebufferHeight:this.layer.framebufferHeight,displayTimeSeconds:display/1000,spaceId:record.spaceId,viewerMatrix:Array.from(viewer.transform.matrix),views,planes,inputs,
       roomWait:this.roomAnchor&&!anchored?this.roomAnchor.status:null};
      record.viewCount=views.length;record.eyes=views.map(v=>v.eye);record.views=views;record.viewerPosition=Array.from(viewer.transform.position?['x','y','z'].map(k=>viewer.transform.position[k]):frame.viewerMatrix.slice(12,15));
      const left=views.find(v=>v.eye==='left'),right=views.find(v=>v.eye==='right');record.ipdMm=left&&right?Math.round(distance(left.matrix.slice(12,15),right.matrix.slice(12,15))*10000)/10:null;
      record.framebuffer={width:this.layer.framebufferWidth,height:this.layer.framebufferHeight};
      record.inputs=inputs.map(({id,kind,handedness,targetRayMode,profiles,pressed,ray,grip,buttons})=>({id,kind,handedness,targetRayMode,profiles,pressed,ray:!!ray,grip:!!grip,buttons}));
      evidence?.step('input');
      globalThis.__xrRecorder?.captureViews?.(frame);
      const scene=this.callbacks.frame?.(frame);
      if(!active())return;
      if(scene){
       evidence?.scene(scene);
       const fb=this.layer.framebuffer;
       registerXRFramebuffer(fb);
       renderedViews=this.renderer.render(frame,scene,fb);
       if(!active())return;
       record.lastRenderedViews=renderedViews;record.renderedViews+=renderedViews;
      }
     }else{record.lastRenderedViews=0;record.inputs=[];record.locatedPlanes=0;this.renderer.clear(this.layer.framebuffer);evidence?.step('clear');this.cancelInputs();this.renderer.suspend?.();this.callbacks.hidden?.();}
     if(!active())return;
     this.callbacks.measure?.(time,renderedViews);
     evidence?.step('measure');
     this.consecutiveFrameErrors=0;
     firstFrameError=null;
     if(time-this.lastUi>250){this.lastUi=time;const sorted=[...this.intervals].sort((a,b)=>a-b);const median=sorted[Math.floor(sorted.length/2)];record.callbackHz=median>0?Math.round(1000/median):null;this.callbacks.change?.();}
    }catch(error){
     if(!active()){this.state.secondary('frame-release',error,record);return;}
     const lost=this.contextLost||this.gl?.isContextLost?.();
     const detail=this.state.error('frame',error);
     if(lost)detail.context={...detail.context,...this.contextLoss(error?.message)};
     this.consecutiveFrameErrors++;
     evidence?.failure(this.consecutiveFrameErrors);
     firstFrameError??=detail;
     if(lost||this.roomAnchor?.error||this.consecutiveFrameErrors>=3){
      this.stop(lost?'contextlost':this.roomAnchor?.error?'room-anchor':'frame-errors',lost?detail:firstFrameError);
      return;
     }
     this.callbacks.change?.();
    }
    if(!active())return;
    try{this.rafId=session.requestAnimationFrame(tick);evidence?.step('rAF');}
    catch(error){this.stop('raf-failure',error,'rAF');return;}
    evidence?.end(this.consecutiveFrameErrors);
   };
   this.rafId=session.requestAnimationFrame(tick);this.callbacks.change?.();
  }catch(error){
   if(serial!==this.serial||session&&this.session!==session){
    if(!session&&this.state.current===record&&this.phase==='stopping')this.ended(this.session);
    return;
   }
   await this.stop('startup-failure',error,'session-start');
  }
 }
 invalidateSpace(reason){
  const record=this.state.current;if(!this.session||!record)return;
  this.cancelInputs();record.spaceId=`webxr-${this.sessionSerial}-${++this.spaceVersion}`;record.planes=[];record.planeCount=record.locatedPlanes=0;
  this.state.event('space-reset',{spaceId:record.spaceId,reason});this.callbacks.reset?.();
 }
 async captureRoom(){
  const session=this.session,record=this.state.current,capture=record?.roomCapture;
  if(this.phase!=='running'||!capture?.available||capture.requested)return false;
  Object.assign(capture,{requested:true,busy:true,status:'requesting',startedAt:new Date().toISOString()});
  this.cancelInputs();this.renderer?.suspend?.();record.planes=[];record.planeCount=record.locatedPlanes=0;
  this.state.event('room-capture-requested');this.callbacks.change?.();
  try{
   // Call synchronously in the original click/select task. A resolved promise
   // may be a system no-op; it is not evidence of a completed room scan.
   await session.initiateRoomCapture();
   if(this.session!==session||this.phase!=='running')return false;
   Object.assign(capture,{status:'returned',returnedAt:new Date().toISOString()});
   this.invalidateSpace('room-capture-returned');this.state.event('room-capture-returned');return true;
  }catch(error){
   if(this.session!==session||this.phase!=='running')return false;
   Object.assign(capture,{status:'error',error:{name:error.name,message:String(error.message).slice(0,300)}});this.state.error('room-capture',error);return false;
  }finally{
   capture.busy=false;
   if(this.session===session){this.callbacks.change?.();}
  }
 }
 owns(session,serial){return this.session===session&&this.serial===serial&&this.phase==='starting';}
 planes(frame,reference=this.reference,recordUpdate=true){
  const record=this.state.current;let detected;
  if(record?.mode==='premiere')return [];
  try{detected=frame.detectedPlanes;}catch(error){if(!this.planeError){this.planeError=true;this.state.event('plane-api-unavailable',{name:error.name,message:error.message});}}
  if(recordUpdate){record.planeApi=detected!=null;record.planeCount=detected?.size??0;record.planeCountMax=Math.max(record.planeCountMax,record.planeCount);}
  const planes=[];
  if(detected)for(const plane of detected){
   if(!this.planeIds.has(plane))this.planeIds.set(plane,`plane-${++this.id}`);const pose=frame.getPose(plane.planeSpace,reference);if(!pose)continue;
   const polygon=Array.from(plane.polygon||[],p=>[p.x,p.y,p.z]);if(polygon.length<3||polygon.length>2048||!polygon.flat().every(Number.isFinite))continue;
   planes.push({id:this.planeIds.get(plane),spaceId:record.spaceId,matrix:Array.from(pose.transform.matrix),polygon,orientation:plane.orientation?.toLowerCase()??null,rawOrientation:plane.orientation??null,label:plane.semanticLabel||null,revision:plane.lastChangedTime??JSON.stringify(polygon)});
  }
  if(recordUpdate){record.locatedPlanes=planes.length;record.planes=planes.slice(0,24).map(p=>({id:p.id,orientation:p.orientation,rawOrientation:p.rawOrientation,label:p.label,vertices:p.polygon.length,position:p.matrix.slice(12,15),normal:p.matrix.slice(4,7)}));}
  return planes;
 }
 input(frame,source,includeJoints=false,reference=this.reference){
  if(!this.inputIds.has(source))this.inputIds.set(source,`input-${++this.id}`);
  const pose=source.targetRaySpace?frame.getPose(source.targetRaySpace,reference):null,grip=source.gripSpace?frame.getPose(source.gripSpace,reference):null;
  let hand=null;
  if(includeJoints&&source.hand){
   const jointMatrices=(this.options.trackHandMeshes?.()||!!this.probe)?[]:null;
   hand={joints:readHandJoints(frame,source.hand,reference,jointMatrices),jointMatrices};
  }
  return{...(this.state.current.mode==='premiere'?{gamepad:source.gamepad}:{}),id:this.inputIds.get(source),spaceId:this.state.current.spaceId,kind:source.hand?'hand':source.targetRayMode==='tracked-pointer'?'controller':source.targetRayMode,handedness:source.handedness,targetRayMode:source.targetRayMode,profiles:Array.from(source.profiles||[]),pressed:this.pressedInputs.has(source),ray:pose?rayFromMatrix(pose.transform.matrix):null,grip:grip?Array.from(grip.transform.matrix):null,buttons:Array.from(source.gamepad?.buttons||[],b=>({pressed:b.pressed,value:Math.round(b.value*100)/100})),...hand};
 }
 cancelInput(source){
  if(this.pressedInputs.delete(source))this.cancelledInputs.add(source);
  const id=this.inputIds.get(source);if(id)this.callbacks.cancel?.({id,spaceId:this.state.current?.spaceId});
 }
 cancelInputs(){for(const source of [...this.pressedInputs])this.cancelInput(source);}
 release(stage,fn){
  try{fn();}catch(error){this.state.secondary(stage,error);}
 }
 cancelFrame(session){
  if(this.rafId==null)return;
  this.release('cancel-rAF',()=>session?.cancelAnimationFrame?.(this.rafId));
  this.rafId=null;
 }
 async stop(reason='user-exit',error,stage=reason){
  if(this.phase==='idle'||this.phase==='stopping')return;
  const session=this.session,record=this.state.current;
  this.state.stop(reason,this.phase,error,stage);
  this.serial++;
  this.phase='stopping';
  this.release('stopping-ui',()=>this.callbacks.change?.());
  this.cancelFrame(session);
  // An unresolved native prompt can still grant a live session. User retries
  // must wait for that grant to be closed, even when no renderer was created.
  if(!session&&reason==='user-exit')return;
  if(session){
   try{await session.end();}
   catch(endError){this.state.secondary('session-end',endError,record);}
  }
  if(this.session===session)this.ended(session);
 }
 ended(session){
  if(this.session!==session)return;
  const record=this.state.current;
  if(!record?.stopReason)this.state.stop('native-end',this.phase);
  this.session=null;this.phase='stopping';this.serial++;
  this.cancelFrame(session);
  this.release('anchor-release',()=>this.roomAnchor?.dispose());this.roomAnchor=null;
  this.release('probe-release',()=>this.probe?.dispose());this.probe=null;
  this.release('inputs-release',()=>this.cancelInputs());
  this.pressedInputs.clear();this.cancelledInputs.clear();this.planeIds=new WeakMap();this.inputIds=new WeakMap();
  if(record?.roomCapture?.busy)Object.assign(record.roomCapture,{busy:false,status:'ended'});
  // Abort pending scene uploads and worker jobs while their GL owner is alive.
  this.release('scene-release',()=>this.callbacks.beforeRelease?.(record));
  this.release('renderer-release',()=>this.renderer?.dispose());
  this.renderer=null;this.layer=null;this.pendingLayer=null;
  if(this.gl)this.release('context-release',()=>this.releaseGlContext());
  this.reference=null;this.viewerSpace=null;this.planeError=false;
  this.state.end();this.phase='idle';
  this.release('end-ui',()=>this.callbacks.end?.(record));
  this.callbacks.change?.();
 }
 getGraphicsStatus(){
  const layer=this.pendingLayer??this.layer;
  const liveLayer=this.layer;
  const views=this.state.current?.views;
  const eyeW=views?.[0]?.viewport?.width??(liveLayer?.framebufferWidth?Math.round(liveLayer.framebufferWidth/2):0);
  const eyeH=views?.[0]?.viewport?.height??(liveLayer?.framebufferHeight??0);
  return {
   active:this.phase==='running'&&!!liveLayer,
   pendingSwap:!!this.pendingLayer,
   eyeWidth:eyeW,
   eyeHeight:eyeH,
   framebufferWidth:liveLayer?.framebufferWidth??0,
   framebufferHeight:liveLayer?.framebufferHeight??0,
   renderScale:Number(this.options.renderScale??1),
   antialias:layer?.antialias??(this.options.antialias===true),
   fixedFoveation:layer&&'fixedFoveation' in layer?(layer.fixedFoveation??this.options.fixedFoveation??0):(this.options.fixedFoveation??0)
  };
 }
 reconfigureGraphics({renderScale,antialias,fixedFoveation}={}){
  const nextScale=Number.isFinite(Number(renderScale))&&Number(renderScale)>0?Number(renderScale):Number(this.options.renderScale??1);
  const nextMsaa=typeof antialias==='boolean'?antialias:(this.options.antialias===true);
  const nextFov=Number.isFinite(Number(fixedFoveation))?Math.max(0,Math.min(1,Number(fixedFoveation))):(this.options.fixedFoveation??null);
  const prevScale=Number(this.options.renderScale??1);
  const prevMsaa=this.options.antialias===true;
  this.options.renderScale=nextScale;
  this.options.antialias=nextMsaa;
  if(nextFov!=null)this.options.fixedFoveation=nextFov;
  if(this.phase!=='running'||!this.session||!this.gl||!this.layer){
   return {applied:false,deferred:false,status:this.getGraphicsStatus()};
  }
  const needLayerSwap=Math.abs(nextScale-prevScale)>1e-4||nextMsaa!==prevMsaa;
  const record=this.state.current;
  if(needLayerSwap){
   try{
    const effAntialias=nextMsaa&&(this.options.accumulation??'direct')==='direct';
    const stencil=this.options.stencil===true;
    const sessionMode=record?.sessionMode??'immersive-vr';
    const nextLayer=new XRWebGLLayer(this.session,this.gl,{
     alpha:true,depth:true,antialias:effAntialias,stencil,
     ignoreDepthValues:sessionMode==='immersive-ar'&&this.options.ignoreDepthValues===true,
     framebufferScaleFactor:nextScale
    });
    const fovState=configureFoveation(nextLayer,nextFov);
    this.session.updateRenderState({baseLayer:nextLayer});
    this.pendingLayer=nextLayer;
    if(record){
     record.layerOptions={
      ...(record.layerOptions||{}),
      antialias:nextLayer.antialias??effAntialias,
      renderScale:nextScale,
      layerAntialias:nextLayer.antialias??null,
      fixedFoveation:fovState
     };
    }
    globalThis.__xrRecorder?.mark?.('xr-layer-reconfigured',{
     renderScale:nextScale,antialias:nextLayer.antialias??effAntialias,fixedFoveation:fovState.actual,
     framebuffer:[nextLayer.framebufferWidth,nextLayer.framebufferHeight]
    },true);
    return {applied:true,swapped:true,deferred:false,status:this.getGraphicsStatus()};
   }catch(error){
    this.pendingLayer=null;
    this.state.event('layer-reconfigure-deferred',{message:error?.message||String(error)});
    if(nextFov!=null)configureFoveation(this.layer,nextFov);
    return {applied:false,swapped:false,deferred:true,error:error?.message||String(error),status:this.getGraphicsStatus()};
   }
  }
  if(nextFov!=null){
   const targetLayer=this.pendingLayer??this.layer;
   const fovState=configureFoveation(targetLayer,nextFov);
   if(record?.layerOptions)record.layerOptions.fixedFoveation=fovState;
   globalThis.__xrRecorder?.mark?.('xr-foveation-updated',{fixedFoveation:fovState.actual},true);
  }
  return {applied:true,swapped:false,deferred:false,status:this.getGraphicsStatus()};
 }
}
