import {validateShowBlueprint} from '../show-blueprint.js';

const GSEQ_MAGIC=0x51455347; // 'GSEQ'
const SOG2_MAGIC=0x32474F53; // 'SOG2'
const CHUNK4DV_MAGIC=0x31564434; // '4DV1'
const I3A1_MAGIC=0x31413349; // 'I3A1'
const I3V1_MAGIC=0x31563349; // 'I3V1'
const MiB=1048576;
const GiB=1024*MiB;

const shBandCoeffs=[0,3,8,15];

function fmtWan(n){
 if(!Number.isFinite(n)||n<=0)return '0';
 return n>=10000?(n/10000).toFixed(1)+'万':String(n);
}

function estimateSlotBytes({codec,peakPoints,shBands=0,shNCount=0,halfFloat=true}){
 const rows=Math.max(1,Math.ceil(peakPoints/1024));
 const capRows=Math.max(rows,Math.ceil(rows*1.15));
 const shCoeffs=shBandCoeffs[shBands]??0;
 if(codec==='chunk-4dv'){
  const chunkRows=Math.max(1,Math.ceil(Math.ceil(peakPoints/256)/256));
  const chunkCap=Math.max(chunkRows,Math.ceil(chunkRows*1.15));
  const shRows=shCoeffs>0?Math.ceil((peakPoints*shCoeffs*3)/4096):0;
  const shCap=shRows>0?Math.max(shRows,Math.ceil(shRows*1.15)):0;
  return 1024*capRows*16+1280*chunkCap*16+1024*shCap*4;
 }
 if(codec==='sog-quantized'){
  const shStride=Math.ceil((shCoeffs*3)/4);
  const shRows=shCoeffs>0&&shNCount>0?Math.ceil((shNCount*shStride)/1024):0;
  const shCap=shRows>0?Math.max(shRows,Math.ceil(shRows*1.15)):0;
  return 1024*capRows*20+1024*shCap*4+4096;
 }
 if(codec==='i3dv-anchor'){
  const anchors=Math.max(1,Math.ceil(peakPoints/10));
  return Math.ceil(anchors/1024)*16384+Math.ceil(anchors/64)*8192+Math.ceil((peakPoints)/1024)*4096+87040;
 }
 const attrBpt=halfFloat?8:16;
 const shStride=Math.ceil((shCoeffs*3)/4);
 const shRows=shCoeffs>0?Math.ceil((peakPoints*shStride)/1024):0;
 const shCap=shRows>0?Math.max(shRows,Math.ceil(shRows*1.15)):0;
 return 1024*capRows*(16+3*attrBpt)+1024*shCap*attrBpt;
}

function parseFrameHeader(codec,buf,byteLength){
 if(!buf||buf.byteLength<16)throw Error('帧头读取长度不足');
 const view=new DataView(buf);
 if(codec==='sog-quantized'){
  if(buf.byteLength<48||view.getUint32(0,true)!==SOG2_MAGIC)throw Error('帧载荷不是有效的 SOG2 格式');
  const count=view.getUint32(4,true),shNCount=view.getUint32(8,true),shBands=view.getUint8(12);
  if(!(count>0)||shBands>3)throw Error(`SOG2 帧头参数异常 (points=${count}, shBands=${shBands})`);
  const minBytes=48+4096+count*20;
  if(byteLength<minBytes)throw Error(`SOG2 帧数据被截断 (${byteLength} < ${minBytes})`);
  return {count,shBands,shNCount};
 }
 if(codec==='chunk-4dv'){
  if(buf.byteLength<32||view.getUint32(0,true)!==CHUNK4DV_MAGIC)throw Error('帧载荷不是有效的 4DV1 格式');
  const count=view.getUint32(4,true),chunkCount=view.getUint32(8,true);
  const shBands=view.getUint8(12),chunkFloats=view.getUint8(14);
  const expectedChunks=Math.ceil(count/256);
  if(!(count>0)||chunkCount!==expectedChunks||shBands>3||chunkFloats!==20)
   throw Error(`4DV1 帧头参数异常 (points=${count}, chunks=${chunkCount}, shBands=${shBands})`);
  const minBytes=32+chunkCount*80+count*16;
  if(byteLength<minBytes)throw Error(`4DV1 帧数据被截断 (${byteLength} < ${minBytes})`);
  return {count,shBands,shNCount:0};
 }
 if(codec==='i3dv-anchor'){
  const magic=view.getUint32(0,true);
  if(magic!==I3A1_MAGIC&&magic!==I3V1_MAGIC)throw Error('帧载荷不是有效的 I3A1/I3V1 Anchor 格式');
  const anchors=view.getUint32(4,true),points=view.getUint32(8,true);
  if(!(anchors>0&&points>0))throw Error(`Anchor 帧头参数异常 (anchors=${anchors}, points=${points})`);
  return {count:points,anchors,shBands:0,shNCount:0};
 }
 if(codec==='ply'){
  const head=new TextDecoder('ascii').decode(new Uint8Array(buf,0,Math.min(buf.byteLength,256)));
  if(!head.startsWith('ply'))throw Error('帧载荷缺少 PLY 文件头');
  if(!head.includes('binary_little_endian'))throw Error('仅支持 binary_little_endian 1.0 格式 PLY');
  const m=head.match(/element\s+vertex\s+(\d+)/);
  const count=m?Number(m[1]):0;
  return {count,shBands:0,shNCount:0};
 }
 throw Error(`不支持的序列编码格式: ${codec}`);
}

