import {imageSlots,validateShowBlueprint} from '../show-blueprint.js';
import {trackSlots} from '../show-timing.js';
import {loadCatalog} from '../../objects/assets.js';
import {loadContentCatalog,validateActorConfig} from '../../content.js';
import {ANCHOR_WEIGHT_BYTES,parseFrameHeader,SH_BAND_COEFFS} from '../../sequence-format.js';
import {sequencePeaks,sequencePlan} from '../../sequence-layout.js';
import {castEntry,localEntry,sha256} from './remote-sequence.js';
import {apiURL,offline} from '../offline/api.js';

const MiB=1048576;
const mib=bytes=>+(bytes/MiB).toFixed(2);
const fmt=n=>n>=10000?(n/10000).toFixed(1)+'万':String(n);

function problem(text,status='error'){
 return {status,headline:status==='error'?'无法播放':'预检未完成',summary:text,issues:[{level:status,text}],metrics:null};
}
function failed(err,signal){
 signal?.throwIfAborted();
 if(err.name==='TimeoutError')return problem('读取超时，请检查连接后重试','unknown');
 if(err.name==='NotReadableError')return problem('无法读取本机文件，请重新选择');
 return problem(err.message||String(err),err instanceof TypeError?'unknown':'error');
}

function probeIndices({frames,kind}){
 if(kind==='ply-files'||kind==='i3dv-files')return frames.map((_,i)=>i);
 const indices=new Set([0,Math.floor(frames.length/2),frames.length-1]);
 for(const field of ['points','anchors','byteLength']){
  let peak=0;
  for(let i=1;i<frames.length;i++)if((frames[i][field]??0)>(frames[peak][field]??0))peak=i;
  indices.add(peak);
 }
 return [...indices];
}

async function probeFrame(seq,i,signal){
 signal.throwIfAborted();
 const f=seq.frames[i],n=Math.min(f.byteLength,seq.codec==='ply'?16384:48);
 const prefix=seq.reader?(await seq.reader.read(f.offset,n,signal)).buffer:
  await f.file.slice(f.offset,f.offset+n).arrayBuffer();
 signal.throwIfAborted();
 if(prefix.byteLength!==n)throw Error('帧头读取长度不足');
 const delta=seq.version===5&&f.previous?ANCHOR_WEIGHT_BYTES:0;
 const sample=parseFrameHeader(seq.codec,prefix,f.byteLength+delta);
 if(f.anchors!=null&&sample.anchorCount!==f.anchors||
    f.points!=null&&sample.count!=null&&f.points!==sample.count||
    seq.version===5&&sample.expectedSurviving!==f.points)throw Error('序列索引与帧头不符');
 const {count,anchorCount,expectedSurviving,shCoeffs,shNCount}=sample;
 return {count,anchorCount,expectedSurviving,shCoeffs,shNCount};
}

async function inspectSequence(seq,signal){
 if(!seq?.frames?.length)throw Error('序列没有可用帧');
 const indices=probeIndices(seq),samples=[];
 for(let i=0;i<indices.length;i+=3){
  const batch=indices.slice(i,i+3);
  samples.push(...await Promise.all(batch.map(index=>probeFrame(seq,index,signal).catch(error=>{
   if(['AbortError','TimeoutError','NotReadableError','TypeError'].includes(error.name))throw error;
   throw Error('第 '+(index+1)+' 帧 · '+error.message,{cause:error});
  }))));
 }
 return {...seq,layout:sequencePeaks(seq,samples),checkedFrames:samples.length};
}

