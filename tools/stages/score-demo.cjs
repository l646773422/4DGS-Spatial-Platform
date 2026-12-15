// Orbit • original sixteen-bar study for previewing the stage's audio reactor.
// Oscillators, seeded percussion and a stereo delay. No samples or network.
const fs=require('node:fs'),path=require('node:path');
const rate=48000, length=rate*32;
const L=new Float32Array(length),R=new Float32Array(length);
const tau=2*Math.PI, tone=(phase)=>Math.sin(phase*tau);
const hz=n=>440*Math.pow(2,(n-69)/12);
let seed=37137;
const random=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/2147483648-1);
function note(beat,duration,pan,wave){
 const origin=Math.round(beat*rate/2),left=Math.sqrt(1-pan),right=Math.sqrt(1+pan);
 for(let n=0;n<duration*rate;n++){
  const i=(origin+n)%length,value=wave(n/rate)*Math.min(1,n/42,(duration*rate-n)/420);
  L[i]+=value*left;R[i]+=value*right;
 }
}
function keys(beat,pitch,duration,gain,pan,wood){
 const f=hz(pitch);
 note(beat,duration,pan,t=>{
  const k=f*t;
  const fundamental=tone(k+.08*tone(k*2.003)*Math.exp(-5*t));
  const gloss=.34*tone(k*1.999)+.15*tone(k*3.006)+.06*tone(k*5.03);
  const bright=wood?.11*tone(k*2.41)*Math.exp(-10*t):0;
  return gain*(fundamental*.76+gloss*Math.exp(-6*t)+bright)*Math.exp(t*(wood?-4.7:-2.45));
 });
}
const chords=[[35,54,57,62,64],[31,55,59,62,66],[38,54,57,61,64],[33,52,57,59,62],
              [35,54,59,62,66],[31,55,59,62,69],[38,54,57,64,66],[33,52,57,61,64]];
const motif=[[0,78],[.75,76],[1,74],[1.75,71],[2.5,69],[3.5,71],
 [4,74],[5.5,76],[6.25,74],[6.75,71],[7,69],
 [8,66],[8.75,69],[9.5,74],[10,76],[11.5,78],
 [12,76],[13,74],[13.5,73],[14.25,69],[15.5,73]];
for(let bar=0;bar<16;bar++){
 const onset=bar*4,[root,...chord]=chords[bar%8];
 for(const [index,pitch] of chord.entries()){
  const f=hz(pitch);
  note(onset,2.65,(index-1.5)*.42,t=>{
   const env=Math.min(1,t*4)*Math.min(1,(2.65-t)*1.6);
   return .017*env*(tone(f*t)+.8*tone(f*1.003*t)+.3*tone(f*1.998*t));
  });
 }
 for(const k of [0,.75,1.5,2,2.75,3.5]){
  const f=hz(root+(k===1.5||k===3.5?12:0));
  note(onset+k,.25,0,t=>.11*(tone(t*f)+.24*tone(t*f*2)+.09*tone(t*f*3))*(1-Math.exp(-90*t))*Math.exp(-4*t));
 }
 for(let i=0;i<8;i++){
  if(i===1||i===5)continue;
  keys(onset+i/2,chord[[0,1,2,1,3,1,2,0][i]]+12,.7,i%4===2?.037:.022,i%3===0?-.56:.46,true);
 }
 if(bar%4===0)for(const [t,p] of motif){
  const n=bar===8&&t<8?p-12:bar===12&&t===14.25?81:p;
  keys(onset+t,n,1.45,.077,.04,false);
  keys(onset+t+.75,n,.95,.018,-.65,false);
 }
 if(bar===4||bar===12)keys(onset,90,1.9,.026,.42,false);
}
for(let i=0;i<length;i++){
 const side=.64+.36*Math.min(1,(i%(rate/2))/(.117*rate));
 const a=L[i],b=R[i];
 for(const [offset,gain] of [[.189,.115],[.375,.135],[.562,.075],[.75,.06]]){
  const j=(i+Math.round(offset*rate))%length;
  L[j]+=b*gain;R[j]+=a*gain;
 }
 L[i]*=side;R[i]*=side;
}
for(let i=0;i<64;i++){
 if(i<32||i>=40||i%2===0)note(i,.458,0,t=>.29*tone(48*t+3.75*(1-Math.exp(-34*t)))*Math.exp(-10*t));
 if(i%2===1&&i!==63){
  let filter=0;
  note(i,.21,.08,t=>{
   const s=random();filter+=(s-filter)*.48;
   const gate=1+.76*Math.exp(-Math.pow((t-.021)/.003,2));
   return gate*(.112*(s-filter)+.032*tone(196*t))*Math.exp(-19*t);
  });
 }
 for(const offset of i%4===3?[.25,.5,.75]:[.5]){
  let last=0;
  note(i+offset,.138,random()*.47,t=>{
   const noise=random(),hi=noise-last;last=noise;
   return hi*(offset===.5?.034:.016)*Math.exp(-39*t);
  });
 }
}
const data=Buffer.alloc(44+length*4);
data.write('RIFF');data.writeUInt32LE(data.length-8,4);data.write('WAVEfmt ',8);
data.writeUInt32LE(16,16);data.writeUInt16LE(1,20);data.writeUInt16LE(2,22);
data.writeUInt32LE(rate,24);data.writeUInt32LE(rate*4,28);data.writeUInt16LE(4,32);data.writeUInt16LE(16,34);
data.write('data',36);data.writeUInt32LE(length*4,40);
for(let i=0;i<length;i++)for(let ch=0;ch<2;ch++){
 const v=(ch?R:L)[i];
 data.writeInt16LE(Math.round(28900*Math.tanh(v*2.38)),44+4*i+ch*2);
}
const file=path.resolve(__dirname,'../../docs/stage-upgrade/evidence/m5/orbit.wav');
fs.mkdirSync(path.dirname(file),{recursive:true});
fs.writeFileSync(file,data);
console.log(file,data.length);
