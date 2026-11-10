import {identity,pickPlane,multiply,translated} from './math.js';

export function surfaceFromPlane(plane,viewer){
 const m=plane.matrix,normal=m.slice(4,7),right=m.slice(0,3),front=m.slice(8,11),origin=m.slice(12,15);
 const horizontal=Math.abs(normal[1])>.85;
 const flip=horizontal?normal[1]<0:normal.reduce((sum,v,k)=>sum+v*(viewer[k]-origin[k]),0)<0;
 if(flip)for(let k=0;k<3;k++){normal[k]*=-1;front[k]*=-1;}
 return{id:plane.id,spaceId:plane.spaceId,origin:{x:origin[0],y:origin[1],z:origin[2]},right,normal,front,orientation:plane.orientation?.toLowerCase()??null,source:'WEBXR_PLANE'};
}
export class SpatialPlacement{
 constructor(){this.height=1.6;this.yaw=0;this.alignment='upright';this.reset(null);}
 reset(spaceId){this.spaceId=spaceId;this.phase='choose';this.selected=null;this.pending=null;this.placed=null;this.activeSourceId=null;this.dragSourceId=null;}
 choose(input,planes,viewer){
  if(this.phase==='placed'||this.dragSourceId||!input.ray||input.spaceId!==this.spaceId)return false;
  const hit=pickPlane(input.ray,planes.filter(p=>p.spaceId===this.spaceId));if(!hit)return false;
  const plane=planes.find(p=>p.id===hit.planeId);this.selected={...plane,matrix:[...plane.matrix],polygon:plane.polygon.map(p=>[...p])};
  this.pending={position:[...hit.position],viewer:[...viewer],surface:surfaceFromPlane(plane,viewer)};this.activeSourceId=input.id;this.dragSourceId=null;this.phase='preview';return true;
 }
 beginDrag(input,planes,viewer){if(!this.choose(input,planes,viewer))return false;this.dragSourceId=input.id;return true;}
 drag(input){
  if(this.phase!=='preview'||!input?.pressed||input.id!==this.dragSourceId||input.spaceId!==this.spaceId)return false;
  const hit=pickPlane(input.ray,[this.selected]);if(hit)this.pending.position=[...hit.position];return !!hit;
 }
 endDrag(input){
  if(input?.id!==this.dragSourceId)return false;
  if(input.spaceId===this.spaceId){const hit=pickPlane(input.ray,[this.selected]);if(hit)this.pending.position=[...hit.position];}
  this.dragSourceId=null;return true;
 }
 confirm(){
  if(this.phase!=='preview'||!this.pending||this.dragSourceId)return false;
  const {position,viewer}=this.pending;
  const facingYaw=this.placed?.facingYaw??Math.atan2(viewer[0]-position[0],viewer[2]-position[2]);
  this.placed=structuredClone({...this.pending,spaceId:this.spaceId,facingYaw});this.phase='placed';this.pending=null;this.selected=null;return true;
 }
 reposition(){this.phase='choose';this.pending=null;this.selected=null;this.activeSourceId=null;this.dragSourceId=null;}
 cancel(){this.phase=this.placed?'placed':'choose';this.pending=null;this.selected=null;this.dragSourceId=null;}
 get transform(){
  if(!this.placed||this.placed.spaceId!==this.spaceId)return null;
  const [x,y,z]=this.placed.position;return{anchor:{x,y,z},height:this.height,yaw:this.yaw+(this.alignment==='upright'?this.placed.facingYaw:0),surface:this.placed.surface,alignment:this.alignment};
 }
 get previewMatrix(){
  if(!this.pending)return null;const m=identity(),{position,surface}=this.pending;
  if(this.alignment==='surface'){m.set(surface.right,0);m.set(surface.normal,4);m.set(surface.front,8);}
  return multiply(translated(...position),m);
 }
 snapshot(){return{phase:this.phase,spaceId:this.spaceId,placed:this.placed,pending:this.pending,dragging:!!this.dragSourceId,dragSourceId:this.dragSourceId,height:this.height,yaw:this.yaw,alignment:this.alignment};}
}
