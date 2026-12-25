// The worker's 0.5th percentile is a safe initial plane. In a tightly cropped
// capture it can cut through a shoe. Use the two already decoded opening frames
// to distinguish a dense, repeatable lower edge from isolated floaters.
function pointAlpha(decoded,id){
 if(decoded.quantized)return decoded.lut[4*decoded.sh0[4*id+3]+3];
 if(decoded.chunk4dv)return (decoded.packed[4*id+3]&255)/255;
 return 0;
}

function lowerEdge(decoded,config){
 const {visibleIds,sortPositions:p}=decoded;
 const {sourceUp,pivot,referenceHeight:h}=config;
 const depths=[];
 let opaque=0;
 for(let i=0;i<visibleIds.length;i++){
  if(pointAlpha(decoded,visibleIds[i])<.15)continue;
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
 if(edge<h*.001||edge>h*.045||edge-depths[trim+cluster]>h*.004)return null;
 return edge;
}

export function fitSogFloor(sequence,decoded){
 if((sequence.codec!=='sog-quantized'&&sequence.codec!=='chunk-4dv')||sequence.actorCalibration||decoded.length<2)return null;
 const config=decoded[0].calibration;
 if(Math.abs(config?.sourceUp?.[1])!==1)return null;
 const a=lowerEdge(decoded[0],config),b=lowerEdge(decoded[1],config);
 if(a==null||b==null||Math.abs(a-b)>.003*config.referenceHeight)return null;
 const shift=(a+b)*.5,pivot=config.pivot.slice();
 pivot[1]-=config.sourceUp[1]*shift;
 return {...config,pivot,referenceHeight:config.referenceHeight+shift};
}

// Reusable flat grid buffers for contactPatches so per-frame slot registration
// allocates zero heap objects and runs in <0.05 ms on mobile/XR CPUs.
const GRID_DIM=40,GRID_HALF=20,GRID_SIZE=GRID_DIM*GRID_DIM;
const _binX=new Float32Array(GRID_SIZE);
const _binZ=new Float32Array(GRID_SIZE);
const _binW=new Float32Array(GRID_SIZE);
const _usedBins=new Int16Array(GRID_SIZE);

// Unlabelled patches are for soft shadows only. They follow the actual
// displayed slot, never the clock or an anatomical left/right prediction.
export function contactPatches(decoded,config){
 const {visibleIds,sortPositions:p}=decoded;
 const {sourceUp,pivot,referenceHeight:h}=config;
 const n=visibleIds.length;
 if(!n||!(h>0))return [];
 const baseStride=Math.max(1,Math.ceil(n/49152));
 const stride=Math.max(1,Math.ceil(n/6144));
 const sampleScale=stride/baseStride;
 const upY=sourceUp[1],py=pivot[1],px=pivot[0],pz=pivot[2],invH=1/h;
 const yLo=py+(upY>0?-.004*h:-.018*h);
 const yHi=py+(upY>0?.018*h:.004*h);
 let usedCount=0;
 for(let i=0;i<n;i+=stride){
  const i3=3*i;
  const y=p[i3+1];
  if(y<yLo||y>yHi)continue;
  const alpha=pointAlpha(decoded,visibleIds[i]);
  if(alpha<.21)continue;
  const x=p[i3],z=p[i3+2];
  const u=(x-px)*invH,v=(z-pz)*invH;
  if(u*u+v*v>.48)continue;
  const gu=Math.round(u*24)+GRID_HALF,gv=Math.round(v*24)+GRID_HALF;
  if(gu<0||gu>=GRID_DIM||gv<0||gv>=GRID_DIM)continue;
  const dy=(y-py)*upY*invH;
  const weight=alpha*(1-Math.abs(dy)*48)*sampleScale;
  const idx=gu*GRID_DIM+gv;
  if(_binW[idx]===0)_usedBins[usedCount++]=idx;
  _binX[idx]+=x*weight;_binZ[idx]+=z*weight;_binW[idx]+=weight;
 }
 const patches=[];
 const rMergeSq=(h*.061)**2,rClearSq=(h*.11)**2;
 for(let pIdx=0;pIdx<2;pIdx++){
  let bestIdx=-1,bestW=0;
  for(let k=0;k<usedCount;k++){
   const idx=_usedBins[k],w=_binW[idx];
   if(w>bestW){bestW=w;bestIdx=idx;}
  }
  if(bestIdx<0||bestW<1.2)break;
  const a=_binX[bestIdx]/bestW,b=_binZ[bestIdx]/bestW;
  let sx=0,sz=0,total=0;
  for(let k=0;k<usedCount;k++){
   const idx=_usedBins[k],w=_binW[idx];
   if(w<=0)continue;
   const dx=_binX[idx]/w-a,dz=_binZ[idx]/w-b;
   if(dx*dx+dz*dz>rMergeSq)continue;
   sx+=_binX[idx];sz+=_binZ[idx];total+=w;
  }
  if(total<2.5)break;
  patches.push({x:sx/total,z:sz/total,weight:Math.min(.85,total*.11)});
  for(let k=0;k<usedCount;k++){
   const idx=_usedBins[k],w=_binW[idx];
   if(w<=0)continue;
   const dx=_binX[idx]/w-a,dz=_binZ[idx]/w-b;
   if(dx*dx+dz*dz<rClearSq)_binW[idx]=0;
  }
 }
 for(let k=0;k<usedCount;k++){
  const idx=_usedBins[k];
  _binX[idx]=0;_binZ[idx]=0;_binW[idx]=0;
 }
 return patches;
}
