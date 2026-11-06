// Inserted into worker.js by tools/embed-worker.py. Rendering and visibility
// evaluation stay on the GPU; only the transparent draw order crosses threads.
modules["frame-sort"] = (() => {
// Exact float32 radix order, including negative world-space depths. Three
// 11-bit passes need 2,048 histogram slots instead of 65,536; scratch is reused.
function sortPositiveDepths(ids, depths, count=ids.length, scratch={}) {
  if (!scratch.a || scratch.a.length<count) {
    scratch.a=new Uint32Array(count); scratch.b=new Uint32Array(count);
  }
  const hist=scratch.hist ||= new Uint32Array(2048);
  const bits=new Uint32Array(depths.buffer,depths.byteOffset,count);
  let a=scratch.a,b=scratch.b;
  for(let i=0;i<count;i++)a[i]=i;
  const key=i=>{const v=bits[i];return v&0x80000000?v:(~v^0x80000000)>>>0;};
  for(const shift of [0,11,22]) {
    hist.fill(0);
    for(let i=0;i<count;i++)hist[(key(a[i])>>>shift)&2047]++;
    let sum=0;
    for(let i=0;i<2048;i++){const n=hist[i];hist[i]=sum;sum+=n;}
    for(let i=0;i<count;i++){const id=a[i];b[hist[(key(id)>>>shift)&2047]++]=id;}
    [a,b]=[b,a];
  }
  const order=new Uint32Array(count),z=new Float32Array(count);
  for(let i=0;i<count;i++){order[i]=ids[a[i]];z[i]=depths[a[i]];}
  return {ids:order,depths:z};
}

class FTFrameSorter {
  constructor(points,camera,scale,index,timeRange,visibilityWindow=0) {
    this.points=points;this.scale=scale;this.timeRange=timeRange;
    this.window=Math.max(0,visibilityWindow);
    const n=points.length/10,statics=[],moving=[],low=[],high=[];
    for(let id=0;id<n;id++) {
      const d=id*10,alpha=points[d+8];
      if(alpha<1/255)continue;
      if(points[d+3]===0&&points[d+4]===0&&points[d+5]===0)statics.push(id);
      else {
        const gate=points[d+9],threshold=(1/255/alpha-gate)/(1-gate);
        const half=gate*alpha>=1/255?Infinity:points[d+7]*Math.sqrt(Math.max(0,-2*Math.log(threshold)));
        moving.push(id);
        low.push(points[d+6]-half-this.window-1e-6);
        high.push(points[d+6]+half+this.window+1e-6);
      }
    }
    this.staticIds=Uint32Array.from(statics);this.ids=Uint32Array.from(moving);
    this.low=Float64Array.from(low);this.high=Float64Array.from(high);
    this.origin=new Float64Array(moving.length);this.rate=new Float64Array(moving.length);
    this.workIds=new Uint32Array(moving.length);this.workZ=new Float32Array(moving.length);
    this.staticZ=new Float32Array(statics.length);this.scratch={};this.staticScratch={};
    this.stats={blocksRejected:0,pointsRejected:0,cameraBuilds:0};
    this.makeTimeBins();this.updateCamera(camera);
  }

  updateCamera(camera) {
    // Translation adds the same constant to every depth. Pan, dolly, roll,
    // resize and quality changes therefore do not rebuild depth projections.
    const back=camera.back;
    if(this.back&&back.every((v,k)=>v===this.back[k]))return;
    this.back=[...back];this.stats.cameraBuilds++;
    const p=this.points,s=this.scale;
    for(let j=0;j<this.staticIds.length;j++) {
      const d=this.staticIds[j]*10;
      this.staticZ[j]=-(back[0]*p[d]*s[0]+back[1]*p[d+1]*s[1]+back[2]*p[d+2]*s[2]);
    }
    this.fixed=sortPositiveDepths(this.staticIds,this.staticZ,this.staticIds.length,this.staticScratch);
    for(let j=0;j<this.ids.length;j++) {
      const d=this.ids[j]*10,t=p[d+6];
      let origin=0,rate=0;
      for(let k=0;k<3;k++) {
        origin-=back[k]*(p[d+k]-p[d+3+k]*t)*s[k];
        rate-=back[k]*p[d+3+k]*s[k];
      }
      this.origin[j]=origin;this.rate[j]=rate;
    }
  }

  makeTimeBins() {
    const t=this.timeRange;
    if(!t||!t.every(Number.isFinite)||!(t[1]>t[0]))return;
    const count=Math.min(256,Math.max(1,Math.ceil((t[1]-t[0])*100)));
    const factor=count/(t[1]-t[0]),counts=new Uint32Array(count),persistent=[];
    const interval=i=>[Math.max(0,Math.floor((this.low[i]-t[0])*factor)),Math.min(count-1,Math.floor((this.high[i]-t[0])*factor))];
    let total=0;
    for(let i=0;i<this.ids.length;i++) {
      const [a,b]=interval(i);if(b<a)continue;
      if(b-a+1>count/2){persistent.push(i);continue;}
      total+=b-a+1;if(total>4_000_000)return;
      for(let j=a;j<=b;j++)counts[j]++;
    }
    const offsets=new Uint32Array(count+1);
    for(let j=0;j<count;j++)offsets[j+1]=offsets[j]+counts[j];
    const cursor=offsets.slice(),ids=new Uint32Array(total);
    for(let i=0;i<this.ids.length;i++) {
      const [a,b]=interval(i);if(b<a||b-a+1>count/2)continue;
      for(let j=a;j<=b;j++)ids[cursor[j]++]=i;
    }
    this.bins={offsets,ids,factor,count,persistent:Uint32Array.from(persistent)};
  }

  sort(time,full=false) {
    const started=performance.now();let candidates=null;
    if(!full&&this.bins&&time>=this.timeRange[0]&&time<=this.timeRange[1]) {
      const b=Math.min(this.bins.count-1,Math.floor((time-this.timeRange[0])*this.bins.factor));
      candidates=this.bins.ids.subarray(this.bins.offsets[b],this.bins.offsets[b+1]);
    }
    const persistent=candidates?this.bins.persistent:null;
    const total=candidates?candidates.length+persistent.length:this.ids.length;
    let count=0;
    for(let j=0;j<total;j++) {
      const i=candidates?(j<persistent.length?persistent[j]:candidates[j-persistent.length]):j;
      if(!full&&(time<this.low[i]||time>this.high[i]))continue;
      const id=this.ids[i],d=id*10,p=this.points;
      if(!full) {
        // Keep points that can become visible before the next asynchronous
        // order arrives; the shader evaluates the exact current-time opacity.
        const dt=Math.max(0,Math.abs(time-p[d+6])-this.window),sigma=p[d+7],gate=p[d+9];
        const pulse=sigma>0?Math.exp(-.5*(dt/sigma)**2):(dt===0?1:0);
        if(p[d+8]*(gate+(1-gate)*pulse)<1/255)continue;
      }
      const z=this.origin[i]+this.rate[i]*time;
      if(!Number.isFinite(z))continue;
      this.workIds[count]=id;this.workZ[count++]=z;
    }
    const scanned=performance.now();
    const moving=sortPositiveDepths(this.workIds,this.workZ,count,this.scratch),fixed=this.fixed;
    const sorted=performance.now(),order=new Uint32Array(fixed.ids.length+count);
    let a=0,b=0,o=0;
    while(a<fixed.ids.length&&b<count)order[o++]=fixed.depths[a]>=moving.depths[b]?fixed.ids[a++]:moving.ids[b++];
    order.set(fixed.ids.subarray(a),o);o+=fixed.ids.length-a;order.set(moving.ids.subarray(b),o);
    Object.assign(this.stats,{staticCached:fixed.ids.length,dynamicCandidates:total,dynamicVisible:count,
      dynamicScanMs:scanned-started,dynamicSortMs:sorted-scanned,mergeMs:performance.now()-sorted});
    return order;
  }
}
return {sortPositiveDepths,FTFrameSorter};
})();
