import {distance} from './math.js';
import {XR_HAND_JOINTS} from './hand-joints.js';

export const PROBE_OPTIONAL_FEATURES=['anchors','hit-test','mesh-detection','depth-sensing'];
export const PROBE_DEPTH_SENSING={
 usagePreference:['cpu-optimized','gpu-optimized'],
 dataFormatPreference:['luminance-alpha','float32']
};

const round=(value,digits=1)=>{
 if(!Number.isFinite(value))return null;
 const factor=10**digits;
 return Math.round(value*factor)/factor;
};

const pushUnique=(list,value,limit=24)=>{
 if(value==null||value===''||list.includes(value)||list.length>=limit)return;
 list.push(value);
};

const angleBetweenDeg=(a,b)=>{
 const la=Math.hypot(a[0],a[1],a[2]),lb=Math.hypot(b[0],b[1],b[2]);
 if(la<1e-6||lb<1e-6)return null;
 const cos=Math.max(-1,Math.min(1,(a[0]*b[0]+a[1]*b[1]+a[2]*b[2])/(la*lb)));
 return Math.acos(cos)*180/Math.PI;
};

export class SpaceProProbe{
 constructor(session,layer,renderScale,record,state,onChange){
  this.session=session;this.record=record;this.state=state;this.onChange=onChange;
  this.active=true;this.anchorTested=false;this.angleSamples=[];this.palmSamples=[];
  const enabled=new Set(record.enabledFeatures||[]);
  const has=feature=>record.enabledFeatures?enabled.has(feature):null;
  let nativeScaleFactor=null;
  try{
   if(typeof globalThis.XRWebGLLayer?.getNativeFramebufferScaleFactor==='function'){
    nativeScaleFactor=round(globalThis.XRWebGLLayer.getNativeFramebufferScaleFactor(session),3);
   }
  }catch{}
  const fbW=layer.framebufferWidth,fbH=layer.framebufferHeight;
  const nativeEstimatedFramebuffer=nativeScaleFactor>0&&renderScale>0?{
   width:Math.round(fbW*nativeScaleFactor/renderScale),
   height:Math.round(fbH*nativeScaleFactor/renderScale)
  }:null;
  let depthUsage=null,depthFormat=null,depthError=null;
  try{depthUsage=session.depthUsage??null;}catch(error){depthError=`${error.name}: ${error.message}`;}
  try{depthFormat=session.depthDataFormat??null;}catch(error){depthError??=`${error.name}: ${error.message}`;}
  this.summary={
   display:{
    currentScaleFactor:round(renderScale,3),
    nativeScaleFactor,
    framebuffer:{width:fbW,height:fbH},
    nativeEstimatedFramebuffer,
    eyeViewports:{},
    frameRate:Number.isFinite(session.frameRate)?session.frameRate:null,
    supportedFrameRates:session.supportedFrameRates?Array.from(session.supportedFrameRates):null
   },
   anchors:{
    enabled:has('anchors'),
    createAnchorApi:null,
    persistentHandleApi:typeof globalThis.XRAnchor?.prototype?.requestPersistentHandle==='function',
    restorePersistentApi:typeof session.restorePersistentAnchor==='function',
    deletePersistentApi:typeof session.deletePersistentAnchor==='function',
    liveTest:{status:'pending',createOk:false,persistOk:false,restoreOk:false,deleteOk:false,error:null}
   },
   hands:{
    enabled:has('hand-tracking'),
    jointTotal:XR_HAND_JOINTS.length,
    seen:{left:false,right:false},
    maxJointsTracked:{left:0,right:0},
    targetRayModes:[],
    profiles:[],
    rayFingerAngleDeg:{samples:0,median:null,max:null},
    palmLengthMm:null,
    minThumbIndexMm:null,
    minThumbMiddleMm:null,
    visibilityBlurredCount:session.visibilityState==='visible-blurred'?1:0
   },
   environment:{
    planeLabels:[],
    unlabeledPlaneCount:0,
    rawOrientations:[],
    meshDetection:{enabled:has('mesh-detection'),apiAvailable:false,maxCount:0},
    depthSensing:{enabled:has('depth-sensing'),usage:depthUsage,dataFormat:depthFormat,apiError:depthError},
    hitTest:{enabled:has('hit-test'),apiAvailable:typeof session.requestHitTestSource==='function'}
   }
  };
  record.spacePro=this.summary;
 }

 onVisibility(value){
  if(value==='visible-blurred')this.summary.hands.visibilityBlurredCount++;
 }

