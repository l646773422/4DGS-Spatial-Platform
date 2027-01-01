const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const { tryLoadPlaywright } = require('./resolve-playwright.cjs');
const pw = tryLoadPlaywright();
if (!pw.ok) { console.log(`SKIP: test-player.cjs (${pw.reason})`); process.exit(0); }
const { chromium } = pw;
const root=path.resolve(__dirname, '../..'),out=path.join(root,'test-results');fs.mkdirSync(out,{recursive:true});
const base=process.env.TEST_ORIGIN||'http://127.0.0.1:8765';
const errors=[];
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},deviceScaleFactor:3,isMobile:true,hasTouch:true});
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  const ready=async()=>{await page.waitForFunction(()=>window.offlinePlayer?.state.ready||window.offlinePlayer?.state.error,{},{timeout:60000});assert.equal(await page.evaluate(()=>offlinePlayer.state.error),null);};
  await page.goto(base+'/?quality=mobile');await ready();
  await page.waitForTimeout(1600);
  const initial=await page.evaluate(()=>({metrics:{...offlinePlayer.metrics},camera:offlinePlayer.camera(),context:offlinePlayer.renderer.gl.getContextAttributes()}));
  assert.equal(initial.camera.viewportWidth,390);assert.equal(initial.camera.viewportHeight,844);
  assert.equal(initial.context.preserveDrawingBuffer,false);
  await page.screenshot({path:path.join(out,'mobile.png')});
  for(const mode of ['fast','high','auto','mobile']){
   await page.selectOption('#quality',mode);await page.waitForTimeout(200);
   const c=await page.evaluate(()=>offlinePlayer.camera());assert.ok(c.viewportWidth>=2&&c.viewportHeight>=2);
  }
  await page.evaluate(()=>{offlinePlayer.setPlaying(false);offlinePlayer.seek(4.5);});await page.waitForTimeout(700);
  const before=await page.evaluate(()=>offlinePlayer.resident.entries.map(e=>e.completed));
  await page.mouse.move(190,380);await page.mouse.down();await page.mouse.move(290,430,{steps:20});await page.mouse.up();
  await page.waitForTimeout(900);
  const after=await page.evaluate(()=>offlinePlayer.resident.entries.map(e=>e.completed));
  for(const i of [0,1,4])assert.equal(after[i],before[i],`Inactive clip ${i+1} should not rewarm`);
  assert.ok(after[2]>before[2]);
  const warmJobs=after.map((n,i)=>n-before[i]);
  for(const t of [0,1.999,2,3.999,4,7.999,8,9.999,0,5.5]){
   await page.evaluate(t=>offlinePlayer.seek(t),t);await page.waitForTimeout(100);
   assert.equal(await page.evaluate(()=>offlinePlayer.state.error),null);
  }
  await page.setViewportSize({width:844,height:390});await page.waitForTimeout(200);
  const landscape=await page.evaluate(()=>offlinePlayer.camera());assert.equal(landscape.viewportWidth,844);
  await page.screenshot({path:path.join(out,'landscape.png')});
  await page.setViewportSize({width:390,height:844});await page.evaluate(()=>{offlinePlayer.reset();offlinePlayer.setPlaying(true);offlinePlayer.seek(9.8);});
  await page.waitForTimeout(1800);assert.ok(await page.evaluate(()=>offlinePlayer.state.time<3));
  const finished=await page.evaluate(()=>({...offlinePlayer.metrics,sortStats:offlinePlayer.resident.entries[offlinePlayer.state.segment].latest?.stats}));
  // A fixed-size, fixed-time pair for visual regression against the original.
  await context.close();
  const compare=await browser.newContext({viewport:{width:640,height:480},deviceScaleFactor:1});
  const comparePage=await compare.newPage();comparePage.on('pageerror',e=>errors.push(e.message));
  await comparePage.route('**/baseline.html',route=>route.fulfill({contentType:'text/html',body:fs.readFileSync(path.join(root,'backup/4D-Editing-Results.original.html'))}));
  for(const [name,url] of [['original',base+'/baseline.html'],['optimized',base+'/?quality=high']]){
   await comparePage.goto(url);await comparePage.waitForFunction(()=>window.offlinePlayer?.state.ready||window.offlinePlayer?.state.error,{},{timeout:60000});
   assert.equal(await comparePage.evaluate(()=>offlinePlayer.state.error),null);
   await comparePage.evaluate(()=>{offlinePlayer.setPlaying(false);offlinePlayer.seek(1);});
   await comparePage.waitForTimeout(800);
   await comparePage.addStyleTag({content:'header,footer,aside,#loading{display:none!important}'});
   await comparePage.screenshot({path:path.join(out,name+'.png')});
  }
  const {PNG}=require('C:/Users/123/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/pngjs');
  const a=PNG.sync.read(fs.readFileSync(path.join(out,'original.png'))),b=PNG.sync.read(fs.readFileSync(path.join(out,'optimized.png')));
  let delta=0,nonblack=0,maxChannelError=0;
  for(let i=0;i<a.data.length;i+=4){
   if(a.data[i]+a.data[i+1]+a.data[i+2]>20)nonblack++;
   for(let k=0;k<3;k++){const d=Math.abs(a.data[i+k]-b.data[i+k]);delta+=d;maxChannelError=Math.max(maxChannelError,d);}
  }
  const imageDifference={meanAbsoluteError:delta/(a.width*a.height*3),maxChannelError};
  assert.ok(nonblack>500,'Reference must contain a visible scene');
  assert.ok(imageDifference.meanAbsoluteError<.2,'Unexpected visual regression');
  // Preserve the original double-click/file-picker workflow as well as HTTP.
  await comparePage.goto('file:///'+path.join(root,'4D-Editing-Results.html').replaceAll('\\','/'));
  await comparePage.setInputFiles('#fileInput',path.join(root,'ar/content/id01/model.ftc'));
  await comparePage.waitForFunction(()=>window.offlinePlayer?.state.ready||window.offlinePlayer?.state.error,{},{timeout:60000});
  assert.equal(await comparePage.evaluate(()=>offlinePlayer.state.error),null);
  await compare.close();assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(out,'browser.json'),JSON.stringify({environment:'Desktop Chrome with mobile viewport emulation; not an iPhone/Android hardware benchmark',initial,finished,warmJobs,imageDifference,errors},null,2));
  console.log(JSON.stringify({result:'PASS',warmJobs,initial:initial.metrics,finished,imageDifference,errors},null,2));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
