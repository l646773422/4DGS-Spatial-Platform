import {STAGE_VIEW_DISTANCE} from '../objects/stage/stage-root.js';

export const SEAT=Object.freeze([0,1.55,STAGE_VIEW_DISTANCE]);
export const FOCUS=Object.freeze([0,1.25,0]);
export const SEAT_RADIUS=1.35;
const STAGE_SEATS=Object.freeze({
 'coastal-retreat':Object.freeze({
  seat:Object.freeze([-0.18,1.24,2.70]),
  focus:Object.freeze([-0.18,0.84,-1.50]),
  radius:1.45,
  minZ:1.10
 })
});
export function seatForStage(stageId){
 return STAGE_SEATS[stageId]??{seat:SEAT,focus:FOCUS,radius:SEAT_RADIUS,minZ:2.25};
}
// Projected WebXR poses round to Float32, including points on the boundary.
const EPSILON=1e-6;

// Invert the fixed StageRoot, never the animated set or the handheld dancer.
export function viewingZone(root,m,stageId=null){
 if(!root||!m)return null;
 const {seat,radius,minZ}=seatForStage(stageId);
 const dx=m[12]-root.center[0],dz=m[14]-root.center[2];
 const c=Math.cos(root.yaw),s=Math.sin(root.yaw);
 const x=c*dx-s*dz,y=m[13]-root.center[1],z=s*dx+c*dz;
 const distance=Math.hypot(x-seat[0],z-seat[2]);
 const beyondRadius=distance>radius+EPSILON;
 const outside=beyondRadius||z<minZ-EPSILON||y<.85-EPSILON||y>2.20+EPSILON;
 const yaw=Math.hypot(m[8],m[10])>1e-5?Math.atan2(m[8],m[10]):Math.atan2(-m[2],m[0]);
 const heading=yaw-root.yaw;
 const right=-(x-seat[0])*Math.cos(heading)+(z-seat[2])*Math.sin(heading);
 const forward=(x-seat[0])*Math.sin(heading)+(z-seat[2])*Math.cos(heading);
 const arrow=beyondRadius?Math.atan2(forward,right):y<.85?Math.PI/2:-Math.PI/2;
 return {outside,x,y,z,heading,arrow};
}
