import {add,cross,dot,norm,scale,sub,unit} from '../../../objects/hand-space.js';
import {palmMenuAnchor} from '../menu-gesture.js';

// Artwork coordinates shared with the mesh. The hit surface coincides with
// the front face in world space, independent of eye, viewport or render scale.
export const PILL_WIDTH=768,PILL_HEIGHT=112,PILL_METRES=.64/PILL_WIDTH;
export const PILL_BUTTONS=Object.freeze([
 {id:'reality',x:94,w:134},{id:'replay',x:206,w:76},
 {id:'play',x:288,w:78},{id:'bullet',x:370,w:76},
 {id:'snap',x:452,w:76},{id:'palm',x:534,w:76},
 {id:'venue',x:616,w:76},{id:'menu',x:698,w:76}
].map(Object.freeze));

const valid=p=>p?.length===3&&p.every(Number.isFinite);
const clamp=x=>Math.max(0,Math.min(1,x));
const smooth=x=>x*x*(3-2*x);

function place(viewer){
 // Retain the original world pose during ordinary head motion. At a neutral
 // gaze the centre is 26 degrees below eye level, just below the dancer.
 const yaw=Math.hypot(viewer[8],viewer[10])>.001?Math.atan2(viewer[8],viewer[10]):Math.atan2(-viewer[2],viewer[0]);
 const pitch=Math.max(-1,Math.min(.4,Math.asin(Math.max(-1,Math.min(1,-viewer[9])))-.46));
 const c=Math.cos(yaw),s=Math.sin(yaw),cp=Math.cos(pitch);
 const eye=Array.from(viewer.slice(12,15)),right=[c,0,-s],normal=[s*cp,-Math.sin(pitch),c*cp];
 const up=cross(normal,right),center=sub(eye,normal);
 return {eye,right,normal,up,center,matrix:Object.freeze([...right,0,...up,0,...normal,0,...center,1])};
}

function aim(input,pose,palm,eye){
 let ray=input.ray,down=false,open=false;
 if(input.kind==='controller'){
  down=!!(input.pressed||input.buttons?.[0]?.pressed||input.buttons?.[0]?.value>.65);
  open=!down;
 }else if(input.kind==='hand'&&input.handedness==='right'){
  const thumb=input.joints?.[4],tip=input.joints?.[8];
  if(!valid(thumb)||!valid(tip))return null;
  // A fingertip approaching the existing left-palm menu always belongs to it.
  if(palm&&norm(sub(tip,palm.position))<.115)return null;
  const gap=norm(sub(thumb,tip));
  down=gap<.024;open=gap>.038;
  if(!ray){
   const pinch=scale(add(thumb,tip),.5);
   if(norm(sub(pinch,eye))<.16)return null;
   ray={origin:eye,direction:unit(sub(pinch,eye))};
  }
 }else return null;
 if(!valid(ray?.direction)||!valid(ray.origin))return null;
 const facing=dot(ray.direction,pose.normal);
 if(facing>-.25)return null;
 const t=dot(sub(pose.center,ray.origin),pose.normal)/facing;
 if(t<.035||t>2)return null;
 const at=sub(add(ray.origin,scale(ray.direction,t)),pose.center);
 const x=dot(at,pose.right)/PILL_METRES+PILL_WIDTH*.5,y=dot(at,pose.up)/PILL_METRES;
 if(Math.abs(y)>49)return null;
 const button=PILL_BUTTONS.find(b=>Math.abs(x-b.x)<=b.w*.5);
 return button?{id:input.id,button:button.id,down,open,x,y}:null;
}

// Input ownership and transient feedback only. Commands are applied once by
// XRObjectScene. The pill never advances playback, switches modes or loads data.
export class StagePill{
 constructor(){this.reset();}

 reset(){
  this.pose=null;this.spaceId=null;this.lastTime=null;
  this.palmSince=null;this.until=-Infinity;this.begin=-Infinity;
  this.hit=null;this.latch=null;this.pressedAt=-Infinity;this.pressedButton=null;
 }