function evaluateSequence(seq,{isXr=true,forceFloat32=false,maxTextureSize,positionBytes}={}){
 const {codec,version,frames,fps,totalBytes,layout,checkedFrames}=seq;
 const {peakPoints,firstPoints,peakAnchors,shCoeffs}=layout;
 const plan=sequencePlan(seq,layout,{premiere:true,headset:isXr,positionBytes,halfFloat:!forceFloat32&&typeof Float16Array!=='undefined'});
 const shBands=SH_BAND_COEFFS.indexOf(shCoeffs);
 const issues=[];
 const warn=text=>issues.push({level:'warn',text});
 const info=text=>issues.push({level:'info',text});
 if(maxTextureSize&&plan.maxDimension>maxTextureSize)
  return problem('纹理尺寸 '+plan.maxDimension+' 超过设备上限 '+maxTextureSize);
 if(!maxTextureSize)info('设备纹理上限待运行时确认');
 if(plan.overBudget)warn('最低可轮换容量估算超过 '+mib(plan.budgetBytes)+' MiB 预算');
 if(peakPoints>180000||shBands>=2&&peakPoints>120000)warn('点数或球谐阶数较高，实际帧率取决于设备和舞台负载');
 if(codec==='ply'&&(totalBytes>2048*MiB||frames.length>30))warn('未压缩 PLY 读取量较大，可考虑转换为 v2 或 v4');
 if(!seq.reader&&totalBytes>1536*MiB)warn('本机大文件在播放期间需保持可读');
 if(seq.maxSlots===1&&frames.length>1)info('多帧播放需轮换，已按至少两个槽估算');
 if(firstPoints>0&&peakPoints>firstPoints*1.45)info('帧点数波动较大，纹理按需扩容');
 if(!seq.actorCalibration&&codec!=='i3dv-anchor')info('入场时将自动估算地面高度与朝向');
 if(version===5)info('v5 已检查索引与抽样帧头，前帧权重重建和 SHA-256 校验在播放时执行');
 if(peakAnchors)info('按 '+fmt(peakAnchors)+' 个 Anchor 和每个 10 个候选槽估算，实际可见点由解码确定');
 info('已检查 '+checkedFrames+'/'+frames.length+' 个帧头，估算包含排序和共享资源，不代表实际分配或播放性能');
 const status=issues.some(i=>i.level==='warn')?'warn':'ok';
 const count=peakAnchors?fmt(peakAnchors)+' Anchor':fmt(peakPoints)+' 点';
 return {status,headline:status==='warn'?'预检完成 · 高负载提示':'帧头检查通过',issues,
  summary:'v'+version+' '+codec+(shBands?' SH'+shBands:'')+' · '+frames.length+' 帧 · 峰值估算 '+count+
   ' · '+plan.poolSize+' 槽合计约 '+mib(plan.estimatedBytes)+' MiB',
  metrics:{codec,version,frames:frames.length,checkedFrames,fps,firstPoints,peakPoints,peakAnchors,shBands,
   peakSlotMiB:mib(plan.slotBytes),estimatedPoolSlots:plan.poolSize,totalMiB:mib(totalBytes),calibrated:!!seq.actorCalibration,plan}};
}

async function fingerprint({actor,seq},signal){
 if(/^[a-f0-9]{64}$/i.test(actor.sha256))return 'sha256:'+actor.sha256.slice(0,20);
 if(!seq)return null;
 const metadata=[seq.version,seq.frames.length,seq.fps,seq.totalBytes,seq.reader?.etag];
 const parts=[JSON.stringify(metadata)];
 if(!seq.reader){
  for(const i of new Set([0,Math.floor(seq.frames.length/2),seq.frames.length-1])){
   const {file,offset,byteLength}=seq.frames[i];
   const end=offset+byteLength;
   parts.push(await file.slice(Math.max(offset,end-1024),end).arrayBuffer());
   signal.throwIfAborted();
  }
 }
 const bytes=await new Blob(parts).arrayBuffer();
 if(globalThis.crypto?.subtle)return 'sample:'+(await sha256(bytes)).slice(0,20);
 // HTTP LAN previews lack Web Crypto. A sample fingerprint only correlates runs.
 let hash=2166136261;
 for(const byte of new Uint8Array(bytes))hash=Math.imul(hash^byte,16777619);
 return 'sample-fnv:'+(hash>>>0).toString(16);
}

async function checkedSequence(entry,signal){
 const remote=entry.remoteSequence;
 const seq=remote?await remote.open(signal):entry.localSequence;
 const checked=await inspectSequence(seq,signal);
 if(seq.reader&&entry.sha256&&/^"[a-f0-9]{64}"$/.test(seq.reader.etag)&&seq.reader.etag!=='"'+entry.sha256+'"')
  throw Error('媒体版本已变化，请刷新');
 const actor=remote?{...entry,remoteSequence:{open:async signal=>{signal.throwIfAborted();return checked;}}}
  :{...entry,localSequence:checked};
 return {actor,seq:checked};
}

export async function probeLocalSequence(seq,options={}){
 try{
  return evaluateSequence(await inspectSequence(seq,options.signal??new AbortController().signal),options);
 }catch(err){return failed(err,options.signal);}
}

