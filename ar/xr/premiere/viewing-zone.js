import {STAGE_VIEW_DISTANCE} from '../objects/stage/stage-root.js';

export const SEAT=Object.freeze([0,1.55,STAGE_VIEW_DISTANCE]);
export const FOCUS=Object.freeze([0,1.25,0]);
export const SEAT_RADIUS=1.35;
// Projected WebXR poses round to Float32, including points on the boundary.
const EPSILON=1e-6;

// Invert the fixed StageRoot, never the animated set or the handheld dancer.
export function viewingZone(root,m){
 if(!root||!m)return null;
 const dx=m[12]-root.center[0],dz=m[14]-root.center[2];
 const c=Math.cos(root.yaw),s=Math.sin(root.yaw);
 const x=c*dx-s*dz,y=m[13]-root.center[1],z=s*dx+c*dz;
 const distance=Math.hypot(x,z-SEAT[2]);
 const beyondRadius=distance>SEAT_RADIUS+EPSILON;
 const outside=beyondRadius||z<2.25-EPSILON||y<.85-EPSILON||y>2.20+EPSILON;
 const yaw=Math.hypot(m[8],m[10])>1e-5?Math.atan2(m[8],m[10]):Math.atan2(-m[2],m[0]);
 const heading=yaw-root.yaw;
 const right=-x*Math.cos(heading)+(z-SEAT[2])*Math.sin(heading);
 const forward=x*Math.sin(heading)+(z-SEAT[2])*Math.cos(heading);
 const arrow=beyondRadius?Math.atan2(forward,right):y<.85?Math.PI/2:-Math.PI/2;
 return {outside,x,y,z,heading,arrow};
}
