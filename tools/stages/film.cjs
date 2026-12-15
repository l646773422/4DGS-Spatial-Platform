// Evidence is captured from the live, resolved framebuffer. No proxy renderer.
const {run}=require('./studio-test.cjs');
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const option=(name,def)=>process.argv.find(a=>a.startsWith('--'+name+'='))?.slice(name.length+3)??def;
const stage=option('stage','studio'),actor=option('actor','v3'),clip=option('clip','tour');
const width=+option('width','1920'),height=Math.round(width*9/32)*2;
if(!/^[a-z0-9-]+$/.test(stage)||!['tour','stills','switch','intro','show'].includes(clip))throw Error('Invalid stage or clip');
run('film/'+stage,async({page,open,ready,frames,pixels,file,root,save,check})=>{
 const local=actor==='v3';
 const query=new URLSearchParams({stage,content:local?'id01':actor,path:option('path','float'),tier:option('tier','high')});
 if(clip==='intro'||clip==='show'){
  query.set('intro',option('intro','wormhole-full'));query.set('mode','auto');
  query.set('preview','1');
 }
 await open(query.toString(),local?'id01':actor);
 if(local){
  await page.setInputFiles('#file',path.join(root,'dist/I3DV_Anchor_690_v3.gsseq'));
  await ready('local-3dgs-sequence');
 }
 const key=k=>page.keyboard.press(k);
 const cut=i=>page.evaluate(i=>studio.rig.cut(i),i);
 const click=id=>page.evaluate(id=>document.getElementById(id).click(),id);
 const reset=async()=>page.evaluate(()=>{
  const d=studio.session.scene.director;d.seek(0);d.playing=true;
 });
 const stats=async()=>page.evaluate(()=>studio.diagnostics());
 assert.equal((await stats()).stage.id,stage);
 await key('h');await frames(10);
 const capture=async()=>{
  const actions=[];
  const cue=async(ms,fn,label)=>{
   await page.waitForTimeout(ms);await fn();
   actions.push({at:await page.evaluate(()=>performance.now()),label});
  };
  await reset();
  if(clip==='intro'||clip==='show'){
   await page.evaluate(()=>{
    const s=studio.session.scene;
    if(!s.startOpening())throw Error('Opening unavailable');
    s.director.playing=false;
   });await frames(8);
  }
  if(clip==='show'){
   await page.setInputFiles('#music',path.join(root,'docs/stage-upgrade/evidence/m5/orbit.wav'));
   await page.waitForFunction(()=>studio.audio.track?.buffer.duration===32);
  }
  await click('record');
  // Chromium can start the video encoder asynchronously. Keep this short
  // leader out of the reviewed show and measure the resulting packet gaps.
  const leader=2000;
  await cue(leader+100,()=>{},'start');
  if(clip==='tour'){
   await cue(2100,()=>cut(1),'side');
   await cue(1650,()=>cut(2),'low');
   await cue(1780,()=>cut(3),'detail');
   await cue(1650,()=>cut(4),'back');
   await cue(1650,()=>click('dolly'),'dolly');
   await cue(2600,()=>cut(0),'front');
   await cue(650,()=>key('s'),'snap');
   await cue(1600,()=>{},'end');
  }else if(clip==='switch'){
   await cue(1000,()=>key('m'),'MR');
   await cue(3550,()=>key('m'),'VR');
   await cue(2900,()=>key('x'),'lens');
   await cue(1860,()=>key('x'),'lens off');
   await cue(750,()=>{},'end');
  }else if(clip==='show'){
   await cue(100,()=>key('Space'),'intro');
   await page.waitForFunction(()=>studio.session.scene.director.opening.events.at(-1)?.kind==='complete',null,{timeout:22500});
   const at=async(seconds,label,fn)=>{
    await page.waitForFunction(t=>studio.session.scene.director.clock.time>=t,seconds,{timeout:16000});
    const sample=await page.evaluate(()=>{
     const s=studio.session,r=s.renderer.renderScene;
     return {at:performance.now(),stage:r.stageState.id,time:r.clock.time,source:r.clock.source,
       actor:r.actorTime,bass:r.clock.bass,mid:r.clock.mid,high:r.clock.high,calls:studio.diagnostics().stage.calls};
    });
    assert.equal(sample.source,'audio');assert.equal(sample.time,sample.actor);
    actions.push({...sample,label});
    if(fn)await fn();
   };
   const venue=async id=>{
    await page.evaluate(id=>studio.select(id),id);
    assert.equal((await stats()).stage.id,id);
    await check();
   };
   await at(1,'snap',()=>key('s'));
   await at(2,'low',()=>cut(2));await at(4,'front',()=>cut(0));
   await at(5,'moon',()=>venue('celestial-pavilion'));
   await at(8.5,'pavilion');await at(10,'bullet',()=>key('b'));
   const frozen=await page.evaluate(async()=>{
    const {session:s,rig}=studio;
    const pose=rig.camera.position.clone(),t=s.scene.director.clock.time;
    rig.free();
    const start=performance.now();
    let frames=0;
    for(;;){
     const f=await new Promise(requestAnimationFrame);
     const p=Math.min(1,Math.max(0,(f-start)/2300));
     const a=.68*Math.sin(p*Math.PI)**2;
     rig.camera.position.set(pose.z*Math.sin(a),pose.y-.27*a,pose.z*Math.cos(a));
     frames++;
     if(p===1)break;
    }
    return {time:t,end:s.scene.director.clock.time,actor:s.renderer.renderScene.actorTime,frames};
   });
   assert.ok(frozen.frames>12);assert.equal(frozen.time,frozen.end);assert.equal(frozen.actor,frozen.end);
   actions.push({label:'bullet orbit',...frozen});await cut(0);await key('b');
   await at(12,'lanterns',()=>key('s'));
   await at(13,'aurora',()=>venue('abyssal-aurora'));
   await at(16.5,'aurora');await at(17.5,'lens',()=>key('x'));
   await at(19,'lens off',()=>key('x'));await at(19.5,'side',()=>cut(1));
   await at(21,'orrery',async()=>{await cut(0);await venue('cyber-observatory');});
   await at(24.5,'observatory');await at(25,'mr',()=>key('m'));
   await at(27.25,'vr',()=>key('m'));await at(29.45,'snap',()=>key('s'));
   await at(31.95,'end');
   assert.equal(new Set(actions.map(a=>a.stage).filter(Boolean)).size,4);
  }else{
   await cue(100,()=>key('Space'),'intro');
   const duration=await page.evaluate(()=>studio.session.scene.director.opening.line.duration);
   await cue(+option('ms',duration*1000+1700),()=>{},'end');
   assert.equal(await page.evaluate(()=>studio.session.scene.director.opening.events.at(-1)?.kind),'complete');
  }
  const [download]=await Promise.all([page.waitForEvent('download',{timeout:24000}),click('record')]);
  const name=clip==='intro'?option('intro','wormhole-full'):clip;
  await download.saveAs(file(name+'.webm'));
  const bytes=fs.statSync(file(name+'.webm')).size;
  assert.ok(bytes>2048);
  save(name,{actions,bytes,leader,stats:await stats()});console.log(stage,name,bytes);
 };
 if(clip==='stills'){
  await page.evaluate(()=>{const d=studio.session.scene.director;d.playing=false;d.seek(.16);});
  const list=[];
  for(let i=0;i<5;i++){
   await cut(i);await frames(12);await pixels('cam-'+(i+1));
   list.push(await stats());
  }
  for(const [name,point,aim,fov] of [
   stage==='cyber-observatory'?['balcony',[1.73,3.67,4.69],[0,.42,0],65]:
   stage==='abyssal-aurora'?['balcony',[2.64,3.46,5.15],[0,.55,-.3],62]:
   stage==='celestial-pavilion'?['balcony',[0,4.4,8.12],[0,.76,0],51]:['balcony',[4.4,4.3,7.6],[0,1.55,0],58],
   ['overhead',[.15,8,.25],[0,.2,0],59],
   stage==='cyber-observatory'?['reverse',[1.47,1.56,-4.23],[0,1.1,0],65]:['reverse',[3.6,1.5,-3.4],[0,1.1,0],65],
   stage==='cyber-observatory'?['edge',[-2.85,.32,3.24],[.1,.011,.25],53]:['edge',[-2.42,.26,2.75],[.1,.11,.25],52]]){
   await page.evaluate(({point,aim,fov})=>{
    const r=studio.rig;r.free();r.camera.position.fromArray(point);r.focus.fromArray(aim);r.camera.fov=fov;
   },{point,aim,fov});
   await frames(12);await pixels(name);list.push(await stats());
  }
  save('shots',list);console.log(stage,list.length,'views');
 }else await capture();
 await check();
},{viewport:{width,height}}).catch(e=>{console.error(e);process.exitCode=1;});

