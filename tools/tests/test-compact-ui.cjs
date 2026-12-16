const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {tapSurface,mockSurfaces,overflowAction,openDiagnostics,openCalibration}=require('./ar-test-helpers.cjs');
const origin=process.env.TEST_ORIGIN||'http://127.0.0.1:8765';
const out=path.resolve(__dirname, '../../test-results/compact-ui');fs.mkdirSync(out,{recursive:true});
async function layout(page){
 return page.evaluate(()=>{
  const rect=id=>{const r=document.getElementById(id).getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,bottom:r.bottom,right:r.right};};
  let open=0,total=0;
  for(let y=8;y<innerHeight;y+=14)for(let x=8;x<innerWidth;x+=14){total++;if(document.elementFromPoint(x,y)?.id==='camera')open++;}
  return{width:innerWidth,height:innerHeight,topbar:rect('topbar'),dock:rect('controls'),cameraFraction:open/total,overflow:document.documentElement.scrollWidth>innerWidth};
 });
}
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE}),errors=[],measurements=[];
 try{
  const context=await browser.newContext({viewport:{width:402,height:684},isMobile:true,hasTouch:true,deviceScaleFactor:2});
  const page=await context.newPage();page.setDefaultTimeout(30000);page.on('pageerror',e=>errors.push(e.message));await page.addInitScript(mockSurfaces);
  // Use a desktop UA with touch: avoid downloading a real engine during synthetic tests.
  await page.goto(origin+'/ar/?content=cube');await page.waitForFunction(()=>window.arPrototype?.catalog);
  await page.screenshot({path:path.join(out,'01-welcome-phone.png')});
  await page.click('#start');await page.waitForFunction(()=>arPrototype.state.renderReady);
  await page.waitForFunction(()=>arPrototype.surfaces.some(p=>p.kind==='table'));
  assert.equal(await page.locator('#changeSurface').count(),0,'No separate change-surface action');
  assert.equal(await page.evaluate(()=>document.getElementById('appearance').contains(document.getElementById('fitGround'))),true,'Calibration belongs to Adjust');
  await page.screenshot({path:path.join(out,'02-scan-phone.png')});
  for(const viewport of [{width:402,height:684},{width:320,height:568},{width:430,height:800},{width:844,height:390}]){
   await page.setViewportSize(viewport);await page.waitForTimeout(100);await page.waitForFunction(()=>arPrototype.surfaces.length>0);
   if(await page.locator('#reset').isVisible())await page.click('#reset');
   await tapSurface(page,'table');await page.waitForTimeout(100);
   const item=await layout(page);measurements.push(item);
   assert.equal(item.overflow,false);assert.ok(item.topbar.height<=44.1);assert.ok(item.dock.height<=104);
   assert.ok(item.cameraFraction>=.77,JSON.stringify(item));
   assert.ok(item.dock.y>=0&&item.dock.bottom<=viewport.height);
   const button=await page.locator('#place').boundingBox();assert.ok(button.height>=44&&button.width>=100);
   await page.screenshot({path:path.join(out,`03-selected-${viewport.width}x${viewport.height}.png`)});
  }
  await page.setViewportSize({width:402,height:684});
  await page.click('#place');const anchor=await page.evaluate(()=>({...arPrototype.state.anchor}));
  assert.ok((await layout(page)).dock.height<=62);
  await page.screenshot({path:path.join(out,'04-placed-phone.png')});
  await page.click('#appearance summary');
  assert.equal(await page.locator('#appearance .popover').isVisible(),true);
  const adjustment=await page.locator('#appearance .popover').boundingBox();assert.ok(adjustment.y>=60&&adjustment.x>=0&&adjustment.x+adjustment.width<=402);
  await page.screenshot({path:path.join(out,'05-adjust-phone.png')});
  await page.keyboard.press('Escape');assert.equal(await page.locator('#appearance').getAttribute('open'),null);
  await openCalibration(page);assert.equal(await page.locator('#groundFit').isVisible(),true);
  assert.equal(await page.locator('#appearance').getAttribute('open'),'','Calibration stays inside the open Adjust panel');
  await page.click('#groundUp');assert.ok(Math.abs((await page.evaluate(()=>arPrototype.state.anchor.y))-anchor.y-.01)<1e-5);
  await page.screenshot({path:path.join(out,'06-calibration-phone.png')});await page.click('#groundFitDone');
  await page.click('#menuButton');assert.equal(await page.locator('#menuPanel').isVisible(),true);
  await page.screenshot({path:path.join(out,'07-menu-phone.png')});
  await page.keyboard.press('Tab');assert.equal(await page.evaluate(()=>document.getElementById('menuPanel').contains(document.activeElement)),true);
  await page.keyboard.press('Escape');assert.equal(await page.locator('#menuPanel').isVisible(),false);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'menuButton');
  await openDiagnostics(page);assert.equal(await page.locator('#menuPanel').isVisible(),false);
  assert.equal(await page.locator('#details').isVisible(),true);await page.click('#closeDetails');
  await page.click('#menuButton');await page.locator('#panelScrim').click({position:{x:4,y:130}});
  assert.equal(await page.locator('#menuPanel').isVisible(),false);
  await page.click('#uiToggle');assert.equal(await page.locator('#controls').isVisible(),false);
  assert.equal(await page.locator('#minimalStatus').isVisible(),true);await page.screenshot({path:path.join(out,'08-immersive-phone.png')});await page.click('#uiToggle');
  // Standalone / notched-device safe areas can reserve top and bottom space.
  await page.evaluate(()=>{document.documentElement.style.setProperty('--top','59px');document.documentElement.style.setProperty('--bottom','46px');});
  const safe=await layout(page);assert.equal(safe.topbar.y,59);assert.ok(safe.dock.bottom<=684-46+.1);
  await page.screenshot({path:path.join(out,'09-safe-area-phone.png')});
  await page.evaluate(()=>{document.documentElement.style.removeProperty('--top');document.documentElement.style.removeProperty('--bottom');});
  await overflowAction(page,'stop');assert.equal(await page.locator('#welcome').isVisible(),true);
  await overflowAction(page,'closeCamera');assert.equal(await page.evaluate(()=>arPrototype.state.mode),'none');
  await context.close();

  const human=await browser.newPage({viewport:{width:402,height:684}});human.setDefaultTimeout(90000);human.on('pageerror',e=>errors.push(e.message));await human.addInitScript(mockSurfaces);
  await human.goto(origin+'/ar/?content=id01');await human.click('#start');
  await human.waitForFunction(()=>arPrototype.actor?.metrics.ready||arPrototype.actor?.metrics.error);assert.equal(await human.evaluate(()=>arPrototype.actor.metrics.error),null);
  assert.equal(await human.evaluate(()=>arPrototype.state.actorScale),.1);
  assert.equal(await human.locator('#assetLoad').isVisible(),false,'Completed progress leaves the camera view');
  await tapSurface(human,'table');await human.waitForTimeout(120);await human.screenshot({path:path.join(out,'10-human-selected-phone.png')});
  assert.ok((await layout(human)).cameraFraction>=.77);
  await human.click('#place');await human.waitForFunction(()=>arPrototype.actor.metrics.drawnFrames>3);
  assert.equal(await human.locator('#playback').isVisible(),true);await human.screenshot({path:path.join(out,'11-human-placed-phone.png')});
  await human.click('#appearance summary');
  assert.equal(await human.locator('#actorScale').inputValue(),'0.1');
  await human.locator('#actorScale').fill('0.5');await human.locator('#actorScale').dispatchEvent('input');await human.click('#scaleReset');
  assert.equal(await human.evaluate(()=>arPrototype.state.actorScale),.1,'Reset restores the default');
  await human.screenshot({path:path.join(out,'12-human-adjust-phone.png')});
  await human.locator('#actorScale').fill('0.5');await human.locator('#actorScale').dispatchEvent('input');
  await human.click('#closeAppearance');await human.click('#reset');
  assert.equal(await human.evaluate(()=>arPrototype.placement.phase),'choose');await tapSurface(human,'table');await human.click('#place');
  assert.equal(await human.evaluate(()=>arPrototype.state.actorScale),.5,'Position preserves a custom scale');
  await overflowAction(human,'loadHistory');
  assert.equal(await human.locator('#assetLoad').getAttribute('open'),'');await human.keyboard.press('Escape');
  assert.equal(await human.locator('#assetLoad').isVisible(),false);
  assert.deepEqual(errors,[]);
  const report={result:'PASS',phoneViewports:measurements,menusOnDemand:true,progressHiddenWhenReady:true,safeAreas:true,focusAndEscape:true,touchTargets:true,realGaussianRendering:true,physicalARValidated:false};
  fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
