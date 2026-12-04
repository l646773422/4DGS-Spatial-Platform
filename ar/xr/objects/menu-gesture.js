import {add,cross,dot,norm,scale,sub,unit} from '../../objects/hand-space.js';
import {distance} from '../../spatial/math.js';
import {graspExtension,measureFingers} from './hand-interaction.js';

export const MENU_HOLD_MS=1800;
export const PALM_BUTTON_RADIUS=.010;
export const PALM_POKE_DISTANCE=.034;
export const PALM_RELEASE_DISTANCE=.052;
export const PALM_MENU_COOLDOWN_MS=450;
export const PALM_MENU_OPEN_MS=200;
export const PALM_MENU_CLOSE_MS=180;
const PALM_GRACE_MS=180;
const TRACKING_GAP_MS=150;

const valid=p=>p?.length===3&&p.every(Number.isFinite);
const clamp01=v=>Math.max(0,Math.min(1,v));

// Legacy pinch export kept for backwards compatibility; active menu toggle now uses palmMenuAnchor + updatePalmMenu.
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

// Detect left palm open and turned toward the viewer's face inside the front field of view.
export function palmMenuAnchor(leftJoints,viewerMatrix){
 if(!leftJoints||!viewerMatrix)return null;
 const wrist=leftJoints[0],index=leftJoints[5],middle=leftJoints[9],little=leftJoints[17];
 if(!valid(wrist)||!valid(index)||!valid(middle)||!valid(little))return null;

 // Require a relaxed open palm (rejects fists, resting hands and snap poses).
 const ext=graspExtension(measureFingers(leftJoints));
 if(ext!==null&&ext<.72)return null;

 const palmAxis=sub(middle,wrist);
 if(norm(palmAxis)<1e-4)return null;
 const palmUp=unit(palmAxis);
 // Hand must be raised upright so fingers point upward (rejects flat palms & hanging hands).
 if(palmUp[1]<.40)return null;

 const across=sub(index,little);
 const rawNormal=cross(palmAxis,across);
 if(norm(rawNormal)<1e-5)return null;
 const normal=unit(rawNormal);
 // Palm plane must be upright (within ~40 deg of vertical; rejects flat horizontal palm-up poses).
 if(Math.abs(normal[1])>.64)return null;
 const palmCenter=add(scale(wrist,.38),scale(add(index,little),.31));

 const viewer=viewerMatrix.slice(12,15);
 const toViewer=sub(viewer,palmCenter);
 const dist=norm(toViewer);
 if(dist<.16||dist>.75)return null;
 const toViewerDir=scale(toViewer,1/dist);
 // Palm must face toward the viewer's eyes.
 if(dot(normal,toViewerDir)<.60)return null;

 // Hand must be raised inside the user's forward field of view.
 const forward=unit([-viewerMatrix[8],-viewerMatrix[9],-viewerMatrix[10]]);
 const fromViewerDir=scale(toViewerDir,-1);
 if(dot(fromViewerDir,forward)<.50)return null;

 // Hover compact button snugly above the upright open left palm.
 const position=add(palmCenter,scale(normal,.024));
 return {position,normal,palmCenter};
}

export function updatePalmMenu(state,{leftJoints,rightJoints,viewerMatrix,time,elapsed=16,allowed=true,rayHit=false,rayPinched=false}){
 const next=state??{open:0,anchor:null,seenAt:-Infinity,latched:false,cooldownUntil:-Infinity,pulseAt:-Infinity};
 const dt=Math.max(1,Math.min(100,Number.isFinite(elapsed)&&elapsed>0?elapsed:16));
 const raw=allowed?palmMenuAnchor(leftJoints,viewerMatrix):null;

 if(raw){
  const prev=next.anchor;
  next.anchor=prev?{
   position:add(prev.position,scale(sub(raw.position,prev.position),.45)),
   normal:unit(add(scale(prev.normal,.55),scale(raw.normal,.45))),
   palmCenter:raw.palmCenter,
  }:raw;
  next.seenAt=time;
 }else if(!allowed||time-next.seenAt>PALM_GRACE_MS){
  next.anchor=null;
  next.latched=false;
 }

 const visible=!!next.anchor;
 next.open=visible?clamp01(next.open+dt/PALM_MENU_OPEN_MS):clamp01(next.open-dt/PALM_MENU_CLOSE_MS);

 let toggled=false,proximity=0;
 const tip=rightJoints?.[8];
 if(visible&&next.open>=.35){
  if(valid(tip)){
   const d=distance(tip,next.anchor.position);
   proximity=clamp01((.115-d)/(.115-PALM_POKE_DISTANCE));
   if(d>PALM_RELEASE_DISTANCE)next.latched=false;
   if(d<=PALM_POKE_DISTANCE&&!next.latched&&time>=next.cooldownUntil){
    toggled=true;
    next.latched=true;
    next.cooldownUntil=time+PALM_MENU_COOLDOWN_MS;
    next.pulseAt=time;
   }
  }else{
   next.latched=false;
  }
  if(!toggled&&rayHit&&rayPinched&&time>=next.cooldownUntil){
   toggled=true;
   next.cooldownUntil=time+PALM_MENU_COOLDOWN_MS;
   next.pulseAt=time;
  }
 }

 const pulse=clamp01(1-(time-next.pulseAt)/300);
 const ui=next.open>0&&next.anchor?{
  position:next.anchor.position,
  normal:next.anchor.normal,
  radius:PALM_BUTTON_RADIUS,
  open:next.open,
  proximity:Math.max(proximity,rayHit?.65:0),
  pulse,
 }:null;
 return {state:next,toggled,ui};
}
