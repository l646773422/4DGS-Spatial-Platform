const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const { tryLoadPlaywright } = require('./resolve-playwright.cjs');
const pw = tryLoadPlaywright();
if (!pw.ok) { console.log(`SKIP: test-ar.cjs (${pw.reason})`); process.exit(0); }
const { chromium } = pw;
const root=path.resolve(__dirname, '../..');
(async()=>{
 const errors=[];
 const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
 try{
  const context=await browser.newContext({viewport:{width:1280,height:800}}),page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  await page.goto('https://192.168.0.100:8443/ar/?content=cube');
  await page.waitForFunction(()=>!!window.arPrototype);
  assert.equal(await page.evaluate(()=>isSecureContext),true);
  await page.click('#preview');await page.waitForTimeout(500);
  assert.equal(await page.evaluate(()=>arPrototype.state.mode),'preview');
  assert.equal(await page.evaluate(()=>document.querySelector('#camera').getContext('webgl2').getError()),0);
  await page.screenshot({path:path.join(root,'test-results/ar-pc-preview.png')});
  await page.mouse.move(700,350);await page.mouse.down();await page.mouse.move(900,400,{steps:12});await page.mouse.up();
  await require('./ar-test-helpers.cjs').openDiagnostics(page);await page.click('#save');
  await page.waitForFunction(()=>document.querySelector('#saveStatus').textContent.includes('已保存'));
  const requests=['/ar/vendor/xr/xr.js','/ar/vendor/xr/xr-slam.js','/ar/vendor/xr/LICENSE','/ar/setup/ios.mobileconfig','/ar/setup/root-ca.cer'];
  for(const url of requests){const response=await context.request.get('https://192.168.0.100:8443'+url);assert.equal(response.status(),200,url);}
  for(const url of ['/.tls/ca-key.pem','/ar/../.tls/server-key.pem','/ar/%2e%2e/.tls/ca-key.pem','/ar/setup/../../serve.py','/src/worker.js']){
   const response=await context.request.get('https://192.168.0.100:8443'+url);assert.equal(response.status(),404,url);
  }
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(root,'test-results/ar-mobile-preview.png')});
  await page.goto('https://192.168.0.100:8443/ar/setup/');
  await page.waitForFunction(()=>document.querySelector('#fingerprint').textContent.includes(':'));
  assert.equal(await page.locator('#openAR').getAttribute('href'),'https://192.168.0.100:8443/ar/');
  assert.deepEqual(errors,[]);
  const report={result:'PASS',trustedHTTPS:true,certificateErrorsIgnored:false,previewWebGL:true,reportSave:true,
   privateFilesProtected:true,engineAssetsServed:true,errors,groundTrackingValidated:false};
  fs.writeFileSync(path.join(root,'test-results/ar-pc.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
  await context.close();
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
