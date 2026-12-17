import {validateShowBlueprint} from '../show-blueprint.js';
import {ANCHOR_WEIGHT_BYTES,parseFrameHeader,SH_BAND_COEFFS} from '../../sequence-format.js';
import {sequencePeaks,sequencePlan} from '../../sequence-layout.js';
import {localEntry} from './remote-sequence.js';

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

function evaluateSequence(seq,{isXr=true,forceFloat32=false,maxTextureSize}={}){
 const {codec,version,frames,fps,totalBytes,layout,checkedFrames}=seq;
 const {peakPoints,firstPoints,peakAnchors,shCoeffs}=layout;
 const plan=sequencePlan(seq,layout,{premiere:true,headset:isXr,halfFloat:!forceFloat32&&typeof Float16Array!=='undefined'});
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

export async function probeServerSequence(mediaId,meta,options={}){
 if(!meta)return problem('本地媒体库未找到序列「'+mediaId+'」');
 try{
  const signal=options.signal??new AbortController().signal;
  const entry=await localEntry(mediaId,signal,meta);
  const {seq}=await checkedSequence(entry,signal);
  return evaluateSequence(seq,options);
 }catch(err){return failed(err,options.signal);}
}

export async function runPremierePreflight({showRow,library,actorOverride=null,catalogItems=[],localMediaSequences=[],isXr=true,signal}={}){
 if(!showRow)return {status:'error',headline:'无法播放',summary:'未选择剧目',issues:[{level:'error',text:'未选择剧目'}],metrics:null};
 let show;
 try{
  const loaded=await library.get(showRow.id);
  signal?.throwIfAborted?.();
  show=loaded?.show;
 }catch(err){
  if(err?.name==='AbortError')throw err;
  const msg=`无法读取剧目「${showRow.title||showRow.id}」配置：${err?.message||err}`;
  return {status:'error',headline:'无法播放',summary:msg,issues:[{level:'error',text:msg}],metrics:null};
 }
 const {errors,budget}=validateShowBlueprint(show);
 if(errors.length){
  const msg=`剧目蓝图校验失败：${errors[0].pointer} ${errors[0].message}`;
  return {status:'error',headline:'无法播放',summary:msg,issues:[{level:'error',text:msg}],metrics:null};
 }
 if(isXr&&(budget.propSplats>60000||budget.maxSinglePropSplats>20000)){
  const msg='剧目道具超过 PICO 显存预算（>6万总点或>2万单件），请在编排台精简';
  return {status:'error',headline:'无法播放',summary:msg,issues:[{level:'error',text:msg}],metrics:null};
 }

 if(actorOverride?.localSequence){
  return probeLocalSequence(actorOverride.localSequence,{isXr,signal});
 }
 const effectiveSource=actorOverride?.kind
  ?actorOverride
  :show.cast?.[0]?.source;
 if(!effectiveSource){
  const msg='剧目缺少主演员配置';
  return {status:'error',headline:'无法播放',summary:msg,issues:[{level:'error',text:msg}],metrics:null};
 }
 if(effectiveSource.kind==='local-media'){
  if(!library.dynamic){
   const msg=`离线静态模式不支持服务器本地序列「${effectiveSource.mediaId}」，请切换内置舞者或打开本机序列`;
   return {status:'error',headline:'无法播放',summary:msg,issues:[{level:'error',text:msg}],metrics:null};
  }
  const meta=localMediaSequences.find(s=>s.id===effectiveSource.mediaId);
  return probeServerSequence(effectiveSource.mediaId,meta,{isXr,signal});
 }
 if(effectiveSource.kind==='catalog'){
  const item=catalogItems.find(a=>a.id===effectiveSource.assetId);
  if(!item){
   const msg=`内容库未找到内置舞者「${effectiveSource.assetId}」`;
   return {status:'error',headline:'无法播放',summary:msg,issues:[{level:'error',text:msg}],metrics:null};
  }
  return {
   status:'ok',headline:'预检通过 · 可正常播放',
   summary:`内置舞者 · ${item.name||item.id}（已验证）`,
   issues:[],metrics:{codec:'ftc',version:1,calibrated:true}
  };
 }
 return {status:'ok',headline:'预检通过 · 可正常播放',summary:'已就绪',issues:[],metrics:null};
}
