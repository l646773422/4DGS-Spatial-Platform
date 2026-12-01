import {SpatialOverlayRenderer} from '../../spatial/webgl-scene.js';
import {ObjectRenderer} from '../../objects/renderer.js';
import {inverseRigid} from '../../spatial/math.js';
import {WIDTH,HEIGHT,paintHud} from './panel.js';

export class XRObjectRenderer extends SpatialOverlayRenderer {
 constructor(gl,modelQuality){
  super(gl,{paintHud,panelWidth:WIDTH,panelHeight:HEIGHT,hudHeight:800,eyeMarkers:false});
  try{this.objects=new ObjectRenderer(gl);}catch(error){super.dispose();throw error;}
  this.motions=new Map();this.modelQuality=modelQuality;
  this.api={install:asset=>this.objects.add(asset),
   loadMotion:(content,signal,progress)=>this.loadMotion(content,signal,progress),
   releaseMotion:id=>this.releaseMotion(id),readMotion:id=>this.motions.get(id)?.metrics};
 }

 async loadMotion(content,signal,progress){
  const {ActorPlayer}=await import('../../actor.js');
  signal.throwIfAborted();
  const id=Symbol(content.id),actor=new ActorPlayer(this.gl,progress,this.modelQuality);
  this.motions.set(id,actor);
  const abort=()=>this.releaseMotion(id);
  signal.addEventListener('abort',abort,{once:true});
  try{
   await actor.load(content);
   signal.throwIfAborted();
   if(!actor.metrics.ready)throw new Error(actor.metrics.error||'动画加载未完成');
   return id;
  }catch(error){abort();throw error;}
  finally{signal.removeEventListener('abort',abort);}
 }

 releaseMotion(id){this.motions.get(id)?.dispose();this.motions.delete(id);}

 render(frame,scene,framebuffer){
  this.virtual=scene.virtual;
  return super.render({...frame,planes:scene.guides},scene,framebuffer);
 }

 clear(framebuffer){
  super.clear(framebuffer);
  if(this.virtual){this.gl.clearColor(.046,.073,.09,1);this.gl.clear(this.gl.COLOR_BUFFER_BIT);}
 }

 beforeRender(frame,scene){
  this.motionFrames=[];
  if(!scene.motions.length)return;
  const view=inverseRigid(frame.viewerMatrix);
  const {phase,progress}=scene.display,playing=phase==='visible';
  for(const motion of scene.motions){
   const actor=this.motions.get(motion.token);
   if(!actor)continue;
   if(actor.playing!==playing){actor.playing=playing;actor.suspend();}
   if(progress===0)continue;
   const {anchor,height,yaw,surface}=motion.transform;
   const animation=actor.prepareFrame(view,anchor,height,yaw,frame.time,surface,'upright');
   if(animation){
    animation.revealProgress=progress;
    this.motionFrames.push({actor,animation,position:[anchor.x,anchor.y+height*.5,anchor.z]});
   }
  }
 }

 renderContent(view,frame,scene,target){
  const hand=scene.joints?{joints:scene.joints,color:scene.handActive?[.76,.95,.38]:[.35,.87,.93]}:null;
  const progress=scene.display.progress,instances=progress>0?scene.instances:[];
  const drawProps=(items,joints)=>this.objects.draw(view.projection,view.viewMatrix,items,joints,target,progress);
  if(!this.motionFrames.length){drawProps(instances,hand);return;}
  const m=view.viewMatrix,depth=([x,y,z])=>m[2]*x+m[6]*y+m[10]*z+m[14];
  const layers=[...this.motionFrames,...instances.map(instance=>{
   const {x,y,z}=instance.body.translation();return {instance,position:[x,y,z]};
  })];
  if(hand)layers.push({hand,position:hand.joints[0]??hand.joints.find(Boolean)});
  layers.sort((a,b)=>depth(a.position)-depth(b.position));
  let props=[],activeHand=null;
  for(const layer of layers){
   if(layer.instance)props.push(layer.instance);
   else if(layer.hand)activeHand=layer.hand;
   else{
    drawProps(props,activeHand);props=[];activeHand=null;
    layer.actor.drawView(view.projection,m,layer.animation,target);
   }
  }
  drawProps(props,activeHand);
 }

 suspend(){for(const actor of this.motions.values())actor.suspend();}

 dispose(){for(const id of this.motions?.keys()??[])this.releaseMotion(id);this.objects?.dispose();super.dispose();}
}
