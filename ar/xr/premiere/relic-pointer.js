import {Raycaster,Vector3} from '../../vendor/three/build/three.module.min.js';

export function pointerRelic(canvas,rig,scene){
 const caster=new Raycaster(),center=new Vector3(),hit=new Vector3(),controller=new AbortController();
 let active,distance,consume=false;
 const on=(name,fn)=>canvas.addEventListener(name,fn,{capture:true,signal:controller.signal});
 const ray=e=>{
  const rect=canvas.getBoundingClientRect();
  caster.setFromCamera({x:2*(e.clientX-rect.left)/rect.width-1,y:1-2*(e.clientY-rect.top)/rect.height},rig.camera);
  return caster.ray;
 };
 on('pointerdown',e=>{
  consume=false;
  const lamp=scene.relic;
  if(!lamp||e.button!==0||active!=null)return;
  center.fromArray(lamp.position);
  if(ray(e).distanceToPoint(center)>.11)return;
  e.stopImmediatePropagation();active=e.pointerId;consume=true;
  canvas.setPointerCapture(active);
  distance=rig.camera.position.distanceTo(center);
  scene.command({action:'grab',position:center.toArray()});
 });
 on('pointermove',e=>{
  if(e.pointerId!==active)return;
  e.stopImmediatePropagation();
  scene.command({action:'hold',position:ray(e).at(distance,hit).toArray()});
 });
 on('pointerup',e=>{
  if(e.pointerId!==active)return;
  active=null;e.stopImmediatePropagation();
  scene.command({action:'throw',ray:{direction:ray(e).direction.toArray()}});
 });
 on('lostpointercapture',e=>{
  if(e.pointerId===active){active=null;scene.command({action:'drop'});}
 });
 on('click',e=>{if(consume){consume=false;e.stopImmediatePropagation();}});
 return ()=>controller.abort();
}
