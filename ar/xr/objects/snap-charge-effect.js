import {scaled} from '../../spatial/math.js';

const TEXTURE_SIZE=128;
const CHARGE_STEPS=16;
const BURST_DURATION=460;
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
 const heat=progress**4;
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
    puff(context,x*.86,y*.86,.041,.011,tangent,WARM_WHITE,opacity*heat*1.3);
   }
  }
 }
 const center=progress**2;
 puff(context,0,0,.22,.19,.35,COOL,center*.65);
 puff(context,0,0,.17,.14,-.32,AMBER,heat*.86);
 puff(context,0,0,.105,.088,-.29,MIST,center*.86);
}

function paintReady(context){
 puff(context,0,0,.44,.34,-.44,GOLD,.48);
 puff(context,-.035,.018,.27,.18,-.56,GOLD,.71);
 puff(context,.046,-.037,.17,.13,.8,AMBER,.73);
 puff(context,-.022,.012,.14,.125,-.27,AMBER,.99);
 puff(context,.01,-.018,.075,.067,.4,WARM_WHITE,1);
}

function paintBurst(context){
 for(const wisp of wisps){
  for(let step=1;step<=12;step++){
   const along=step/13;
   const angle=wisp.angle+wisp.curl*(.67-along);
   const distance=wisp.reach*(.30+.62*along);
   const x=Math.cos(angle)*distance,y=Math.sin(angle)*distance;
   const tangent=angle-Math.atan(wisp.curl*distance);
   const opacity=wisp.density*Math.sin(Math.PI*along);
   const width=wisp.width*(.57+.43*Math.sin(step*1.3+wisp.angle)**2);
   puff(context,x,y,width*1.55,width,tangent,COOL,opacity*.58);
   puff(context,x*.87,y*.87,width*1.21,width*.84,tangent,AMBER,opacity*.78);
   puff(context,x*.92,y*.92,width*.90,width*.42,tangent-.15,WARM_WHITE,opacity*.49);
  }
 }
}

export class XRSnapChargeEffect {
 constructor(overlay){
  this.overlay=overlay;
  this.charge=Array.from({length:CHARGE_STEPS+1},(_,step)=>
   texture(overlay,context=>paintCharge(context,step/CHARGE_STEPS)));
  this.ready=texture(overlay,paintReady);
  this.burst=texture(overlay,paintBurst);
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
   const tremor=(Math.max(0,progress-.73)/.27)**1.6;
   const x=tremor*(.006*Math.sin(time*.114)+.002*Math.sin(time*.191));
   const y=tremor*(.005*Math.cos(time*.137)+.002*Math.sin(time*.179));
   for(let axis=0;axis<3;axis++)billboard[12+axis]+=x*viewerMatrix[axis]+y*viewerMatrix[4+axis];
   const pulse=tremor*(.5+.5*Math.sin(time*.095));
   draw(this.charge[Math.round(progress*CHARGE_STEPS)],.24-.054*progress+.021*pulse,.68+.32*progress);
  }else if(phase==='ready'){
   const expansion=Math.min(1,feedback.readyFor/BURST_DURATION);
   const energy=1-expansion;
   if(energy>0)draw(this.burst,.102+.32*(1-energy**3),energy**1.44);
   const shimmer=.5+.5*Math.sin(time*TAU/910);
   draw(this.ready,.148+.005*shimmer+.103*energy**6,.92+.08*shimmer);
  }else if(phase==='released'&&progress<1){
   const remaining=1-progress;
   draw(this.burst,.088+.17*(1-remaining**2),.48*remaining**1.7);
   draw(this.ready,.129+.02*progress,remaining**3);
  }
 }
}
