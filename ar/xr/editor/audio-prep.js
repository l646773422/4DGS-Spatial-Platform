import {sha256} from '../premiere/remote-sequence.js';

const HZ=48000,MAX_SECONDS=180;
const msToBpm=ms=>Math.round(60000/ms*10)/10;

export class TapTempo{
 constructor(){this.times=[];}
 tap(time=performance.now()){
  const last=this.times.at(-1);
  if(last!=null&&time-last>1500)this.times.length=0;
  if(!this.times.length||time-last>=60000/220)this.times.push(time);
  if(this.times.length>9)this.times.shift();
  return this.bpm;
 }
 get bpm(){
  if(this.times.length<2)return null;
  const gaps=this.times.slice(1).map((t,i)=>t-this.times[i]).sort((a,b)=>a-b);
  const middle=Math.floor(gaps.length/2);
  return msToBpm((gaps[middle]+gaps[Math.floor((gaps.length-1)/2)])/2);
 }
}

// Positive energy changes at 100 Hz suppress held notes. A regular onset train
// gives a peak at its beat period and at integer multiples of that period.
export function analyzeBeat(left,right){
 const hop=HZ/100,envelope=new Float32Array(Math.ceil(left.length/hop));
 let average=0,peak=0;
 for(let k=0;k<envelope.length;k++){
  let energy=0;
  for(let j=k*hop,end=Math.min(j+hop,left.length);j<end;j++)energy+=left[j]**2+right[j]**2;
  const rms=Math.sqrt(energy/(2*hop));
  envelope[k]=Math.max(0,rms-average*1.15);
  average=.78*average+.22*rms;
  peak=Math.max(peak,envelope[k]);
 }
 const first=envelope.findIndex(x=>x>Math.max(peak*.22,.003));
 let score=0,lag=50;
 for(let i=28;i<=150;i++){
  let sum=0;
  for(let k=i;k<envelope.length;k++)sum+=envelope[k]*envelope[k-i];
  if(sum>score){score=sum;lag=i;}
 }
 return {bpm:msToBpm(lag*10),firstDownbeatSec:Math.max(0,first/100),detected:first>=0&&score>.001};
}

export function pcm16(left,right){
 const packed=new ArrayBuffer(left.length*4),view=new DataView(packed);
 const sample=x=>Math.max(-32768,Math.min(32767,Math.round(x*32768)));
 for(let i=0;i<left.length;i++){
  view.setInt16(i*4,sample(left[i]),true);
  view.setInt16(i*4+2,sample(right[i]),true);
 }
 return packed;
}

export async function prepareAudio(file,progress=()=>{}){
 if(!crypto.subtle)throw Error('请从本机 localhost 或 HTTPS 打开编排台以校验音频');
 if(!file.size||file.size>256*1024*1024)throw Error('请选择 256 MiB 以内的非空音频');
 progress(10,'读取音频');
 const decoder=new OfflineAudioContext(2,1,HZ);
 let decoded;
 try{decoded=await decoder.decodeAudioData(await file.arrayBuffer());}
 catch{throw Error('浏览器无法解码此文件，请使用 WAV、MP3、AAC 或 Ogg 音频');}
 if(decoded.length<2||decoded.length>MAX_SECONDS*HZ)throw Error('音轨最长 180 秒，请先裁剪');
 progress(35,'重采样至 48 kHz 双声道');
 const output=new OfflineAudioContext(2,decoded.length,HZ);
 const source=output.createBufferSource();
 source.buffer=decoded;source.connect(output.destination);source.start();
 const stereo=await output.startRendering();
 const left=stereo.getChannelData(0),right=stereo.getChannelData(1);
 progress(55,'分析起拍与速度');
 const {bpm,firstDownbeatSec,detected}=analyzeBeat(left,right);
 const data=pcm16(left,right);
 progress(70,'校验 PCM 数据');
 const meta={sampleRate:HZ,channels:2,bytes:data.byteLength,sha256:await sha256(data),
  originalName:[...file.name].slice(0,255).join('')||'配乐',durationSec:left.length/HZ,bpm,firstDownbeatSec};
 return {meta,data,detected};
}
