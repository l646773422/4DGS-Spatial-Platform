import {add,cross,dot,norm,scale,sub,unit} from '../../objects/hand-space.js';
import {graspExtension,measureFingers} from './hand-interaction.js';

export const PLAY_SPEED={normal:{label:'原速',rate:1},slow:{label:'慢动作',rate:.35},freeze:{label:'子弹时间',rate:0}};
export const DANCER_SIZE={stage:'原尺寸',giant:'巨人',palm:'掌上舞者'};
export const REWIND_MS=3000;

function openPalm(joints,side){
 const wrist=joints?.[0],index=joints?.[5],middle=joints?.[9],little=joints?.[17];
 const thumb=joints?.[4],tip=joints?.[8];
 if(!wrist||!index||!middle||!little||!thumb||!tip||norm(sub(thumb,tip))<.035)return null;
 const across=sub(index,little);
 const normal=scale(unit(cross(sub(middle,wrist),across)),side==='left'?1:-1);
 if(normal[1]<.45||(graspExtension(measureFingers(joints))??0)<.84)return null;
 const center=add(scale(wrist,.36),scale(add(index,little),.32));
 return {center,normal,innerEdge:little,inward:unit(scale(across,-1))};
}

export function joinedPalms(leftJoints,rightJoints){
 const left=openPalm(leftJoints,'left'),right=openPalm(rightJoints,'right');
 if(!left||!right||norm(sub(left.innerEdge,right.innerEdge))>.04)return null;
 // Adjacent little-finger edges must face each other, with room for both palms.
 const span=sub(right.center,left.center);
 if(dot(span,left.inward)<.025||dot(span,right.inward)>-.025)return null;
 return add(scale(add(left.center,right.center),.5),scale(unit(add(left.normal,right.normal)),.026));
}

export function performanceTransform(transform,size,palm,viewer){
 if(size==='giant')return {...transform,height:transform.height*1.8};
 if(size!=='palm'||!palm)return transform;
 const [x,y,z]=palm;
 return {...transform,anchor:{x,y,z},height:.22,yaw:Math.atan2(viewer[0]-x,viewer[2]-z)};
}
