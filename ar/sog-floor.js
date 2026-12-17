// The worker's 0.5th percentile is a safe initial plane. In a tightly cropped
// capture it can cut through a shoe. Use the two already decoded opening frames
// to distinguish a dense, repeatable lower edge from isolated floaters.
function lowerEdge({visibleIds,sortPositions:p,sh0,lut},config){
 const {sourceUp,pivot,referenceHeight:h}=config;
 const depths=[];
 let opaque=0;
 for(let i=0;i<visibleIds.length;i++){
  if(lut[4*sh0[4*visibleIds[i]+3]+3]<.15)continue;
  opaque++;
  const depth=(pivot[1]-p[3*i+1])*sourceUp[1];
  if(depth>0){
   depths.push(depth);
   if(depths.length>4096)return null;
  }
 }
 const trim=Math.max(2,Math.floor(opaque*.0001));
 const cluster=Math.max(12,Math.floor(opaque*.0003));
 if(depths.length<=trim+cluster)return null;
 depths.sort((a,b)=>b-a);
 const edge=depths[trim];
 if(edge<h*.001||edge>h*.035||edge-depths[trim+cluster]>h*.004)return null;
 return edge;
}

export function fitSogFloor(sequence,decoded){
 if(sequence.codec!=='sog-quantized'||sequence.actorCalibration||decoded.length<2)return null;
 const config=decoded[0].calibration;
 if(Math.abs(config?.sourceUp?.[1])!==1)return null;
 const a=lowerEdge(decoded[0],config),b=lowerEdge(decoded[1],config);
 if(a==null||b==null||Math.abs(a-b)>.003*config.referenceHeight)return null;
 const shift=(a+b)*.5,pivot=config.pivot.slice();
 pivot[1]-=config.sourceUp[1]*shift;
 return {...config,pivot,referenceHeight:config.referenceHeight+shift};
}

// Unlabelled patches are for soft shadows only. They follow the actual
// displayed slot, never the clock or an anatomical left/right prediction.
export function contactPatches({visibleIds,sortPositions:p,sh0,lut},config){
 const {sourceUp,pivot,referenceHeight:h}=config;
 const stride=Math.max(1,Math.ceil(visibleIds.length/49152));
 const bins=new Map();
 for(let i=0;i<visibleIds.length;i+=stride){
  const dy=(p[3*i+1]-pivot[1])*sourceUp[1]/h;
  if(dy<-.004||dy>.018)continue;
  const alpha=lut[4*sh0[4*visibleIds[i]+3]+3];
  if(alpha<.21)continue;
  const x=p[3*i],z=p[3*i+2];
  const u=(x-pivot[0])/h,v=(z-pivot[2])/h;
  if(u*u+v*v>.48)continue;
  const key=Math.round(u*24)*64+Math.round(v*24);
  const weight=alpha*(1-Math.abs(dy)*48);
  const bin=bins.get(key)??{x:0,z:0,weight:0};
  bin.x+=x*weight;bin.z+=z*weight;bin.weight+=weight;
  bins.set(key,bin);
 }
 const patches=[];
 for(let i=0;i<2;i++){
  let best=null;
  for(const bin of bins.values()){
   if(!best||bin.weight>best.weight)best=bin;
  }
  if(!best||best.weight<1.2)break;
  const a=best.x/best.weight,b=best.z/best.weight;
  let x=0,z=0,total=0;
  for(const bin of bins.values()){
   if((bin.x/bin.weight-a)**2+(bin.z/bin.weight-b)**2>(h*.061)**2)continue;
   x+=bin.x;z+=bin.z;total+=bin.weight;
  }
  if(total<2.5)break;
  patches.push({x:x/total,z:z/total,weight:Math.min(.85,total*.11)});
  for(const [key,bin] of bins){
   if((bin.x/bin.weight-a)**2+(bin.z/bin.weight-b)**2<(h*.11)**2)bins.delete(key);
  }
 }
 return patches;
}