async function checkBandwidth(result,source,seq,{isXr,allowRemoteSequence,signal}){
 if(offline||!isXr||allowRemoteSequence||source.kind!=='local-media'||source.localSequence||
    seq.version>4||result.status==='error')return result;
 const {totalBytes,frames,fps,reader}=seq;
 const requiredBps=totalBytes*fps/frames.length,playbackShare=0.7;
 const size=Math.min(totalBytes,4*MiB);
 let measuredBps=0;
 try{
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(4000)]);
  const start=performance.now();
  await reader.read(totalBytes-size,size,deadline);
  deadline.throwIfAborted();
  measuredBps=size*1000/Math.max(0.01,performance.now()-start);
 }catch{
  signal.throwIfAborted();
 }
 if(requiredBps<=playbackShare*measuredBps)return result;
 const {mediaId}=source,filename=mediaId+'.gsseq';
 const download=new URL(reader.url);
 download.searchParams.set('download','1');
 const requiredMbps=requiredBps*8/1e6,measuredMbps=measuredBps*8/1e6;
 const speed=measuredBps?'实测 '+measuredMbps.toFixed(1)+' Mbps':'测速未完成';
 return {...result,status:'needs-local-file',headline:'请读取本机文件',
  summary:filename+' · '+mib(totalBytes)+' MiB · 码率 '+requiredMbps.toFixed(1)+' Mbps · '+speed+
   ' · 建议带宽 ≥ '+(requiredMbps/playbackShare).toFixed(1)+' Mbps',
  mediaId,filename,totalBytes,downloadUrl:download.pathname+download.search,requiredMbps,measuredMbps};
}

export async function probeServerSequence(mediaId,meta,options={}){
 if(!meta)return problem('本地媒体库未找到序列「'+mediaId+'」');
 try{
  const signal=options.signal??new AbortController().signal;
  const entry=await localEntry(mediaId,signal,meta);
  const {seq}=await checkedSequence(entry,signal);
  return await checkBandwidth(evaluateSequence(seq,options),{kind:'local-media',mediaId},seq,{...options,signal});
 }catch(err){return failed(err,options.signal);}
}

export async function loadPremiereCatalog(library,signal){
 const media=async()=>{
  if(!library.dynamic)return {sequences:[],audio:[],images:[]};
  const response=await fetch(apiURL('local-media'),{signal,cache:'no-store'});
  if(!response.ok)throw Error('HTTP '+response.status);
  const data=await response.json();
  if(!['sequences','audio','images'].every(k=>Array.isArray(data[k])))throw Error('目录格式错误');
  return data;
 };
 const [content,props,local]=await Promise.allSettled([
  loadContentCatalog((url,options)=>fetch(url,{...options,signal})),loadCatalog(signal),media()
 ]);
 const catalog={actors:content.value?.items.filter(a=>a.type==='4dgs')??[],objects:props.value??[],
  ...local.value,mediaError:local.reason?.message};
 if(content.reason||props.reason)catalog.error=(content.reason??props.reason).message;
 return catalog;
}

async function catalogActor(source,catalog,signal){
 const item=catalog.actors.find(a=>a.id===source.assetId);
 if(!item)throw Error('内容库未找到舞者「'+source.assetId+'」');
 const url=new URL(item.configUrl??item.config,new URL('../../content/catalog.json',import.meta.url));
 if(url.origin!==new URL(import.meta.url).origin)throw Error('内容配置必须同源');
 const opts={signal,mode:'same-origin',redirect:'error',cache:'no-cache'};
 const response=await fetch(url,opts);
 if(!response.ok)throw Error('舞者配置读取失败 · HTTP '+response.status);
 const config=validateActorConfig(await response.json());
 const asset=new URL(config.asset,url);
 if(asset.origin!==url.origin)throw Error('模型必须与内容配置同源');
 asset.searchParams.set('v',config.sha256.toLowerCase());
 const head=await fetch(asset,{...opts,method:'HEAD'});
 const size=head.headers.get('Content-Length');
 if(!head.ok||size!==null&&Number(size)<8)throw Error('FTC 模型不可读 · HTTP '+head.status);
 return {...item,kind:'motion',configUrl:url.href,checkedConfig:config,sha256:config.sha256};
}

