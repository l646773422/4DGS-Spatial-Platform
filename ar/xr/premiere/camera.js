import {CameraRig} from '../studio/camera.js';
import {smooth} from './score.js';

// Camera paths are deterministic in stage metres. The XR host never uses them.
export class TheatreCamera extends CameraRig{
 apron=0;
 view(w,h,time,line){
  const t=Math.max(0,time-(line?.mainOffsetSec??0));
  const k=this.mode;
  if(!Number.isInteger(k))return super.view(w,h,t);
  const c=this.camera,still=this.reduced,step=still?0:t;
  const intro=smooth(0,6,step),breakdown=smooth(13,16,step)*(1-smooth(17,20,step));
  const finale=smooth(18,27,step),travel=Math.sin((step-3)*.23);
  const narrow=Math.min(1,w/h/1.2);
  if(k===0&&this.stage==='neon-arena'){
   const close=intro*(1-smooth(16,19,step)),a=still?0:.079*Math.sin(.29*step);
   const radius=6.44-1.49*close-.48*breakdown;
   c.position.set(radius*Math.sin(a),1.58-.31*close,radius*Math.cos(a));
   this.focus.set(.08-.36*breakdown,1.01,0);c.fov=46-4.5*close;
  }else if(k===1&&this.stage==='celestial-pavilion'){
   c.position.set(.93+travel*.49,.48+.11*Math.cos(.19*step),8.48-intro*.48);
   this.focus.set(0,.09,0);c.fov=32;
  }else if(k===1){
   const distance=this.stage==='prism-nova'?6.18:this.stage==='abyssal-aurora'?5.7:5.28;
   const a=still?.17:.41*Math.sin(.18*step-.37);
   c.position.set(distance*Math.sin(a),1.19+travel*.31,distance*Math.cos(a));
   this.focus.set(0,.67,0);c.fov=38;
  }else if(k===2){
   const u=(step-6)%12;
   const pan=.43+.16*smooth(.3,2.6,u)-.43*smooth(2.6,5.1,u)-.91*smooth(5.8,8.5,u)+1.18*smooth(11.,12.,u);
   const a=still?0:.21*Math.sin(.225*step);
   c.position.set(3.43*Math.sin(a),1.12+travel*.19,3.43*Math.cos(a));
   this.focus.set(still?0:pan,.96,0);c.fov=still?38:31.5;
  }else{
   const radius=5.62-intro*1.51+finale*.86-.42*breakdown;
   const a=still?0:.098*Math.sin(.24*step-.3)-.095*breakdown;
   c.position.set(radius*Math.sin(a),1.29+.29*Math.cos(step*.29)-.39*breakdown,radius*Math.cos(a));
   this.focus.set(.18-.58*breakdown,.97+.1*finale,0);
   c.fov=40-intro*3-4*breakdown+4*finale;
  }
  // Leave the apron above the desktop scrubber. Manual shots keep their framing.
  if(k===0&&this.apron){
   this.focus.y+=(.78-this.focus.y)*this.apron;
   c.position.z+=Math.max(0,4.35-c.position.z)*this.apron;
   c.fov+=Math.max(0,40-c.fov)*this.apron;
  }
  // Gentle silky cinema FOV breath during the nebula traversal, rock-steady
  // framing during the grotto/folio hover, then soft transition into the main stage.
  if(line?.introDuration&&time<line.introDuration){
   const mix=1-smooth(line.introDuration-1.1,line.introDuration,time);
   if(line.introDuration>=24){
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
  return super.view(w,h,t);
 }
}
