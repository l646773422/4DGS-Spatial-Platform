import {distance} from '../../spatial/math.js';
import {dot,norm,scale,sub} from '../../objects/hand-space.js';
import {aimConsoleButton,consoleButtonWorld,consolePose,createConsole,updateConsoles,CONSOLE_COOLDOWN_MS} from '../objects/console.js';
import {localToWorld,STAGE_VIEW_DISTANCE} from '../objects/stage/stage-root.js';
import {isNaturalReveal} from '../show-timing.js';
import {smooth} from './score.js';

const seat=[0,1.55,STAGE_VIEW_DISTANCE];
// The desktop long lens crops out the arm's-length XR pedestal.
const xrBase=[.53,0,3.75],desktopBase=[1.16,0,1.8],wingBase=[1.72,0,1.62];
const amber=[.86,.58,.26],ice=[.27,.64,.84];

// A wide shot can exceed the XR ray range. Pick the tilted cap in world space.
function mouseHit(origin,direction,{center,normal,radius}){
 const facing=dot(normal,direction);
 if(facing>=0)return false;
 const offset=sub(center,origin),t=dot(offset,normal)/facing;
 return t>0&&norm(sub(offset,scale(direction,t)))<radius*1.15;
}

function handDistance(hand,center){
 const j=hand?.joints;
 if(!j)return Infinity;
 let nearest=Infinity;
 for(const i of [8,12,0,5,17])if(j[i])nearest=Math.min(nearest,distance(j[i],center));
 return nearest;
}

