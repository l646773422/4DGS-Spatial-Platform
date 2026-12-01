import {SpatialOverlayRenderer} from '../spatial/webgl-scene.js';
import {inverseRigid} from '../spatial/math.js';
import {ActorPlayer} from '../actor.js';
import {paintPlayerHud,PANEL_WIDTH,PANEL_HEIGHT} from './controls.js';

// Graphics-family adapter owns ActorPlayer/GL. Application only receives api.
export class XRPlayerRenderer extends SpatialOverlayRenderer{
 constructor(gl,{readUi,onProgress=()=>{}}){
  super(gl,{hudHeight:1024,panelWidth:PANEL_WIDTH,panelHeight:PANEL_HEIGHT,eyeMarkers:false,paintHud:(ctx,c,state,hover)=>paintPlayerHud(ctx,c,readUi(),hover)});
  this.onProgress=onProgress;this.generation=0;this.playing=true;this.frameUpdates=0;this.eyeDraws=0;this.lastEyes=[];
  this.api={load:(content,modelQuality)=>this.load(content,modelQuality),setPlaying:value=>{this.playing=!!value;if(this.actor)this.actor.playing=this.playing;},read:()=>this.readMetrics()};
 }
 async load(content,modelQuality){
  const generation=++this.generation;this.actor?.dispose();this.actor=null;this.actorFrame=null;this.frameUpdates=0;this.eyeDraws=0;this.lastEyes=[];this.content=content;
  const actor=new ActorPlayer(this.gl,()=>{if(this.generation===generation)this.onProgress(this.readMetrics());},modelQuality);this.actor=actor;actor.playing=this.playing;
  this.onProgress(this.readMetrics());await actor.load(content);
  if(this.generation===generation)this.onProgress(this.readMetrics());
 }
 beforeRender(frame,scene){
  this.actorFrame=null;this.lastEyes=[];
  if(!this.actor||!scene.transform||!this.actor.metrics.ready){this.actor?.suspend();return;}
  const t=scene.transform;
  this.actorFrame=this.actor.prepareFrame(inverseRigid(frame.viewerMatrix),t.anchor,t.height,t.yaw,frame.time,t.surface,t.alignment,scene.placementPhase==='placed'?1:.5);
  if(this.actorFrame){this.frameUpdates++;this.lastFrameId=frame.frameId;}
 }
 renderContent(view,frame,scene,target){
  if(!this.actorFrame)return;
  this.actor.drawView(view.projection,view.viewMatrix,this.actorFrame,target);this.eyeDraws++;
  this.lastEyes.push({eye:view.eye,time:this.actorFrame.time,localTime:this.actorFrame.local,viewport:{...view.viewport}});
 }
 readMetrics(){return{...(this.actor?.metrics||{ready:false,loading:false}),contentId:this.content?.id,frameUpdates:this.frameUpdates,eyeDraws:this.eyeDraws,lastFrameId:this.lastFrameId,lastEyes:this.lastEyes};}
 suspend(){this.actor?.suspend();}
 dispose(){this.generation++;this.actor?.dispose();this.actorFrame=null;super.dispose();}
}
