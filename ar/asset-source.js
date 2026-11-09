import {validateActorConfig} from './content.js';
import {readResponseBuffer,formatBytes} from './load-progress.js';

// Download without a GL context so model transfer can overlap camera startup.
export class AssetSource{
 constructor(content){
  this.content=content;this.controller=new AbortController();this.listeners=new Set();this.progress=new Map();
  this.promise=this.read();this.promise.catch(()=>{});
 }
 subscribe(listener){this.listeners.add(listener);for(const event of this.progress.values())listener(event);return()=>this.listeners.delete(listener);}
 report(stage,values){const event={stage,...values};this.progress.set(stage,event);for(const listener of this.listeners)listener(event);}
 async read(){
  try{
   const content=this.content,options={signal:this.controller.signal};
   this.report('config',{detail:`正在读取${content.name}配置…`});
   const response=await fetch(content.configUrl,{...options,cache:'no-cache'});
   if(!response.ok)throw new Error(`内容配置加载失败 HTTP ${response.status}`);
   const config=validateActorConfig(await response.json());
   this.report('config',{state:'done',detail:'模型地址与展示配置已读取'});
   const assetUrl=new URL(config.asset,content.configUrl);
   if(assetUrl.origin!==new URL(content.configUrl).origin)throw new Error('模型必须与内容配置来自同一站点。');
   assetUrl.searchParams.set('v',config.sha256.toLowerCase());
   this.report('download',{detail:'正在连接素材服务，等待响应…'});
   const asset=await fetch(assetUrl,{...options,cache:'force-cache'});
   if(!asset.ok)throw new Error(`模型加载失败 HTTP ${asset.status}`);
   let reported=-Infinity;
   const buffer=await readResponseBuffer(asset,(received,total)=>{
    const now=performance.now();if(now-reported<80&&received!==total)return;reported=now;
    this.report('download',{completed:received,total,
     detail:received?`已下载 ${formatBytes(received)}${total?' / '+formatBytes(total):' · 总大小未知'}`:'已连接，等待素材数据…'});
   },this.controller.signal);
   this.report('download',{state:'done',detail:`素材已读取 ${formatBytes(buffer.byteLength)}`});
   return {config,buffer};
  }catch(error){
   if(!this.controller.signal.aborted)this.report('error',{state:'error',detail:error.message});
   throw error;
  }
 }
 abort(){this.controller.abort();this.listeners.clear();}
}
