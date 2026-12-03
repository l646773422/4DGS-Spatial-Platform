import {add,cross,norm,scale,sub,unit} from '../../objects/hand-space.js';
import {graspExtension,measureFingers} from './hand-interaction.js';

export const PLAY_SPEED={normal:{label:'原速',rate:1},slow:{label:'慢动作',rate:.35},freeze:{label:'子弹时间',rate:0}};
export const DANCER_SIZE={stage:'原尺寸',giant:'巨人',palm:'掌上舞者'};
export const REWIND_MS=3000;

export function openPalm(joints){
 const wrist=joints?.[0],index=joints?.[5],middle=joints?.[9],little=joints?.[17];
 const thumb=joints?.[4],tip=joints?.[8];
 if(!wrist||!index||!middle||!little||!thumb||!tip||norm(sub(thumb,tip))<.035)return null;
 const normal=unit(cross(sub(middle,wrist),sub(index,little)));
 if(normal[1]<.45||(graspExtension(measureFingers(joints))??0)<.84)return null;
 return add(add(scale(wrist,.36),scale(middle,.64)),scale(normal,.026));
}

export function performanceTransform(transform,size,palm,viewer){
 if(size==='giant')return {...transform,height:transform.height*1.8};
 if(size!=='palm'||!palm)return transform;
 const [x,y,z]=palm;
 return {...transform,anchor:{x,y,z},height:.22,yaw:Math.atan2(viewer[0]-x,viewer[2]-z)};
}
