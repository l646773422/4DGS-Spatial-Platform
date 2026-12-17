import * as T from '../../vendor/three/build/three.module.min.js';
import {SEAT,SEAT_RADIUS} from './viewing-zone.js';

function message(){
 const canvas=document.createElement('canvas');
 canvas.width=1024;canvas.height=112;
 const g=canvas.getContext('2d');
 const tint=g.createLinearGradient(0,0,1024,0);
 tint.addColorStop(0,'#19160e00');tint.addColorStop(.13,'#19160eec');
 tint.addColorStop(.87,'#19160eec');tint.addColorStop(1,'#19160e00');
 g.fillStyle=tint;g.fillRect(0,4,1024,104);
 g.fillStyle='#ffe8b6';g.font='500 46px "Microsoft YaHei",sans-serif';
 g.textAlign='center';g.textBaseline='middle';
 g.fillText('已超出最佳观影区 · 请退回观影位',550,56,740);
 const map=new T.CanvasTexture(canvas);
 map.colorSpace=T.SRGBColorSpace;
 return map;
}

// Keep the arc on the real floor, the text at reading distance and both eyes
// on the host's original view matrices. Stage inventory owns every resource.
export function createViewingGuide(front){
 const root=new T.Group();
 root.visible=false;root.name='Viewing zone';front.add(root);
 function shape(parent,geometry,options){
  const mesh=new T.Mesh(geometry,new T.MeshBasicMaterial({transparent:true,depthWrite:false,
   depthTest:false,toneMapped:false,...options}));
  mesh.renderOrder=94;parent.add(mesh);return mesh;
 }
 const arc=shape(root,new T.RingGeometry(SEAT_RADIUS-.013,SEAT_RADIUS+.013,64,1,-1.3,2.6),{color:0xdba554});
 arc.position.set(0,.012,SEAT[2]);
 arc.rotation.order='YXZ';arc.rotation.x=-Math.PI/2;
 const label=shape(root,new T.PlaneGeometry(1.66,.182),{map:message()});
 const chevron=new T.Shape();
 chevron.moveTo(-.027,.034);chevron.lineTo(.026,0);chevron.lineTo(-.027,-.034);
 chevron.lineTo(-.012,0);chevron.closePath();
 const arrow=shape(label,new T.ShapeGeometry(chevron),{color:0xf6ce85});
 arrow.position.set(-.62,0,.003);arrow.renderOrder=95;
 let opacity=0,previous=0;
 return (zone,now)=>{
  const dt=Math.min(90,Math.max(0,now-previous));previous=now;
  opacity=zone?T.MathUtils.clamp(opacity+(zone.outside?dt/340:-dt/430),0,1):0;
  root.visible=opacity>0;
  if(!root.visible)return;
  const {x,y,z,heading}=zone;
  const a=opacity*opacity*(3-2*opacity);
  arc.rotation.y=Math.atan2(x,z-SEAT[2])-Math.PI/2;
  label.position.set(x-1.85*Math.sin(heading),y+.55,z-1.85*Math.cos(heading));
  label.rotation.y=heading;
  if(zone.outside)arrow.rotation.z=zone.arrow;
  arc.material.opacity=.62*a;
  label.material.opacity=arrow.material.opacity=.9*a;
 };
}
