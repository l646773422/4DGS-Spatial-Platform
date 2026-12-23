'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {run}=require('./show-browser.cjs');

const option=name=>process.argv.find(a=>a.startsWith('--'+name+'='))?.slice(name.length+3);

// Exercise a copy in the test server's private library. The user's revision
// and theatre default are never changed, even when --draft is supplied.
async function install({origin,token}){
 const draft=option('draft');
 const show=draft?JSON.parse(fs.readFileSync(draft,'utf8')):
  await (await fetch(origin+'/api/shows/celestial-pavilion')).json();
 if(!draft){
  show.id='theatre-test';
  show.opening={enabled:true,startMode:'interactive',variant:'antigravity',title:'水月引',subtitle:'CELESTIAL PAVILION'};
  show.timeline.continuous=true;show.entryMode='theatre-lights';show.audio.fit='loop';
 }
 show.revision=0;
 const url=origin+'/api/shows/'+show.id;
 const saved=await fetch(url,{method:'PUT',headers:{'If-None-Match':'*',Authorization:'Bearer '+token},body:JSON.stringify(show)});
 assert.equal(saved.status,201);
 return (await fetch(url)).json();
}

async function roundTrip({origin,page,token,frame},show){
 await page.goto(origin+'/ar/xr/editor/?show='+show.id+'#token='+token);
 const ready=async()=>{
  await page.waitForFunction(()=>window.showEditor?.ready&&showEditor.session.scene.snapshot?.blueprint,null,{timeout:60000});
  await frame(4);
 };
 await ready();await page.click('[data-select="@opening"]');
 for(const [id,value] of Object.entries({openingStartMode:'interactive',openingVariant:'antigravity',
  entryMode:'theatre-lights',continuous:'loop'}))assert.equal(await page.inputValue('#'+id),value);
 async function edit(mode,loop){
  await page.selectOption('#entryMode',mode);await ready();
  await page.selectOption('#continuous',loop);await ready();
 }
 async function saveRevision(revision){
  assert.ok(await page.isEnabled('#btnSave'));
  const [put]=await Promise.all([
   page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/api/shows/'+show.id)),
   page.click('#btnSave')
  ]);
  assert.equal(put.status(),200);
  await page.waitForFunction(r=>showEditor.ready&&showEditor.show.revision===r,revision);
 }
 await edit('spotlight-reveal','once');await saveRevision(2);
 await edit('theatre-lights','loop');
 await page.click('[data-jump="19.8"]');await frame(5);
 const probe=await page.evaluate(()=>{
  const {scene,gl}=showEditor.session,s=scene.snapshot;
  return {time:s.clock.time,opening:s.line.introDuration,loop:s.line.continuous,mode:s.line.entryMode,gl:gl.getError()};
 });
 assert.deepEqual(probe,{time:19.8,opening:18,loop:true,mode:'theatre-lights',gl:0});
 await saveRevision(3);
 const result=await (await fetch(origin+'/api/shows/'+show.id)).json();
 assert.equal(result.revision,3);
 for(const key of ['opening','timeline','audio','effects','entryMode','stage','cast','actionCues','curves','widgets'])
  assert.deepEqual(result[key],show[key],key);
 return probe;
}

async function enter({origin,page,frame},show){
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&show='+show.id);
 await page.click('#enter');
 await page.waitForFunction(()=>window.premiere?.scene?.snapshot?.clock&&premiere.scene.canPerform&&premiere.scene.standby,
  null,{timeout:60000});
 await page.evaluate(async()=>{await premiere.scene.boot;await document.fonts.ready;});
 await frame(8);
}

// Optional wall-clock run for validating the real Web Audio schedule. The
// shorter default run also seeks across the original ending and two wraps.
async function playThrough(page){
 const result=await page.evaluate(async()=>{
  const {scene,audio,session}=premiere,stream=audio.track.windows;
  const start=performance.now();
  let previous=0,frames=0,windows=0,seat,peak=0;
  while(previous<76){
   await new Promise(requestAnimationFrame);
   const s=scene.snapshot,c=s.clock,t=c.time;
   if(t<previous||performance.now()-start>110000)throw Error('Clock stopped or went backwards at '+t);
   if(t>=s.line.awakenAtSec){
    if(s.opening||c.ended||c.hold||c.actorFx)throw Error('Unexpected transition at '+t);
    const {camera}=session.rig;
    const view=JSON.stringify([camera.matrixWorld.elements,camera.projectionMatrix.elements]);
    if(seat&&seat!==view)throw Error('Seat drift at '+t);
    seat=view;
    if(!stream.blocks.has(Math.floor(t/8))||!audio.trackVoice||audio.trackVoice.end<t)throw Error('Audio gap at '+t);
   }
   if(session.gl.getError())throw Error('GL error at '+t);
   previous=t;frames++;windows=Math.max(windows,stream.blocks.size);peak=Math.max(peak,audio.ledger.peak);
  }
  return {frames,time:previous,windows,peak};
 });
 assert.ok(result.windows===2&&result.peak<=24*1024**2);
 return result;
}

