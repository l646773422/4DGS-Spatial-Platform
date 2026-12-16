'use strict';
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {pathToFileURL}=require('node:url');
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../../..'),out=path.join(root,'test-results/lumina-v2/n4/review');
fs.mkdirSync(out,{recursive:true});
(async()=>{
 const b=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE});
 const errors=[];
 try{
  const page=await b.newPage({viewport:{width:1440,height:960}});
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(/^https?:/.test(r.url()))errors.push(r.url());});
  await page.goto(pathToFileURL(path.join(root,'docs/lumina-v2/REVIEW.html')).href);
  await page.evaluate(()=>Promise.all(Array.from(document.images,image=>image.decode())));
  const films=page.locator('.film'),runs=[];
  assert.equal(await films.count(),4);
  await page.waitForFunction(()=>document.querySelector('video').readyState>=1);
  await page.waitForTimeout(600);
  await page.screenshot({path:path.join(out,'landing.png'),fullPage:true});
  await page.click('#watch');
  await page.waitForFunction(()=>document.querySelector('video').controls&&document.querySelector('video').currentTime>.15);
  for(let i=0;i<4;i++){
   await films.nth(i).click();
   await page.locator('#chapters button').nth(3).click();
   await page.waitForFunction(()=>document.querySelector('video').currentTime>16.15);
   runs.push(await page.evaluate(()=>{
    const v=document.querySelector('video');v.pause();
    return {stage:document.querySelector('h1').textContent,width:v.videoWidth,height:v.videoHeight,
      duration:v.duration,at:v.currentTime,decodedAudio:v.webkitAudioDecodedByteCount};
   }));
   await page.locator('input').nth(i).check();
   await page.fill('textarea','review-'+i);
  }
  await page.reload();
  const [dl]=await Promise.all([page.waitForEvent('download'),page.click('#export')]);
  const report=JSON.parse(fs.readFileSync(await dl.path(),'utf8'));
  assert.deepEqual(Object.values(report.films).map(r=>r.notes),[0,1,2,3].map(i=>'review-'+i));
  for(const [i,r] of Object.values(report.films).entries())assert.ok(Object.values(r.reviewed)[i]);
  for(const r of runs)assert.ok(r.width===1920&&r.height===1080&&r.decodedAudio>0&&r.duration>=27.95&&r.at<18);
  await page.evaluate(()=>localStorage.removeItem('lumina.review.v2.1'));
  await page.reload();await page.waitForFunction(()=>document.querySelector('video').readyState>=1);
  await page.waitForTimeout(600);
  for(const width of [1366,1024,820,390,340]){
   await page.setViewportSize({width,height:844});
   if(width===390)await page.screenshot({path:path.join(out,'phone.png'),fullPage:true});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
  }
  assert.deepEqual(errors,[]);console.log(runs);
  fs.writeFileSync(path.join(out,'review.json'),JSON.stringify({runs,errors,checkedNotes:true},null,2));
 }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
