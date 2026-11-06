import {ResidentSequence,inspectFtcSequence} from './generated/ftc-core.js';
import {ARGaussianRenderer} from './gaussian-renderer.js';
import {multiply,modelMatrix} from './gl-renderer.js';
import {inverse4} from './ground.js';
import {validateActorConfig} from './content.js';

export function actorTransform(config,anchor,height,yaw){
 const s=height/config.referenceHeight,basis=new Float32Array(16);
 for(let k=0;k<3;k++){basis[k*4]=config.sourceRight[k];basis[k*4+1]=config.sourceUp[k];basis[k*4+2]=config.sourceFront[k];}
 basis[15]=1;
 for(let r=0;r<3;r++)basis[12+r]=-config.pivot.reduce((sum,x,k)=>sum+basis[k*4+r]*x,0);
 return multiply(modelMatrix(anchor,s,yaw),basis);
}
export function localCamera(model,view){
 const mv=multiply(view,model),inverse=inverse4(mv);
 const back=[mv[2],mv[6],mv[10]],n=Math.hypot(...back);
 return {back:back.map(x=>x/n),eye:[inverse[12],inverse[13],inverse[14]]};
}
export class ActorPlayer{
 constructor(gl,onProgress=()=>{}){
  this.renderer=new ARGaussianRenderer(gl);this.onProgress=onProgress;
  this.metrics={ready:false,loading:true,time:0,duration:0,segment:-1,sortMs:0,roundTripMs:0,points:0,drawnFrames:0,error:null};
  this.camera={back:[0,1,0],eye:[0,3,.7]};this.playing=true;this.time=0;this.last=null;this.disposed=false;
  this.controller=new AbortController();
 }
 async load(content){
  try{
   if(!content?.configUrl)throw new Error('当前内容缺少配置地址。');
   this.content=content;this.metrics.contentId=content.id;
   this.onProgress(`正在读取${content.name}配置…`);
   const options={signal:this.controller.signal},configResponse=await fetch(content.configUrl,{...options,cache:'no-cache'});
   if(!configResponse.ok)throw new Error(`内容配置加载失败 HTTP ${configResponse.status}`);
   this.config=validateActorConfig(await configResponse.json());
   if(this.disposed)return;
   const assetUrl=new URL(this.config.asset,content.configUrl);
   if(assetUrl.origin!==new URL(content.configUrl).origin)throw new Error('模型必须与内容配置来自同一站点。');
   // Keep immutable model caching without pairing new calibration with an old
   // cached model when the publisher replaces model.ftc at the same path.
   assetUrl.searchParams.set('v',this.config.sha256.toLowerCase());
   this.onProgress(`正在读取${content.name}素材…`);
   const assetResponse=await fetch(assetUrl,options);
   if(!assetResponse.ok)throw new Error(`模型加载失败 HTTP ${assetResponse.status}`);
   const buffer=await assetResponse.arrayBuffer();
   if(this.disposed)return;
   this.sequence=inspectFtcSequence(buffer);if(!this.sequence)throw new Error('模型素材缺少分段时间轴');
   this.resident=new ResidentSequence(this.renderer,{generation:1,scale:[1,1,1],camera:()=>this.camera,
    onSorted:r=>{this.renderer.useResident(r.resource);Object.assign(this.metrics,{sortMs:r.ms,roundTripMs:r.roundTripMs,points:r.resource.active});},
    onError:error=>this.fail(error),onProgress:(i,m)=>this.onProgress(`准备${content.name} ${i+1}/${this.sequence.segments.length} · ${Math.round(m.completed/m.total*100)}%`)});
   // Decode one clip at a time, releasing compressed copies after transfer.
   for(const s of this.sequence.segments){
    if(this.disposed)return;
    await this.resident.prepare(buffer.slice(s.byteStart,s.byteEnd),s.duration);
   }
   if(this.disposed)return;
   Object.assign(this.metrics,{ready:true,loading:false,duration:this.sequence.duration,gpuTextureMiB:+(this.renderer.gpuBytes/1048576).toFixed(1)});
   this.onProgress(`${content.name}已就绪 · ${this.sequence.duration} 秒循环`);
  }catch(error){if(!this.disposed)this.fail(error);}
 }
 fail(error){
  Object.assign(this.metrics,{ready:false,loading:false,error:error.message});this.onProgress(`内容未就绪：${error.message}`);
  this.resident?.dispose();this.resident=null;
 }
 draw(projection,view,anchor,height,yaw,now){
  if(!this.metrics.ready||this.disposed)return;
  if(this.last!==null&&this.playing)this.time=(this.time+Math.min(.1,Math.max(0,(now-this.last)/1000)))%this.sequence.duration;
  this.last=now;
  const model=actorTransform(this.config,anchor,height,yaw);this.camera=localCamera(model,view);
  const index=this.sequence.segments.findIndex(s=>this.time<s.start+s.duration),segment=this.sequence.segments[index],local=this.time-segment.start;
  if(index!==this.resident.active)this.resident.activate(index,local);
  this.resident.request(local,this.camera,now);
  this.renderer.draw(projection,view,model,this.camera.eye,local);
  Object.assign(this.metrics,{time:+this.time.toFixed(3),segment:index,drawnFrames:this.renderer.drawnFrames,playing:this.playing,sortHz:this.renderer.sortHz});
 }
 suspend(){this.last=null;}
 seek(time){
  if(!this.metrics.ready||!Number.isFinite(time))return;
  this.time=Math.max(0,Math.min(this.sequence.duration-.0001,time));this.last=null;
  const index=this.sequence.segments.findIndex(s=>this.time<s.start+s.duration),local=this.time-this.sequence.segments[index].start;
  // Calibration can jump within the same clip. Use its complete prewarmed
  // order immediately so old temporal visibility cannot punch holes in it.
  this.resident.activate(index,local);this.resident.request(local,this.camera,performance.now(),true);
 }
 dispose(){
  this.disposed=true;this.controller.abort();this.resident?.dispose();this.renderer.dispose();
 }
}
