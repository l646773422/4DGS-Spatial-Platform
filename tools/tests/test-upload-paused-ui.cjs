const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname, '../..'),out=path.join(root,'test-results/uploads-paused');fs.mkdirSync(out,{recursive:true});
(async()=>{
 let browser,server,origin=process.env.TEST_ORIGIN;const errors=[],posts=[];
 try{
  if(!origin){server=spawn(process.env.PYTHON||'python',['-u','-c',"import serve; s=serve.ThreadingHTTPServer(('127.0.0.1',0),serve.Handler); print(s.server_address[1],flush=True); s.serve_forever()"],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});const port=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Server startup timeout')),10000);server.once('error',reject);server.stdout.once('data',data=>{clearTimeout(timer);resolve(Number(data.toString().trim()));});server.once('exit',code=>reject(new Error('Server exited '+code)));});origin=`http://127.0.0.1:${port}`;}
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE});
  for(const prefix of ['/ar/','/4dgs/']){
   const page=await browser.newPage({viewport:{width:390,height:844},ignoreHTTPSErrors:true});page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/api/uploads'))posts.push(r.url());});
   await page.goto(origin+prefix+'upload/');await page.waitForFunction(()=>document.getElementById('disabledReason').textContent.includes('已暂停'));
   assert.equal(await page.locator('#uploadForm').isVisible(),false);assert.equal(await page.locator('#file').isDisabled(),true);assert.equal(await page.locator('#submit').isDisabled(),true);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   await page.setInputFiles('#file',{name:'unused.ftc',mimeType:'application/octet-stream',buffer:Buffer.from('FTC1unused-content')});await page.evaluate(()=>document.getElementById('uploadForm').dispatchEvent(new Event('submit',{cancelable:true})));assert.equal(await page.locator('#file').isDisabled(),true);
   await page.screenshot({path:path.join(out,prefix.includes('4dgs')?'02-alias.png':'01-upload-paused.png'),fullPage:true});
   await page.locator('#uploadPaused a').click();await page.waitForFunction(()=>window.arPrototype?.catalog);assert.equal(new URL(page.url()).searchParams.get('experience'),'ar');assert.equal(await page.locator('#openLocalFile').isVisible(),true);
   await page.click('#menuButton');assert.equal(await page.locator('#openLocalMenu').isVisible(),true);assert.equal(await page.locator('a[href*="upload/"]').count(),0);await page.click('#closeMenu');
   await page.setInputFiles('#localFileInput',path.join(root,'ar/content/id01/model.ftc'));await page.waitForFunction(()=>arPrototype.catalog.items.some(item=>item.id===arPrototype.state.content&&item.localFile));assert.ok((await page.locator('#localFileStatus').textContent()).includes('model.ftc'));await page.close();
  }
  const staticPage=await browser.newPage();staticPage.on('pageerror',e=>errors.push(e.message));await staticPage.route('**/api/uploads',route=>route.fulfill({status:404,body:'No backend'}));await staticPage.goto(origin+'/ar/upload/');await staticPage.waitForFunction(()=>document.getElementById('disabledReason').textContent.includes('未开放'));assert.equal(await staticPage.locator('#uploadForm').isVisible(),false);await staticPage.close();
  assert.deepEqual(posts,[]);assert.deepEqual(errors,[]);console.log('PASS: paused upload pages, disabled programmatic submits, removed links, local FTC selection on both aliases and static-host fallback');
 }finally{await browser?.close();server?.kill();}
})().catch(error=>{console.error(error);process.exitCode=1;});
