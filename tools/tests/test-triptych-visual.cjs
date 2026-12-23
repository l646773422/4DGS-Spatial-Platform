'use strict';
const {locate}=require('./triptych-tools.cjs');
const {run}=require('./show-browser.cjs');
const assert=require('node:assert/strict');
const {copyFileSync,mkdirSync,statSync}=require('node:fs');
const path=require('node:path');
process.env.SHOW_TEST_GROUP=process.env.TRIPTYCH_GROUP||'triptych';
const flags=new URLSearchParams(process.env.TRIPTYCH_FLAGS);
const stages=['snowfield-sunrise','steppe-horizon','dunhuang-grotto'];
const first=process.argv[2]||'all';
const selected=first==='all'?stages:[first];
const latin=process.env.LATIN_GSSEQ||locate('LatinSolo_Cropped_v2.gsseq');
const home=[[0,1.55,4.2],[0,1.25,0],49];
const angle=(yaw,pitch=0,fov=60)=>{
 const a=yaw*Math.PI/180;
 return [[0,1.55,4.2],[4.2*Math.sin(a),1.55+pitch,4.2-4.2*Math.cos(a)],fov];
};
const MiB=1024**2;
const viewport={width:1920,height:1080};
const foot=[[.035,.275,1.63],[0,.115,0],24];
const details={
 'snowfield-sunrise':[
  ['sole',10.4,[[-.16,.27,1.73],[0,.08,.16],21]],
  ['chimes',15,[[1.66,1.53,.43],[3.78,1.45,-2.14],46]],
  ['ridge',13,angle(-18,.29,23)]
 ],
 'steppe-horizon':[
  ['cairn',15,[[2.26,1.45,-1.4],[4.53,1.27,-5.41],46]],
  ['camp',13,angle(-28,.09,15)],
  ['pasture',16,angle(174,-.32,24)],
  ['grass',14,[[-1.6,.27,2.14],[-4.3,.38,-1.57],42]]
 ],
 'dunhuang-grotto':[
  ['vault',15,[[.01,1.55,.33],[0,6.12,0],48]],
  ['niche',15,[[1.91,1.84,1.77],[0,1.48,-6.06],36]],
  ['mural',15,[[.1,1.62,.27],[-4.,1.76,-.31],49]],
  ['soot',15,[[-2.52,1.54,-.936],[-4.,1.57,-.936],53]],
  ['lamp-foot',15,[[1.49,.74,.86],[2.446,.09,.148],42]],
  ['door',14,[[0,1.62,.27],[0,2.24,5.47],61]],
  ['side',15,[[3.11,1.28,.8],[0,1.,.39],63]]
 ]
};

async function region(page,x,y,width,height){
 const png=await page.screenshot({clip:{x,y,width,height}});
 return page.evaluate(async data=>{
  const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
  const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
  const {width,height}=bitmap,ctx=new OffscreenCanvas(width,height).getContext('2d');
  ctx.drawImage(bitmap,0,0);bitmap.close();
  const p=ctx.getImageData(0,0,width,height).data;
  let sum=0,peak=0,u=0,v=0,n=0;
  for(let i=0;i<p.length;i+=4){
   sum+=.2126*p[i]+.7152*p[i+1]+.0722*p[i+2];peak=Math.max(peak,p[i+2]);
  }
  for(let i=0;i<p.length;i+=4)if(p[i+2]>=peak-3){
   u+=(i/4)%width+.5;v+=Math.floor(i/(width*4))+.5;n++;
  }
  return {mean:sum/(width*height*255),hot:[u/n,v/n],count:n};
 },png.toString('base64'));
}

async function sunCentre(page,{sun}){
 // Projection of the same world-space light used by the foot shadows.
 const [x,y,z]=sun,tilt=Math.atan2(home[0][1]-home[1][1],home[0][2]);
 const c=Math.cos(tilt),s=Math.sin(tilt);
 const scale=viewport.height*.5/Math.tan(home[2]*Math.PI/360)/(-c*z-s*y);
 const cx=viewport.width*.5+x*scale,cy=viewport.height*.5-(c*y-s*z)*scale;
 const left=Math.round(cx)-32,top=Math.round(cy)-32;
 const {hot,count}=await region(page,left,top,64,64);
 const error=Math.hypot(left+hot[0]-cx,top+hot[1]-cy);
 assert.ok(count>=15&&count<=500&&error<=8,'disc area '+count+', centre offset '+error);
 return {expected:[cx,cy],measured:[left+hot[0],top+hot[1]],error};
}

