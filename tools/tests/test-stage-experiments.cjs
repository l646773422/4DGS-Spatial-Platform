'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');

run('stage-experiments',async({page,origin,save})=>{
 const {stageExperiments,stageFeatures}=await import('../../ar/xr/objects/stage/experiments.js');
 const parse=query=>stageExperiments(new URLSearchParams(query));
 const off=parse('');
 assert.ok(Object.isFrozen(off)&&Object.values(off).every(v=>v===false));
 assert.deepEqual(parse('ritual=1'),{...off,ritual:true});
 assert.deepEqual(parse('stageOpt=on&ritual=2'),off);
 const forSnow=query=>stageExperiments(new URLSearchParams(query),'snowfield-sunrise');
 const snowDefaults={...off,ridgeLut:true,noiseLut:true};
 assert.deepEqual(forSnow(''),snowDefaults);
 assert.deepEqual(forSnow('stageOpt=0&ritual=0'),snowDefaults);
 assert.deepEqual(forSnow('ridgeLut=0&noiseLut=0'),off);
 assert.deepEqual(forSnow('ridgeLut=0&ritual=1'),{...snowDefaults,ridgeLut:false,ritual:true});
 const forGrotto=query=>stageExperiments(new URLSearchParams(query),'dunhuang-grotto');
 assert.deepEqual(forGrotto(''),{...off,grottoOpt:true});
 assert.deepEqual(forGrotto('stageOpt=0'),{...off,grottoOpt:true});
 assert.deepEqual(forGrotto('grottoOpt=0'),off);
 const forPavilion=query=>stageExperiments(new URLSearchParams(query),'celestial-pavilion');
 assert.deepEqual(forPavilion(''),{...off,classicOpt:true});
 assert.deepEqual(forPavilion('stageOpt=0'),{...off,classicOpt:true});
 assert.deepEqual(forPavilion('classicOpt=0'),off);
 const forArena=query=>stageExperiments(new URLSearchParams(query),'neon-arena');
 assert.deepEqual(forArena(''),{...off,classicOpt:true});
 assert.deepEqual(forArena('stageOpt=0'),{...off,classicOpt:true});
 assert.deepEqual(forArena('classicOpt=0'),off);
 assert.deepEqual(stageExperiments(new URLSearchParams(),'steppe-horizon'),off);
 const preset=parse('stageOpt=1');
 assert.ok(stageFeatures.every(k=>preset[k])&&!preset.ritual);
 for(const key of stageFeatures){
  assert.deepEqual(parse(key+'=1'),{...off,[key]:true});
  assert.deepEqual(parse('stageOpt=1&'+key+'=0'),{...preset,[key]:false});
 }
 await page.addInitScript(mockXR);
 await page.goto(origin+'/ar/xr/lab.html');
 await page.waitForSelector('#b1-pairs a');
 assert.equal(await page.locator('#preset-grid a').count(),9);
 const seen=new Set();
 for(const show of ['snowfield-sunrise','steppe-horizon','dunhuang-grotto','neon-arena']){
  await page.locator('.show-btn').filter({hasText:show}).click();
  for(const quality of ['direct','clear']){
   await page.click('[data-quality='+quality+']');
   const links=await page.locator('#b1-pairs a').evaluateAll(items=>items.map(a=>a.href));
   assert.equal(links.length,show==='neon-arena'?6:8);
   for(const href of links){
    const q=new URL(href).searchParams;
    const [phase,group,key,arm]=q.get('labGroup').split('-');
    assert.equal(phase,'B1');assert.equal(group,quality);seen.add(key);
    assert.equal(q.get('show'),show);
    assert.equal(q.get('xrQuality'),quality==='direct'?null:'clear');
    assert.deepEqual(stageExperiments(q),arm==='A'?off:parse(key+'=1'));
   }
  }
 }
 assert.deepEqual([...seen].sort(),Object.keys(off).sort());
 await page.locator('.control-group').filter({hasText:'stageOpt'}).getByText('开',{exact:true}).click();
 await page.locator('.control-group').filter({hasText:'noiseLut'}).getByText('关',{exact:true}).click();
 const link=new URL(await page.locator('#launch-custom').getAttribute('href'),page.url());
 const expected={...preset,noiseLut:false};
 assert.deepEqual(stageExperiments(link.searchParams),expected);
 link.searchParams.set('crashLog','1');
 await page.goto(link.href);
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.host.renderer?.stage?.primed,null,{timeout:90000});
 const measurement=await page.evaluate(()=>premiere.report());
 assert.deepEqual(measurement.stageExperiments,expected);
 // The mock layer accepts antialias=true but is backed by a single-sample texture.
 assert.equal(measurement.layerAntialias,true);
 assert.equal(measurement.fixedFoveation.actual,.5);
 assert.deepEqual(measurement.stageTarget,{kind:'xr-layer',samples:0,sampleBuffers:0,multisampled:false});
 const posted=page.waitForRequest(r=>r.url()===origin+'/ar/report'&&r.method()==='POST'&&r.postDataJSON().trigger==='released');
 await page.evaluate(()=>fakeXR.session.end());
 const {context}=(await posted).postDataJSON();
 assert.deepEqual(context.measurement.stageExperiments,expected);
 assert.deepEqual(context.measurement.stageTarget,measurement.stageTarget);
 assert.deepEqual(measurement.errors,[]);
 save('summary',context.measurement);
 await page.click('#desktop');
 await page.waitForFunction(()=>premiere.session?.renderer.stage?.primed,null,{timeout:90000});
 const desktopPost=page.waitForRequest(r=>r.url()===origin+'/ar/report'&&r.method()==='POST'&&r.postDataJSON().trigger==='released');
 await page.evaluate(()=>premiere.scene.command({action:'exit'}));
 const desktop=(await desktopPost).postDataJSON().context.measurement;
 assert.deepEqual(desktop.stageExperiments,expected);
 assert.match(desktop.stageTarget.kind,/^desktop-(hdr|sdr)$/);
 assert.equal(desktop.stageTarget.samples,0);
 assert.equal(desktop.stageTarget.multisampled,false);
 assert.equal(desktop.stereo,undefined,'previous headset report leaked into desktop');
 return {presets:9,features:seen.size,target:measurement.stageTarget};
}).catch(e=>{console.error(e);process.exitCode=1;});
