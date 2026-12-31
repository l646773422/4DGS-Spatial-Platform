import {isNaturalReveal} from '../show-timing.js';
import {CameraRig} from '../studio/camera.js';
import {smooth} from './score.js';
import {SEAT,FOCUS,SEAT_RADIUS,seatForStage} from './viewing-zone.js';

const BASE_FOV=49;
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));

export class TheatreCamera extends CameraRig{
 constructor(canvas,notify,editor=false,picoExact=false){
  super(canvas,notify);
  // The opening extends well beyond the shared studio rig's 60 m range.
  this.camera.far=220;
  this.camera.updateProjectionMatrix();
  this.canvas=canvas;this.editor=editor;this.apron=0;
  this.picoExact=this.headsetFov=picoExact;
  canvas.ondblclick=()=>this.resetSeat();
 }
 lookAround(dx,dy){
  if(!this.picoExact)return false;
  const scale=this.camera.fov*Math.PI/180/Math.max(1,this.canvas.clientHeight);
  this.yaw-=dx*scale;
  this.pitch=clamp(this.pitch+dy*scale,-1.565,1.565);
  return true;
 }
 cut(){
  const {seat,focus}=seatForStage(this.stage);
  this.yaw=this.pitch=0;
  this.mode=0;this.returning=null;
  this.camera.position.fromArray(seat);
  this.focus.fromArray(this.stage==='cinema-lobby'?[0,1.48,0]:focus);
  this.camera.fov=BASE_FOV;
  this.notify(0,'观影位');
 }
 free(){
  this.returning=null;
  super.free();
 }
 resetSeat(){
  if(this.reduced||this.editor||this.mode===0){this.cut();return;}
  this.returning={time:performance.now(),eye:this.camera.position.clone(),target:this.focus.clone()};
 }
 constrain(){
  if(this.editor)return super.constrain();
  const p=this.camera.position;
  // Allow full 360° free orbit around the stage & performer on desktop while
  // keeping the camera above the floor and inside reasonable venue bounds.
  const r=Math.hypot(p.x,p.z);
  if(r>14){
   const k=14/r;
   p.x*=k;p.z*=k;
  }
  p.y=clamp(p.y,.2,8.5);
  this.focus.x=clamp(this.focus.x,-4,4);
  this.focus.y=clamp(this.focus.y,.1,4);
  this.focus.z=clamp(this.focus.z,-4,4);
 }
 view(w,h,time,line){
  const c=this.camera,still=this.reduced;
  const {seat,focus}=seatForStage(this.stage);
  if(this.picoExact){
   const {yaw,pitch}=this;
   c.position.fromArray(seat);
   this.focus.set(Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),-Math.cos(yaw)*Math.cos(pitch)).add(c.position);
   c.fov=this.headsetFov?clamp(92-6*Math.max(0,w/h-2),88,92):BASE_FOV;
   return super.view(w,h,time);
  }
  if(!this.editor&&time<line?.introDuration&&this.mode!==0)this.cut();
  if(this.returning){
   const {time:at,eye,target}=this.returning,k=smooth(0,450,performance.now()-at);
   c.position.fromArray(seat).lerp(eye,1-k);
   this.focus.fromArray(this.stage==='cinema-lobby'?[0,1.48,0]:focus).lerp(target,1-k);
   if(k===1)this.cut();
  }
  if(this.mode!==0)return super.view(w,h,time);
  const narrow=Math.min(1,w/h/1.2);
  c.position.fromArray(seat);
  if(this.stage==='cinema-lobby')this.focus.set(0,1.48,0);
  else this.focus.fromArray(focus);
  c.fov=BASE_FOV;
  // Gentle silky cinema FOV breath during the nebula traversal, rock-steady
  // framing during the grotto/folio hover, then soft transition into the main stage.
  if(line?.introDuration&&time<line.introDuration){
   // The desktop host samples the view before advancing the score. Settle
   // during the final blackout so even the first downbeat frame is at rest.
   const settle=line.introDuration-(isNaturalReveal(line.entryMode)?.2:0);
   const mix=1-smooth(line.introDuration-1.1,settle,time);
   if(line.introVariant?line.introVariant!=='default':line.introDuration>=24){
    const speed=still?0:(time<4.1?smooth(2.4,4.1,time):Math.pow(1-smooth(4.1,10.6,time),1.35));
    const tremor=speed*.0038*(1-smooth(4.5,6.4,time));
    const tx=still?0:Math.sin(time*17.3)*tremor;
    const ty=still?0:Math.cos(time*13.7)*tremor*.7;
    const sway=still?0:smooth(10.6,12.6,time)*Math.sin(time*.35)*.06;
    c.position.lerp({x:tx+sway,y:1.55+ty,z:4.2},mix);
    this.focus.lerp({x:0,y:1.46,z:0},mix);
    const introFov=42+4.5*speed;
    c.fov+=(introFov-c.fov)*mix;
   }else{
    const warpU=Math.max(0,Math.min(1,(time-1.15)/4.45));
    const accel=smooth(.22,.52,warpU),decel=1-smooth(.60,.94,warpU);
    const speed=still?0:Math.pow(Math.max(0,accel*decel),1.2);
    const arrive=smooth(1.15,6.2,time);
    const driftZ=still?4.2:4.42-.22*arrive-.06*speed;
    const driftY=still?1.55:1.54+.01*arrive+.015*speed;
    c.position.lerp({x:0,y:driftY,z:driftZ},mix);
    this.focus.lerp({x:0,y:1.13+.03*(1-arrive),z:0},mix);
    const introFov=still?40:39+1.0*arrive+6.0*speed;
    c.fov+=(introFov-c.fov)*mix;
   }
  }
  c.fov=Math.min(75,c.fov/Math.max(.45,narrow));
  return super.view(w,h,time);
 }
 dispose(){
  const el=this.canvas;
  el.oncontextmenu=el.onpointerdown=el.onlostpointercapture=el.onpointermove=el.onwheel=el.ondblclick=null;
 }
}
