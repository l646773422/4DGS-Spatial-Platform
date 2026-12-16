import {multiply,translated} from '../../spatial/math.js';

// A system window can briefly yield one "visible" frame while keeping focus.
// Require consecutive tracked frames before mounting or resuming the show.
const FOCUS_MS=180,WAIT_HINT_MS=900,START_LIMIT_MS=12000;
export class PremiereFocus{
 constructor(media){
  this.media=media;
  this.visibleSince=this.blockedSince=this.previous=null;
  this.active=this.started=this.expired=this.offerRetry=false;
 }
 interrupt(){
  this.visibleSince=null;
  this.active=false;
 }
 update(frame,now=performance.now()){
  const gap=this.previous==null?0:now-this.previous;
  this.previous=now;
  // Gaps with no XR callbacks (including headset sleep) don't count as
  // continuous time behind a modal window.
  if(gap>1000){this.blockedSince=null;this.visibleSince=null;}
  if(frame.visibility==='visible'){
   this.visibleSince??=now;
   if(this.active||(now-this.visibleSince>=FOCUS_MS&&gap>0)){
    this.active=true;
    this.blockedSince=null;
    return null;
   }
  }else{
   this.interrupt();
   this.blockedSince??=now;
  }
  const duration=this.blockedSince==null?0:now-this.blockedSince;
  const prompt=duration>=WAIT_HINT_MS;
  if(duration>=START_LIMIT_MS&&frame.visibility==='visible-blurred'){
   this.offerRetry=true;
   this.expired=!this.started;
  }
  const label=prompt?'等待返回剧场':this.started?'正在恢复画面':'正在进入剧场';
  return {panel:multiply(frame.viewerMatrix,translated(0,-.12,-1.65)),panelSize:[1,.78125],
   focusPanel:true,state:{arrival:{focus:true,prompt,label}}};
 }
}

// A native stereo HUD that is available before Three has a scene or shaders.
// The texture belongs to SpatialOverlayRenderer and updates at most four times/s.
export function arrivalPanel(scene,frame,state){
 const p=scene.loadProgress;
 const step=scene.stageStatus!=='ready'?(scene.director?.show?1:0):2;
 const label=scene.canPerform?'准备双眼画面':['准备配乐','搭建舞台','舞者就位'][step];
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
 if(arrival.focus){
  c.fillText('L U M I N A',512,338);
  c.fillStyle='#fff8ea';c.font='500 46px sans-serif';c.fillText(label,512,406);
  c.fillStyle='#f4dfb9';c.font='26px sans-serif';
  c.fillText(arrival.prompt?'请处理头显系统提示，返回后自动继续':'等待头显就绪',512,470);
  c.restore();return;
 }
 c.fillText('L U M I N A    /    0'+(step+1)+'   ·   03',512,338);
 c.fillStyle='#fff8ea';c.font='500 50px sans-serif';c.fillText(label,512,417);
 for(let i=0;i<3;i++){
  c.globalAlpha=i<step?1:i>step?.22:reduced?1:.72+.28*Math.sin(time*.004);
  c.fillStyle=i===step?'#fff4ce':'#dfb479';
  c.beginPath();c.roundRect(329+i*126,464,114,6,3);c.fill();
 }
 c.restore();
}
