import {LoadFailure} from './load-retry.js';

// File and calibration metadata live only in this page's memory.
export class LocalAssetSource{
 constructor(content){
  this.content=content;this.controller=new AbortController();this.listeners=new Set();this.progress=new Map();
  this.promise=this.read();this.promise.catch(()=>{});
 }
 subscribe(listener){this.listeners.add(listener);for(const p of this.progress.values())listener(p);return()=>this.listeners.delete(listener);}
 report(stage,values){const p={stage,...values};this.progress.set(stage,p);for(const listener of this.listeners)listener(p);}
 async read(){
  try{
   const file=this.content.localFile;
   if(!file||!/\.ftc$/i.test(file.name)||file.size<=8||file.size>256*1048576)throw new Error('请选择不超过 256 MiB 的 .ftc 文件。');
   this.report('config',{detail:'正在检查本地 FTC…'});
   const metadata=this.content.localMetadata||await this.inspect(file);
   this.metadata=metadata;
   this.controller.signal.throwIfAborted();
   this.report('config',{state:'done',detail:`本地文件已检查 · ${metadata.sequence.segments.length} 段`});
   this.report('download',{completed:0,total:file.size,detail:'文件仅在本机读取，不上传。'});
   return {file,sequence:metadata.sequence,config:{...metadata.basis,pivot:[0,0,0],referenceHeight:1,local:true,groundingTime:metadata.sequence.segments[0].duration*.5}};
  }catch(error){
   if(this.controller.signal.aborted)throw this.controller.signal.reason;
   const failure=new LoadFailure(error.message,{stage:'config',cause:error});failure.sourceExhausted=true;
   this.report('error',{state:'error',failedStage:'config',detail:failure.message});throw failure;
  }
 }
 inspect(file){
  return new Promise((resolve,reject)=>{
   const worker=new Worker(new URL('./generated/ftc-worker.js',import.meta.url)),signal=this.controller.signal;
   let touched=performance.now();
   const visibility=()=>{touched=performance.now();};
   const finish=(error,value)=>{clearInterval(timer);document.removeEventListener('visibilitychange',visibility);signal.removeEventListener('abort',abort);worker.terminate();error?reject(error):resolve(value);};
   const abort=()=>finish(signal.reason);
   const timer=setInterval(()=>{
    if(document.hidden){visibility();return;}
    if(performance.now()-touched>=30000)finish(new Error('本地文件长时间无法读取，请重新选择文件。'));
   },1000);
   signal.addEventListener('abort',abort,{once:true});document.addEventListener('visibilitychange',visibility);
   worker.onerror=e=>finish(new Error(e.message||'无法检查本地文件。'));
   worker.onmessage=({data})=>{
    touched=performance.now();
    if(data.type==='inspecting')this.report('config',{completed:data.completed,total:data.total,detail:`检查文件头 ${data.completed}/${data.total}`});
    else if(data.type==='inspected-file')finish(null,data.metadata);
    else if(data.type==='error')finish(new Error(data.message));
   };
   worker.postMessage({type:'inspect-file',file,generation:0});
  });
 }
 abort(){this.controller.abort();this.listeners.clear();}
}
