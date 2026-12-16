// Classic worker only. Reference algorithms from 982fe74, before d889397.
// The current sorter owns the exact same point array, bins, camera and merge.
self.benchFtcSort = options => {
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

  function scan(time,full,candidates,persistent,total) {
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
    return count;
  }
  return { radix: options.radix ? sortPositiveDepths : null, scan: options.scan ? scan : null };
};