 sample(frame,reference,layer,views,planes,inputs){
  if(!this.active)return;
  const {display,anchors,hands,environment}=this.summary;
  display.framebuffer={width:layer.framebufferWidth,height:layer.framebufferHeight};
  if(Number.isFinite(this.session.frameRate))display.frameRate=this.session.frameRate;
  for(const view of views){
   if(view.viewport&&(view.eye==='left'||view.eye==='right')){
    display.eyeViewports[view.eye]={width:view.viewport.width,height:view.viewport.height};
   }
  }
  let unlabeled=0;
  for(const plane of planes){
   if(plane.label)pushUnique(environment.planeLabels,plane.label);
   else unlabeled++;
   if(plane.rawOrientation)pushUnique(environment.rawOrientations,plane.rawOrientation);
  }
  environment.unlabeledPlaneCount=Math.max(environment.unlabeledPlaneCount,unlabeled);
  try{
   const meshes=frame.detectedMeshes;
   if(meshes!=null){
    environment.meshDetection.apiAvailable=true;
    environment.meshDetection.maxCount=Math.max(environment.meshDetection.maxCount,meshes.size??0);
   }
  }catch{}
  for(const input of inputs){
   pushUnique(hands.targetRayModes,input.targetRayMode);
   for(const profile of input.profiles||[])pushUnique(hands.profiles,profile);
   if(input.kind!=='hand')continue;
   const side=input.handedness==='left'||input.handedness==='right'?input.handedness:null;
   if(side){
    hands.seen[side]=true;
    const trackedCount=input.jointMatrices?input.jointMatrices.filter(Boolean).length:(input.joints?.filter(Boolean).length??0);
    hands.maxJointsTracked[side]=Math.max(hands.maxJointsTracked[side],trackedCount);
   }
   const joints=input.joints;
   if(!joints)continue;
   const wrist=joints[0],thumb=joints[4],indexBase=joints[5],indexTip=joints[8],middleBase=joints[9],middleTip=joints[12];
   if(wrist&&middleBase){
    const mm=distance(wrist,middleBase)*1000;
    if(mm>25&&mm<160){
     this.palmSamples.push(mm);
     if(this.palmSamples.length>90)this.palmSamples.shift();
     const sorted=[...this.palmSamples].sort((a,b)=>a-b);
     hands.palmLengthMm=round(sorted[Math.floor(sorted.length/2)],1);
    }
   }
   if(thumb&&indexTip){
    const mm=round(distance(thumb,indexTip)*1000,1);
    if(mm!==null&&(hands.minThumbIndexMm===null||mm<hands.minThumbIndexMm))hands.minThumbIndexMm=mm;
   }
   if(thumb&&middleTip){
    const mm=round(distance(thumb,middleTip)*1000,1);
    if(mm!==null&&(hands.minThumbMiddleMm===null||mm<hands.minThumbMiddleMm))hands.minThumbMiddleMm=mm;
   }
   if(input.ray?.direction&&indexBase&&indexTip){
    const finger=[indexTip[0]-indexBase[0],indexTip[1]-indexBase[1],indexTip[2]-indexBase[2]];
    const deg=angleBetweenDeg(input.ray.direction,finger);
    if(deg!==null){
     this.angleSamples.push(deg);
     if(this.angleSamples.length>120)this.angleSamples.shift();
     const sorted=[...this.angleSamples].sort((a,b)=>a-b);
     hands.rayFingerAngleDeg={
      samples:this.angleSamples.length,
      median:round(sorted[Math.floor(sorted.length/2)],1),
      max:round(sorted.at(-1),1)
     };
    }
   }
  }
  anchors.createAnchorApi=typeof frame.createAnchor==='function';
  if(!this.anchorTested){
   this.anchorTested=true;
   this.runAnchorTest(frame,reference,planes);
  }
 }

 async runAnchorTest(frame,reference,planes){
  const {anchors}=this.summary,live=anchors.liveTest;
  if(anchors.enabled===false||!anchors.createAnchorApi||typeof globalThis.XRRigidTransform!=='function'){
   live.status='unsupported';
   this.state.event('space-pro-anchor-test',{status:live.status,enabled:anchors.enabled,createAnchorApi:anchors.createAnchorApi});
   this.onChange?.();
   return;
  }
  live.status='running';
  this.onChange?.();
  let anchor=null,restored=null,handle=null;
  try{
   const floor=planes.find(p=>p.orientation==='horizontal'&&Math.abs(p.matrix[5])>.85);
   const pos=floor?floor.matrix.slice(12,15):[0,0,-1];
   anchor=await frame.createAnchor(new XRRigidTransform({x:pos[0],y:pos[1],z:pos[2]}),reference);
   if(!this.active)return;
   live.createOk=!!anchor;
   const canPersist=typeof anchor?.requestPersistentHandle==='function';
   anchors.persistentHandleApi=canPersist;
   if(!canPersist){
    live.status='create-only';
    this.state.event('space-pro-anchor-test',{status:live.status,createOk:true,persistOk:false});
    return;
   }
   handle=await anchor.requestPersistentHandle();
   if(!this.active)return;
   live.persistOk=typeof handle==='string'&&handle.length>0;
   if(!live.persistOk||!anchors.restorePersistentApi){
    live.status=live.persistOk?'persist-only':'create-only';
    this.state.event('space-pro-anchor-test',{status:live.status,createOk:live.createOk,persistOk:live.persistOk});
    return;
   }
   restored=await this.session.restorePersistentAnchor(handle);
   if(!this.active)return;
   live.restoreOk=!!restored;
   live.status=live.restoreOk?'passed':'failed';
   this.state.event('space-pro-anchor-test',{status:live.status,createOk:live.createOk,persistOk:live.persistOk,restoreOk:live.restoreOk});
  }catch(error){
   if(!this.active)return;
   live.error={name:error?.name||'Error',message:String(error?.message||error).slice(0,200)};
   live.status=live.createOk?'create-only':'failed';
   this.state.event('space-pro-anchor-test',{status:live.status,error:live.error});
  }finally{
   try{restored?.delete?.();}catch{}
   try{anchor?.delete?.();}catch{}
   if(handle&&typeof this.session.deletePersistentAnchor==='function'){
    try{await this.session.deletePersistentAnchor(handle);live.deleteOk=true;}catch{}
   }
   this.onChange?.();
  }
 }

 dispose(){this.active=false;}
}