async function readRange(url,start,length,signal){
 const end=start+length-1;
 const res=await fetch(url,{headers:{Range:`bytes=${start}-${end}`},cache:'no-store',signal});
 if(res.status===200)throw Error('服务器未返回 206 分段数据（Range 被忽略）');
 if(res.status!==206)throw Error(`序列分段读取失败 (HTTP ${res.status})`);
 const buf=await res.arrayBuffer();
 if(buf.byteLength!==length)throw Error(`分段长度不匹配 (${buf.byteLength}/${length})`);
 return buf;
}

function pickProbeIndices(frames){
 const n=frames.length;
 if(!n)return [];
 let peakIdx=0,peakScore=0;
 for(let i=0;i<n;i++){
  const score=frames[i].points||frames[i].byteLength||0;
  if(score>peakScore){peakScore=score;peakIdx=i;}
 }
 return [...new Set([0,Math.floor(n/2),peakIdx])];
}

function evaluateSequenceMetrics({codec,version,frames,fps,totalBytes,firstPoints,peakPoints,shBands,shNCount,calibrated,isLocalFile,isXr}){
 const issues=[];
 const slotBytes=estimateSlotBytes({codec,peakPoints,shBands,shNCount,halfFloat:true});
 const peakSlotMiB=+(slotBytes/MiB).toFixed(2);
 const budgetBytes=(isXr?140:200)*MiB;
 const maxSlots=codec==='i3dv-anchor'?10:(codec==='sog-quantized'||codec==='chunk-4dv'?(isXr?14:16):(isXr?12:14));
 const estimatedPoolSlots=Math.min(frames.length,maxSlots,Math.max(2,Math.floor(budgetBytes/Math.max(1,slotBytes))));
 const totalMiB=+(totalBytes/MiB).toFixed(1);

 if(codec==='ply'&&totalBytes>2*GiB){
  issues.push({level:'error',text:`未压缩 PLY 序列过大（${(totalBytes/GiB).toFixed(2)} GB），超出头显可稳定读取上限，请先转为 .gsseq v2/v4`});
 }else if(peakSlotMiB>68){
  issues.push({level:'error',text:`单帧显存估算高达 ${peakSlotMiB} MiB（峰值 ${fmtWan(peakPoints)} 点），超出头显安全上限`});
 }

 if(peakPoints>180000){
  issues.push({level:'warn',text:`峰值点数 ${fmtWan(peakPoints)}（首帧 ${fmtWan(firstPoints)}），头显 GPU 负载较高，已按峰值自动规划 ${estimatedPoolSlots} 帧显存池`});
 }else if(shBands>=2&&peakPoints>120000){
  issues.push({level:'warn',text:`SH${shBands} 高阶球谐 + ${fmtWan(peakPoints)} 峰值点，头显负载较高（显存池 ${estimatedPoolSlots} 槽）`});
 }

 if(codec==='ply'&&frames.length>30&&totalBytes<=2*GiB){
  issues.push({level:'warn',text:`未压缩 v1 PLY 序列带宽较高（${totalMiB} MiB），建议转为 v2/v4 以提升头显帧率`});
 }

 if(isLocalFile&&totalBytes>1.5*GiB){
  issues.push({level:'warn',text:`本机大文件（${(totalBytes/GiB).toFixed(2)} GB）：若头显文件权限在播放中途失效，建议放入服务器 local-media`});
 }

 if(firstPoints>0&&peakPoints>firstPoints*1.45){
  issues.push({level:'info',text:`帧点数波动较大（${fmtWan(firstPoints)}→${fmtWan(peakPoints)}），已启用峰值显存预分配避免中途卡顿`});
 }

 if(!calibrated&&codec!=='i3dv-anchor'){
  issues.push({level:'info',text:'无内嵌标定，入场时将自动估算地面高度与朝向'});
 }

 const status=issues.some(i=>i.level==='error')?'error':issues.some(i=>i.level==='warn')?'warn':'ok';
 const headline=status==='error'?'无法播放':status==='warn'?'可播放 · 高负载提示':'预检通过 · 可正常播放';
 const codecTag=`v${version} ${codec}${shBands?` SH${shBands}`:''}`;
 const summary=status==='error'
  ?issues.find(i=>i.level==='error').text
  :`${codecTag} · ${frames.length} 帧 · 峰值 ${fmtWan(peakPoints)} 点 · 显存池 ${estimatedPoolSlots}×${peakSlotMiB} MiB`;

 return {
  status,headline,summary,issues,
  metrics:{codec,version,frames:frames.length,fps,firstPoints,peakPoints,shBands,peakSlotMiB,estimatedPoolSlots,totalMiB,calibrated:!!calibrated}
 };
}

