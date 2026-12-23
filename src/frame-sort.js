// Inserted into worker.js by tools/embed-worker.py. Rendering and visibility
// evaluation stay on the GPU; only the transparent draw order crosses threads.
modules["frame-sort"] = (() => {
let wasmSort = null;
let wasmSortTried = false;
function getWasmSort() {
  if (!wasmSortTried) {
    wasmSortTried = true;
    try { wasmSort = modules["sort-simd"]?.createSortSimdSync?.() ?? null; }
    catch { wasmSort = null; }
  }
  return wasmSort;
}

// Exact float32 radix order, including negative world-space depths. Uses WASM SIMD128
// when available, falling back to three 11-bit JS passes with reused scratch.
function sortPositiveDepths(ids, depths, count=ids.length, scratch={}) {
  if (count <= 0) return {ids: new Uint32Array(0), depths: new Float32Array(0)};
  const simd = count >= 64 ? getWasmSort() : null;
  if (simd) {
    if (!scratch.a) scratch.a = new Uint32Array(0);
    const out = simd.sortRadixF32(ids, depths, count);
    if (out) return out;
  }
  if (!scratch.a || scratch.a.length < count) {
    scratch.a = new Uint32Array(count);
    scratch.b = new Uint32Array(count);
    scratch.keys = new Uint32Array(count);
  }
  const h0 = scratch.h0 || (scratch.h0 = new Uint32Array(2048));
  const h1 = scratch.h1 || (scratch.h1 = new Uint32Array(2048));
  const h2 = scratch.h2 || (scratch.h2 = new Uint32Array(2048));
  const keys = scratch.keys;
  const bits = new Uint32Array(depths.buffer, depths.byteOffset, count);
  h0.fill(0); h1.fill(0); h2.fill(0);
  for (let i = 0; i < count; i++) {
    const v = bits[i];
    const k = (v & 0x80000000) ? v : ((~v ^ 0x80000000) >>> 0);
    keys[i] = k;
    h0[k & 2047]++;
    h1[(k >>> 11) & 2047]++;
    h2[k >>> 22]++;
  }
  const k0 = keys[0];
  const do0 = h0[k0 & 2047] !== count;
  const do1 = h1[(k0 >>> 11) & 2047] !== count;
  const do2 = h2[k0 >>> 22] !== count;
  let a = scratch.a, b = scratch.b;
  let initialized = false;
  if (do0) {
    let sum = 0;
    for (let i = 0; i < 2048; i++) { const n = h0[i]; h0[i] = sum; sum += n; }
    for (let i = 0; i < count; i++) { a[h0[keys[i] & 2047]++] = i; }
    initialized = true;
  }
  if (do1) {
    let sum = 0;
    for (let i = 0; i < 2048; i++) { const n = h1[i]; h1[i] = sum; sum += n; }
    if (!initialized) {
      for (let i = 0; i < count; i++) { a[h1[(keys[i] >>> 11) & 2047]++] = i; }
      initialized = true;
    } else {
      for (let i = 0; i < count; i++) { const id = a[i]; b[h1[(keys[id] >>> 11) & 2047]++] = id; }
      const tmp = a; a = b; b = tmp;
    }
  }
  if (do2) {
    let sum = 0;
    for (let i = 0; i < 2048; i++) { const n = h2[i]; h2[i] = sum; sum += n; }
    if (!initialized) {
      for (let i = 0; i < count; i++) { a[h2[keys[i] >>> 22]++] = i; }
      initialized = true;
    } else {
      for (let i = 0; i < count; i++) { const id = a[i]; b[h2[keys[id] >>> 22]++] = id; }
      const tmp = a; a = b; b = tmp;
    }
  }
  const order = new Uint32Array(count), z = new Float32Array(count);
  if (!initialized) {
    order.set(ids.subarray(0, count));
    z.set(depths.subarray(0, count));
  } else {
    for (let i = 0; i < count; i++) { const idx = a[i]; order[i] = ids[idx]; z[i] = depths[idx]; }
  }
  return {ids: order, depths: z};
}

class FTFrameSorter {
  constructor(points,camera,scale,index,timeRange,visibilityWindow=0,reference=null) {
    this.radix=reference?.radix??sortPositiveDepths;
    this.referenceScan=reference?.scan;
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
    this.mv=new Float32Array(moving.length*6);
    for(let j=0;j<moving.length;j++) {
      const d=moving[j]*10,t=points[d+6],m=j*6;
      const vx=points[d+3]*scale[0],vy=points[d+4]*scale[1],vz=points[d+5]*scale[2];
      this.mv[m]=points[d]*scale[0]-vx*t;
      this.mv[m+1]=points[d+1]*scale[1]-vy*t;
      this.mv[m+2]=points[d+2]*scale[2]-vz*t;
      this.mv[m+3]=vx;this.mv[m+4]=vy;this.mv[m+5]=vz;
    }
    this.origin=this.referenceScan?new Float64Array(moving.length):null;
    this.rate=this.referenceScan?new Float64Array(moving.length):null;
    this.nb0=0;this.nb1=0;this.nb2=-1;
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
    this.nb0=-back[0];this.nb1=-back[1];this.nb2=-back[2];
    const p=this.points,s=this.scale;
    for(let j=0;j<this.staticIds.length;j++) {
      const d=this.staticIds[j]*10;
      this.staticZ[j]=-(back[0]*p[d]*s[0]+back[1]*p[d+1]*s[1]+back[2]*p[d+2]*s[2]);
    }
    this.fixed=this.radix(this.staticIds,this.staticZ,this.staticIds.length,this.staticScratch);
    if(this.referenceScan) {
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
    const pLen=persistent?persistent.length:0;
    const cLen=candidates?candidates.length:this.ids.length;
    const total=candidates?cLen+pLen:cLen;
    const low=this.low,high=this.high,ids=this.ids,mv=this.mv;
    const nb0=this.nb0,nb1=this.nb1,nb2=this.nb2;
    const workIds=this.workIds,workZ=this.workZ;
    let count=0;
    if(this.referenceScan) {
      count=this.referenceScan(time,full,candidates,persistent,total);
    } else if(candidates) {
      for(let j=0;j<pLen;j++) {
        const i=persistent[j];
        if(time<low[i]||time>high[i])continue;
        const m=i*6;
        const z=nb0*(mv[m]+mv[m+3]*time)+nb1*(mv[m+1]+mv[m+4]*time)+nb2*(mv[m+2]+mv[m+5]*time);
        if(z!==z||z===Infinity||z===-Infinity)continue;
        workIds[count]=ids[i];workZ[count++]=z;
      }
      for(let j=0;j<cLen;j++) {
        const i=candidates[j];
        if(time<low[i]||time>high[i])continue;
        const m=i*6;
        const z=nb0*(mv[m]+mv[m+3]*time)+nb1*(mv[m+1]+mv[m+4]*time)+nb2*(mv[m+2]+mv[m+5]*time);
        if(z!==z||z===Infinity||z===-Infinity)continue;
        workIds[count]=ids[i];workZ[count++]=z;
      }
    } else if(full) {
      for(let i=0;i<cLen;i++) {
        const m=i*6;
        const z=nb0*(mv[m]+mv[m+3]*time)+nb1*(mv[m+1]+mv[m+4]*time)+nb2*(mv[m+2]+mv[m+5]*time);
        if(z!==z||z===Infinity||z===-Infinity)continue;
        workIds[count]=ids[i];workZ[count++]=z;
      }
    } else {
      for(let i=0;i<cLen;i++) {
        if(time<low[i]||time>high[i])continue;
        const m=i*6;
        const z=nb0*(mv[m]+mv[m+3]*time)+nb1*(mv[m+1]+mv[m+4]*time)+nb2*(mv[m+2]+mv[m+5]*time);
        if(z!==z||z===Infinity||z===-Infinity)continue;
        workIds[count]=ids[i];workZ[count++]=z;
      }
    }
    const scanned=performance.now();
    const moving=this.radix(workIds,workZ,count,this.scratch),fixed=this.fixed;
    const sorted=performance.now();
    let order;
    if(fixed.ids.length===0) {
      order=moving.ids;
    } else if(count===0) {
      order=fixed.ids.slice();
    } else {
      order=new Uint32Array(fixed.ids.length+count);
      const fIds=fixed.ids,fZ=fixed.depths,mIds=moving.ids,mZ=moving.depths,fLen=fIds.length;
      let a=0,b=0,o=0;
      while(a<fLen&&b<count)order[o++]=fZ[a]>=mZ[b]?fIds[a++]:mIds[b++];
      if(a<fLen){order.set(fIds.subarray(a),o);o+=fLen-a;}
      if(b<count)order.set(mIds.subarray(b),o);
    }
    Object.assign(this.stats,{staticCached:fixed.ids.length,dynamicCandidates:total,dynamicVisible:count,
      dynamicScanMs:scanned-started,dynamicSortMs:sorted-scanned,mergeMs:performance.now()-sorted});
    return order;
  }
}
return {sortPositiveDepths,FTFrameSorter};
})();