 update(frame,{enabled=false,blocked=false,inVR=false,opaque=false,playing=true,bullet=false,palmMode=false,waiting=false,reducedMotion=false}={}){
  const {time,viewerMatrix:viewer,spaceId,inputs=[]}=frame;
  if(!enabled||frame.roomWait||!viewer||frame.visibility&&frame.visibility!=='visible'){
   this.reset();
   return {view:null,action:null,consumed:null};
  }
  if(this.spaceId!==spaceId||time<this.lastTime||this.lastTime!==null&&time-this.lastTime>300)this.reset();
  this.lastTime=time;
  if(blocked){
   this.hit=null;this.palmSince=null;this.latch=null;this.until=-Infinity;
   return {view:null,action:null,consumed:null};
  }
  const eye=viewer.slice(12,15);
  const first=!this.pose;
  if(first||norm(sub(eye,this.pose.eye))>.28||dot(viewer.slice(8,11),this.pose.normal)<.6){
   this.pose=place(viewer);
   this.spaceId=spaceId;
   this.hit=null;
   if(first){this.begin=time;this.until=time+4200;}
  }
  const left=inputs.find(i=>i.kind==='hand'&&i.handedness==='left');
  const palm=palmMenuAnchor(left?.joints,viewer);
  if(palm)this.palmSince??=time;
  else this.palmSince=null;
  // A deliberate wake after auto-hide re-centres the controls by the gaze.
  // Squeeze only summons the panel; a fresh trigger edge still selects.
  const wake=waiting||palm&&time-this.palmSince>=180||inputs.some(i=>i.kind==='controller'&&i.buttons?.[1]?.pressed);
  if(wake&&time>this.until){
   this.pose=place(viewer);this.hit=null;
  }
  let hit=null;
  for(const input of inputs){
   const h=aim(input,this.pose,palm,eye);
   if(!h)continue;
   if(!hit||h.id===this.hit?.id)hit=h;
  }
  if(hit||wake){
   if(time>this.until)this.begin=time;
   this.until=time+3300;
  }
  let consumed=null,action=null;
  const alpha=reducedMotion?Number(time<=this.until):smooth(clamp(Math.min((time-this.begin)/165,(this.until-time)/340)));
  const disabled=opaque&&hit?.button==='reality';
  if(this.latch!==null){
   // Retain the owner through button release, even if the ray drifts away.
   const owner=inputs.find(i=>i.id===this.latch);
   if(owner)consumed=this.latch;
   if(!owner||owner.kind==='hand'&&(!valid(owner.joints?.[4])||!valid(owner.joints?.[8])||
     norm(sub(owner.joints[4],owner.joints[8]))>.038)||
     owner.kind==='controller'&&!owner.pressed&&!owner.buttons?.[0]?.pressed&&!(owner.buttons?.[0]?.value>.65))this.latch=null;
  }
  if(hit&&!disabled&&alpha>.35){
   if(this.hit?.id!==hit.id||this.hit?.button!==hit.button)this.hit={id:hit.id,button:hit.button,armed:false};
   if(hit.open)this.hit.armed=true;
   if(hit.down&&this.hit.armed){
    this.hit.armed=false;
    if(consumed===null&&time-this.pressedAt>=280){
     action=hit.button;consumed=this.latch=hit.id;
     this.pressedAt=time;this.pressedButton=hit.button;
    }
   }
  }else this.hit=null;
  const view=alpha>0?Object.freeze({
   matrix:this.pose.matrix,opacity:alpha,inVR,opaque,playing,bullet,palmMode,
   focus:disabled?null:hit?.button??null,
   pointer:hit?Object.freeze([hit.x,hit.y]):null,
   pulse:reducedMotion||hit?.button!==this.pressedButton?0:clamp(1-(time-this.pressedAt)/245)
  }):null;
  return {view,action,consumed};
 }
}
