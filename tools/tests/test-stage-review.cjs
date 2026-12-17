// Exercise both launchers and the actual 5×5×3 links without uploading a file.
const {run}=require('../stages/studio-test.cjs');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs');
const {mockXR}=require('./test-xr-check-ui.cjs');
run('review',async({origin,page,save,file,requests,ready,root,check,browser})=>{
 const review=origin+'/ar/xr/review.html';
 const nav=async(url=review)=>{
  await page.goto(url);
  await page.waitForSelector('#desktop[href]');
  await page.evaluate(()=>Promise.all(Array.from(document.images,i=>i.decode())));
 };
 const shot=async label=>page.screenshot({path:file(label+'.png'),fullPage:true});
 const click=selector=>page.locator(selector).click();
 const act=(id,value)=>click('#'+id+' [data-value="'+value+'"]');
 await nav();
 const layouts=[];
 for(const [w,h] of [[1440,900],[1280,720],[1024,768],[768,912],[390,844],[320,687]]){
  await page.setViewportSize({width:w,height:h});
  const layout=await page.evaluate(()=>({
   width:document.documentElement.scrollWidth,height:document.documentElement.scrollHeight,
   buttons:document.querySelector('#headset').getBoundingClientRect().bottom,
   clipped:[...document.querySelectorAll('main button,main a,main select')].filter(e=>e.offsetWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.id,e.textContent])}));
  layouts.push({w,h,layout});
  await shot('review-'+w);assert.equal(layout.width,w);
  if(w>=1200)assert.ok(layout.buttons<h,'primary controls outside desktop '+h);
 }
 save('layouts',layouts);
 await click('#guide');await shot('guide');await page.keyboard.press('Escape');
 await page.setViewportSize({width:1440,height:900});
 const matrix=await page.evaluate(()=>{
  const records=[];
  for(const btn of document.querySelectorAll('[data-stage]')){
   btn.click();
   const el=document.querySelector('#intro');
   for(const option of el.options){
    el.value=option.value;el.dispatchEvent(new Event('change',{bubbles:true}));
    for(const mode of document.querySelectorAll('#mode button')){
     mode.click();
     const props={stage:btn.dataset.stage,mode:mode.dataset.value,intro:el.value};
     const url=new URL(document.getElementById('desktop').href);
     for(const [k,v] of Object.entries(props))if(url.searchParams.get(k)!==v)throw Error(url);
     const xr=new URL(document.getElementById('headset').href);
     if(!xr.pathname.endsWith('/premiere.html')||xr.searchParams.get('show')!==props.stage||
        xr.searchParams.get('profile')!=='v2')throw Error(xr);
     records.push(props);
    }
   }
  }
  return records;
 });
 assert.equal(new Set(matrix.map(JSON.stringify)).size,120);save('links',matrix);
 await click('#prev');await click('#next');
 await click('#mark');await page.selectOption('#result','issue');await page.fill('#notes','check α');await click('#save');
 await nav(page.url());assert.equal(await page.textContent('#count'),'1 / 120');
 await click('#pending');
 const next=new URL(page.url()).searchParams;
 assert.equal(next.get('stage'), 'prism-nova');assert.equal(next.get('mode'),'auto');
 await act('room','mr');await page.selectOption('#tier','lite');
 await click('#log');await page.selectOption('#filter','dunhuang-grotto');await shot('matrix');
 await act('device','pico');assert.match(await page.textContent('#scope'),/0 \/ 120/);
 await act('device','desktop');
 const [dl]=await Promise.all([page.waitForEvent('download'),click('#download')]);
 await dl.saveAs(file('download.json'));
 const logs=JSON.parse(fs.readFileSync(file('download.json')));
 assert.equal(logs.entries['desktop/dunhuang-grotto/instant/interactive'].notes,'check α');
 await click('#cases [data-status="issue"]');
 assert.equal(await page.textContent('#name'),'盛唐敦煌');
 assert.equal(await page.inputValue('#tier'),'high');assert.equal(new URL(page.url()).searchParams.get('room'),'vr');
 assert.ok(!requests.some(s=>s.includes('/vendor/three/')||/\.(glb|gsseq|ftc|hdr)($|\?)/.test(s)),'launcher fetched unselected heavy assets');
 await act('room','mr');await act('mode','auto');
 await page.selectOption('#tier','lite');await page.selectOption('#path','direct');
 await page.check('#motion');await page.uncheck('#adaptive');
 await page.selectOption('#actor','local-3dgs-sequence');
 const href=page.url();await click('#desktop');
 await page.waitForSelector('#pickPerformer:visible');
 assert.equal(await page.evaluate(()=>studio.session.scene.motions.length),0);
 await page.setInputFiles('#file',path.join(root,'dist/I3DV_Anchor_690_v3.gsseq'));
 await ready('local-3dgs-sequence');
 await page.waitForFunction(()=>studio.session.scene.director.opening.events.at(-1)?.kind==='complete');
 const report=await page.evaluate(()=>({diag:studio.diagnostics(),state:studio.session.renderer.renderScene.stageState,
  intro:studio.session.scene.intro,selector:document.getElementById('actor').value}));
 assert.equal(report.diag.stage.id,'dunhuang-grotto');
 assert.equal(report.state.target,0);assert.equal(report.state.quality,'lite');assert.equal(report.state.accumulation,'direct');
 assert.equal(report.intro.reducedMotion,true);assert.equal(report.diag.adaptive.enabled,false);
 save('local',report);await shot('studio-local');
 await click('#review');await page.waitForSelector('#desktop[href]');
 assert.equal(await page.inputValue('#actor'),'local-3dgs-sequence');
 await nav(href);await page.addInitScript(mockXR);await click('#headset');
 // A local file stays in classic XR. Use a room fixture referring to the
 // local asset, as in test-xr-classic-render.cjs, and check both eyes.
 await page.waitForSelector('#start-room:enabled');
 await page.evaluate(()=>{
  const pose=(x,z)=>[1,0,0,0,0,1,0,0,0,0,1,0,x,0,z,1];
  localStorage.setItem('mock-anchor-test',JSON.stringify(pose(0,0)));
  localStorage.setItem('4dgs-xr-anchored-room',JSON.stringify({version:2,anchorHandle:'test',
   effects:{entrance:'gather',exit:'ash'},tables:[],objects:[],
   consoles:[{pose:pose(-1.2,-1.6),size:1,onFloor:true}],
   motions:[{asset:'local-3dgs-sequence',pose:pose(0,-2.5),height:1.6,yaw:0,onFloor:true}]}));
 });
 await page.route('**/ar/report',r=>r.fulfill({status:201,json:{saved:true,id:'mock'}}));
 await page.reload();
 await page.setInputFiles('#local-seq-files',path.join(root,'dist/I3DV_Anchor_690_v3.gsseq'));
 await page.waitForFunction(()=>xrAssets.report().catalog.some(c=>c.id==='local-3dgs-sequence'));
 await shot('headset-local');await click('#start-room');
 await page.waitForFunction(()=>xrAssets.host.renderer?.motionFrames?.[0]?.actor.renderer.drawnFrames>6,null,{timeout:60000});
 const xr=await page.evaluate(()=>{
  const {scene,catalog}=xrAssets.report(),h=xrAssets.host;
  return {actor:catalog.find(c=>c.name===scene.motions[0].name)?.id,frames:h.state.current.frames,errors:h.state.current.errors,
   stage:scene.stageConfig.id,eyes:h.state.current.eyes,gl:h.gl.getError()};
 });
 assert.deepEqual(xr.errors,[]);assert.equal(xr.actor,'local-3dgs-sequence');assert.equal(xr.stage,'off');
 assert.deepEqual(xr.eyes,['left','right']);assert.equal(xr.gl,0);
 save('xr-local',xr);
 await page.evaluate(()=>xrAssets.host.stop());
 await page.waitForFunction(()=>xrAssets.host.phase==='idle');
 await check();

 // The built-in choice must reach the fifth stage in actual v2 playback.
 await nav(review+'?stage=neon-arena&intro=instant&motion=reduced');
 await shot('arena');
 await click('#headset');await click('#enter');
 await page.waitForFunction(()=>window.premiere?.scene?.snapshot?.clock.time>.1,null,{timeout:60000});
 const arena=await page.evaluate(()=>({
  stage:premiere.scene.stageConfig.id,reduced:premiere.scene.intro.reducedMotion,
  errors:premiere.report().errors,eyes:premiere.report().eyes,gl:premiere.host.gl.getError()
 }));
 assert.deepEqual(arena,{stage:'neon-arena',reduced:true,errors:[],eyes:['left','right'],gl:0});
 save('xr-arena',arena);
 await page.evaluate(()=>fakeXR.session.end());
 await page.waitForSelector('#foyer:visible');
 await nav(review+'?stage=prism-nova&intro=instant');
 await click('#desktop');await ready();
 await page.keyboard.press('5');
 await page.waitForFunction(()=>studio.diagnostics().stage?.id==='neon-arena');
 await ready();await check();
 const custom=await page.evaluate(async()=>{
  const {introFragment}=await import('/ar/xr/objects/stage/intro-link.js');
  const base=await (await fetch('/ar/xr/objects/stage/intro.json')).json();
  base.title='月照天宫';
  base.presets.instant.duration=1.5;
  return introFragment(base);
 });
 await nav(review+'?intro=instant&stage=celestial-pavilion'+custom);
 assert.equal(await page.textContent('#customTitle'),'自定义片头 · 月照天宫');
 assert.ok((await page.textContent('#intro')).includes('1.5 秒'));
 assert.ok((await page.getAttribute('#desktop','href')).endsWith(custom));
 assert.equal(new URL(await page.locator('#headset').evaluate(a=>a.href)).searchParams.get('show'),'celestial-pavilion');
 await click('#mark');await page.selectOption('#result','passed');await click('#save');
 await click('#resetIntro');assert.equal(new URL(page.url()).hash,'');
 await click('#log');await click('#cases [data-status="passed"]');
 await page.waitForSelector('#custom:visible');
 assert.equal(new URL(page.url()).hash,custom);
 await nav(review+'#introConfig=%7B%7D');assert.equal(new URL(page.url()).hash,'');
 assert.ok(await page.isHidden('#custom'));
 await check();
 console.log('PASS custom title forwarding, settings restoration and malformed link fallback');
 console.log('PASS six layouts, 120 cases, eight v2 destinations, local review records and export, v3 MR desktop and mock XR');
},{viewport:{width:1440,height:900}}).catch(e=>{console.error(e);process.exitCode=1;});
