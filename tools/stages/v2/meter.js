// Audio rendering-thread witness, wholly outside the playback code.
class Meter extends AudioWorkletProcessor{
 constructor(){
  super();
  this.last=-Infinity;this.maxDelta=0;this.peak=0;this.prior=0;
  this.port.onmessage=()=>this.port.postMessage({peak:this.peak,delta:this.maxDelta});
 }
 process(inputs,outputs){
  const l=inputs[0]?.[0];
  if(l)for(let i=0;i<l.length;i++){
   const x=l[i];
   this.maxDelta=Math.max(this.maxDelta,Math.abs(x-this.prior));
   this.prior=x;
   const t=(currentFrame+i)/sampleRate;
   this.peak=Math.max(this.peak,Math.abs(x));
   if(Math.abs(x)>.18&&t-this.last>.32){
    this.port.postMessage({hit:t});this.last=t;
   }
  }
  return true;
 }
}
registerProcessor('meter',Meter);
