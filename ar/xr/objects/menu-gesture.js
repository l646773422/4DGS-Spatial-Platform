import {distance} from '../../spatial/math.js';

const HOLD_MS=900,TRACKING_GAP_MS=150;

export function updateMenuPinch(previous,joints,time){
 const thumb=joints?.[4],index=joints?.[8];
 if(!joints?.[0]||!thumb||!index)return null;
 const gap=distance(thumb,index);
 if(gap>.038)return {phase:'open',time};
 if(!previous||time<=previous.time||time-previous.time>TRACKING_GAP_MS)return null;
 if(previous.phase==='latched')return {...previous,time};
 if(gap>.030||previous.phase==='open'&&gap>=.024)return {phase:'open',time};
 const start=previous.start??time;
 return {phase:time-start>=HOLD_MS?'latched':'holding',time,start};
}
