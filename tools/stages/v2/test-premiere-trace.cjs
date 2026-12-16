'use strict';
const assert=require('node:assert/strict');
const {run}=require('../studio-test.cjs');
const {mockXR}=require('../../tests/test-xr-check-ui.cjs');

run('premiere-trace',async({page,origin,requests,save})=>{
 await page.addInitScript(mockXR);
 const url=origin+'/ar/xr/premiere.html?profile=v2';
 await page.goto(url);
 await page.waitForSelector('#enter:enabled');
 assert.equal(await page.evaluate(()=>premiere.trace),null);
 assert.ok(!requests.some(u=>/trace\.js|_premiere_trace/.test(u)));
 const rows=[];
 await page.route('**/_premiere_trace',async route=>{
  rows.push(...route.request().postDataJSON());
  await route.fulfill({status:204});
 });
 let release;
 const gate=new Promise(resolve=>release=resolve);
 await page.route('**/premiere/stage.glb',async route=>{await gate;await route.continue();},{times:1});
 await page.goto(url+'&trace=lan');
 await page.click('#vrOnly');
 await page.waitForFunction(()=>premiere.trace.loading==='model-download');
 await page.waitForFunction(()=>premiere.trace.entries.some(e=>e.hud===1&&e.loading==='model-download'));
 release();
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.time>.35);
 await page.evaluate(()=>{
  fakeXR.session.visibilityState='visible-blurred';
  fakeXR.session.dispatchEvent(new Event('visibilitychange'));
 });
 await page.waitForFunction(()=>premiere.trace.entries.filter(e=>e.gate==='visible-blurred').length>=2);
 const blurred=await page.evaluate(()=>premiere.trace.entries.filter(e=>e.gate==='visible-blurred'));
 assert.ok(blurred.at(-1).stereo>blurred[0].stereo);
 assert.equal(blurred.at(-1).score,blurred[0].score);
 assert.ok(blurred.at(-1).primed&&blurred.at(-1).ready&&!blurred.at(-1).playing);
 await page.evaluate(()=>{
  fakeXR.session.visibilityState='visible';
  fakeXR.session.dispatchEvent(new Event('visibilitychange'));
 });
 await page.waitForFunction(t=>premiere.scene.snapshot.clock.time>t+.3,blurred[0].score/1000);
 await page.evaluate(()=>premiere.host.stop());
 const entries=await page.evaluate(()=>premiere.report().trace);
 const tags=entries.map(e=>e.event);
 for(const name of ['click','session-granted','renderer-ready','score-ready','model-decode','textures-upload',
  'environment-filter','stage-ready','performer-ready','xr-visibility','release','end'])assert.ok(tags.includes(name),name);
 assert.ok(entries[0].activation);
 assert.equal(tags.includes('error'),false);
 assert.ok(!/https?:|viewerMatrix|handedness|inputSources|userAgent/.test(JSON.stringify(entries)));
 await page.goto(url+'&trace=1');
 await page.waitForSelector('#enter:enabled');
 assert.deepEqual(await page.evaluate(()=>premiere.trace.previous),entries);
 assert.deepEqual(rows.sort((a,b)=>a.seq-b.seq),entries);
 save('timeline',entries);
 console.log('PASS',entries.length,'events, delayed stage, XR focus loss and recovery, local and LAN copies');
}).catch(error=>{console.error(error);process.exitCode=1;});