function readFrame(){
 const {scene,session,audio}=premiere;
 const {stage,motionFrames}=session.renderer;
 const {stageState,clock,zone}=scene.snapshot;
 const current=motionFrames[0],actor=current?.actor,player=actor?.plySequence;
 const {gl}=session;
 const deck=stage.box.A.getObjectByName('Deck'),u=deck.material.uniforms;
 return {t:clock.time,daylight:stageState.daylight,cues:stageState.theatreCues,solarAge:stageState.solarAge,
  standby:scene.standby,vr:scene.isInVr,house:stageState.house,ended:clock.ended,
  error:gl.getError(),lost:gl.isContextLost(),peak:audio.ledger.peak,stage:stage.diagnostics(),
  camera:session.rig.camera.position.toArray(),size:[gl.drawingBufferWidth,gl.drawingBufferHeight],
  attrs:Object.keys(deck.geometry.attributes),pbr:['baseMap','bumpMap','dataMap','lightMap'].every(k=>u[k].value.isCompressedTexture),
  frame:actor?.metrics.currentFrame,clip:clock.actorClipTime,period:scene.director.clock.clipLength,points:actor?.metrics.points,
  slot:player?.activeSlot?.slotId,filter:player?.sequence.filterIsolated,reader:player?.sequence.reader?.stats,
  pivot:actor?.config.pivot,fit:player?.sogFloor?.pivot,zone:zone?.outside,detached:!stage.borrowing&&!u.sunMap.value,
  optics:stageState.opticsV2,grade:current?.animation.stageLight,reflection:actor?.renderer.device.reflection?.size,
  contacts:current?.animation.contactPatches,shadow:current?.shadow?.count,body:[...u.uContactBody.value],
  left:[...u.uContactLeft.value],right:[...u.uContactRight.value],sun:[...u.sun.value]};
}

function verify(r,id,shadow){
 const {stage}=r;
 assert.equal(stage.id,id);
 assert.equal(r.error,0);assert.equal(r.lost,false);
 assert.deepEqual(r.size,[1920,1080]);
 assert.ok(r.peak>0&&r.peak<=24*MiB);
 assert.ok(stage.calls<=28&&stage.triangles<=55000);
 assert.ok(stage.ledger.ktx2Bytes>0&&stage.ledger.ktx2Bytes<=24*MiB);
 assert.equal(stage.ledger.environmentBytes,24*MiB);
 assert.equal(r.detached,true);
 assert.ok(['uv','uv1','tangent','normal'].every(key=>r.attrs.includes(key))&&r.pbr);
 if(!r.standby&&r.t>=6){
  assert.ok(!r.ended&&Math.abs(r.clip-(r.t-6)%r.period)<1e-5);
  if(r.vr&&shadow)assert.ok(r.shadow>0&&r.shadow<=8192,'solar projection at '+r.t);
 }
}

async function boot(page,origin,id,cast,extra=''){
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&show='+id+extra+'&'+flags);
 await page.waitForFunction(()=>window.premiere?.preflight);
 assert.equal(await page.locator('#venues button[aria-pressed=true]').getAttribute('data-show'),id);
 if(cast==='range'){
  await page.click('#pickLatin');
  await page.waitForFunction(()=>premiere.preflight?.castValue==='seq:latin-solo');
 }else if(cast==='file'){
  await page.setInputFiles('#localSeqInput',latin);
  await page.waitForFunction(()=>premiere.preflight?.castValue==='file');
 }
 const result=await page.evaluate(()=>premiere.preflight.result);
 assert.notEqual(result.status,'error',result.summary);
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.canPerform&&premiere.session?.renderer.stage?.primed,null,{timeout:90000});
 await page.evaluate(()=>premiere.scene.boot);
 await page.waitForFunction(()=>premiere.scene.standbyClock>.55);
 await page.addStyleTag({content:'#controls,#extras,#credits,#seatNotice{display:none!important}'}).then(el=>el.evaluate(e=>e.id='artPreview'));
}

