// Exercise the shipping UI, director, real actor and rendered pixels. --live
// additionally runs the five auto versions at natural speed for audio timing.
const {run}=require('../stages/studio-test.cjs');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const config=require('../../ar/xr/objects/stage/intro.json');
const arg=(key,def)=>process.argv.find(s=>s.startsWith('--'+key+'='))?.split('=')[1]||def;
const stage=arg('stage','prism-nova'),live=process.argv.includes('--live');
const shots=process.argv.includes('--shots'),local=arg('actor','v3')==='v3';
const name=live?'intro-live':shots?'intro-shots':'intro-matrix';
const mode=arg('path','float'),tier=arg('tier','high');
run(name+'/'+stage,async({open,ready,root,page,pixels,frames,save,file,check})=>{
 await open(new URLSearchParams({stage,content:'id01',path:mode,tier}));
 if(local){
  await page.setInputFiles('#file',path.join(root,'dist/I3DV_Anchor_690_v3.gsseq'));
  await ready('local-3dgs-sequence');
 }
 assert.equal(await page.evaluate(()=>studio.diagnostics().stage.id),stage);
 await page.keyboard.press('h');
 const key=k=>page.keyboard.press(k);
 const setup=async(preset,mode)=>{
  await page.evaluate(({preset,mode})=>{
   for(const [id,value] of [['intro',preset],['mode',mode]]){
    const el=document.getElementById(id);el.value=value;el.dispatchEvent(new Event('change'));
   }
  },{preset,mode});
  await key('i');await frames(2);
 };
 const seek=async(t,play=false)=>{
  await page.evaluate(([t,play])=>{
   const d=studio.session.scene.director;
   d.playing=play;d.seek(t);
  },[t,play]);await frames(3);
 };
 const sample=()=>page.evaluate(()=>{
  const s=studio.session,o=s.scene.director.opening,r=s.renderer.renderScene;
  const d=studio.diagnostics(),a=d.opening;
  return {time:a?.time,active:o.active,preset:a?.preset,mode:a?.mode,wait:o.waiting,
   card:a?.card,turn:a?.turn,actor:a?.actor,stage:a?.stage,source:r.clock.source,
   info:a?.info,phase:r.display.phase,draws:d.stage.calls,triangles:d.stage.triangles,
   reveal:r.stageState.reveal,actorTime:r.actorTime,events:o.events,resources:d.stage.ledger};
 });
 const wait=async(expected)=>page.waitForFunction(expected=>{
  const o=studio.session.scene.director.opening;
  return expected==='hold'?o.waiting:!o.active;
 },expected,{timeout:6000});
 await page.evaluate(()=>studio.audio.unlock());await frames(10);
 if(shots){
  await setup('wormhole-full','auto');
  const log=[];
  for(const t of [.3,1.6,3.2,4.48,5.65,6.98,7.97,8.92,9.86,11.12,12.5,13.1,13.57,13.89]){
   await seek(t);await frames(5);await pixels('act-'+Math.round(t*100));
   log.push(await sample());
  }
  save('shots',log);return;
 }
 if(live){
  const log=[];
  for(const [preset,line] of Object.entries(config.presets)){
   await setup(preset,'auto');
   const result=await page.evaluate(async({line,preset})=>{
    const s=studio.session,d=s.scene.director;
    const marks=Object.entries(line).filter(([k,t])=>t>0&&k!=='duration').map(([kind,t])=>({kind,t}));
    if(line.title)marks.push({kind:'chime',t:line.impact-.35});
    if(line.tunnel===0)marks.push({kind:'pulse',t:60/d.config.bpm});
    s.scene.startOpening();
    const rows=[],frames=[];
    do{
     const frameTime=await new Promise(requestAnimationFrame);
     const v=studio.audio.trackVoice,ctx=studio.audio.ctx,r=s.renderer.renderScene,op=r.opening;
     if(!op)continue;
     frames.push([frameTime,op.time,s.frameId,r.clock.source]);
     for(const mark of marks){
      if(op.time<mark.t||mark.measured)continue;
      mark.measured=true;
      const stamp=ctx.getOutputTimestamp();
      const scheduled=v.at+(mark.t-v.time)/v.rate;
      const estimated=stamp.performanceTime+1000*(scheduled-stamp.contextTime);
      const pcm=v.source.buffer,first=Math.round(mark.t*pcm.sampleRate);
      let energy=0;
      for(const v of pcm.getChannelData(0).subarray(first,first+Math.round(pcm.sampleRate*.025)))energy+=v*v;
      rows.push({event:mark.kind,t:mark.t,energy,scheduled,estimated,frameTime,atRenderEnd:performance.now(),
       output:stamp,visualTime:op.time,driftMs:frameTime-estimated,sampleDriftMs:(op.time-mark.t)*1000,source:r.clock.source});
     }
    }while(d.opening.active&&frames.length<3000);
    return {preset,rows,frames,complete:d.opening.events.at(-1)?.kind,expected:marks.length};
   },{line,preset});
   log.push(result);save('alignment',log);
   console.log(preset,result.complete,result.rows.map(r=>[r.event,Math.round(r.driftMs*10)/10]));
  }
  for(const r of log){
   assert.equal(r.complete,'complete');assert.equal(r.rows.length,r.expected);
   for(const m of r.rows){
    assert.equal(m.source,'audio');assert.ok(m.energy>0);
    assert.ok(Math.abs(m.driftMs)<=40&&Math.abs(m.sampleDriftMs)<=40,JSON.stringify(m));
   }
  }
  return;
 }
 const report=[];
 for(const [preset,line] of Object.entries(config.presets)){
  for(const interact of ['auto','hybrid','interactive']){
   const row={stage,preset,mode:interact,path:mode,tier};
   await setup(preset,interact);row.first=await sample();
   assert.equal(row.first.active,true);assert.equal(row.first.preset,preset);assert.equal(row.first.mode,interact);
   assert.equal(row.first.actorTime,0);
   const gate=await page.evaluate(()=>studio.session.scene.director.opening.gate);
   if(interact==='interactive'){
    await seek(Math.max(0,gate-.09),true);await wait('hold');row.hold=await sample();
    await frames(5);assert.equal((await sample()).time,row.hold.time);
    await key('Enter');await frames(4);
    assert.ok(!(await sample()).wait);
   }else if(line.card!=null){
    await seek(line.card+.64);row.card=await sample();
    assert.ok(row.card.card>.98);assert.ok(row.card.info.count>0&&row.card.info.fps>0,JSON.stringify(row.card.info));
    const p=await page.evaluate(async()=>{
     const {Vector3}=await import('./../vendor/three/build/three.module.min.js');
     const p=new Vector3(.54,1.59,.14).project(studio.rig.camera),c=document.querySelector('#output');
     return [(p.x+1)*c.clientWidth/2,(1-p.y)*c.clientHeight/2];
    });
    await page.mouse.click(...p);await frames(2);
    assert.equal((await sample()).events.some(e=>e.kind==='card'),interact==='hybrid');
    if(interact==='hybrid'){
     await key('Space');await frames(11);
     row.turn=await sample();assert.ok(row.turn.turn>0);
    }
    await seek((line.impact+line.title)/2);
   }else await seek(line.impact*.45);
   if(interact==='hybrid'){await key('s');await frames(2);assert.ok((await sample()).events.some(e=>e.kind==='snap'));}
   if(interact!=='interactive' || line.duration>1){
    await seek(line.impact+(line.duration-line.impact)*.68);
    row.build=await sample();assert.ok(row.build.reveal>0&&row.build.reveal<1);
   }
   await seek(line.duration-.12,true);await wait('end');await frames(5);
   row.last=await sample();
   assert.equal(row.last.phase,'visible');assert.equal(row.last.reveal,1);
   assert.equal(row.last.events.at(-1)?.kind,'complete');
   await key('i');await frames(2);assert.equal((await sample()).active,true);
   await key('k');await frames(3);row.skip=await sample();
   assert.equal(row.skip.events.at(-1).kind,'skip');assert.equal(row.skip.active,false);
   report.push(row);save('matrix',report);console.log('PASS',preset,interact);
  }
 }
 await check();
},{viewport:shots?{width:1600,height:900}:{width:1280,height:720}}).catch(e=>{console.error(e);process.exitCode=1;});