export class RealityConsole{
 constructor(scene){
  this.scene=scene;
  this.consoles=[];
 }
 get allowed(){
  const s=this.scene;
  const clock=s.director?.clock;
  return !!this.root&&s.director?.root.pose===this.root&&!s.disposed&&!s.standby&&!s.venueChange&&!s.heldBody&&
   s.stageStatus==='ready'&&!s.stageOpaque&&!s.virtual&&(clock.previewSeekTime??clock.time)>=clock.line.awakenAtSec;
 }
 activate(origin,input){
  this.scene.command({action:'reality',source:'console',origin,input});
 }
 press(time,input){
  const item=this.consoles[0];
  if(!this.allowed||item.latched||time<item.cooldownUntil)return;
  item.cooldownUntil=time+CONSOLE_COOLDOWN_MS;
  item.pulseAt=this.clickAt=time;
  item.latched=true;
  item.press=1;
  this.activate(this.button.center,input);
 }
 capture(sample){
  if(!this.allowed)return null;
  if(sample.kind==='hand')return handDistance(sample.input,this.button.center)<.2?{at:sample.tip}:null;
  const aim=aimConsoleButton(sample.ray,this.consoles);
  if(!aim)return null;
  this.aimed=true;
  if(sample.press)this.press(this.scene.lastFrameTime,sample.input);
  return {at:aim.hit};
 }
 hide(){
  this.root=this.button=this.base=this.seat=null;
  this.shift=null;
  this.consoles=[];
  this.aimed=false;
  this.clearPointer?.();
 }
 update(frame,state){
  const s=this.scene,{clock,stageRoot:root,stageState}=state;
  const age=clock.time-s.director.clock.line.awakenAtSec;
  const darkStage=isNaturalReveal(s.director.clock.line.entryMode)&&(stageState.theatreCues?.[1]??0)<.12;
  // "built" describes the opening. "reveal" also drops to zero in MR.
  if(!root||s.standby||s.venueChange||s.stageStatus!=='ready'||!s.canPerform||age<0||stageState.built===0||darkStage){
   if(this.root)this.hide();
   return;
  }
  if(this.root!==root){
   this.hide();
   this.root=root;
   const desktop=s.director.clock.line.entryMode==='first-light'?wingBase:desktopBase;
   this.base=localToWorld(root,s.preview&&!s.picoPreview?desktop:xrBase);
   this.seat=localToWorld(root,seat);
   this.consoles=[createConsole('premiere',consolePose(this.base,this.seat))];
   this.clickAt=-Infinity;
   this.previous=frame.time;
  }
  const [item]=this.consoles;
  const size=(s.preview ? .84 : .96)*(s.intro.reducedMotion?1:.92+.08*smooth(0,.38,age));
  const reframed=this.frameDesktop?.(item);
  if(reframed||!this.button||item.sizeScale!==size){
   item.sizeScale=size;
   this.button=consoleButtonWorld(item);
  }
  const time=frame.time,elapsed=time-this.previous,hover=item.hover;
  this.previous=time;
  const allowed=this.allowed&&(!frame.visibility||frame.visibility==='visible');
  const leftHand=allowed&&frame.inputs.find(i=>i.kind==='hand'&&i.handedness==='left');
  const rightHand=allowed&&frame.inputs.find(i=>i.kind==='hand'&&i.handedness==='right');
  const {triggered}=updateConsoles(this.consoles,{leftHand,rightHand,time,elapsed,allowed});
  if(triggered){
   const {origin}=triggered;
   this.activate(origin,handDistance(leftHand,origin)<handDistance(rightHand,origin)?leftHand:rightHand);
  }
  item.press=Math.max(item.press,1-smooth(140,360,time-this.clickAt));
  if(this.pointerHit?.()||this.aimed)item.hover=Math.min(1,hover+elapsed/120);
  this.aimed=false;
  item.labelOpacity=smooth(.1,.8,item.hover);
  state.consoles=this.consoles;
  state.isInVr=s.isInVr;
  state.consoleAccent=state.isInVr?amber:ice;
  state.nextVrShort='沉浸 VR';
 }
 attach(canvas,rig){
  const {camera}=rig;
  const events=new AbortController(),point=camera.position.clone(),initial=canvas.style.cursor;
  const on=(name,fn)=>canvas.addEventListener(name,fn,{capture:true,signal:events.signal});
  let pointer,consumed=false;
  // Reframe only for the authored desktop shots. Free orbit and head tracking
  // leave the pedestal fixed on the floor.
  this.frameDesktop=item=>{
   if(rig.picoExact||!Number.isInteger(rig.mode))return false;
   const [x,y,z]=this.base;
   const p=point.set(x,y+.8,z).applyMatrix4(camera.matrixWorldInverse);
   const halfWidth=-p.z/camera.projectionMatrix.elements[0];
   const edge=this.scene.director.clock.line.entryMode==='first-light'?.86:.76;
   const shift=Math.min(edge*halfWidth,Math.max((edge-.22)*halfWidth,p.x))-p.x;
   if(this.shift===shift)return false;
   this.shift=shift;
   const m=camera.matrixWorld.elements;
   item.fixedPose=consolePose([x+shift*m[0],y,z+shift*m[2]],this.seat);
   return true;
  };
  this.clearPointer=()=>{pointer=null;canvas.style.cursor=initial;};
  this.pointerHit=()=>{
   if(!pointer)return false;
   const direction=point.set(pointer.x,pointer.y,.5).unproject(camera).sub(camera.position).normalize();
   const hit=this.allowed&&mouseHit(camera.position.toArray(),direction.toArray(),this.button);
   const cursor=hit?'pointer':initial;
   if(canvas.style.cursor!==cursor)canvas.style.cursor=cursor;
   return hit;
  };
  const aim=e=>{
   if(!this.allowed||canvas.hasPointerCapture(e.pointerId)){this.clearPointer();return false;}
   const r=canvas.getBoundingClientRect();
   pointer={x:2*(e.clientX-r.left)/r.width-1,y:1-2*(e.clientY-r.top)/r.height};
   return this.pointerHit();
  };
  on('pointermove',aim);
  on('pointerleave',this.clearPointer);
  on('pointercancel',()=>{consumed=false;this.clearPointer();});
  on('pointerdown',e=>{
   consumed=e.button===0&&aim(e);
   if(!consumed)return;
   e.stopImmediatePropagation();
   this.press(performance.now());
  });
  on('click',e=>{if(consumed){consumed=false;e.stopImmediatePropagation();}});
  on('dblclick',e=>{if(aim(e))e.stopImmediatePropagation();});
  this.events=events;
 }
 dispose(){
  this.events?.abort();
  this.hide();
  this.frameDesktop=this.pointerHit=this.clearPointer=null;
 }
}
