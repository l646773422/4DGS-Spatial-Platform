const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
 const dir='../../ar/xr/objects/stage/';
 const {Opening,validateIntro}=await import(dir+'opening.js');
 const {ShowClock}=await import(dir+'show-clock.js');
 const {scoreSamples}=await import(dir+'intro-score.js');
 const config=validateIntro(require(dir+'intro.json'));
 const out=path.resolve(process.env.STUDIO_OUT||'test-results/stage-upgrade/intro-timeline');
 fs.mkdirSync(out,{recursive:true});
 const clock=new ShowClock(),o=new Opening(clock);
 const report=[];
 for(const [preset,line] of Object.entries(config.presets)){
  const pcm=scoreSamples(config,line);
  const peak=pcm.reduce((a,v)=>Math.max(a,Math.abs(v)),0);
  assert.ok(peak>0&&peak<=1,peak);
  assert.equal(pcm.length,Math.ceil(line.duration*24000));
  for(const mode of ['auto','interactive','hybrid']){
   o.start(config,{preset,mode,reducedMotion:false});
   let i=0,holdFrames=0;
   const step=(playing=true,dt=1/72)=>o.tick({time:i++*1000/72},playing,1,dt,{},'lite');
   const times={};
   while(o.active&&i<2400){
    const clock=step();
    if(!o.active)break;
    if(o.waiting){
     const t=clock.time;
     holdFrames++;
     if(holdFrames===4){
      const before=o.elapsed;
      for(let j=0;j<60;j++)assert.equal(step(false).time,t);
      assert.equal(o.elapsed,before);
      if(preset!=='stage-materialize')assert.ok(o.advance('next'));
     }
    }
    for(const field of ['tunnel','book','title','card','stage','actor'])if(o.state[field]&&!(field in times))times[field]=clock.time;
    if(i===5&&mode==='auto')assert.equal(o.advance('snap'),false);
    if(mode==='hybrid'&&i===Math.round(72*line.duration*.5))assert.ok(o.advance('snap'));
   }
   const sequence=o.events.map(e=>e.kind);
   assert.equal(sequence.at(-1),'complete');
   assert.equal(!!holdFrames,mode==='interactive');
   if(mode==='interactive'&&preset==='stage-materialize')assert.ok(sequence.includes('timeout'));
   if(mode==='auto'){
    assert.ok(Math.abs((i-1)/72-line.duration)<.015);
    for(const field of ['tunnel','book','title']){
     if(line[field]!=null)assert.ok(Math.abs(times[field]-line[field])<.02);
    }
   }
   assert.equal(clock.time,0);
   report.push({preset,mode,peak,holdFrames,sequence,times});
   o.start(config,{preset,mode});
   step();assert.ok(o.advance('skip'));assert.equal(o.active,false);
  }
 }
 const bad=structuredClone(config);bad.presets['holo-totem'].impact=2;
 assert.throws(()=>validateIntro(bad));
 assert.throws(()=>validateIntro({...config,colors:config.colors.map(v=>[v])}));
 for(const [id,field] of [['instant','title'],['stage-materialize','tunnel']]){
  const broken=structuredClone(config);broken.presets[id][field]=null;
  assert.throws(()=>validateIntro(broken));
 }
 for(const patch of [{colors:['x']},{title:''},{sound:{enabled:1}},{particles:-1},{interaction:null}])
  assert.throws(()=>validateIntro({...config,...patch}));
 fs.writeFileSync(path.join(out,'timing.json'),JSON.stringify(report,null,2));
 console.log('PASS',report.length,'intro timelines, holds, visibility, timeout, skips, PCM, invalid configuration');
})().catch(e=>{console.error(e);process.exitCode=1;});
