'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');
const {monitorGL}=require('../stages/soak-driver.cjs');

// The isolated serve.Handler fixture uses an empty temporary library, never a real show store.
process.env.DIRECTOR_HUB_TEST='1';
run('director-console',async({browser,page,origin,static:offline,frame,screenshot,file})=>{
 const errors=[],receipts=[];
 const guests=await Promise.all(['东区','西区'].map(async name=>{
  const tab=await browser.newPage({viewport:{width:1280,height:800}});
  tab.on('pageerror',e=>errors.push(e.stack));
  tab.on('console',m=>{if(m.type()==='error'||/GL_INVALID|INVALID_OPERATION|WebGL: too many errors/.test(m.text()))errors.push(m.text());});
  tab.setDefaultTimeout(90000);
  await tab.goto(origin+'/ar/xr/premiere.html?renderMode=pico&show=snowfield-sunrise&deviceName='+name);
  await tab.waitForSelector('#directorName[data-live=true]');
  return {tab,id:await tab.evaluate(()=>sessionStorage.directorId)};
 }));
 const [a,b]=guests;
 await page.addInitScript(monitorGL);
 await page.goto(origin+'/ar/home/');
 await page.waitForSelector('.portal-card[href="../xr/director/"]');
 await page.waitForTimeout(1000);
 await page.screenshot({path:file('home.png'),fullPage:true});
 await page.locator('.portal-card[href="../xr/director/"]').click();
 await page.waitForSelector('.device:nth-child(2)');
 await page.evaluate(async()=>{window.twin=(await import('./app.js')).monitor;});
 const device=g=>page.locator('.device[data-id="'+g.id+'"]');
 await device(a).locator('button').first().click();
 page.once('dialog',dialog=>dialog.accept('东区 · 01'));
 await device(a).locator('.rename').click();
 await a.tab.waitForFunction(()=>document.querySelector('#directorName').textContent.includes('东区 · 01'));
 await page.waitForFunction(()=>document.querySelector('#focus').textContent==='东区 · 01');
 await a.tab.screenshot({path:file('foyer.png')});
 const list=async()=>(await (await fetch(origin+'/api/director/devices')).json()).devices;
 const send=async(action,selector,payload={},targets=[a.id],ok=true)=>{
  let cmd;
  if(selector){
   const response=page.waitForResponse(r=>r.url()===origin+'/api/director/command');
   await page.locator(selector).click();
   const r=await response;
   assert.equal(r.request().postDataJSON().action,action);
   cmd=await r.json();
  }else{
   cmd=await (await fetch(origin+'/api/director/command',{method:'POST',body:JSON.stringify({targets,action,payload})})).json();
  }
  assert.deepEqual(cmd.delivered.sort(),[...targets].sort());
  const start=Date.now();
  while(Date.now()-start<90000){
   const rows=await list();
   const acks=rows.map(d=>d.lastAck).filter(ack=>ack?.cmdId===cmd.cmdId);
   if(acks.length===targets.length){
    for(const ack of acks)assert.equal(ack.ok,ok,action+' '+ack.message);
    receipts.push({action,acks,afterMs:Date.now()-start});
    console.log(action,cmd.cmdId,acks.length,ok);
    return;
   }
   await page.waitForTimeout(70);
  }
  throw Error('Receipt timeout '+action);
 };
 const button=action=>'[data-action="'+action+'"]';
 await send('selectActor','[data-cast="cat:id01"]');
 await send('selectActor',null,{castValue:'file'},[a.id],false);
 await send('selectShow','[data-show="snowfield-sunrise"]');
 await a.tab.waitForFunction(()=>document.querySelector('#foyer').dataset.show==='snowfield-sunrise');
 // From foyer (online, no device touch): "一键启幕" (openShow) opens the show into 准备阶段 (standby, not yet playing).
 await send('openShow',button('openShow'));
 await a.tab.waitForFunction(()=>premiere.scene?.canPerform&&premiere.scene.standby&&!premiere.scene.blackStandby&&!premiere.scene.director.playing);
 await page.waitForFunction(()=>twin.t?.phase==='standby'&&document.getElementById('phase').textContent==='准备阶段'&&document.getElementById('playLabel').textContent==='开始演出');
 // From foyer (online, no device touch): "开始演出" (togglePlay) directly opens and starts playing without stopping in 准备阶段!
 await send('togglePlay',null,{},[b.id]);
 await b.tab.waitForFunction(()=>premiere.scene?.canPerform&&!premiere.scene.standby&&premiere.scene.director.playing);
 await send('returnToStandby',null,{},[b.id]);
 await b.tab.waitForFunction(()=>premiere.scene.standby&&!premiere.scene.blackStandby);
 // Reuse the show's own opening: guest can start themselves via snap unless kioskLock is on.
 await a.tab.evaluate(()=>premiere.scene.command({action:'snap'}));
 assert.equal(await a.tab.evaluate(()=>premiere.scene.standby),false);
 await send('returnToStandby',button('returnToStandby'));
 await a.tab.waitForFunction(()=>premiere.scene.standby&&!premiere.scene.blackStandby);
 await send('togglePlay',button('togglePlay'));
 await send('seek','#beats button:nth-child(3)');
 await a.tab.waitForFunction(()=>premiere.scene.director.clock.running&&premiere.scene.director.clock.time>=9);
 await send('wave','[data-side="left"]');
 assert.equal(await a.tab.evaluate(()=>premiere.scene.lastCue.side),'left');
 await send('kioskLock','#lock');
 await a.tab.evaluate(()=>{
  premiere.scene.command({action:'palm'});
  premiere.scene.command({action:'mute'});
 });
 assert.equal(await a.tab.evaluate(()=>premiere.audio.muted),false);
 assert.equal(await a.tab.evaluate(()=>!!premiere.scene.palmMode),false);
 await send('palm',button('palm'));
 await a.tab.waitForFunction(()=>premiere.scene.palmMode);
 await a.tab.evaluate(()=>premiere.scene.command({action:'palm'}));
 assert.equal(await a.tab.evaluate(()=>premiere.scene.palmMode),true);
 assert.deepEqual(await b.tab.evaluate(()=>[premiere.scene.standby,premiere.scene.kioskLock,!!premiere.scene.palmMode]),[true,false,false]);
 await send('returnToStandby',button('returnToStandby'));
 await a.tab.waitForFunction(()=>premiere.scene.standby&&!premiere.scene.blackStandby);
 // Default hot-switch (#auto unchecked) stays in the new show's opening so the user can start themselves.
 assert.equal(await page.isChecked('#auto'),false);
 await send('selectShow','[data-show="snowfield-sunrise"]');
 await a.tab.waitForFunction(()=>premiere.scene.blueprint.id==='snowfield-sunrise'&&premiere.scene.standby&&!premiere.scene.blackStandby);
 await send('togglePlay',button('togglePlay'));
 await a.tab.waitForFunction(()=>!premiere.scene.standby);
 await send('seek',null,{time:11});
 await send('pause');
 await page.waitForFunction(()=>twin.t?.showId==='snowfield-sunrise'&&twin.t.phase==='paused'&&(twin.ready||twin.error),null,{timeout:90000});
 assert.equal(await page.evaluate(()=>twin.error),null);
 await frame(6);
 const display=await page.evaluate(()=>{
  const {rig,gl,scene,target,renderer}=twin.session;
  __captureContext(gl);
  return {fov:rig.camera.fov,pico:rig.picoExact,samples:target.samples,hdr:target.hdr,
   accumulation:scene.director.accumulation,glError:gl.getError(),muted:scene.audio.muted,
   stage:renderer.stage.stageTarget.samples,time:scene.snapshot.clock.time,stageId:scene.blueprint.stage.id};
 });
 assert.deepEqual({...display,time:0},{pico:true,fov:92,samples:4,hdr:false,stage:4,accumulation:'direct',glError:0,muted:true,time:0,stageId:'snowfield-sunrise'});
 assert.ok(Math.abs(display.time-11)<1);
 await a.tab.evaluate(()=>{premiere.session.rig.yaw=.18;});
 await page.waitForFunction(()=>Math.abs(twin.session.rig.camera.matrixWorld.elements[8])>.14);
 const pose=await page.evaluate(()=>[twin.session.rig.camera.matrixWorld.elements[8],twin.t.viewer.matrix[8]]);
 assert.ok(Math.abs(pose[0]-pose[1])<.05);
 await a.tab.evaluate(()=>{premiere.session.rig.yaw=0;});
 await page.waitForFunction(()=>document.querySelector('#toast').hidden);
 await frame(8);await screenshot('pico');
 // Verify live gesture, hand, ray, snap-charge, snap-impact, telekinesis & actor-offset mirroring.
 await a.tab.evaluate(()=>{
  const s=premiere.scene;
  s.actorPlacementOffset={dx:.42,dz:-.18,dyaw:.35};
  s.recordSnapEvent('summon',[.18,1.34,1.35]);
  const baseFrame=s.frame.bind(s);
  const idMat=(x,y,z)=>[1,0,0,0, 0,1,0,0, 0,0,1,0, x,y,z,1];
  const rightJoints=Array.from({length:25},(_,i)=>idMat(.20+(i%5)*.012,1.32+Math.floor(i/5)*.015,1.42-.01*i));
  s.frame=f=>{
   const out=baseFrame(f);
   if(!out)return out;
   out.handInputs=[{kind:'hand',handedness:'right',jointMatrices:rightJoints}];
   out.rays=[{origin:[.20,1.32,1.42],direction:[-.12,-.08,-.99],end:[0,1.15,-.1],hit:true,kind:'hand'}];
   out.snapFeedback={phase:'charging',progress:.78,position:[.21,1.36,1.38]};
   out.telekinesis={phase:'locked',strength:1,anchor:{x:.42,y:0,z:-.18},palm:[.20,1.32,1.42],yaw:.35,height:1.6};
   return out;
  };
  s.__restoreFrame=()=>s.frame=baseFrame;
 });
 await page.waitForFunction(()=>
  twin.t?.snapFeedback?.phase==='charging'&&
  twin.t?.snapEvent?.seq>=1&&
  twin.t?.rays?.length===1&&
  twin.t?.hands?.length===1&&
  twin.t?.telekinesis?.phase==='locked'&&
  Math.abs((twin.t?.actorOffset?.dx||0)-.42)<.02&&
  document.getElementById('activity').textContent.includes('响指蓄力')
 );
 await frame(8);
 const gestureState=await page.evaluate(()=>({
  glError:twin.session.gl.getError(),
  hands:twin.session.scene.spectatorHands?.length??0,
  rays:twin.session.scene.spectatorRays?.length??0,
  hasSnapCharge:!!twin.session.scene.spectatorSnapFeedback,
  hasSnapImpact:!!twin.session.scene.spectatorSnapImpact,
  dx:twin.session.scene.actorPlacementOffset?.dx??0,
  activity:document.getElementById('activity').textContent
 }));
 assert.equal(gestureState.glError,0);
 assert.equal(gestureState.hands,1);
 assert.equal(gestureState.rays,1);
 assert.equal(gestureState.hasSnapCharge,true);
 assert.equal(gestureState.hasSnapImpact,true);
 assert.ok(Math.abs(gestureState.dx-.42)<.02);
 await screenshot('gestures');
 await a.tab.evaluate(()=>{
  premiere.scene.__restoreFrame?.();
  premiere.scene.actorPlacementOffset={dx:0,dz:0,dyaw:0};
 });
 await page.waitForFunction(()=>!twin.t?.snapFeedback&&!twin.t?.telekinesis);
 await page.selectOption('#mode','cinema');
 await page.waitForFunction(()=>twin.session.rig.camera.fov===49);
 await page.selectOption('#mode','overhead');
 await page.waitForSelector('#cone:not([hidden])');await frame(4);await screenshot('overhead');
 await page.selectOption('#mode','radar');await frame(4);
 const released=await page.evaluate(()=>{if(twin.session)throw Error('WebGL session survived');return __released();});
 assert.equal(released.glError,0);
 for(const [kind,row] of Object.entries(released.gl))assert.equal(row.created,row.deleted,kind);
 await screenshot('radar');
 await page.click('#all');
 await send('mute',button('mute'),{},[a.id,b.id]);
 await Promise.all(guests.map(({tab})=>tab.waitForFunction(()=>premiere.audio.muted)));
 await page.setViewportSize({width:1024,height:768});
 await page.waitForFunction(()=>document.querySelector('#toast').hidden);
 await screenshot('broadcast');
 assert.equal(await page.evaluate(()=>document.body.scrollWidth>innerWidth),false);
 await page.click('#single');
 await send('selectShow',null,{showId:'prism-nova',autoStart:false});
 await a.tab.waitForFunction(()=>premiere.scene.standby);
 await send('ignite',button('ignite'));
 await send('skipIntro',button('skipIntro'));
 await a.tab.waitForFunction(()=>premiere.scene.director.clock.time>=6);
 await send('selectActor',null,{kind:'catalog',id:'id01'});
 await send('lens',button('lens'));
 await send('comfort',button('comfort'));
 await send('sandbox',button('sandbox'));
 await send('reality',null,{vr:false});
 await a.tab.waitForFunction(()=>premiere.scene.director.viewerLens&&premiere.scene.sandbox&&
  premiere.scene.intro.reducedMotion&&!premiere.scene.isInVr);
 await send('togglePlay',button('togglePlay'));
 assert.equal(await a.tab.evaluate(()=>premiere.scene.director.playing),false);
 await send('play');
 await send('replay',button('replay'));
 await a.tab.waitForFunction(()=>premiere.scene.director.playing&&premiere.scene.director.clock.time<3);
 // Return guest directly to the 3D XR Cinema Hall without exiting the session, then re-open a show from it.
 await send('returnToCinema',button('returnToCinema'));
 await a.tab.waitForFunction(()=>premiere.scene.inCinemaLobby&&premiere.scene.stageConfig.id==='cinema-lobby'&&premiere.scene.motions.length===0);
 await page.waitForFunction(()=>twin.t?.phase==='cinema'&&twin.t?.stageId==='cinema-lobby'&&document.getElementById('phase').textContent==='星穹影院');
 await send('openShow',button('openShow'),{showId:'snowfield-sunrise'});
 await a.tab.waitForFunction(()=>!premiere.scene.inCinemaLobby&&premiere.scene.standby&&premiere.scene.blueprint?.id==='snowfield-sunrise');
 await send('exitXr');
 await a.tab.waitForSelector('#foyer');
 const checkTab=await browser.newPage();
 checkTab.on('pageerror',e=>errors.push(e.stack));
 checkTab.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
 checkTab.on('requestfailed',r=>errors.push(r.url()+' '+r.failure()?.errorText));
 checkTab.on('response',r=>{if(r.status()>=400)errors.push(r.status()+' '+r.url());});
 await checkTab.goto(offline+'/ar/xr/director/',{waitUntil:'networkidle'});
 await checkTab.waitForFunction(()=>document.querySelector('#network').textContent.includes('不可用'));
 await checkTab.goto(offline+'/ar/xr/premiere.html',{waitUntil:'networkidle'});
 await checkTab.waitForSelector('#enter:enabled');
 assert.equal(await checkTab.isVisible('#directorLink'),false);
 await checkTab.goto(origin+'/ar/xr/premiere.html?director=0',{waitUntil:'networkidle'});
 await checkTab.waitForSelector('#enter:enabled');
 assert.equal(await checkTab.isVisible('#directorLink'),false);
 await checkTab.close();
 assert.deepEqual(errors,[]);
 return {receipts,display,pose,released,errors};
},{width:1536,height:960},['--disable-background-timer-throttling','--disable-renderer-backgrounding']);
