import {multiply,translated} from '../../spatial/math.js';

// A native stereo HUD that is available before Three has a scene or shaders.
// The texture belongs to SpatialOverlayRenderer and updates at most four times/s.
export function arrivalPanel(scene,frame,state){
 const p=scene.loadProgress;
 const step=scene.stageStatus!=='ready'?(scene.director.show?1:0):2;
 const label=['准备配乐','搭建舞台','舞者就位'][step];
 const detail=step===2&&p?.stage==='download'&&p.total>0?'  '+Math.floor(100*p.completed/p.total)+'%':'';
 return {
  panel:multiply(frame.viewerMatrix,translated(0,-.12,-1.65)),panelSize:[1,.78125],panelOpacity:1,
  state:{...state,arrival:{step,label:label+detail,time:frame.time,reduced:scene.intro.reducedMotion}}
 };
}

export function paintArrival(c,canvas,{arrival}){
 c.clearRect(0,0,canvas.width,canvas.height);
 if(!arrival)return;
 const {step,label,time,reduced}=arrival;
 c.save();
 const bg=c.createLinearGradient(0,270,0,530);
 bg.addColorStop(0,'rgba(23,34,59,.97)');bg.addColorStop(1,'rgba(7,13,29,.96)');
 c.fillStyle=bg;c.strokeStyle='#967f59';c.lineWidth=2;
 c.beginPath();c.roundRect(205,275,614,250,38);c.fill();c.stroke();
 c.textAlign='center';c.fillStyle='#e5c387';c.font='600 26px sans-serif';
 c.fillText('L U M I N A    /    0'+(step+1)+'   ·   03',512,338);
 c.fillStyle='#fff8ea';c.font='500 50px sans-serif';c.fillText(label,512,417);
 for(let i=0;i<3;i++){
  c.globalAlpha=i<step?1:i>step?.22:reduced?1:.72+.28*Math.sin(time*.004);
  c.fillStyle=i===step?'#fff4ce':'#dfb479';
  c.beginPath();c.roundRect(329+i*126,464,114,6,3);c.fill();
 }
 c.restore();
}
