// Original score. Each landmark is a sample index in one buffer, with no
// timers or late starts. ShowClock uses the output timestamp of that buffer.
const tau=2*Math.PI;
// The two-argument analysis API retains the original 24 kHz timing grid.
// Runtime sound is rendered directly at 48 kHz, with stereo partials.
export function scoreSamples(config,line,rate=24000,side=0){
 const samples=new Float32Array(Math.ceil(rate*line.duration));
 const tuning=config.sound.tuning/440;
 let seed=8317+(side>0?1357:0);
 const noise=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2147483648-1);
 function note(at,hz,len,level,style='bell',pan=0){
  const first=Math.round(at*rate),n=Math.min(samples.length-first,Math.floor(rate*len));
  let phi=pan,a=0,b=0;
  const spread=style==='drum'?0:Math.sin(hz*.031+at*7.4+pan)*.33;
  const freq=hz*tuning*(1+(style==='pad'?side*.0012:0));
  if(side)level*=Math.sqrt(1+side*spread)*.88;
  for(let i=0;i<n;i++){
   const x=i/n,t=i/rate;
   const out=Math.min(1,(n-i)/(.020*rate));
   let value;
   if(style==='rush'){
    a+=(noise()-a)*(.021+.24*x*x);
    b+=(a-b)*.008;
    value=(a-b)*Math.sin(Math.PI*x)*1.9;
   }else if(style==='drum'){
    phi+=tau*(freq+119*Math.exp(-t*22))/rate;
    value=Math.sin(phi)*Math.exp(-t*5.6)+noise()*.34*Math.exp(-t*34);
   }else if(style==='pad'){
    const p=tau*t*freq;
    value=(Math.sin(p)+.55*Math.sin(1.005*p+pan)+.23*Math.sin(1.499*p))*Math.sin(Math.PI*x);
   }else{
    const p=tau*t*freq;
    value=Math.exp(-4*x)*(Math.sin(p)+.29*Math.sin(2.007*p)*Math.exp(-t*3)+.24*Math.sin(3.988*p)*Math.exp(-t*8));
   }
   samples[first+i]+=level*value*Math.min(1,i/(.00275*rate))*out;
  }
 }
 const full=line.title!==undefined;
 const hush=full?line.impact-.35:line.impact;
 const beat=60/config.bpm;
 if(line.tunnel!==undefined){
  const end=line.book??hush;
  note(0,55,end,.125,'pad');note(0,82.41,end,.06,'pad',1.8);
  note(.03,0,end-.03,.24,'rush');
  for(let a=0,i=0;a<end-.23;a+=beat,i++){
   note(a,[110,164.81,220,246.94,329.63,493.88,659.26,880][i%8],Math.min(.85,end-a),.077);
   if(i%2===0)note(a,48,.39,.14,'drum');
  }
 }
 if(full){
  const len=hush-line.book;
  for(const [i,f] of [110,220,329.63,554.37].entries()){
   note(line.book,f,len,.058-i*.008,'pad',i*.94);
   note(line.book+i*.09,f*2,1.65,.116);
  }
  note(line.card,739.99,.78,.14);note(line.card+.103,1108.73,.77,.07);
  note(line.title,0,1.22,.19,'rush');
  for(const [i,f] of [220,329.63,440,554.37,659.26,987.77,1318.51].entries()){
   note(line.title+beat*.5*i,f,1.1,.122);
  }
  // Reserve the last 350 ms for a single glass chime.
  for(let i=Math.round((hush-.08)*rate);i<line.impact*rate;i++)
   samples[i]*=Math.max(0,(hush-i/rate)/.08);
  note(hush,1760,.34,.09);
 }
 if(line.duration>1){
  note(line.impact,47,.91,.49,'drum');
  note(line.impact,0,.43,.29,'rush');
  for(const f of [220,329.63,493.88,659.26])note(line.impact,f,1.05,.082);
 }else note(line.impact,659.26,.33,.14);
 return samples;
}

export function createScore(config,line){
 if(!config.sound.enabled||!config.sound.gain||!globalThis.AudioBuffer)return null;
 const rate=48000;
 const buffer=new AudioBuffer({numberOfChannels:2,length:Math.ceil(rate*line.duration),sampleRate:rate});
 buffer.copyToChannel(scoreSamples(config,line,rate,-1),0);
 buffer.copyToChannel(scoreSamples(config,line,rate,1),1);
 return {buffer,offset:0,loop:false,gain:config.sound.gain};
}
