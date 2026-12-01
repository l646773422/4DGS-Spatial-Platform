import {scaled} from '../../spatial/math.js';

const TEXTURE_SIZE=128;
const CHARGE_STEPS=16;
const TAU=Math.PI*2;
const COOL='157,205,240';
const MIST='229,245,255';
const GOLD='255,173,46';
const AMBER='255,211,109';
const WARM_WHITE='255,244,198';
const rgba=(color,alpha)=>'rgba('+color+','+alpha+')';

const wisps=[
 {angle:-2.9,reach:.91,curl:1.31,width:.126,density:.77},
 {angle:-1.57,reach:.74,curl:-.95,width:.071,density:.49},
 {angle:-.27,reach:.91,curl:.78,width:.096,density:.77},
 {angle:.53,reach:.66,curl:-.96,width:.11,density:.52},
 {angle:2.33,reach:.89,curl:-.82,width:.148,density:.82},
];

function texture(overlay,paint){
 const canvas=document.createElement('canvas');
 canvas.width=canvas.height=TEXTURE_SIZE;
 const context=canvas.getContext('2d');
 context.translate(TEXTURE_SIZE/2,TEXTURE_SIZE/2);
 context.scale(TEXTURE_SIZE/2,TEXTURE_SIZE/2);
 paint(context);
 return overlay.texture(canvas);
}

function puff(context,x,y,length,width,angle,color,density){
 context.save();
 context.translate(x,y);
 context.rotate(angle);
 context.scale(length,width);
 const gradient=context.createRadialGradient(0,0,0,0,0,1);
 gradient.addColorStop(0,rgba(color,density));
 gradient.addColorStop(.36,rgba(color,density*.62));
 gradient.addColorStop(.72,rgba(color,density*.15));
 gradient.addColorStop(1,rgba(color,0));
 context.fillStyle=gradient;
 context.fillRect(-1,-1,2,2);
 context.restore();
}

function paintCharge(context,progress){
 const density=.68+progress*.32;
 for(const wisp of wisps){
  const contraction=1-progress**(1+wisp.curl*.18)*.78;
  for(let step=1;step<=14;step++){
   const along=step/15;
   const distance=wisp.reach*contraction*(.19+.74*along);
   const angle=wisp.angle+wisp.curl*(1-along)**1.4+progress*.58;
   const x=Math.cos(angle)*distance,y=Math.sin(angle)*distance;
   const tangent=angle-Math.atan(wisp.curl*along);
   const envelope=Math.sin(Math.PI*along);
   const eddy=Math.sin(step*1.1+wisp.angle*3.5+progress*3);
   const width=wisp.width*(.57+along*.54)*(.58+contraction*.42)*(1+eddy*.24);
   const opacity=wisp.density*envelope*density;
   puff(context,x,y,width*1.7,width*1.23,tangent,COOL,opacity*.6);
   const drift=width*(.41+eddy*.31);
   puff(context,x-Math.sin(tangent)*drift,y+Math.cos(tangent)*drift,
    width*1.05,width*.62,tangent+.35,MIST,opacity*(.28+eddy*.09));
   if(step%3===0){
    puff(context,x+Math.sin(tangent)*width,y-Math.cos(tangent)*width,
     width*1.5,width*.88,tangent-.32,COOL,opacity*.29);
   }
  }
 }
 const center=progress**2;
 puff(context,0,0,.22,.19,.35,COOL,center*.65);
 puff(context,0,0,.105,.088,-.29,MIST,center*.86);
}

function paintReady(context){
 puff(context,0,0,.44,.34,-.44,GOLD,.48);
 puff(context,-.035,.018,.27,.18,-.56,GOLD,.71);
 puff(context,.046,-.037,.17,.13,.8,AMBER,.73);
 puff(context,-.022,.012,.14,.125,-.27,AMBER,.99);
 puff(context,.01,-.018,.075,.067,.4,WARM_WHITE,1);
}

function paintReleaseMist(context){
 for(const wisp of wisps){
  const distance=wisp.reach*.47;
  const x=Math.cos(wisp.angle)*distance,y=Math.sin(wisp.angle)*distance;
  puff(context,x,y,.25,.19,wisp.angle+wisp.curl*.42,GOLD,wisp.density*.47);
  puff(context,x*.46,y*.61,.21,.15,wisp.angle+wisp.curl*.55,AMBER,wisp.density*.35);
 }
 puff(context,.035,-.02,.29,.23,-.5,AMBER,.51);
}

export class XRSnapChargeEffect {
 constructor(overlay){
  this.overlay=overlay;
  this.charge=Array.from({length:CHARGE_STEPS+1},(_,step)=>
   texture(overlay,context=>paintCharge(context,step/CHARGE_STEPS)));
  this.ready=texture(overlay,paintReady);
  this.releaseMist=texture(overlay,paintReleaseMist);
 }

 draw(vp,viewerMatrix,feedback,time){
  if(!feedback)return;
  const {phase,position}=feedback;
  const progress=Math.max(0,Math.min(1,feedback.progress));
  // Both eyes share a world-space billboard centered on the fingertips.
  const billboard=new Float32Array(viewerMatrix);
  billboard.set(position,12);
  const draw=(image,size,opacity)=>this.overlay.drawTexture(image,vp,scaled(billboard,size,size,1),opacity);

  if(phase==='charging'){
   draw(this.charge[Math.round(progress*CHARGE_STEPS)],.144-.019*progress,.66+.34*progress);
  }else if(phase==='ready'){
   const shimmer=.5+.5*Math.sin(time*TAU/910);
   draw(this.ready,.117+.004*shimmer,.92+.08*shimmer);
  }else if(phase==='released'&&progress<1){
   const remaining=1-progress;
   draw(this.releaseMist,.072+.122*(1-remaining**2),remaining**1.5);
   draw(this.ready,.119+.022*progress,remaining**4);
  }
 }
}