async function desktop(ctx){
 const {page,frame,file}=ctx,show=await install(ctx);
 const save=(name,value)=>fs.writeFileSync(file(name+'.json'),JSON.stringify(value,null,2));
 const editor=await roundTrip(ctx,show);
 await enter(ctx,show);
 const dir=option('shots')||path.dirname(file('result.json'));
 fs.mkdirSync(dir,{recursive:true});
 const shot=name=>path.join(dir,name+'.png');
 const rows={};
 async function capture(name,t){
  if(t!=null){
   await page.evaluate(t=>{const d=premiere.scene.director;d.playing=false;d.seek(t);},t);
   await frame(7);
  }
  const {png,...data}=await page.evaluate(()=>{
   const {session,scene}=premiere,{gl,rig}=session,s=scene.snapshot,c=s.clock,ss=s.stageState;
   const pixel=new Uint8Array(gl.drawingBufferWidth*gl.drawingBufferHeight*4);
   gl.bindFramebuffer(gl.READ_FRAMEBUFFER,null);
   gl.readPixels(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
   let avg=0,max=0,lit=0;
   for(let i=0;i<pixel.length;i+=4){
    const v=Math.max(pixel[i],pixel[i+1],pixel[i+2]);avg+=v;max=Math.max(max,v);if(v>10)lit++;
   }
   const {triangles,calls}=session.renderer.stage.diagnostics();
   return {time:c.time,clip:c.actorClipTime,length:scene.director.clock.clipLength,fx:c.actorFx,ended:c.ended,
    triangles,calls,tier:ss.quality,accumulation:ss.accumulation,bloom:session.renderer.desktopOptions.bloom,
    opacity:s.entryOpacity,cues:ss.theatreCues,exposure:ss.grade.exposure,built:ss.built,opening:!!s.opening,zone:s.zone,
    position:rig.camera.position.toArray(),camera:rig.camera.matrixWorld.elements,projection:rig.camera.projectionMatrix.elements,
    gl:gl.getError(),lost:gl.isContextLost(),avg:avg*4/pixel.length,max,lit,petal:!!scene.petal,cue:scene.lastCue?.kind,
    credits:!document.querySelector('#credits').hidden,png:document.querySelector('#output').toDataURL().split(',')[1]};
  });
  const image=Buffer.from(png,'base64');
  if(name)fs.writeFileSync(shot(name),image);
  data.sha256=createHash('sha256').update(image).digest('hex');
  assert.equal(data.gl,0);assert.ok(!data.lost&&!data.credits&&!data.petal);
  if(t!=null)assert.equal(data.time,t);
  rows[name||t]=data;
  save('frames',rows);
  return data;
 }
 assert.equal(await page.locator('#camera').count(),0);
 const plaque=await capture('01-plaque-standby');
 assert.ok(plaque.opening&&plaque.lit>1000);
 assert.equal(await page.isVisible('#controls'),true);
 await page.mouse.click(720,340);
 await frame(4);
 assert.equal(await page.evaluate(()=>premiere.scene.standby),true);
 await page.keyboard.press('s');
 await page.waitForFunction(()=>premiere.scene.snapshot.clock.time>.86);
 assert.equal(await page.isVisible('#controls'),false);
 const live=process.argv.includes('--live')?await playThrough(page):null;
 if(live)save('live',live);
 for(const [name,t] of [['02-opening-rush',6.5],['03-opening-grotto',11.6],['04-opening-title',14.65]]){
  const view=await capture(name,t);
  assert.ok(view.opening&&view.lit>1000);
 }
 const curtain=await capture(null,17.8);
 assert.equal(curtain.max,0);assert.ok(curtain.opening);
 const black=await capture('05-lights-blackout',18.1);
 assert.equal(black.max,0);assert.equal(black.built,1);
 const spot=await capture('06-lights-cue1-spot',18.8);
 const lamps=await capture('07-lights-cue2-lamps',19.8);
 const full=await capture('08-lights-full',22.2);
 assert.ok(spot.cues[0]>.5&&!spot.cues[1]&&lamps.cues[1]>.5&&lamps.cues[2]<1e-8);
 assert.ok(spot.avg>0&&spot.avg<lamps.avg&&lamps.avg<full.avg&&full.max<=255);
 assert.ok(full.triangles>49000&&full.triangles<=65000,'Full stage triangles '+full.triangles);
 assert.deepEqual(full.cues,[1,1,1,1]);assert.deepEqual(full.position,[0,1.55,4.2]);
 let last;
 for(const [name,t] of [[null,28],[null,40],['09-loop-55s',55],['10-loop-75s',75]]){
  last=await capture(name,t);
  assert.deepEqual(last.camera,full.camera);assert.deepEqual(last.projection,full.projection);
  assert.ok(!last.zone.outside&&!last.ended&&!last.fx&&!last.opening&&last.opacity===1);
  assert.ok(Math.abs(last.clip-(t-18)%last.length)<1e-6);
 }
 assert.equal(await page.locator('#duration').textContent(),'∞');
 assert.equal(await page.isVisible('#controls'),false);
 await page.mouse.click(1051,434);await frame(6);
 const click=await capture('11-after-click');
 assert.equal(click.cue,undefined);assert.ok(Math.abs(click.avg-last.avg)<.08);
 await page.mouse.move(720,405);await page.mouse.down();await page.mouse.move(878,405,{steps:10});await page.mouse.up();
 const outside=await page.evaluate(()=>premiere.scene.snapshot.zone);
 assert.ok(outside.outside&&outside.z>=2.25);
 const banner=page.locator('#seatNotice[aria-hidden=false]');
 await banner.waitFor();await page.waitForTimeout(550);
 await page.screenshot({path:shot('12-out-of-zone')});
 async function returned(){
  await page.waitForFunction(()=>!premiere.scene.snapshot.zone.outside&&premiere.session.rig.mode===0);
  await frame(4);assert.deepEqual(await page.evaluate(()=>premiere.session.rig.camera.matrixWorld.elements),full.camera);
  assert.equal(await page.getAttribute('#seatNotice','aria-hidden'),'true');
 }
 await page.click('#backToSeat');await returned();
 await page.mouse.move(720,405);await page.mouse.wheel(0,700);await banner.waitFor();
 await page.mouse.dblclick(720,405);await returned();
 await page.mouse.wheel(0,-2000);await banner.waitFor();
 assert.ok(await page.evaluate(()=>premiere.scene.snapshot.zone.z>=2.25));
 await page.click('#backToSeat');await returned();
 // The lightweight path must preserve all four cues even after adaptive
 // quality disables bloom, elaborate shafts and far particles.
 await page.evaluate(async()=>{
  const {session,scene}=premiere;
  scene.picoPreview=session.renderer.picoPreview=true;
  session.renderer.modelQuality='medium';
  scene.director.accumulation='direct';
  const governor=scene.director.adaptive;
  governor.opticalOptions.reflection=false;
  await scene.applyBlueprint(scene.blueprint,{reloadActor:true});
  governor.configure({enabled:true});governor.pause('synthetic');
  for(let i=0;i<500&&governor.level<3;i++)governor.tick({time:i*40,desktop:true,bloom:true,hz:25});
  governor.pause('synthetic-end');
 });
 const lite=[];
 for(const t of [18.1,18.8,19.8,20.65,22.2]){
  const view=await capture('lite-'+t,t);
  assert.equal(view.accumulation,'direct');assert.ok(!view.bloom);
  assert.equal(view.tier,'lite');
  if(!lite.length)assert.equal(view.max,0);
  else assert.ok(view.avg>lite.at(-1).avg);
  lite.push(view);
 }
 assert.ok(lite.at(-1).triangles<full.triangles);
 const release=await page.evaluate(async()=>{
  const {session,scene,audio}=premiere,{gl,renderer,rig}=session,three=renderer.stage.renderer,windows=audio.track.windows;
  scene.command({action:'exit'});
  for(let i=0;i<3;i++)await new Promise(requestAnimationFrame);
  // The foyer keeps a single noise buffer for the next audio unlock. Page
  // teardown releases that last context-scoped buffer as well.
  const {total,noise}=audio.ledger;
  audio.dispose();
  return {done:session.done,disposed:scene.disposed,blocks:windows.blocks.size,venue:total-noise,pcm:audio.ledger.total,
   memory:{...three.info.memory},handlers:!!(rig.canvas.onwheel||rig.canvas.ondblclick||rig.canvas.onpointermove),
   lost:gl.isContextLost(),gl:gl.getError()};
 });
 save('release',release);
 assert.ok(release.done&&release.disposed&&!release.blocks&&!release.venue&&!release.pcm&&!release.handlers&&!release.lost&&!release.gl);
 assert.deepEqual(release.memory,{geometries:0,textures:0});
 return {editor,outside,release,live,levels:[black,spot,lamps,full].map(r=>r.avg),lite:lite.map(r=>r.avg),
  triangles:[full.triangles,lite.at(-1).triangles]};
}

if(require.main===module)run('upgrade-theatre',desktop,{width:1440,height:810})
 .catch(e=>{console.error(e);process.exitCode=1;});
module.exports={install,enter};