export async function probeLocalSequence(seq,{isXr=true,signal}={}){
 if(!seq||!Array.isArray(seq.frames)||!seq.frames.length){
  return {status:'error',headline:'无法播放',summary:'序列没有可用帧',issues:[{level:'error',text:'序列没有可用帧'}],metrics:null};
 }
 const indices=pickProbeIndices(seq.frames);
 let firstPoints=seq.frames[0]?.points||0;
 let peakPoints=seq.frames.reduce((m,f)=>Math.max(m,f.points||0),0);
 let shBands=0,shNCount=0;
 try{
  for(const idx of indices){
   signal?.throwIfAborted?.();
   const f=seq.frames[idx];
   if(!f?.file)throw Error(`第 ${idx+1} 帧缺少本地文件句柄`);
   const probeLen=Math.min(f.codec==='ply'?256:64,f.byteLength);
   const buf=await f.file.slice(f.offset,f.offset+probeLen).arrayBuffer();
   const parsed=parseFrameHeader(f.codec||seq.codec,buf,f.byteLength);
   if(idx===0){
    if(parsed.count>0)firstPoints=parsed.count;
    shBands=parsed.shBands;shNCount=parsed.shNCount;
   }
   if(parsed.count>peakPoints)peakPoints=parsed.count;
   if(parsed.shBands>shBands)shBands=parsed.shBands;
   if(parsed.shNCount>shNCount)shNCount=parsed.shNCount;
  }
 }catch(err){
  if(err?.name==='AbortError')throw err;
  const msg=err?.name==='NotReadableError'
   ?'本机文件句柄不可读或已失效，请重新选择文件'
   :(err?.message||String(err));
  return {status:'error',headline:'无法播放',summary:msg,issues:[{level:'error',text:msg}],metrics:null};
 }
 return evaluateSequenceMetrics({
  codec:seq.codec,version:seq.version??1,frames:seq.frames,fps:seq.fps||25,
  totalBytes:seq.totalBytes||0,firstPoints,peakPoints:Math.max(peakPoints,firstPoints),
  shBands,shNCount,calibrated:!!seq.actorCalibration,isLocalFile:true,isXr
 });
}

export async function probeServerSequence(mediaId,meta,{isXr=true,signal}={}){
 if(!meta){
  const msg=`本地媒体库未找到序列「${mediaId}」，请确认文件已放入 local-media/sequences/${mediaId}/actor.gsseq`;
  return {status:'error',headline:'无法播放',summary:msg,issues:[{level:'error',text:msg}],metrics:null};
 }
 const url=new URL(`../../content/local-media/sequences/${mediaId}/actor.gsseq`,import.meta.url);
 try{
  const pre=await readRange(url,0,8,signal);
  const preView=new DataView(pre);
  if(preView.getUint32(0,true)!==GSEQ_MAGIC)throw Error('服务器序列文件不是有效的 .gsseq 容器');
  const headerLen=preView.getUint32(4,true);
  if(!Number.isSafeInteger(headerLen)||headerLen<4||headerLen>16*MiB||8+headerLen>meta.bytes)
   throw Error('服务器序列文件头长度无效或文件已截断');
  const headerBuf=await readRange(url,8,headerLen,signal);
  const header=JSON.parse(new TextDecoder().decode(headerBuf));
  if(!Array.isArray(header.frames)||!header.frames.length)throw Error('服务器序列缺少帧列表');
  const dataStart=8+headerLen;
  const frames=header.frames.map((f,i)=>({
   index:i,
   offset:header.version===5?dataStart+f.offset:f.offset,
   byteLength:f.byteLength,
   points:f.points||0,
   codec:header.codec
  }));
  const indices=pickProbeIndices(frames);
  let firstPoints=frames[0]?.points||0;
  let peakPoints=frames.reduce((m,f)=>Math.max(m,f.points||0),0);
  let shBands=0,shNCount=0;
  for(const idx of indices){
   signal?.throwIfAborted?.();
   const f=frames[idx];
   const probeLen=Math.min(f.codec==='ply'?256:64,f.byteLength);
   const buf=await readRange(url,f.offset,probeLen,signal);
   const parsed=parseFrameHeader(f.codec,buf,f.byteLength);
   if(idx===0){
    if(parsed.count>0)firstPoints=parsed.count;
    shBands=parsed.shBands;shNCount=parsed.shNCount;
   }
   if(parsed.count>peakPoints)peakPoints=parsed.count;
   if(parsed.shBands>shBands)shBands=parsed.shBands;
   if(parsed.shNCount>shNCount)shNCount=parsed.shNCount;
  }
  return evaluateSequenceMetrics({
   codec:header.codec,version:header.version,frames,fps:header.fps||25,
   totalBytes:meta.bytes,firstPoints,peakPoints:Math.max(peakPoints,firstPoints),
   shBands,shNCount,calibrated:!!header.actorCalibration,isLocalFile:false,isXr
  });
 }catch(err){
  if(err?.name==='AbortError')throw err;
  const msg=`服务器序列「${mediaId}」校验失败：${err?.message||err}`;
  return {status:'error',headline:'无法播放',summary:msg,issues:[{level:'error',text:msg}],metrics:null};
 }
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
