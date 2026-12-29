import {PerspectiveCamera,Vector3,Spherical} from '../../vendor/three/build/three.module.min.js';

// Metres, right-handed world, the seated set is centred on the origin.
export const shots=[
 ['正面全身',[0,1.6,4.2],[0,1.117,0],39],
 ['侧面接地',[3.72,.68,.83],[0,.71,0],36],
 ['低机仰拍',[-1.02,.28,3.5],[0,1.01,0],43],
 ['材质特写',[.91,1.36,1.85],[0,1.18,0],31],
 ['绕行检查',[-3.56,2.78,-3.38],[0,.53,0],46]
];

// Clear the physical foreground structures and frame each set’s principal light.
const framing={
 'dunhuang-grotto':{
  0:[[0,1.55,4.2],[0,1.25,0],49],
  1:[[2.91,.78,2.8],[0,.84,0],41],
  2:[[-.87,.31,3.7],[0,1.05,0],43]
 },
 'steppe-horizon':{
  0:[[0,1.55,4.2],[0,1.25,0],49],
  1:[[2.91,.78,2.8],[0,.84,0],41],
  2:[[-.87,.31,3.7],[0,1.05,0],43]
 },
 'snowfield-sunrise':{
  0:[[0,1.55,4.2],[0,1.25,0],49],
  1:[[2.91,.78,2.8],[0,.84,0],41],
  2:[[-.87,.31,3.7],[0,1.05,0],43]
 },
 'neon-arena':{
  0:[[0,1.16,4.72],[0,1.28,0],42],
  1:[[3.4,1.48,2.86],[0,.84,0],42],
  2:[[-.49,.32,4.01],[0,1.15,0],42]
 },
 'cyber-observatory':{
  0:[[0,1.34,3.76],[0,1.24,0],45],
  1:[[3.26,.925,2.1],[0,.76,0],36],
  2:[[.185,.39,3.6],[0,.95,0],43],
  3:[[.141,1.32,1.85],[0,1.182,0],33]
 },
 'abyssal-aurora':{
  0:[[0,1.18,4.04],[0,1.26,0],42],
  1:[[3.82,.85,1.28],[0,.76,0],38],
  2:[[-.78,.32,3.42],[0,1.02,0],41],
  3:[[.148,1.26,1.89],[0,1.203,0],33]
 },
 'celestial-pavilion':{
  0:[[0,1.34,4.46],[0,1.21,0],42],
  2:[[.01,.22,3.56],[0,1.01,0],43],
  3:[[-.15,1.3,1.98],[0,1.19,0],32.5]
 }
};
export class CameraRig{
 constructor(canvas,notify){
  this.camera=new PerspectiveCamera(34,1,.04,220);
  this.focus=new Vector3();
  this.notify=notify;
  this.cut(0);
  let drag;
  canvas.oncontextmenu=e=>e.preventDefault();
  canvas.onpointerdown=e=>{
   if(drag)return;
   canvas.setPointerCapture(e.pointerId);
   drag={x:e.clientX,y:e.clientY,id:e.pointerId,pan:e.button!==0||e.shiftKey};
  };
  canvas.onlostpointercapture=()=>{drag=null;};
  canvas.onpointermove=e=>{
   if(!drag||drag.id!==e.pointerId)return;
   const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
   drag.x=e.clientX;drag.y=e.clientY;
   if(!dx&&!dy)return;
   if(this.lookAround?.(dx,dy))return;
   this.free();
   const c=this.camera;
   if(drag.pan){
    const factor=2*c.position.distanceTo(this.focus)*Math.tan(c.fov*Math.PI/360)/canvas.clientHeight;
    const d=new Vector3(-dx*factor,dy*factor,0).applyQuaternion(c.quaternion);
    this.focus.add(d);c.position.add(d);
   }else{
    const s=new Spherical().setFromVector3(c.position.clone().sub(this.focus));
    s.theta-=dx*.006;s.phi=Math.min(Math.PI-.06,Math.max(.04,s.phi-dy*.006));
    c.position.setFromSpherical(s).add(this.focus);
   }
   this.constrain();
  };
  canvas.onwheel=e=>{
   e.preventDefault();
   if(this.lookAround?.(0,0))return;
   this.free();
   const v=this.camera.position.sub(this.focus);
   v.setLength(Math.min(28,Math.max(.32,v.length()*Math.exp(e.deltaY*.001)))).add(this.focus);
   this.constrain();
  };
  canvas.ondblclick=()=>this.cut(0);
 }
 constrain(){this.camera.position.y=Math.max(.07,this.camera.position.y);}
 setStage(id){
  this.stage=id;
  if(Number.isInteger(this.mode))this.cut(this.mode);
 }
 cut(idx){
  const [name,...original]=shots[idx];
  const [position,target,fov]=framing[this.stage]?.[idx]??original;
  this.mode=idx;this.camera.position.fromArray(position);this.focus.fromArray(target);
  this.camera.fov=fov;
  this.notify(idx,'CAM 0'+(idx+1)+'   /   '+name);
 }
 free(){if(this.mode!=='orbit'){this.mode='orbit';this.notify(this.mode,'ORBIT   /   自由观察');}}
 dolly(){
  this.mode='dolly';
  this.notify(this.mode,'DOLLY   /   电影运镜');
 }
 view(width,height,seconds){
  const c=this.camera;
  if(this.mode==='dolly'){
   const t=seconds*Math.PI/16,a=.91*Math.sin(t),r=4.35+.9*Math.cos(t*2);
   c.position.set(r*Math.sin(a),1.43+.76*Math.sin(t*2),r*Math.cos(a));
   this.focus.set(0,.94,0);c.fov=37;
  }
  c.aspect=width/height;
  c.lookAt(this.focus);c.updateMatrixWorld(true);c.updateProjectionMatrix();
  return {eye:'none',matrix:c.matrixWorld.elements,viewMatrix:c.matrixWorldInverse.elements,
   projection:c.projectionMatrix.elements,viewport:{x:0,y:0,width,height}};
 }
}

