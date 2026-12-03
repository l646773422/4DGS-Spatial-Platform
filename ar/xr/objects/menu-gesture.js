import {distance} from '../../spatial/math.js';

export const MENU_HOLD_MS=1800;
const TRACKING_GAP_MS=150;

export function updateMenuPinch(previous,joints,time){
 const thumb=joints?.[4],index=joints?.[8];
 if(!joints?.[0]||!thumb||!index)return null;
 const gap=distance(thumb,index);
 if(gap>.038)return {phase:'open',time};
 if(!previous||time<=previous.time||time-previous.time>TRACKING_GAP_MS)return null;
 if(previous.phase==='latched')return {...previous,time};
 if(gap>.030||previous.phase==='open'&&gap>=.024)return {phase:'open',time};
 const start=previous.start??time;
 return {phase:time-start>=MENU_HOLD_MS?'latched':'holding',time,start};
}