async function checkedActor(source,catalog,library,signal,filterIsolated){
 if(source.kind==='catalog')return {actor:await catalogActor(source,catalog,signal)};
 if(source.kind==='cast')return checkedSequence(await castEntry(source.id,signal),signal);
 if(source.localSequence){
  const checked=await checkedSequence(source,signal);
  // A checked actor bypasses the runtime's local-file setup. Keep the Range reader's floor fit.
  if((checked.seq.codec==='sog-quantized'||checked.seq.codec==='chunk-4dv')&&!checked.seq.actorCalibration)checked.seq.fitSogFloor=true;
  return checked;
 }
 if(source.kind!=='local-media')throw Error('不支持的舞者来源');
 if(!library.dynamic)throw Error('静态站点不支持服务器本地序列');
 const meta=catalog.sequences.find(row=>row.id===source.mediaId);
 if(!meta)throw Error('本地媒体库未找到序列「'+source.mediaId+'」');
 const entry=await localEntry(source.mediaId,signal,meta);
 if(entry.localSequence?.codec==='sog-quantized'&&filterIsolated)entry.localSequence.filterIsolated=true;
 return checkedSequence(entry,signal);
}

function forDevice({seq,actor},validation,options){
 const {budget,warnings=[]}=validation;
 const result=seq?evaluateSequence(seq,options):{
  status:'ok',headline:'配置检查通过',summary:'内置舞者 · '+(actor.name||actor.id),
  issues:[{level:'info',text:'已检查 FTC 标定和模型可读性，实际解码在入场时完成'}],
  metrics:{codec:'ftc',version:1,calibrated:true}
 };
 if(result.status==='error')return result;
 for(const warning of warnings)result.issues.push({level:'info',text:warning.message});
 if(budget){
  const blocked=options.isXr&&budget.picoVerdict==='block';
  for(const reason of budget.reasons)result.issues.push({level:blocked?'error':'warn',text:'PICO · '+reason});
  if(blocked){
   result.status='error';result.headline='超出 PICO 预算';result.summary=budget.reasons[0];
  }else if(budget.reasons.length)result.status='warn';
  result.metrics.budget=budget;
 }
 return result;
}

export async function runPremierePreflight({showRow,library,actorOverride,castId,content,catalog,
 isXr=true,allowRemoteSequence=false,signal:parent,maxTextureSize,positionBytes,forceFloat32=false}={}){
 const timeout=AbortSignal.timeout(20000);
 const signal=parent?AbortSignal.any([parent,timeout]):timeout;
 try{
  if(!showRow)return problem('未选择剧目');
  const loaded=castId?null:await library.get(showRow.id,signal);
  signal.throwIfAborted();
  const show=loaded?.show;
  if(!castId&&show?.id!==showRow.id)return problem('剧目编号已变化，请重新选择');
  catalog??=await loadPremiereCatalog(library,signal);
  signal.throwIfAborted();
  if(catalog.error)return problem('读取内容目录失败 · '+catalog.error,'unknown');
  const source=actorOverride??(castId?{kind:'cast',id:castId}:content?{kind:'catalog',assetId:content}:show?.cast?.[0]?.source);
  if(!source)return problem('剧目缺少主演员配置');
  const needsMedia=source.kind==='local-media'||show&&(imageSlots(show).length||
   trackSlots(show.audio).some(([,s])=>s.kind==='local-media'));
  if(catalog.mediaError&&needsMedia)return problem('本地媒体目录读取失败 · '+catalog.mediaError,'unknown');
  // An override replaces the original reference. Other props, images and tracks still belong to this show.
  const validation=show?validateShowBlueprint(show,{objects:catalog.objects,audio:catalog.audio,images:catalog.images}):{};
  if(validation.errors?.length){
   const issues=validation.errors.map(e=>({level:'error',text:e.pointer+' '+e.message}));
   return {...problem(issues[0].text),issues};
  }
  const checked=await checkedActor(source,catalog,library,signal,!!actorOverride||show?.cast[0]['x-filter-isolated-splats']===true);
  signal.throwIfAborted();
  const {actor}=checked,mediaDigest=await fingerprint(checked,signal);
  signal.throwIfAborted();
  const selection=Object.freeze({showId:showRow.id,stageId:show?.stage.id??showRow.stageId,blueprint:show,
   revision:show?.revision??null,etag:loaded?.etag??null,source:source.localSequence?'file':source.kind,castId,content,actor,
   file:source.localSequence?.frames[0].file,mediaDigest});
  const evaluate=isXr=>forDevice(checked,validation,{isXr,maxTextureSize,positionBytes,forceFloat32});
  const modes={desktop:evaluate(false),xr:await checkBandwidth(evaluate(true),source,checked.seq,
   {isXr,allowRemoteSequence,signal})};
  return {...modes[isXr?'xr':'desktop'],modes,selection};
 }catch(error){
  return failed(error,parent);
 }
}
