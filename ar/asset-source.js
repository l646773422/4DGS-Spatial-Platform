import {validateActorConfig} from './content.js';
import {readResponseBuffer,formatBytes} from './load-progress.js';
import {LoadFailure,waitForRetry} from './load-retry.js';
import {readCachedBytes,writeCachedBytes} from './asset-cache.js';

// Download without a GL context so model transfer can overlap camera startup.
export class AssetSource{
 constructor(content,{fetchImpl=fetch,attempts=3,delays=[1000,2000],timeoutMs=30000,cache='force-cache',persistentCache=fetchImpl===fetch}={}){
  this.content=content;this.controller=new AbortController();this.listeners=new Set();this.progress=new Map();
  Object.assign(this,{fetchImpl,attempts,delays,timeoutMs,cache,persistentCache});
  this.promise=this.read();this.promise.catch(()=>{});
 }
 subscribe(listener){this.listeners.add(listener);for(const event of this.progress.values())listener(event);return()=>this.listeners.delete(listener);}
 report(stage,values){const event={stage,...values};this.progress.set(stage,event);for(const listener of this.listeners)listener(event);}
 async request(url,stage,cache,consume){
  const parent=this.controller.signal,controller=new AbortController();parent.throwIfAborted();
  let timer,timedOut=false;
  const abort=()=>controller.abort(parent.reason);
  const arm=()=>{clearTimeout(timer);if(typeof document==='undefined'||!document.hidden)timer=setTimeout(()=>{timedOut=true;controller.abort();},this.timeoutMs);};
  parent.addEventListener('abort',abort,{once:true});
  if(typeof document!=='undefined')document.addEventListener('visibilitychange',arm);
  arm();
  try{
   const fetchImpl=this.fetchImpl;
   const response=await fetchImpl(url,{signal:controller.signal,cache});arm();
   if(!response.ok){
    response.body?.cancel().catch(()=>{});
    const retryable=[408,425,429,500,502,503,504].includes(response.status),after=response.headers.get('Retry-After');
    const retryAfterMs=after?(Number.isFinite(Number(after))?Number(after)*1000:Math.max(0,Date.parse(after)-Date.now())):0;
    throw new LoadFailure(`${stage==='config'?'内容配置':'模型'}加载失败 HTTP ${response.status}`,{stage,retryable,retryAfterMs});
   }
   return await consume(response,controller.signal,arm);
  }catch(error){
   if(parent.aborted)throw parent.reason;
   if(timedOut)throw new LoadFailure('素材连接长时间没有响应，已中止本次请求。',{stage,retryable:true,cause:error});
   if(error instanceof LoadFailure)throw error;
   throw new LoadFailure(error.message,{stage,retryable:stage==='download'||error instanceof TypeError,cause:error});
  }finally{
   clearTimeout(timer);parent.removeEventListener('abort',abort);
   if(typeof document!=='undefined')document.removeEventListener('visibilitychange',arm);
  }
 }
 async read(){
  for(let attempt=0;attempt<this.attempts;attempt++)try{
   return await this.readAttempt(attempt>0?'reload':this.cache);
  }catch(error){
   if(this.controller.signal.aborted)throw this.controller.signal.reason;
   if(error.retryable&&attempt+1<this.attempts){
    const delay=Math.min(30000,Math.max(this.delays[attempt]??2000,error.retryAfterMs||0));
    this.report(error.stage,{retrying:true,retryAttempt:attempt+1,retryMax:this.attempts-1,
     detail:`${error.message} ${(delay/1000).toFixed(0)} 秒后自动重试（${attempt+1}/${this.attempts-1}）。`});
    await waitForRetry(delay,this.controller.signal);continue;
   }
   error.sourceExhausted=true;
   this.report('error',{state:'error',failedStage:error.stage||'config',detail:error.message});throw error;
  }
 }
 async readAttempt(cache){
   const content=this.content;
   if(!this.config){
   this.report('config',{detail:`正在读取${content.name}配置…`});
   const data=content.checkedConfig??await this.request(content.configUrl,'config',cache==='reload'?'reload':'no-cache',response=>response.json());
   try{this.config=validateActorConfig(data);}catch(error){throw new LoadFailure(error.message,{stage:'config',cause:error});}
   this.report('config',{state:'done',detail:'模型地址与展示配置已读取'});
   }
   const config=this.config;
   const assetUrl=new URL(config.asset,content.configUrl);
   if(assetUrl.origin!==new URL(content.configUrl).origin)throw new LoadFailure('模型必须与内容配置来自同一站点。',{stage:'config'});
   assetUrl.searchParams.set('v',config.sha256.toLowerCase());
   const cacheKey=assetUrl.href;
   if(this.persistentCache&&cache!=='reload'){
    const cached=await readCachedBytes(cacheKey);
    this.controller.signal.throwIfAborted();
    if(cached&&cached.byteLength>0){
     this.report('download',{state:'done',completed:cached.byteLength,total:cached.byteLength,
      detail:`已从本地缓存读取 ${formatBytes(cached.byteLength)}`});
     return {config,buffer:cached};
    }
   }
   this.report('download',{detail:'正在连接素材服务，等待响应…'});
   let reported=-Infinity;
   const buffer=await this.request(assetUrl,'download',cache,(asset,signal,arm)=>readResponseBuffer(asset,(received,total)=>{
    arm();
    const now=performance.now();if(now-reported<80&&received!==total)return;reported=now;
    this.report('download',{completed:received,total,
     detail:received?`已下载 ${formatBytes(received)}${total?' / '+formatBytes(total):' · 总大小未知'}`:'已连接，等待素材数据…'});
   },signal));
   if(this.persistentCache)writeCachedBytes(cacheKey,buffer,'application/octet-stream');
   this.report('download',{state:'done',detail:`素材已读取 ${formatBytes(buffer.byteLength)}`});
   return {config,buffer};
 }
 abort(){this.controller.abort();this.listeners.clear();}
}
