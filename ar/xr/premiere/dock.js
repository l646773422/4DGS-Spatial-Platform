import {add,cross,dot,scale,sub} from '../../objects/hand-space.js';

// Positions, mesh and cursor use metres in the same unscaled world basis.
export const rows=Object.freeze([
 ['play','reality','venue','more','exit'],
 ['replay','mute','palm','lens','comfort','sandbox']
].map((ids,row)=>Object.freeze({ids,width:ids.length*.137,height:.108,y:row*.18,step:.137})));
export function anchorDock(viewer){
 const yaw=Math.atan2(viewer[8],viewer[10]),c=Math.cos(yaw),s=Math.sin(yaw);
 const right=[c,0,-s],normal=[.8660254*s,.5,.8660254*c],up=cross(normal,right);
 const center=sub(Array.from(viewer.slice(12,15)),scale(normal,1.1));
 return {right,normal,up,center,matrix:[...right,0,...up,0,...normal,0,...center,1]};
}
export function keyCenter(pose,id){
 const row=rows.find(r=>r.ids.includes(id));
 return add(pose.center,add(scale(pose.up,row.y),scale(pose.right,(row.ids.indexOf(id)+.5)*row.step-row.width/2)));
}
export function hitDock(pose,expanded,ray){
 if(!pose||!ray)return null;
 const {center,normal,right,up}=pose;
 const denom=dot(normal,ray.direction);
 if(denom>-.15)return null;
 const t=dot(normal,sub(center,ray.origin))/denom;
 if(t<=.01||t>3)return null;
 const at=add(ray.origin,scale(ray.direction,t)),local=sub(at,center);
 const x=dot(local,right),y=dot(local,up);
 for(const row of rows){
  if(row.y&&!expanded)break;
  if(Math.abs(y-row.y)>=row.height/2||Math.abs(x)>=row.width/2)continue;
  const id=row.ids[Math.floor((x+row.width/2)/row.step)];
  return {at,id};
 }
 return null;
}
export class StagePillV2{
 constructor(){this.reset();}
 reset(){this.pose=null;this.expanded=false;this.focus=null;this.touched=-Infinity;}
 place(frame){
  const eye=Array.from(frame.viewerMatrix.slice(12,15));
  const moved=this.eye&&Math.hypot(...sub(eye,this.eye))>.55;
  if(!this.pose||this.space!==frame.spaceId||moved&&!this.expanded&&!this.focus){
   this.eye=eye;
   this.pose=anchorDock(frame.viewerMatrix);this.space=frame.spaceId;
   this.touched=frame.time;
  }
 }
 view(frame,state){
  const visible=this.focus||this.expanded||state.ended||frame.time-this.touched<4000;
  return {...state,expanded:this.expanded,matrix:this.pose.matrix,focus:this.focus,opacity:visible?1:.34};
 }
}
