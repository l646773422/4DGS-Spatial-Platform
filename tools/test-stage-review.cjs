// Exercise both launchers and the actual 4×5×3 links without uploading a file.
const {run}=require('./stages/studio-test.cjs');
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
     for(const id of ['headset','desktop']){
      const url=new URL(document.getElementById(id).href);
      for(const [k,v] of Object.entries(props))if(url.searchParams.get(k)!==v)throw Error(url);
      if(id==='headset'&&url.searchParams.get('showcase')!=='1')throw Error(url);
     }
     records.push(props);
    }
   }
  }
  return records;
 });
 assert.equal(new Set(matrix.map(JSON.stringify)).size,60);save('links',matrix);
 await click('#prev');await click('#next');
 await click('#mark');await page.selectOption('#result','issue');await page.fill('#notes','check α');await click('#save');
 await nav(page.url());assert.equal(await page.textContent('#count'),'1 / 60');
 await click('#pending');
 const next=new URL(page.url()).searchParams;
 assert.equal(next.get('stage'),'prism-nova');assert.equal(next.get('mode'),'auto');
 await act('room','mr');await page.selectOption('#tier','lite');
 await click('#log');await page.selectOption('#filter','cyber-observatory');await shot('matrix');
 await act('device','pico');assert.match(await page.textContent('#scope'),/0 \/ 60/);
 await act('device','desktop');
 const [dl]=await Promise.all([page.waitForEvent('download'),click('#download')]);
 await dl.saveAs(file('download.json'));
 const logs=JSON.parse(fs.readFileSync(file('download.json')));
 assert.equal(logs.entries['desktop/cyber-observatory/instant/interactive'].notes,'check α');
 await click('#cases [data-status="issue"]');
 assert.equal(await page.textContent('#name'),'赛博星轨天文台');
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
 assert.equal(report.diag.stage.id,'cyber-observatory');
 assert.equal(report.state.target,0);assert.equal(report.state.quality,'lite');assert.equal(report.state.accumulation,'direct');
 assert.equal(report.intro.reducedMotion,true);assert.equal(report.diag.adaptive.enabled,false);
 save('local',report);await shot('studio-local');
 await click('#review');await page.waitForSelector('#desktop[href]');
 assert.equal(await page.inputValue('#actor'),'local-3dgs-sequence');
 await nav(href);await page.addInitScript(mockXR);await click('#headset');
 await page.waitForSelector('#venuePick:visible');
 assert.ok(await page.isDisabled('#venueAr'));assert.ok(await page.isDisabled('#venueVr'));
 await page.setInputFiles('#local-seq-files',path.join(root,'dist/I3DV_Anchor_690_v3.gsseq'));
 await page.waitForFunction(()=>!document.querySelector('#venueAr').disabled);
 await shot('headset-local');await click('#venueAr');
 await page.waitForFunction(()=>window.xrAssets?.host.renderer?.motions.values().next().value?.metrics.drawnFrames>6,null,{timeout:60000});
 const xr=await page.evaluate(()=>{
  const {host:h,scene}=xrAssets;
  return {actor:scene.motions[0].entry.id,frames:h.state.current.frames,errors:h.state.current.errors,
   stage:h.renderer.renderScene.stageState,eyes:h.state.current.eyes,quality:h.renderer.diagnosticsSnapshot().adaptive};
 });
 assert.deepEqual(xr.errors,[]);assert.equal(xr.actor,'local-3dgs-sequence');assert.equal(xr.stage.target,0);
 assert.deepEqual(xr.eyes,['left','right']);assert.equal(xr.quality.enabled,false);
 save('xr-local',xr);
 await click('#stop');await page.waitForFunction(()=>xrAssets.host.phase==='idle');
 await check();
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
 for(const key of ['desktop','headset'])assert.ok((await page.getAttribute('#'+key,'href')).endsWith(custom));
 await click('#mark');await page.selectOption('#result','passed');await click('#save');
 await click('#resetIntro');assert.equal(new URL(page.url()).hash,'');
 await click('#log');await click('#cases [data-status="passed"]');
 await page.waitForSelector('#custom:visible');
 assert.equal(new URL(page.url()).hash,custom);
 await nav(review+'#introConfig=%7B%7D');assert.equal(new URL(page.url()).hash,'');
 assert.ok(await page.isHidden('#custom'));
 await check();
 console.log('PASS custom title forwarding, settings restoration and malformed link fallback');
 console.log('PASS six layouts, two destinations x 60, local review records and export, v3 MR desktop and mock XR');
},{viewport:{width:1440,height:900}}).catch(e=>{console.error(e);process.exitCode=1;});