async function exit(page){
 const generation=await page.evaluate(()=>{
  const current=premiere.preflight.generation;
  premiere.scene.command({action:'exit'});
  return current;
 });
 await page.waitForSelector('#foyer:visible');
 // Navigating while the returning foyer rechecks its Range headers cancels those requests.
 await page.waitForFunction(last=>premiere.preflight?.generation>last,generation);
 assert.notEqual(await page.evaluate(()=>premiere.preflight.result.status),'error');
}
async function snapIn(page){
 await page.waitForFunction(()=>premiere.scene.lastFrameTime>=premiere.scene.nextSnapAt);
 await page.keyboard.press('s');
 await page.waitForFunction(()=>!premiere.scene.standby&&premiere.scene.snapshot.clock.time>.25);
}

async function poseAt(page,frame,real,t,pose){
 await page.evaluate(([t,[from,to,fov]])=>{
  const {scene,session}=premiere,d=scene.director,r=session.rig;
  if(t!==null){d.playing=false;d.seek(t);}
  r.free();r.camera.position.fromArray(from);r.focus.fromArray(to);r.camera.fov=fov;
 },[t,pose]);
 await frame(5);
 if(real&&t!==null)await page.waitForFunction(()=>{
  const {scene,session}=premiere;
  const actor=session.renderer.motionFrames[0]?.actor;
  const idx=Math.floor(scene.snapshot.clock.actorClipTime*25+1e-5)%250;
  return actor?.metrics.currentFrame===idx;
 },null,{timeout:45000});
 await frame(3);
}

async function controls({page,frame,screenshot},id,real,capture){
 await poseAt(page,frame,real,28,[[1.35,.85,4.2],home[1],49]);
 assert.equal((await page.evaluate(readFrame)).zone,false);
 await page.evaluate(()=>document.getElementById('artPreview').sheet.disabled=true);
 await poseAt(page,frame,real,null,[[1.4,1.55,4.2],home[1],49]);
 await page.locator('#seatNotice[aria-hidden=false]').waitFor();
 await screenshot(id+'-outside');
 await page.click('#backToSeat');
 await page.waitForFunction(()=>!premiere.scene.snapshot.zone.outside&&premiere.session.rig.mode===0);
 assert.deepEqual((await page.evaluate(readFrame)).camera,home[0]);
 await page.evaluate(()=>document.getElementById('artPreview').sheet.disabled=false);
 await page.evaluate(()=>premiere.scene.command({action:'reality'}));
 await page.waitForFunction(()=>!premiere.scene.isInVr&&premiere.scene.snapshot.stageState.house<.001);
 const mr=await capture('mr',null);
 assert.equal(mr.t,28);assert.equal(mr.vr,false);
 await page.evaluate(()=>premiere.scene.command({action:'reality'}));
 await page.waitForFunction(()=>premiere.scene.isInVr&&premiere.scene.snapshot.stageState.house>.999);
 const vr=await capture('restored',null);
 assert.equal(vr.t,28);assert.equal(vr.vr,true);
 await page.evaluate(()=>premiere.scene.command({action:'play'}));
 await page.waitForFunction(()=>premiere.scene.snapshot.clock.playing&&premiere.scene.snapshot.clock.time>28.21);
 const wave=await page.evaluate(()=>{
  const {scene,audio}=premiere;
  scene.command({action:'wave',position:[-1,.8,1]});
  return {kind:scene.lastCue?.kind,side:scene.lastCue?.side,wind:audio.ambience?.profile??null};
 });
 assert.deepEqual(wave,{kind:'wave',side:'left',wind:id==='steppe-horizon'?'mountain':null});
 await page.keyboard.press('s');
 await page.waitForFunction(()=>premiere.scene.standby&&premiere.scene.standbyClock>.82);
 const back=await capture('returned',null);
 assert.equal(back.solarAge,-6);assert.equal(back.t,0);
 assert.ok(await page.evaluate(()=>!premiere.audio.ambience));
 await snapIn(page);
 await frame(3);
 assert.ok(await page.evaluate(()=>premiere.scene.snapshot.clock.playing));
}

