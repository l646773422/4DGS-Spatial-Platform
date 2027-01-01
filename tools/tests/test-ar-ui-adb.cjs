// Android UI/render check only. Never starts the physical camera.
const fs=require('node:fs'),assert=require('node:assert/strict');
const { tryLoadPlaywright } = require('./resolve-playwright.cjs');
const pw = tryLoadPlaywright();
if (!pw.ok) { console.log(`SKIP: test-ar-ui-adb.cjs (${pw.reason})`); process.exit(0); }
const { chromium } = pw;
const origin='https://192.168.0.100:8443';
(async()=>{
 const browser=await chromium.connectOverCDP('http://127.0.0.1:19223',{timeout:10000});let page,owned=false;
 try{
  page=browser.contexts()[0].pages().find(p=>p.url().startsWith(origin+'/ar/'));if(!page)throw new Error('No task AR page');
  const mode=await page.evaluate(()=>window.arPrototype?.state.mode);
  if(mode!=='none'){console.log('SKIP: user session is active; leaving it intact');return;}
  owned=true;const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/ar/');await page.click('#preview');
  await page.waitForFunction(()=>arPrototype.state.actor?.ready||arPrototype.state.actor?.error,{},{timeout:60000});
  assert.equal(await page.evaluate(()=>arPrototype.state.actor.error),null);
  await page.locator('#actorScale').fill('5');await page.locator('#actorScale').dispatchEvent('input');
  assert.equal(await page.evaluate(()=>arPrototype.state.actorScale),5);assert.equal(await page.evaluate(()=>arPrototype.state.height),8);
  await page.waitForTimeout(150);assert.equal(await page.evaluate(()=>document.querySelector('#camera').getContext('webgl2').getError()),0);
  await page.click('#scaleReset');assert.equal(await page.evaluate(()=>arPrototype.state.actorScale),1);
  await page.click('#uiToggle');assert.equal(await page.locator('#controls').isVisible(),false);
  assert.equal(await page.locator('#uiToggle').getAttribute('aria-expanded'),'false');
  assert.equal(await page.locator('#minimalStatus').isVisible(),true);
  const collapsed=await page.evaluate(()=>({build:arPrototype.state.build,uiCollapsed:arPrototype.state.uiCollapsed,
   mode:arPrototype.state.mode,canvas:[document.querySelector('#camera').width,document.querySelector('#camera').height],glError:document.querySelector('#camera').getContext('webgl2').getError()}));
  try{await page.screenshot({path:'test-results/ar-ui-android-collapsed.png',timeout:4000});}catch{}
  await page.click('#uiToggle');assert.equal(await page.locator('#controls').isVisible(),true);
  await page.click('#detailsButton');for(const mode of ['strong','off','standard']){
   await page.locator('#stabilization').selectOption(mode);assert.equal(await page.evaluate(()=>arPrototype.state.stabilization.mode),mode);
  }
  assert.equal(collapsed.glError,0);assert.deepEqual(errors,[]);
  const report={result:'PASS',device:'OPPO Find N5 / Android Chrome',cameraStarted:false,physicalTrackingValidated:false,scaleSliderMax5:true,scaleReset:true,collapseExpand:true,stabilizationSelector:true,collapsed,errors};
  fs.writeFileSync('test-results/ar-ui-android.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
 }finally{
  if(owned&&page?.url().startsWith(origin+'/ar/'))await page.goto(origin+'/ar/',{timeout:15000});
  await browser.close();
 }
})().catch(e=>{console.error(e);process.exitCode=1});
