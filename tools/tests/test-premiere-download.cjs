'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');
const {clip}=require('./test-premiere-sequence-evidence.cjs');
const {stop}=require('./test-stage-switch.cjs');

run('premiere-download',async({wifi,library,page,file,screenshot,ranges})=>{
 const bytes=clip(4);
 const dir=path.join(library,'local-media/sequences/latin-solo');
 fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(path.join(dir,'actor.gsseq'),bytes);
 fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify({
  version:2,codec:'sog-quantized',bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')
 }));
 const url=wifi+'/ar/xr/premiere.html?profile=v2&show=snowfield-sunrise';
 await page.addInitScript(size=>{
  const realFetch=fetch;
  window.probes=0;
  window.finished=0;
  window.fetch=async(url,options)=>{
   if(String(url).endsWith('actor.gsseq')&&options?.headers?.Range==='bytes=0-'+(size-1)){
    window.probes++;
    await new Promise(resolve=>setTimeout(resolve,450));
    window.finished++;
   }
   return realFetch(url,options);
  };
 },bytes.length);
 const choose=async(suffix='')=>{
  await page.goto(url+suffix);
  await page.waitForSelector('#enter:enabled');
  await page.click('#pickLatin');
  await page.waitForFunction(()=>premiere.preflight?.selection?.source==='local-media');
  return page.evaluate(()=>({status:premiere.preflight.result.status,probes:window.probes}));
 };
 assert.deepEqual(await choose(),{status:'ok',probes:0});
 await page.addInitScript(mockXR);
 assert.deepEqual(await choose('&allowRemoteSequence=1'),{status:'ok',probes:0});
 assert.deepEqual(await choose(),{status:'needs-local-file',probes:1});
 const link=page.locator('#downloadSequence');
 const blocked=async()=>{
  assert.ok(await page.isDisabled('#enter')&&await page.isDisabled('#vrOnly'));
  assert.ok(await page.isEnabled('#desktop'));
  assert.equal(await link.getAttribute('href'),'/ar/content/local-media/sequences/latin-solo/actor.gsseq?download=1');
  assert.equal(await link.getAttribute('download'),'latin-solo.gsseq');
  assert.match(await page.textContent('#castPreflight'),/latin-solo\.gsseq.*MiB.*Mbps.*建议带宽/);
  assert.ok(await link.isVisible()&&await page.isVisible('#pickLocalSeq'));
 };
 await blocked();
 await screenshot('needs-local-file');
 await page.setViewportSize({width:390,height:844});
 await screenshot('narrow');
 for(const selector of ['#pickLocalSeq','#downloadSequence','#castPreflight']){
  const {x,width}=await page.locator(selector).boundingBox();
  assert.ok(x>=0&&x+width<=390,selector);
 }
 await page.setViewportSize({width:1440,height:900});
 await page.selectOption('#castSelect','');
 await page.waitForSelector('#enter:enabled');
 assert.equal(await link.getAttribute('href'),null);
 await page.selectOption('#castSelect','seq:latin-solo');
 await page.waitForFunction(()=>window.probes===2);
 await page.selectOption('#castSelect','');
 await page.waitForFunction(()=>window.finished===2&&premiere.preflight?.selection?.source==='catalog');
 assert.equal(await link.getAttribute('href'),null);
 await page.selectOption('#castSelect','seq:latin-solo');
 await page.waitForSelector('#downloadSequence:visible');
 await blocked();
 const [download]=await Promise.all([page.waitForEvent('download'),link.click()]);
 assert.equal(download.suggestedFilename(),'latin-solo.gsseq');
 const saved=file(download.suggestedFilename());
 await download.saveAs(saved);
 assert.deepEqual(fs.readFileSync(saved),bytes);
 const [picker]=await Promise.all([page.waitForEvent('filechooser'),page.click('#pickLocalSeq')]);
 await picker.setFiles(saved);
 await page.waitForFunction(()=>premiere.preflight?.selection?.source==='file');
 assert.ok(await page.isEnabled('#enter')&&await page.isEnabled('#vrOnly'));
 assert.ok(await link.isHidden());
 assert.equal(await link.getAttribute('href'),null);
 assert.equal(await page.evaluate(()=>window.probes),3);
 await screenshot('ready');
 const reads=ranges.length;
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.canPerform&&premiere.scene.standby&&
  premiere.host.renderer.motions.values().next().value?.metrics.ready,null,{timeout:60000});
 const status=await page.evaluate(()=>({gl:premiere.host.gl.getError(),errors:premiere.diagnostics.current.errors}));
 assert.equal(status.gl,0);
 assert.ok(!status.errors?.length);
 assert.ok(!ranges.slice(reads).some(r=>r.path.endsWith('.gsseq')));
 await stop(page);
 return {bytes:bytes.length,download:download.suggestedFilename(),...status};
}).catch(error=>{console.error(error);process.exitCode=1;});
