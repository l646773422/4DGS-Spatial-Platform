const assert=require('node:assert/strict');
const path=require('node:path');
const {run}=require('../stages/studio-test.cjs');
const defaults=require('../../ar/xr/objects/stage/intro.json');
const local='local-3dgs-sequence';
const sheet={...defaults,title:'夜航 + 06 & 星幕',subtitle:'6DoF # ENCORE',particles:.72,
 sound:{...defaults.sound,enabled:false},presets:{...defaults.presets,instant:{duration:.68,impact:.12}}};
const extra={...sheet,privateFile:'private-value',sound:{...sheet.sound,path:'private-value'},
 presets:{...sheet.presets,instant:{...sheet.presets.instant,label:'private-value'}}};

run('m5-stage-import',async({page,root,origin,save,open,ready,frames,pixels,check,requests})=>{
 const result={checks:[]};
 async function verified(name){
  await check();console.log('PASS',name);result.checks.push(name);save('results',result);
 }
 const {readIntroLink,introFragment}=await import('../../ar/xr/objects/stage/intro-link.js');
 const hash=introFragment(extra);
 assert.deepEqual(readIntroLink(hash),sheet);
 assert.ok(!hash.includes('private-value'));
 for(const value of ['',null,{},hash+'&'+hash.slice(1),hash+'a'.repeat(8192),'#introConfig=%','#+',
  '#introConfig='+encodeURIComponent(JSON.stringify({...sheet,bpm:999}))])assert.equal(readIntroLink(value),null);
 assert.equal(introFragment({...sheet,title:''}),'');
 await verified('Cue sheet round trip, field allowlist and malformed fragment rejection');

 // Delay only the first read of a selected file, not the application, decoder,
 // or renderer. The winning sequence is the real local Anchor v3 fixture.
 await page.addInitScript(()=>{
  const pending=new Map();
  window.holdFile=(id,value)=>{
   const input=document.getElementById(id),dt=new DataTransfer();
   const file=new File([id==='script'?JSON.stringify(value):new Uint8Array(180)],id==='script'?'old.json':'old.ply');
   let release;
   const gate=new Promise(resolve=>{release=resolve;});
   if(id==='script')file.text=async()=>{await gate;return JSON.stringify(value);};
   else file.slice=()=>({arrayBuffer:async()=>{
    await gate;
    if(value==='error')throw Error('Superseded header read');
    return new ArrayBuffer(4);
   }});
   dt.items.add(file);input.files=dt.files;
   pending.set(id,{release,done:input.onchange({target:input})});
  };
  window.releaseFile=async id=>{
   const {release,done}=pending.get(id);
   pending.delete(id);release();await done;
   await new Promise(resolve=>setTimeout(resolve,0));
  };
 });
 const defer=id=>page.evaluate(([id,c])=>holdFile(id,c),[id,{...defaults,title:'旧选择'}]);
 const release=id=>page.evaluate(id=>releaseFile(id),id);
 const chooseV3=()=>page.setInputFiles('#file',path.join(root,'dist/I3DV_Anchor_690_v3.gsseq'));
 const upload=c=>page.setInputFiles('#script',{name:'intro.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(c))});
 const links=()=>page.evaluate(()=>['xr','review'].map(id=>document.getElementById(id).href));
 const recovered=async serial=>{
  await page.waitForFunction(n=>window.studio.session?.serial>n,serial,{timeout:25000});
  await page.waitForFunction(()=>studio.diagnostics()?.stage?.ready,null,{timeout:60000});
 };
 await open('stage=prism-nova&intro=wormhole-full&preview=1');
 await defer('script');await upload(extra);
 await page.waitForFunction(t=>studio.session.scene.director.config.title===t,sheet.title);
 await release('script');
 assert.equal(await page.evaluate(()=>studio.session.scene.director.config.title),sheet.title);
 const [initialXR,initialReview]=(await links()).map(url=>new URL(url));
 assert.equal(initialReview.hash,hash);
 assert.equal(initialXR.searchParams.get('show'),'prism-nova');
 assert.equal(initialXR.hash,'');
 await defer('file');await chooseV3();await ready(local);await release('file');
 assert.equal(await page.evaluate(()=>studio.session.scene.motions[0].entry.localSequence.version),3);
 await verified('Delayed file and JSON completion cannot replace newer selections');

 await defer('file');await page.selectOption('#actor','id01');await ready();await release('file');
 assert.equal(await page.evaluate(()=>studio.diagnostics().model),'id01');
 await page.evaluate(()=>holdFile('file','error'));
 await page.evaluate(()=>studio.cast(studio.actors.find(a=>a.id==='id01')));
 await release('file');
 await verified('Actor menu takes priority over a pending local header');
 await defer('file');await defer('script');
 const transition=await page.evaluate(()=>{
  const s=studio.session,d=s.scene.director;
  document.getElementById('bloom').click();document.getElementById('fxaa').click();
  for(const [id,value,type] of [['speed','slow','change'],['light','1.35','input'],['path','direct','change']]){
   const el=document.getElementById(id);el.value=value;el.dispatchEvent(new Event(type));
  }
  d.playing=false;d.seek(.12);d.toggleLens(.09,-.07);
  // Only host throttling must stay latched even across a new actor and GL context.
  d.adaptive.configure({enabled:true,maxLevel:3});d.adaptive.adjust(3,'gpu');d.adaptive.lockThermal('host');
  window.retired=s;
  window.switching=studio.select('celestial-pavilion');
  const state={phase:s.scene.venueChange.phase,temporary:d.target,serial:s.serial,
   room:new URL(document.getElementById('xr').href).searchParams.get('room')};
  const e=s.gl.getExtension('WEBGL_lose_context');e.loseContext();setTimeout(()=>e.restoreContext(),425);
  return state;
 });
 assert.equal(transition.phase,'closing');assert.equal(transition.temporary,0);assert.equal(transition.room,null);
 await recovered(transition.serial);await ready();await frames(5);
 await release('file');await release('script');
 result.restored=await page.evaluate(()=>{
  const s=studio.session,d=s.scene.director,a=d.adaptive;
  return {stage:s.scene.stageConfig.id,title:d.config.title,target:d.target,reveal:d.reveal,playing:d.playing,
   time:d.clock.time,speed:s.scene.performance.time,model:studio.diagnostics().model,
   fxaa:s.fxaa,bloom:s.renderer.desktopOptions.bloom,lens:[d.viewerLens,d.lensX,d.lensY],
   tier:d.quality,path:d.accumulation,light:d.light,
   adaptive:[a.enabled,a.level,a.maxLevel,a.thermalLock,a.thermalSource,a.reason],
   disposed:retired.scene.disposed&&retired.renderer.disposed&&retired.renderer.motions.size===0};
 });
 assert.deepEqual(result.restored,{stage:'celestial-pavilion',title:sheet.title,target:1,reveal:1,
  playing:false,time:.12,speed:'slow',model:'id01',fxaa:false,bloom:false,lens:[true,.09,-.07],
  tier:'high',path:'direct',light:1.35,adaptive:[true,3,3,true,'host','gpu'],disposed:true});
 await pixels('restored');
 await verified('Context loss during closing preserves VR, director settings, lens and thermal lock');

 await page.evaluate(()=>document.getElementById('mr').click());
 const [xr,review]=await links();
 assert.equal(new URL(review).searchParams.get('room'),'mr');
 assert.equal(new URL(review).hash,hash);
 assert.equal(new URL(xr).searchParams.get('show'),'celestial-pavilion');
 await page.goto(review);
 await page.waitForFunction(t=>document.getElementById('customTitle')?.textContent.includes(t),sheet.title);
 const forwarded=()=>page.evaluate(()=>['desktop','headset'].map(id=>document.getElementById(id).href));
 const [studioLink,theatreLink]=(await forwarded()).map(value=>new URL(value));
 assert.equal(studioLink.searchParams.get('room'),'mr');
 assert.equal(studioLink.hash,hash);
 // ID01 uses the stage's authored Premiere. The custom intro stays local to Studio.
 assert.equal(theatreLink.href,xr);
 assert.equal(theatreLink.pathname,'/ar/xr/premiere.html');
 assert.equal(theatreLink.searchParams.get('profile'),'v2');
 assert.equal(theatreLink.searchParams.get('show'),studioLink.searchParams.get('stage'));
 assert.equal(theatreLink.hash,'');
 await page.selectOption('#actor',local);
 for(const value of await forwarded()){
  assert.equal(new URL(value).searchParams.get('content'),local);
  assert.equal(new URL(value).searchParams.get('room'),'mr');
  assert.equal(new URL(value).hash,hash);
 }
 await page.evaluate(()=>document.getElementById('resetIntro').click());
 assert.ok((await forwarded()).every(url=>!new URL(url).hash));
 await verified('Review links retain MR and the cue sheet until reset');
 await page.goto(origin+'/ar/xr/studio.html?stage=prism-nova&intro=wormhole-full&room=mr&content='+local+hash);
 await page.waitForFunction(()=>window.studio?.diagnostics()?.stage?.ready&&!document.getElementById('pickPerformer').hidden);
 const serial=await page.evaluate(()=>{
  const s=studio.session,e=s.gl.getExtension('WEBGL_lose_context');
  e.loseContext();setTimeout(()=>e.restoreContext(),425);return s.serial;
 });
 await recovered(serial);
 await page.waitForFunction(()=>!document.getElementById('pickPerformer').hidden);
 await chooseV3();await ready(local);
 assert.deepEqual(await page.evaluate(()=>{
  const d=studio.session.scene.director;
  return [d.target,d.opening.active,d.opening.config?.title,studio.session.renderer.motions.size];
 }),[0,true,sheet.title,1]);
 await verified('Local picker recovery starts the linked custom introduction in MR');

 const [localXR,localReview]=await links();
 for(const link of [localXR,localReview])assert.equal(new URL(link).hash,hash);
 const before=requests.length;
 await page.goto(localXR);
 await page.waitForFunction(()=>window.xrObjects&&document.getElementById('local-seq-files'));
 await defer('local-seq-files');
 await page.setInputFiles('#local-seq-files',{name:'latest.ply',mimeType:'application/octet-stream',buffer:Buffer.alloc(160)});
 await page.waitForFunction(()=>xrObjects.report().localSequenceAlert.selectedName==='latest');
 await release('local-seq-files');
 assert.equal(await page.evaluate(()=>xrObjects.report().localSequenceAlert.selectedName),'latest');
 await page.evaluate(()=>holdFile('local-seq-files','error'));
 await page.setInputFiles('#local-seq-files',{name:'final.ply',mimeType:'application/octet-stream',buffer:Buffer.alloc(160)});
 await page.waitForFunction(()=>xrObjects.report().localSequenceAlert.selectedName==='final');
 await release('local-seq-files');
 assert.equal(await page.locator('#local-seq-status').getAttribute('data-state'),'ready');
 assert.equal(new URL(page.url()).hash,hash);
 assert.ok(!requests.slice(before).some(url=>url.includes('/vendor/three/')));
 assert.ok(!requests.some(url=>url.includes('private-value')||url.includes('introConfig=')));
 await verified('Classic XR keeps the latest local selection and the intro fragment without fetching Three');
},{viewport:{width:890,height:680}}).catch(error=>{console.error(error);process.exitCode=1;});
