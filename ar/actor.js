import {ResidentSequence,inspectFtcSequence} from './generated/ftc-core.js';
import {ARGaussianRenderer} from './gaussian-renderer.js';
import {multiply} from './gl-renderer.js';
import {inverse4} from './ground.js';
import {AssetSource} from './asset-source.js';
import {surfaceMatrix} from './surfaces.js';

export function actorTransform(config,anchor,height,yaw,surface=null,alignment='surface'){
 const s=height/config.referenceHeight,basis=new Float32Array(16);
 for(let k=0;k<3;k++){basis[k*4]=config.sourceRight[k];basis[k*4+1]=config.sourceUp[k];basis[k*4+2]=config.sourceFront[k];}
 basis[15]=1;
 for(let r=0;r<3;r++)basis[12+r]=-config.pivot.reduce((sum,x,k)=>sum+basis[k*4+r]*x,0);
 return multiply(surfaceMatrix(anchor,s,yaw,surface,alignment),basis);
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
 }
 async load(content,source=null){
  try{
   if(!content?.configUrl)throw new Error('当前内容缺少配置地址。');
   this.content=content;this.metrics.contentId=content.id;
   this.source=source||new AssetSource(content);
   this.unsubscribeSource=this.source.subscribe(progress=>this.report(progress.stage,progress));
   const {config,buffer}=await this.source.promise;this.config=config;
   this.unsubscribeSource();this.unsubscribeSource=null;this.source=null;
   if(this.disposed)return;
   this.sequence=inspectFtcSequence(buffer);if(!this.sequence)throw new Error('模型素材缺少分段时间轴');
   this.report('decode',{completed:0,total:this.sequence.segments.length,detail:'正在检查分段时间轴…'});
   this.resident=new ResidentSequence(this.renderer,{generation:1,scale:[1,1,1],camera:()=>this.camera,
    onSorted:r=>{this.renderer.useResident(r.resource);Object.assign(this.metrics,{sortMs:r.ms,roundTripMs:r.roundTripMs,points:r.resource.active});},
    onError:error=>this.fail(error),onProgress:(i,m)=>this.preparationProgress(i,m)});
   // Decode one clip at a time, releasing compressed copies after transfer.
   for(const s of this.sequence.segments){
    if(this.disposed)return;
    await this.resident.prepare(buffer.slice(s.byteStart,s.byteEnd),s.duration);
   }
   if(this.disposed)return;
   Object.assign(this.metrics,{ready:true,loading:false,duration:this.sequence.duration,gpuTextureMiB:+(this.renderer.gpuBytes/1048576).toFixed(1)});
   this.report('ready',{state:'done',detail:`${content.name}已就绪 · ${this.sequence.duration} 秒循环`});
  }catch(error){if(!this.disposed)this.fail(error);}
 }
 report(stage,progress){
  if(this.disposed)return;
  this.metrics.loadingStage=stage;this.metrics.loadProgress={stage,...progress};this.onProgress(this.metrics.loadProgress);
 }
 preparationProgress(index,message){
  const total=this.sequence.segments.length,part=`第 ${index+1}/${total} 段`;
  if(message.type==='decompressing'){
   const fields={means:'空间位置',scales:'形状',velocity_model:'运动',times:'时间',durations:'持续时间',opacities:'透明度',sh_0:'颜色',sh_n:'光照',quats:'朝向',marginal_gates:'动作范围',done:'生成渲染数据'};
   this.report('decode',{completed:index+message.completed/message.total,total,detail:`${part} · ${fields[message.field]||'解压数据'}（${message.completed}/${message.total}）`});
  }else if(message.type==='decoded'){
   this.report('decode',{state:index+1===total?'done':'active',completed:index+1,total,detail:`已解码 ${index+1}/${total} 段`});
  }else if(message.type==='preparing'){
   this.report('render',{completed:index,total,detail:`${part} · ${message.stage==='upload'?'正在上传显卡纹理':'正在准备首次排序'}`});
  }else if(message.type==='prepared'){
   this.report('render',{state:index+1===total?'done':'active',completed:index+1,total,detail:`画面准备 ${index+1}/${total} 段`});
  }
 }
 fail(error){
  Object.assign(this.metrics,{ready:false,loading:false,error:error.message});this.report('error',{state:'error',detail:`内容未就绪：${error.message}`});
  this.resident?.dispose();this.resident=null;
 }
 draw(projection,view,anchor,height,yaw,now,surface=null,alignment='surface',opacity=1){
  if(!this.metrics.ready||this.disposed)return;
  if(this.last!==null&&this.playing)this.time=(this.time+Math.min(.1,Math.max(0,(now-this.last)/1000)))%this.sequence.duration;
  this.last=now;
  const model=actorTransform(this.config,anchor,height,yaw,surface,alignment);this.camera=localCamera(model,view);
  const index=this.sequence.segments.findIndex(s=>this.time<s.start+s.duration),segment=this.sequence.segments[index],local=this.time-segment.start;
  if(index!==this.resident.active)this.resident.activate(index,local);
  this.resident.request(local,this.camera,now);
  this.renderer.draw(projection,view,model,this.camera.eye,local,opacity);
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
  this.disposed=true;this.unsubscribeSource?.();this.source?.abort();this.resident?.dispose();this.renderer.dispose();
 }
}
