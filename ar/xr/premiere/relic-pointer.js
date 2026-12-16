import {Raycaster,Vector3} from '../../vendor/three/build/three.module.min.js';

export function pointerRelic(canvas,rig,scene){
 const caster=new Raycaster(),center=new Vector3(),hit=new Vector3(),controller=new AbortController();
 let active,distance,propId,consume=false;
 const on=(name,fn)=>canvas.addEventListener(name,fn,{capture:true,signal:controller.signal});
 const ray=e=>{
  const rect=canvas.getBoundingClientRect();
  caster.setFromCamera({x:2*(e.clientX-rect.left)/rect.width-1,y:1-2*(e.clientY-rect.top)/rect.height},rig.camera);
  return caster.ray;
 };
 on('pointerdown',e=>{
  consume=false;
  if(e.button!==0||active!=null||scene.editorPicking||scene.heldBody)return;
  const pointer=ray(e);
  distance=Infinity;
  for(const target of scene.grabTargets){
   const pt=hit.fromArray(target.position);
   const depth=rig.camera.position.distanceTo(pt);
   if(depth<distance&&pointer.distanceToPoint(pt)<target.radius){
    distance=depth;propId=target.id;center.copy(pt);
   }
  }
  if(!Number.isFinite(distance))return;
  e.stopImmediatePropagation();active=e.pointerId;consume=true;
  canvas.setPointerCapture(active);
  scene.command({action:'grab',propId,position:center.toArray()});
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