async function keyframes(capture,filtered){
 const points=[];
 for(const i of [0,9,130,155,199,233,249,250]){
  const r=await capture((filtered?'feet-':'raw-')+(i===250?'wrap':String(i).padStart(3,'0')),6+(i+.125)/25,foot);
  assert.equal(r.frame,i%250);assert.equal(r.filter,filtered);
  assert.ok(Number.isInteger(r.slot)&&r.fit&&r.body[3]>.9);
  const broadOnly=(filtered?[130,155]:[233]).includes(i);
  assert.equal(!r.contacts.length,broadOnly,'support at frame '+i);
  if(broadOnly){
   assert.equal(r.left[2],0);assert.equal(r.right[2],0);
  }
  points.push(r);
 }
 assert.deepEqual(points.at(-1).contacts,points[0].contacts);
 return points;
}

async function shadowPair(page,capture,full){
 const fallback=await page.evaluate(()=>{
  const options=premiere.scene.director.adaptive.opticalOptions;
  const previous=options.sunShadow;
  options.sunShadow=false;
  return previous;
 });
 try{
  const off=await capture('broad-shadow',10.4,home,false);
  assert.equal(off.optics.sunShadow,false);assert.ok(!off.shadow);
  assert.deepEqual(off.contacts,full.contacts);
  assert.equal(off.points,full.points);
  assert.equal(off.frame,full.frame);
  assert.deepEqual(off.camera,full.camera);
 }finally{
  await page.evaluate(value=>{premiere.scene.director.adaptive.opticalOptions.sunShadow=value;},fallback);
 }
}

async function performancePass(context,id,capture){
 const {page,frame}=context;
 const real=id===stages[0];
 const standby=await capture('standby',null);
 assert.ok(standby.standby&&standby.solarAge===-6);
 await snapIn(page);
 const before=await capture('before',.82);
 assert.ok(before.daylight<.35);
 if(id==='dunhuang-grotto')await capture('single-wick',1.3);
 if(real)await capture('moon',1.5,angle(170,.095,51));
 await capture('rise',2.6);
 await capture('rim',4.45);
 await capture('glimpse',5.88);
 const first=await capture('first',6);
 const beatSun=real?await sunCentre(page,first):null;
 assert.ok(first.cues[0]===1&&first.cues[1]===0&&first.cues[2]===0&&first.cues[3]>.9);
 await capture('bloom',8.6);
 const full=await capture('full',10.4);
 assert.deepEqual(full.cues,[1,1,1,1]);
 assert.equal(full.zone,false);
 if(real){
  assert.equal(full.frame,110);assert.equal(full.reflection,512);
  assert.deepEqual(full.pivot,full.fit);
  full.disc={first:beatSun,full:await sunCentre(page,full)};
  const ice=(await region(page,1080,935,186,112)).mean;
  const glint=(await region(page,772,935,60,88)).mean;
  assert.ok(ice>=.25&&ice<=.45&&glint>ice+.18,'Ice/glint '+ice+'/'+glint);
  full.luma={ice,glint};
 }
 await shadowPair(page,capture,full);
 for(const [name,yaw] of [['front',0],['right',45],['east',90],['rear-right',135],['west',180],
  ['rear-left',-135],['side-left',-90],['left',-45]])await capture(name,12,angle(yaw));
 await capture('zenith',13,[[0,1.55,2.1],[0,6.12,0],68]);
 await capture('shoe',11.212,[[.51,.34,1.47],[0,.12,0],28]);
 for(const args of details[id])await capture(...args);
 if(id!=='dunhuang-grotto'){
  await capture('seam',13,angle(180,.075,19));
  await capture('grazing',13,[[.2,.32,1.1],[-.7,.35,-6.8],32]);
 }
 if(id==='dunhuang-grotto'){
  // Freeze a left wave at the same age in both arms. controls() also sends
  // a live gesture through the input path during playback.
  await page.evaluate(()=>{
   const {scene}=premiere,{clock}=scene.snapshot;
   scene.lastCue={kind:'wave',side:'left',at:clock.time-.25,revision:clock.revision};
  });
  await capture('wave',null);
  assert.ok(await page.evaluate(()=>premiere.scene.snapshot.stageState.response>.1));
 }
 for(const t of [16,26,28,60,600]){
  const loop=await capture('loop-'+t,t);
  assert.equal(loop.t,t);assert.deepEqual(loop.cues,full.cues);
 }
 assert.equal(await page.textContent('#duration'),'∞');
 if(real)await keyframes(capture,true);
 await controls(context,id,real,capture);
 return full;
}

