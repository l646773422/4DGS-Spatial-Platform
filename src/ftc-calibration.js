modules['calibration'] = (() => {
const MAX_FILE=256*1048576,MAX_RAW=512*1048576;
const channels={means:3,scales:3,velocity_model:3,times:1,durations:1,opacities:1,sh_0:3,quats:4,marginal_gates:1};
const require=(ok,message)=>{if(!ok)throw new Error(message);};
const integer=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const dot=(a,b)=>a.reduce((v,x,k)=>v+x*b[k],0);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=v=>{const n=Math.hypot(...v);return n>1e-8&&Number.isFinite(n)?v.map(x=>x/n):null;};
const vector=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
function validateFtcHeader(header){
 require(header?.version===1&&header.codec==='ftc1-chunk-gzip','暂不支持这个 FTC 版本或编码。');
 require(integer(header.count,1,1000000)&&header.chunk===256,'每段最多支持 100 万点，量化分块须为 256。');
 require(integer(header.shDegree,0,3),'FTC 光照阶数不受支持。');
 require(header.maxDurationInf===true||Number.isFinite(header.maxDuration)&&header.maxDuration>0,'FTC 时间参数无效。');
 require(Array.isArray(header.blocks)&&header.blocks.length>=9&&header.blocks.length<=10,'FTC 数据字段不完整。');
 const sizes={...channels,sh_n:3*((header.shDegree+1)**2-1)},seen=new Set();let rawBytes=0,payloadBytes=0;
 for(const b of header.blocks){
  require(b&&Object.hasOwn(sizes,b.name)&&!seen.has(b.name),'FTC 存在未知或重复的数据字段。');seen.add(b.name);
  const c=sizes[b.name];require(c>0&&b.channels===c,'FTC 通道数量无效。');let expected;
  if(b.kind==='chunk'){
   require(Array.isArray(b.bits)&&b.bits.length===c&&b.bits.every(n=>integer(n,1,16)),'FTC 量化位数无效。');
   expected=Math.ceil(header.count/256)*c*4+Math.ceil(header.count*b.bits.reduce((a,n)=>a+n,0)/8);
   const spaces=b.name==='opacities'?[undefined,null,'sigmoid']:b.name==='marginal_gates'?[undefined,null,'gate']:b.name==='sh_0'?[undefined,null,'rgb']:[undefined,null];
   require(spaces.includes(b.space),'FTC 数值空间不受支持。');
  }else if(b.kind==='quat'&&b.name==='quats'&&(b.codeBits??10)===10)expected=header.count*4;
  else if(b.kind==='f16'&&b.name==='sh_n')expected=header.count*c*2;
  else throw new Error('FTC 数据块编码不受支持。');
  require(integer(b.rawBytes,1,MAX_RAW)&&b.rawBytes===expected&&integer(b.compressedBytes,1,MAX_FILE),'FTC 数据长度与点数不匹配。');
  rawBytes+=b.rawBytes;payloadBytes+=b.compressedBytes;
 }
 require(Object.keys(channels).every(n=>seen.has(n))&&(header.shDegree===0||seen.has('sh_n')),'FTC 缺少必要字段。');
 require(rawBytes<=MAX_RAW,'FTC 单段解码数据超过 512 MiB。');
 return {rawBytes,payloadBytes};
}
function estimateFtcBasis(header){
 const camera=header.camera||{};
 let back=vector(camera.position)&&vector(camera.target)?unit(camera.position.map((v,k)=>v-camera.target[k])):null;
 back ||= [0,0,1];let up=vector(camera.up)?unit(camera.up):null;
 if(!up){
  const right=unit(cross(Math.abs(back[1])<.99?[0,1,0]:[0,0,1],back)),base=cross(back,right);
  const roll=(Number.isFinite(camera.roll)?camera.roll:0)*Math.PI/180;
  const tilted=base.map((v,k)=>v*Math.cos(roll)+right[k]*Math.sin(roll));
  const axis=tilted.reduce((best,v,k)=>Math.abs(v)>Math.abs(tilted[best])?k:best,0);
  up=tilted.map((v,k)=>k===axis?(v<0?-1:1):0);
 }
 let front=unit(back.map((v,k)=>v-dot(back,up)*up[k]));
 front ||= unit(cross(Math.abs(up[0])<.9?[1,0,0]:[0,0,1],up));
 return {sourceRight:unit(cross(up,front)),sourceUp:up,sourceFront:front};
}
async function inspectLocalFtc(file,onProgress=()=>{}){
 require(file&&integer(file.size,9,MAX_FILE),'请选择不超过 256 MiB 的 FTC 文件。');
 async function read(start,end){
  require(end-start>=8,'FTC 分段头部被截断。');
  const prefix=await file.slice(start,start+8).arrayBuffer(),view=new DataView(prefix);
  require(prefix.byteLength===8&&view.getUint32(0,true)===0x31435446,'文件不是 FTC1，或分段头已损坏。');
  const size=view.getUint32(4,true);
  require(integer(size,4,1048576)&&size%4===0&&start+8+size<=end,'FTC 文件头长度无效。');
  const header=JSON.parse(new TextDecoder().decode(await file.slice(start+8,start+8+size).arrayBuffer()));
  return {header,base:start+8+size,...validateFtcHeader(header)};
 }
 const first=await read(0,file.size),timeline=first.header.sequence;
 require(timeline?.version===1&&Array.isArray(timeline.segments)&&timeline.segments.length>=2&&timeline.segments.length<=64,'目前只支持带分段时间轴的 FTC1 文件。');
 const segments=[];let nextByte=0,nextTime=0,totalRaw=0,totalPoints=0;
 for(const [i,s] of timeline.segments.entries()){
  require(s&&integer(s.offset,0,file.size)&&s.offset===nextByte&&integer(s.length,1,file.size)&&first.base+s.offset+s.length<=file.size,'FTC 分段越界或文件被截断。');
  require(Number.isFinite(s.start)&&Math.abs(s.start-nextTime)<=1e-6&&Number.isFinite(s.duration)&&s.duration>0&&s.duration<=3600,'FTC 时间轴不连续或时长无效。');
  const byteStart=i===0?0:first.base+s.offset,byteEnd=first.base+s.offset+s.length;
  const part=i===0?first:await read(byteStart,byteEnd);
  require((i===0||!part.header.sequence)&&part.base+part.payloadBytes===byteEnd,'FTC 分段长度与压缩数据不匹配。');
  totalRaw+=part.rawBytes;totalPoints+=part.header.count;
  require(totalRaw<=MAX_RAW&&totalPoints<=2000000,'FTC 解码后过大，最多支持 512 MiB、200 万点。');
  segments.push({byteStart,byteEnd,start:s.start,duration:s.duration});
  nextByte+=s.length;nextTime=s.start+s.duration;onProgress(i+1,timeline.segments.length);
 }
 require(first.base+nextByte===file.size&&Number.isFinite(timeline.duration)&&Math.abs(timeline.duration-nextTime)<=1e-6,'FTC 文件尾部或总时长无效。');
 return {sequence:{segments,duration:nextTime},basis:estimateFtcBasis(first.header),totalPoints,fileSize:file.size};
}
async function sampleFtcCalibration(model,duration,basis){
 const frames=[],axes=[basis.sourceRight,basis.sourceUp,basis.sourceFront],stride=Math.max(1,Math.ceil(model.count/8192)),p=model.points;
 for(const time of [duration*.2,duration*.5,duration*.8]){
  const values=[[],[],[]];
  for(let i=0;i<model.count;i+=stride){
   const d=i*10,dt=time-p[d+6],sigma=p[d+7],pulse=sigma>0?Math.exp(-.5*(dt/sigma)**2):(dt===0?1:0);
   if(p[d+8]*(p[d+9]+(1-p[d+9])*pulse)<.15)continue;
   const position=[p[d]+p[d+3]*dt,p[d+1]+p[d+4]*dt,p[d+2]+p[d+5]*dt];
   require(position.every(Number.isFinite),'FTC 采样点包含无效数值。');
   for(let k=0;k<3;k++)values[k].push(dot(position,axes[k]));
  }
  require(values[0].length>0,'没有采样到可见内容，无法放置这个模型。');
  frames.push(values.map(v=>{v.sort((a,b)=>a-b);return [.005,.5,.995].map(q=>v[Math.floor((v.length-1)*q)]);}));
  await new Promise(resolve=>setTimeout(resolve,0));
 }
 return frames;
}
function finishFtcCalibration(frames,basis){
 require(frames.length>0,'尚未取得模型采样数据。');
 const median=v=>v.sort((a,b)=>a-b)[Math.floor(v.length/2)];
 const center=[median(frames.map(f=>f[0][1])),median(frames.map(f=>f[1][0])),median(frames.map(f=>f[2][1]))];
 const measured=Math.max(...frames.map(f=>f[1][2]))-center[1];
 const span=Math.max(...frames.flatMap(f=>f.map(axis=>axis[2]-axis[0])));
 // A guessed up axis can be wrong. Normalize against the largest visible
 // extent as well, so a nearly flat guessed height cannot magnify the model.
 const height=Math.max(measured,span)>1e-6?Math.max(measured,span):1;
 require(Number.isFinite(height),'模型展示高度无效。');
 const axes=[basis.sourceRight,basis.sourceUp,basis.sourceFront];
 return {pivot:[0,1,2].map(k=>axes.reduce((sum,axis,j)=>sum+axis[k]*center[j],0)),referenceHeight:height,calibrationEstimated:measured<=1e-6};
}
return {validateFtcHeader,estimateFtcBasis,inspectLocalFtc,sampleFtcCalibration,finishFtcCalibration};
})();
