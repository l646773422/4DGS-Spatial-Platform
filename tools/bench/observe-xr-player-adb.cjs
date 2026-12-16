// Actual headset only: no XR/input/pose mocks. Connect adb/forward first.
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin=process.env.XR_ORIGIN||'http://localhost:18765',endpoint=process.env.XR_CDP||'http://127.0.0.1:19644';
(async()=>{
 const browser=await chromium.connectOverCDP(endpoint,{timeout:10000});
 try{
  const pages=browser.contexts()[0].pages(),playerUrl=origin+'/ar/xr/player.html';
  const page=pages.find(p=>p.url().startsWith(playerUrl))||pages.find(p=>p.url().startsWith(origin+'/ar/xr/'))||pages.find(p=>p.url().startsWith(origin+'/ar/xr-check/'));
  if(!page)throw new Error('No explicitly opened task XR page on the headset');
  if(process.argv.includes('--start')){
   if(page.url().includes('/xr-check/'))await page.evaluate(()=>window.xrProbe?.host.stop());
   if(page.url().startsWith(origin+'/ar/xr/'))await page.evaluate(()=>(window.xrPlayer??window.xrAssets)?.host.stop());
   await page.goto(playerUrl,{waitUntil:'domcontentloaded',timeout:15000});
   await page.waitForFunction(()=>window.xrPlayer?.state.content&&!document.getElementById('start').disabled,null,{polling:100,timeout:15000});
   await page.evaluate(()=>document.getElementById('start').scrollIntoView({block:'center'}));
   const b=await page.locator('#start').boundingBox();await page.mouse.click(b.x+b.width/2,b.y+b.height/2);await page.waitForTimeout(2000);
  }
  if(!page.url().startsWith(playerUrl))throw new Error('4DGS MR diagnostic page is not open yet; use --start');
  if(process.argv.includes('--scan-room')){
   if(await page.locator('#scan-room').isDisabled())throw new Error('Room capture is unavailable or already requested in this MR session');
   await page.evaluate(()=>document.getElementById('scan-room').scrollIntoView({block:'center'}));
   const b=await page.locator('#scan-room').boundingBox();await page.mouse.click(b.x+b.width/2,b.y+b.height/2);await page.waitForTimeout(1500);
  }
  const content=process.argv.find(arg=>arg.startsWith('--content='))?.slice('--content='.length);
  if(content){
   await page.evaluate(id=>{const select=document.getElementById('content');if(!Array.from(select.options).some(o=>o.value===id))throw new Error('Unknown catalog content');select.value=id;select.dispatchEvent(new Event('change',{bubbles:true}));},content);
   await page.waitForFunction(id=>xrPlayer.state.asset.contentId===id&&(xrPlayer.state.asset.ready||xrPlayer.state.asset.error),content,{polling:100,timeout:90000});
  }
  const result=await page.evaluate(()=>({phase:xrPlayer.host.phase,report:xrPlayer.report(),glError:xrPlayer.host.gl?.getError()}));
  const out=path.resolve(__dirname, '../../test-results/xr-player');fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'pico-latest.json'),JSON.stringify({observedAt:new Date().toISOString(),provider:'actual PICO WebXR over adb/CDP',...result},null,2));
  const r=result.report.current,a=result.report.actor;
  console.log(JSON.stringify({build:result.report.build,phase:result.phase,views:r?.viewCount,eyes:r?.eyes,planes:r?.locatedPlanes,roomCapture:r?.roomCapture,framebuffer:r?.framebuffer,callbackHz:r?.callbackHz,scene:result.report.scene,actor:{contentId:a.contentId,ready:a.ready,time:a.time,segment:a.segment,loadingStage:a.loadingStage,detail:a.loadProgress?.detail,frameUpdates:a.frameUpdates,eyeDraws:a.eyeDraws,lastEyes:a.lastEyes,sortMs:a.sortMs,gpuTextureMiB:a.gpuTextureMiB,error:a.error},errors:r?.errors,glError:result.glError},null,2));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