async function checkLatin(context,full,makeCapture){
 const {page,origin,wifi,library,ranges,frame}=context;
 const id=stages[0];
 await boot(page,origin,id,'file','&filterIsolated=0&sunShadow=0&path=direct');
 await snapIn(page);
 const capture=makeCapture(id,false);
 const raw=await capture('direct',10.4);
 assert.equal(raw.optics.sunShadow,false);assert.ok(!raw.shadow);
 assert.ok(raw.points>=full.points);
 await keyframes(capture,false);
 await exit(page);

 const folder=path.join(library,'local-media/sequences/latin-solo');
 mkdirSync(folder,{recursive:true});
 copyFileSync(latin,path.join(folder,'actor.gsseq'));
 for(const url of [origin,wifi]){
  const deadline=Date.now()+60000;
  for(;;){
   const data=await (await fetch(url+'/api/local-media',{cache:'no-store'})).json();
   const row=data.sequences.find(s=>s.id==='latin-solo');
   if(row){
    assert.equal(row.bytes,statSync(latin).size);
    assert.equal(row.sha256,'c052daf7a0f8eef317458b6f4105a24a2f968ad8196e58698a1c0a797f4c83af');
    break;
   }
   assert.ok(Date.now()<deadline,'Sequence indexing timed out');
   await new Promise(resolve=>setTimeout(resolve,250));
  }
 }
 await boot(page,wifi,id,'range');
 await snapIn(page);
 const range=await makeCapture(id)('range',10.4);
 assert.deepEqual(range.pivot,full.pivot);assert.deepEqual(range.contacts,full.contacts);
 assert.equal(range.frame,full.frame);assert.equal(range.points,full.points);
 assert.ok(range.reader.largest<=8*MiB&&range.reader.bytes<statSync(latin).size);
 await page.waitForFunction(()=>premiere.session.renderer.motionFrames[0].actor.plySequence.inFlightDecodes.size===0);
 await frame(6);
 const chunks=ranges.filter(r=>r.path.includes('/latin-solo/'));
 assert.ok(chunks.length>4&&chunks.every(r=>r.status===206&&r.range&&r.etag));
 const timing=await page.evaluate(()=>performance.getEntriesByType('resource').filter(e=>e.name.includes('latin-solo/actor.gsseq'))
  .map(e=>({bytes:e.encodedBodySize,ms:e.duration})));
 const p95=timing.map(e=>e.ms).sort((a,b)=>a-b)[Math.ceil(timing.length*.95)-1];
 await exit(page);
 return {filePivot:full.pivot,rangePivot:range.pivot,filtered:full.points,unfiltered:raw.points,
  requests:chunks.length,p95Ms:p95,bytes:timing.reduce((n,r)=>n+r.bytes,0),luma:full.luma,disc:full.disc};
}

run(process.env.TRIPTYCH_RUN||'visual',async context=>{
 const {page,origin,frame,screenshot,save,ranges}=context;
 const log=[];
 const makeCapture=(id,shadow=true)=>async(name,t,pose=home,sunShadow=shadow)=>{
  await poseAt(page,frame,id===stages[0],t,pose);
  const r=await page.evaluate(readFrame);
  const {stage}=r;
  console.log(id,name,r.t,r.frame,r.shadow,stage.calls,stage.triangles,stage.ledger.ktx2Bytes);
  log.push({id,name,...r});
  save('frames',log);
  await screenshot(id+'-'+name);
  verify(r,id,sunShadow);
  return r;
 };
 let sequence;
 for(const id of selected){
  assert.ok(stages.includes(id));
  const real=id===stages[0];
  if(real)assert.ok(latin,'Set LATIN_GSSEQ to LatinSolo_Cropped_v2.gsseq');
  await boot(page,origin,id,real?'file':'catalog');
  const full=await performancePass(context,id,makeCapture(id));
  await exit(page);
  if(real){
   assert.equal(ranges.filter(r=>r.path.endsWith('.gsseq')).length,0);
   sequence=await checkLatin(context,full,makeCapture);
  }
 }
 return {stages:selected,count:log.length,sequence};
},viewport).catch(e=>{console.error(e);process.exitCode=1;});
