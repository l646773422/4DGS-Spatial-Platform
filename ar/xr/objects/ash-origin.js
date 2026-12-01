const MAX_SAMPLES=3072,SAMPLE_WIDTH=10;

export function sampleAshGeometry({count,posOpa,velGate,colorCenter,scaleSigma}){
 const size=Math.min(count,MAX_SAMPLES),samples=new Float32Array(size*SAMPLE_WIDTH);
 for(let i=0;i<size;i++){
  const k=Math.floor((i+.5)*count/size)*4,j=i*SAMPLE_WIDTH;
  samples[j]=posOpa[k];samples[j+1]=posOpa[k+1];samples[j+2]=posOpa[k+2];
  samples[j+3]=velGate[k];samples[j+4]=velGate[k+1];samples[j+5]=velGate[k+2];
  samples[j+6]=posOpa[k+3];samples[j+7]=colorCenter[k+3];samples[j+8]=scaleSigma[k+3];samples[j+9]=velGate[k+3];
 }
 return samples;
}

export function estimateAshOrigin(samples,time,{pivot,sourceRight,sourceUp,sourceFront,referenceHeight}){
 const candidates=[];
 for(let i=0;i<(samples?.length??0);i+=SAMPLE_WIDTH){
  const dt=time-samples[i+7],sigma=samples[i+8],gate=Math.max(0,Math.min(1,samples[i+9]));
  const temporal=sigma>0?Math.exp(-.5*(dt/sigma)**2):Number(dt===0);
  if(samples[i+6]*(temporal*(1-gate)+gate)<.10)continue;
  const point=[0,1,2].map(k=>samples[i+k]+samples[i+k+3]*dt);
  const relative=point.map((v,k)=>(v-pivot[k])/referenceHeight);
  const project=axis=>axis.reduce((sum,v,k)=>sum+v*relative[k],0);
  const lateral=Math.abs(project(sourceRight)),height=project(sourceUp),front=project(sourceFront);
  if(height<.34||height>1.12||lateral>.85||Math.abs(front)>.55)continue;
  if(lateral<.08&&front<.13)continue;
  const score=lateral+.25*Math.max(0,front)+.24*Math.max(0,height-.76);
  candidates.push({point,score});
 }
 // An isolated outer splat is often fabric, a stray point, or a blurred edge.
 candidates.sort((a,b)=>b.score-a.score);
 const tip=candidates[Math.min(4,Math.floor(candidates.length*.035))]?.point;
 return tip??pivot.map((v,k)=>v+referenceHeight*(.25*sourceRight[k]+.72*sourceUp[k]+.06*sourceFront[k]));
}
