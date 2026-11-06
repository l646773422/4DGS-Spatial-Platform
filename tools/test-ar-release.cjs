// Exercise the actual packaged files, not serve.py's aliases or the source tree.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {chromium}=require('C:/Users/123/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const root=path.resolve(__dirname,'../dist/4dgs'),reportRoot=path.resolve(__dirname,'../test-results');
const mime={'.js':'text/javascript','.html':'text/html','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.ftc':'application/octet-stream'};
(async()=>{
 const server=http.createServer((req,res)=>{
  if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405);res.end();return;}
  let relative=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  if(relative==='/favicon.ico'){res.writeHead(204);res.end();return;}
  if(relative.startsWith('/4dgs/'))relative=relative.slice('/4dgs'.length);
  const source=path.resolve(root,'.'+relative+(relative.endsWith('/')?'index.html':''));
  if(!source.startsWith(root+path.sep)||!fs.existsSync(source)||!fs.statSync(source).isFile()){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'Content-Type':mime[path.extname(source)]||'application/octet-stream'});
  if(req.method==='HEAD')res.end();else fs.createReadStream(source).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
 const results=[];
 try{
  for(const prefix of ['/','/4dgs/']){
   const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
    userAgent:'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36'});
   const page=await context.newPage(),errors=[],failed=[],models=[];
   page.on('pageerror',e=>errors.push(e.message));page.on('response',r=>{if(r.status()>=400)failed.push({url:r.url(),status:r.status()});});
   page.on('request',r=>{const url=new URL(r.url());if(url.pathname.endsWith('.ftc'))models.push(url);});
   await page.goto(origin+prefix);await page.click('#preview');
   await page.waitForFunction(()=>arPrototype.state.actor?.ready||arPrototype.state.actor?.error,{},{timeout:60000});
   assert.equal(await page.evaluate(()=>arPrototype.state.actor.error),null);
   assert.equal(await page.evaluate(()=>arPrototype.state.actor.contentId),'id01');
   assert.equal(models.length,1);assert.equal(models[0].searchParams.get('v'),await page.evaluate(()=>arPrototype.actor.config.sha256));
   // Load the real runtime and SLAM chunk from the package without starting a
   // camera. The desktop synthetic-camera attempt failed before tracking;
   // this check does not establish physical-camera or tracking correctness.
   await page.evaluate(()=>new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src=new URL('./vendor/xr/xr.js',location.href);script.dataset.preloadChunks='slam';
    const done=()=>{if(window.XR8)resolve();};addEventListener('xrloaded',done,{once:true});script.onload=done;script.onerror=()=>reject(new Error('Runtime load failed'));document.head.append(script);
   }));
   await page.evaluate(()=>XR8.loadChunk('slam'));
   assert.equal(await page.evaluate(()=>typeof XR8.XrController.pipelineModule),'function');
   assert.deepEqual(errors,[]);assert.deepEqual(failed,[]);
   results.push({prefix,preview:true,modelCacheVersioned:true,runtimeAndSlamLoaded:true,physicalCameraStarted:false});
   await context.close();
  }
  const report={result:'PASS',packagedFiles:true,physicalTrackingValidated:false,results};
  fs.writeFileSync(path.join(reportRoot,'ar-release.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(e=>{console.error(e);process.exitCode=1});
