'use strict';
const {run}=require('./show-browser.cjs');
const assert=require('node:assert/strict');
run('upgrade-opening',async({page,origin,token,frame,screenshot})=>{
 const get=await fetch(origin+'/api/shows/celestial-pavilion');
 const show=await get.json();
 show.id='book-premiere';show.opening={enabled:true,
  pages:[{title:'初见',body:'长袖一展，月从湖上升起。'},{title:'回声',body:'轻轻抬手，侧畔灯花便会亮起。'}]};
 const saved=await fetch(origin+'/api/shows/'+show.id,{method:'PUT',headers:{'If-None-Match':'*',Authorization:'Bearer '+token},body:JSON.stringify(show)});
 assert.ok(saved.ok,await saved.text());
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&show='+show.id);
 await page.click('#enter');
 await page.waitForFunction(()=>{
  if(!premiere.scene&&document.querySelector('#notice').textContent&&!document.querySelector('#enter').disabled)
   throw Error(document.querySelector('#notice').textContent);
  return premiere.scene?.snapshot?.clock.time>.05;
 },null,{timeout:40000});
 const seek=async t=>{
  await page.evaluate(t=>{const d=premiere.scene.director;d.playing=false;d.seek(t);},t);
  await frame(7);
  const row=await page.evaluate(()=>{
   const {scene,session,audio}=premiere,s=scene.snapshot;
   return {t:s.clock.time,wake:s.line.awakenAtSec,mode:s.line.entryMode,transition:s.line.transitionSec,compiled:s.line.duration,chapter:s.opening?.chapter,core:!!s.interaction.core,
    actor:s.clock.actorClipTime,flight:s.evaluated.flight,opacity:s.entryOpacity,primed:session.renderer.stage.primed,
    err:session.gl.getError(),lost:session.gl.isContextLost(),pcm:audio.ledger.peak,blocks:audio.track.windows?.blocks.size};
  });
  assert.equal(row.err,0);assert.ok(!row.lost&&row.primed&&!row.flight&&!row.core);
  assert.equal(row.compiled,row.wake===20?42:28);assert.ok(Math.abs(row.t-t)<.001);
  assert.ok(row.pcm<=24*1024**2);
  return row;
 };
 const poses=[];
 for(const t of [1.8,3.6,5.2,6.8,10.5,13.4,15.4,16.8,17.8,18.9,19.6,20,20.7,32.7]){
  poses.push(await seek(t));
  await screenshot('intro-'+t.toFixed(2));
 }
 await seek(13.2);
 const hit=await page.evaluate(()=>{
  const {session,scene}=premiere,c=session.rig.camera,root=scene.snapshot.stageRoot;
  const p=c.position.clone().set(.54,1.59,.14).applyAxisAngle(c.up,root.yaw);
  p.add(c.position.clone().fromArray(root.center)).project(c);
  scene.director.playing=true;
  return [(1+p.x)*640,(1-p.y)*360];
 });
 await frame(3);
 await page.mouse.click(...hit);
 await page.waitForFunction(()=>premiere.scene.snapshot.opening?.turn>.04,null,{timeout:1800});
 const turned=await page.evaluate(()=>{
  const s=premiere.scene;return {at:s.turnAt,repeated:s.turnCard(),canTurn:s.snapshot.opening.canTurn};
 });
 assert.ok(turned.at>12.8&&turned.at<15.2&&!turned.repeated&&!turned.canTurn);
 await screenshot('turning');
 await seek(5);
 assert.equal(await page.isVisible('#skipIntro'),false);
 await page.evaluate(()=>{
  const {scene}=premiere;
  scene.command({action:'skip'});
  scene.director.playing=false;
 });
 await frame(3);
 assert.ok(Math.abs(await page.evaluate(()=>premiere.scene.snapshot.clock.time)-20)<.01);
 const live=await page.evaluate(async()=>{
  const {scene,audio,session}=premiere;scene.replay();
  const chapters=new Set(),chimes=[];
  const phrase=audio.phrase.bind(audio);
  audio.phrase=(buffer,pos,level,time,kind)=>{
   if(buffer===audio.chime)chimes.push({time,pos});
   return phrase(buffer,pos,level,time,kind);
  };
  let ticks=0,at=-1,maxWindows=0,firstActor,backwards=0,stars=0,gl=0,main=0;
  const start=performance.now();
  while(performance.now()-start<35000){
   await new Promise(requestAnimationFrame);
   const s=scene.snapshot,t=s.clock.time;
   if(at>t)backwards++;
   at=t;
   if(s.opening)chapters.add(s.opening.chapter);
   if(s.evaluated.flight||s.interaction.core)stars++;
   if(s.clock.actorClipTime>0)firstActor??=t;
   if(s.clock.source==='audio')main++;
   maxWindows=Math.max(maxWindows,audio.track?.windows?.blocks.size??0);
   ticks++;gl|=session.gl.getError();
   if(t>=20.43)break;
  }
  audio.phrase=phrase;
  return {chimes,ticks,at,backwards,maxWindows,stars,firstActor,chapters:[...chapters],main,gl,ledger:audio.ledger};
 });
 assert.ok(live.at>=20.4&&live.firstActor>=20&&live.firstActor<20.35);
 assert.ok(live.main>100&&live.maxWindows===2&&live.ledger.peak<=24*1024**2);
 assert.deepEqual([live.backwards,live.stars,live.gl],[0,0,0]);
 assert.deepEqual(live.chimes.map(n=>n.time),[18.75]);
 await page.evaluate(()=>{premiere.scene.intro.reducedMotion=true;});
 await seek(.65);await screenshot('still-shut');
 await seek(3.31);await screenshot('still-open');
 const modes=[];
 for(const entryMode of ['blackout-drop','spotlight-reveal','wormhole-arrive']){
  const showMode={...show,opening:{enabled:false},entryMode};
  await page.evaluate(async next=>{
   const s=premiere.scene;
   s.intro.reducedMotion=false;
   await s.applyBlueprint(next,{restart:true});
  },showMode);
  for(const t of [2.5,5.48,6.1]){
   const row=await seek(t);
   assert.equal(row.mode,entryMode);
   modes.push(row);await screenshot(entryMode+'-'+t);
  }
 }
 const drop=modes.find(m=>m.mode==='blackout-drop'&&m.t===5.48);
 assert.ok(Math.abs(drop.wake-drop.transition-1.85)<.001&&drop.opacity===0);
 assert.ok(modes.some(m=>m.mode==='spotlight-reveal'&&m.opacity>0&&m.opacity<1));
 await page.evaluate(async()=>{
  const s=premiere.scene;
  await s.applyBlueprint({...s.blueprint,opening:{enabled:true,variant:'antigravity',startMode:'interactive'}},{restart:true});
 });
 await page.waitForFunction(()=>premiere.scene.snapshot.opening?.plaqueAlpha===1);
 await page.mouse.click(640,360);await frame(3);
 assert.ok(await page.evaluate(()=>premiere.scene.standby&&premiere.scene.snapshot.clock.time===0));
 await page.keyboard.press('s');
 await page.waitForFunction(()=>premiere.scene.snapshot.clock.time>1.25);
 await page.evaluate(()=>premiere.scene.director.seek(14));
 await frame(6);
 await page.focus('#seek');
 await page.keyboard.press('s');
 await page.waitForFunction(()=>premiere.scene.standby&&premiere.scene.standbyClock>.85);
 assert.ok(await page.evaluate(()=>!premiere.audio.trackVoice&&premiere.scene.snapshot.clock.time===0));
 await page.focus('#controls [data-action=more]');
 assert.equal(await page.evaluate(()=>document.activeElement.dataset.action),'more');
 await page.keyboard.press('Shift+s');
 await page.waitForFunction(()=>premiere.scene.snapshot.clock.time>.1);
 assert.equal(await page.evaluate(()=>premiere.scene.snapshot.line.awakenAtSec),24);
 const remaining=await page.evaluate(()=>{
  const {renderer,gl}=premiere.session;
  const info=renderer.stage.renderer.info;
  premiere.scene.command({action:'exit'});
  return [info.memory.geometries,info.memory.textures,gl.getError()];
 });
 assert.deepEqual(remaining,[0,0,0]);
 return {poses,turned,live,modes};
},{width:1280,height:720}).catch(e=>{console.error(e);process.exitCode=1;});
