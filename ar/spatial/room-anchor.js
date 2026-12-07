// All scene coordinates, including hand input and physics, share the anchor's frame.
export class RoomAnchor {
 constructor(session,handle){
  this.session=session;this.handle=handle;this.active=true;
  this.floorY=null;this.lastPose=null;
  this.status=handle?'正在找回已保存的房间位置，请环视房间':'请看向标定好的地面';
  if(handle)this.acquire(()=>session.restorePersistentAnchor(handle),'无法恢复房间锚点，请回到原房间重试或新建布局');
 }

 async acquire(request,message){
  this.pending=true;
  try{
   const anchor=await request();
   if(!this.active){anchor.delete();return;}
   this.anchor=anchor;
   this.status='正在定位房间锚点，请环视房间';
  }catch(error){this.error=new Error(message,{cause:error});}
  finally{this.pending=false;}
 }

 referenceFor(frame,reference,getFloor){
  if(this.error)throw this.error;
  if(!this.anchor){
   if(!this.pending&&!this.handle){
    const floor=getFloor?.();
    if(floor){
     const [x,y,z]=floor.matrix.slice(12,15);
     this.acquire(()=>frame.createAnchor(new XRRigidTransform({x,y,z}),reference),'无法在标定地面上创建空间锚点');
    }
   }
   return null;
  }
  const pose=frame.getPose(this.anchor.anchorSpace,reference);
  if(!pose)return null;
  const matrix=pose.transform.matrix;
  if(typeof getFloor==='function'&&typeof XRRigidTransform==='function'){
   const floor=getFloor();
   if(floor)this.floorY=floor.matrix[13];
   const ax=matrix[12],ay=matrix[13],az=matrix[14],yaw=Math.atan2(matrix[8],matrix[10]);
   const targetY=this.floorY!==null?this.floorY:(Math.abs(ay)>.35?0:ay);
   const needsLevel=Math.abs(ay-targetY)>.05||Math.abs(matrix[5]-1)>.02;
   if(needsLevel){
    const last=this.lastPose;
    const moved=!last||!last.leveled||Math.abs(ax-last.x)>5e-4||Math.abs(targetY-last.y)>5e-4||Math.abs(az-last.z)>5e-4||
     Math.abs(Math.atan2(Math.sin(yaw-last.yaw),Math.cos(yaw-last.yaw)))>5e-4;
    if(this.base!==reference||moved){
     const half=yaw*.5;
     const transform=new XRRigidTransform({x:ax,y:targetY,z:az},{x:0,y:Math.sin(half),z:0,w:Math.cos(half)});
     this.offset=reference.getOffsetReferenceSpace(transform);
     this.matrix=Array.from(transform.matrix);
     this.lastPose={x:ax,y:targetY,z:az,yaw,leveled:true};
     this.base=reference;
    }
    return this.offset;
   }
   if(this.base!==reference||!this.matrix||this.lastPose?.leveled||matrix.some((v,i)=>Math.abs(v-this.matrix[i])>5e-4)){
    this.offset=reference.getOffsetReferenceSpace(pose.transform);
    this.matrix=Array.from(matrix);
    this.lastPose={x:ax,y:ay,z:az,yaw,leveled:false};
    this.base=reference;
   }
   return this.offset;
  }
  if(this.base!==reference||!this.matrix||matrix.some((v,i)=>Math.abs(v-this.matrix[i])>5e-4)){
   this.offset=reference.getOffsetReferenceSpace(pose.transform);
   this.matrix=Array.from(matrix);this.base=reference;
  }
  return this.offset;
 }

 async save(commit){
  if(!this.active||!this.anchor)throw new Error('房间锚点尚未就绪');
  if(typeof this.anchor.requestPersistentHandle!=='function')throw new Error('当前浏览器不支持保存房间锚点');
  const handle=this.handle??await this.anchor.requestPersistentHandle();
  let result;
  try{
   if(!this.active)throw new Error('会话已结束');
   result=commit(handle);
  }catch(error){
   if(!this.handle)await this.session.deletePersistentAnchor(handle).catch(()=>{});
   throw error;
  }
  this.handle=handle;
  return result;
 }

 dispose(){
  this.active=false;
  const anchor=this.anchor;
  this.anchor=null;this.offset=null;this.base=null;this.matrix=null;this.lastPose=null;this.floorY=null;
  try{anchor?.delete();}catch{}
 }
}
