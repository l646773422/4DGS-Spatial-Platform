import * as T from '../../vendor/three/build/three.module.min.js';
import {rows} from './dock.js';

function labels(v){
 return {
  play:v.ended?'再演':v.playing?'暂停':'播放',reality:v.opaque?'仅 VR':v.inVR?'切至 MR':'切至 VR',
  venue:'下一场',more:v.expanded?'收起':'更多 ···',exit:'退出',replay:'重播',mute:v.muted?'开声音':'静音',
  lens:v.lens?'收镜':'透视镜',palm:v.palm?'归台':'掌上',comfort:v.reduced?'标准':'低运动',sandbox:v.sandbox?'收回莲灯':'流金莲灯'
 };
}
function build(parent,row){
 const canvas=document.createElement('canvas'),c=canvas.getContext('2d');
 const n=row.ids.length;
 canvas.width=n*176;canvas.height=138;
 const map=new T.CanvasTexture(canvas);
 map.colorSpace=T.SRGBColorSpace;
 map.minFilter=T.LinearFilter;map.generateMipmaps=false;
 const material=new T.MeshBasicMaterial({map,transparent:true,depthWrite:false,toneMapped:false});
 const mesh=new T.Mesh(new T.PlaneGeometry(row.width,row.height),material);
 mesh.position.y=row.y;mesh.renderOrder=992;parent.add(mesh);
 let last;
 return (state,l,blend)=>{
  mesh.visible=!!state&&(!row.y||state.expanded);
  if(!mesh.visible)return;
  material.opacity=state.opacity;
  material.color.setScalar(blend==='additive'?.35:1);
  const key=row.ids.map(id=>l[id]+(id===state.focus?'*':'')).join();
  if(key===last)return;
  last=key;
  const fill=c.createLinearGradient(0,0,0,138);
  fill.addColorStop(0,'#27303b');fill.addColorStop(.9,'#0b101c');
  c.clearRect(0,0,canvas.width,138);
  c.fillStyle=fill;c.strokeStyle='#87785e';c.lineWidth=2;
  c.beginPath();c.roundRect(1,1,canvas.width-2,136,25);c.fill();c.stroke();
  c.textAlign='center';c.textBaseline='middle';
  for(let i=0;i<n;i++){
   const id=row.ids[i],focus=id===state.focus,accent=id==='play',x=i*176+88;
   if(focus||accent){
    c.fillStyle=focus?'#f8d495':'#3b3834';
    c.beginPath();c.roundRect(x-80,10,160,118,19);c.fill();
   }
   c.fillStyle=focus?'#16111b':accent?'#ffda94':id==='exit'?'#f7b39b':id==='reality'&&state.opaque?'#98a1ab':'#fbf7e9';
   c.font='600 30px "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
   c.fillText(l[id],x,70,151);
   if(i&&!focus&&row.ids[i-1]!==state.focus){c.fillStyle='#46464a';c.fillRect(x-89,50,2,38);}
  }
  map.needsUpdate=true;
 };
}
export function createDock(C){
 const group=new T.Group();group.name='Premiere controls';C.add(group);
 group.matrixAutoUpdate=false;group.visible=false;
 const paint=rows.map(row=>build(group,row));
 return {update(view,blend){
  group.visible=!!view;
  if(!view)return;
  group.matrix.fromArray(view.matrix);group.matrixWorldNeedsUpdate=true;
  const l=labels(view);for(const fn of paint)fn(view,l,blend);
 }};
}
