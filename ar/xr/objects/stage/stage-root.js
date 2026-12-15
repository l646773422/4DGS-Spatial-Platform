// Metres, right-handed, Y-up. The session host has already applied RoomAnchor.offset
// to both the saved layout and the viewer. Never transform either a second time.
export const STAGE_VIEW_DISTANCE=4.2;

function inFrontOf(viewer){
 // Project the headset's forward axis onto the floor. When looking vertically
 // up/down, recover the heading from the horizontal right vector instead.
 const yaw=Math.hypot(viewer[8],viewer[10])>1e-5
  ?Math.atan2(viewer[8],viewer[10]):Math.atan2(-viewer[2],viewer[0]);
 return {x:viewer[12]-STAGE_VIEW_DISTANCE*Math.sin(yaw),
  z:viewer[14]-STAGE_VIEW_DISTANCE*Math.cos(yaw),yaw};
}

export class StageRoot {
 constructor(){this.reset();}

 reset(){this.layoutId=null;this.pose=null;}

 // layoutId identifies an authored placement, e.g. the original transform
 // object. Ignore temporary overrides for palm, giant and telekinesis poses.
 update(frame,{stageCenter,floorY,yaw,layoutId=null}={}){
  const {spaceId,viewerMatrix,roomWait}=frame;
  if(this.pose?.spaceId!==spaceId||this.layoutId!==layoutId)this.reset();
  if(roomWait||spaceId==null)return null;
  if(this.pose)return this.pose;
  if(!stageCenter&&!viewerMatrix)return null;

  const fallback=stageCenter?null:inFrontOf(viewerMatrix);
  const x=stageCenter?stageCenter[0]:fallback.x;
  const y=floorY??stageCenter?.[1]??0;
  const z=stageCenter?stageCenter[2]:fallback.z;
  const angle=yaw??fallback?.yaw??0;
  if(![x,y,z,angle].every(Number.isFinite))throw new RangeError('无效的舞台坐标或朝向');
  const c=Math.cos(angle),s=Math.sin(angle);
  const center=Object.freeze([x,y,z]);
  const matrix=Object.freeze([c,0,-s,0, 0,1,0,0, s,0,c,0, x,y,z,1]);
  this.layoutId=layoutId;
  this.pose=Object.freeze({spaceId,center,yaw:angle,matrix});
  return this.pose;
 }
}
