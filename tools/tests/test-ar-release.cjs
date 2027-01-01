// Exercise the actual packaged files, not serve.py's aliases or the source tree.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const { tryLoadPlaywright } = require('./resolve-playwright.cjs');
const pw = tryLoadPlaywright();
if (!pw.ok) { console.log(`SKIP: test-ar-release.cjs (${pw.reason})`); process.exit(0); }
const { chromium } = pw;
const {createHash}=require('node:crypto');
const project=path.resolve(__dirname, '../..');
const arg=(name,fallback)=>process.argv.find(a=>a.startsWith('--'+name+'='))?.slice(name.length+3)??fallback;
const root=path.resolve(project,arg('root','dist/4dgs')),reportRoot=path.resolve(project,arg('out','test-results'));
const localActor=arg('actor',null);
const stages=['prism-nova','celestial-pavilion','abyssal-aurora','cyber-observatory'];
const mime={'.js':'text/javascript','.mjs':'text/javascript','.html':'text/html','.css':'text/css','.json':'application/json',
 '.wasm':'application/wasm','.ftc':'application/octet-stream','.glb':'model/gltf-binary','.woff2':'font/woff2',
 '.jpg':'image/jpeg','.ktx2':'image/ktx2','.hdr':'image/vnd.radiance','.mp3':'audio/mpeg','.ogg':'audio/ogg','.wav':'audio/wav'};

function auditFiles(){
 const release=JSON.parse(fs.readFileSync(path.join(root,'release.json')));
 assert.equal(release.schemaVersion,1);
 const names=new Set(['release.json']);
 let bytes=0;
 for(const entry of release.files){
  const file=path.resolve(root,entry.path);
  assert.ok(file.startsWith(root+path.sep)&&!names.has(entry.path),'Invalid file '+entry.path);
  names.add(entry.path);
  const data=fs.readFileSync(file);
  assert.equal(data.length,entry.bytes,entry.path);
  assert.equal(createHash('sha256').update(data).digest('hex'),entry.sha256,entry.path);
  bytes+=data.length;
 }
 const actual=fs.readdirSync(root,{recursive:true}).filter(f=>fs.statSync(path.join(root,f)).isFile()).map(f=>f.split(path.sep).join('/'));
 assert.deepEqual(new Set(actual),names);
 for(const f of ['xr/review.html','xr/review/style.css','xr/review/app.js','xr/studio.html',
     'content/stages/_shared/lumina-sc.woff2','xr/objects/stage/intro.json',
     ...stages.flatMap(id=>['xr/review/'+id+'.jpg','content/stages/'+id+'/stage.glb','content/stages/'+id+'/house.hdr'])]){
  assert.ok(names.has(f),'Missing '+f);
 }
 assert.ok(!actual.some(name=>/\.(gseq|gsseq)$/i.test(name)),'Local dancer must stay outside the public bundle');
 return {version:release.version,files:release.files.length,bytes};
}

function wrongBase(url,origin,prefix){
 if(['blob:','data:'].includes(url.protocol))return false;
 if(url.origin!==origin)return true;
 if(url.pathname==='/favicon.ico')return false;
 return prefix==='/'?/^\/(?:ar|4dgs)\//.test(url.pathname):!url.pathname.startsWith(prefix);
}

async function checkReview(page,base){
 await page.goto(base+'xr/review.html');
 await page.waitForSelector('[data-stage="prism-nova"]');
 assert.equal(await page.inputValue('#actor'),'id01');
 const actors=await page.locator('#actor option').evaluateAll(options=>options.map(o=>o.value));
 const catalog=JSON.parse(fs.readFileSync(path.join(root,'content/catalog.json')));
 const performers=catalog.items.filter(item=>item.type==='4dgs').map(item=>item.id);
 assert.deepEqual(actors,[...performers,'local-3dgs-sequence']);
 const venues=JSON.parse(fs.readFileSync(path.join(root,'content/stages/catalog.json'))).items.map(item=>item.id);
 async function links(id,actor){
  const targets={};
  for(const selector of ['#desktop','#headset']){
   const url=new URL(await page.locator(selector).getAttribute('href'),page.url());
   if(selector==='#headset'&&actor==='id01'){
    assert.equal(url.origin+url.pathname,base+'xr/premiere.html');
    assert.equal(url.searchParams.get('profile'),'v2');
    assert.equal(url.searchParams.get('show'),id);
    assert.equal(url.searchParams.get('motion'),targets['#desktop'].searchParams.get('motion'));
   }else{
    assert.equal(url.origin+url.pathname,base+(selector==='#desktop'?'xr/studio.html':'xr/'));
    assert.equal(url.searchParams.get('content'),actor);
    assert.equal(url.searchParams.get('stage'),id);
   }
   targets[selector]=url;
  }
  return targets;
 }
 for(const id of venues){
  await page.locator('[data-stage="'+id+'"]').click();
  await links(id,'id01');
 }
 await page.locator('[data-stage="'+stages.at(-1)+'"]').click();
 for(const actor of performers){
  if(actor==='id01')continue;
  await page.selectOption('#actor',actor);
  await links(stages.at(-1),actor);
 }
 await page.selectOption('#actor','local-3dgs-sequence');
 const local=await links(stages.at(-1),'local-3dgs-sequence');
 await page.selectOption('#actor','id01');
 await page.locator('[data-stage="prism-nova"]').click();
 const main=await links(stages[0],'id01');
 // Decode the actual public cover JPGs (matching stageCover() in show-blueprint.js).
 await page.evaluate(async names=>Promise.all(names.map(async name=>{
  const image=new Image();
  const rel=name==='snow-sunrise-16k'?'../content/environments/snow-sunrise/nz.jpg':'review/'+name+'.jpg';
  image.src=new URL(rel,location.href);
  await image.decode();
  if(image.naturalWidth<320||image.naturalHeight<180)throw Error('Bad thumbnail '+name);
 })),venues);
 await page.goto(main['#headset'].href);
 await page.waitForSelector('#enter:enabled');
 assert.equal(await page.evaluate(()=>premiere.preflight.showId),stages[0]);
 await page.goto(local['#headset'].href);
 await page.waitForFunction(()=>window.xrAssets&&document.querySelector('#xr-build').textContent);
 await page.waitForSelector('#pick-local-seq-files:enabled');
 assert.match(await page.getAttribute('#local-seq-files','accept'),/\.gsseq/);
 return {actors,main:main['#desktop'],local:local['#desktop'],decodedThumbnails:venues.length};
}

async function checkStudio(page,url,ids,actorPath=null){
 // Skip the wait for an interactive intro. Production loading, stage
 // rendering, actor decoding and the local title font all run normally.
 url.searchParams.set('preview','1');
 await page.goto(url.href);
 const model=actorPath?'local-3dgs-sequence':'id01';
 if(actorPath){
  await page.waitForSelector('#pickPerformer');
  await page.setInputFiles('#file',path.resolve(project,actorPath));
 }
 const renders=[];
 for(const [i,id] of ids.entries()){
  if(i)await page.selectOption('#stage',id);
  await page.waitForFunction(([id,model])=>{
   if(document.getElementById('restore')?.hidden===false)throw Error(document.getElementById('notice').textContent);
   const d=window.studio?.diagnostics();
   return d?.stage?.id===id&&d.stage.ready&&d.stage.calls>0&&d.phase==='visible'&&
    d.status==='ready'&&studio.session.scene.director.reveal===1&&!studio.session.scene.venueChange&&
    d.intervals>=10&&d.model===model&&studio.session.renderer.diagnosticsSnapshot().motions[0]?.points>0;
  },[id,model],{timeout:90000});
  const row=await page.evaluate(()=>{
   const {stage,model}=studio.diagnostics(),{gl,renderer,scene}=studio.session;
   const motion=scene.motions[0],actor=renderer.motions.get(motion.token);
   return {id:stage.id,calls:stage.calls,triangles:stage.triangles,glError:gl.getError(),model,
    points:actor.metrics.points,referenceHeight:actor.config.referenceHeight,
    defaultHeight:motion.entry.defaultHeight,groundingTime:actor.config.groundingTime,
    environmentFallback:stage.ledger.environmentFallback,calibrated:!!actor.config.actorContract};
  });
  assert.equal(row.glError,0);
  assert.equal(row.environmentFallback,null);
  assert.ok(row.triangles>0);
  if(actorPath){
   assert.equal(row.calibrated,true);
   assert.equal(row.defaultHeight,row.referenceHeight);
  }
  renders.push(row);
 }
 return renders;
}
(async()=>{
 const bundle=auditFiles();
 fs.mkdirSync(reportRoot,{recursive:true});
 const server=http.createServer((req,res)=>{
  if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405);res.end();return;}
  let relative=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  if(relative==='/favicon.ico'){res.writeHead(204);res.end();return;}
  relative=relative.replace(/^\/(?:ar|4dgs)\//,'/');
  const source=path.resolve(root,'.'+relative+(relative.endsWith('/')?'index.html':''));
  if(!source.startsWith(root+path.sep)||!fs.existsSync(source)||!fs.statSync(source).isFile()){res.writeHead(404);res.end();return;}
  res.writeHead(200,{'Content-Type':mime[path.extname(source)]||'application/octet-stream'});
  if(req.method==='HEAD')res.end();else fs.createReadStream(source).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
 const results=[];
 try{
  for(const prefix of ['/','/ar/','/4dgs/']){
   const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
    userAgent:'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36'});
   const page=await context.newPage(),errors=[],failed=[],models=[];
   page.on('pageerror',e=>errors.push(e.message));page.on('response',r=>{if(r.status()>=400)failed.push({url:r.url(),status:r.status()});});
   page.on('request',r=>{const url=new URL(r.url());if(url.pathname.endsWith('.ftc'))models.push(url);});
   const unexpected=[];
   await context.route('**/*',route=>{
    const url=new URL(route.request().url());
    if(wrongBase(url,origin,prefix) || /\/(vendor\/three|content\/stages|xr\/review)\//.test(url.pathname) ||
       /\.(glb|hdr|ktx2|woff2)$/i.test(url.pathname)){
     unexpected.push(url.href);return route.abort();
    }
    return route.continue();
   });
   await page.goto(origin+prefix);await page.click('#preview');
   await page.waitForFunction(()=>arPrototype.state.actor?.ready||arPrototype.state.actor?.error,{},{timeout:60000});
   assert.equal(await page.evaluate(()=>arPrototype.state.actor.error),null);
   assert.equal(await page.evaluate(()=>arPrototype.state.actor.contentId),'id01');
   assert.equal(models.length,1);assert.equal(models[0].searchParams.get('v'),await page.evaluate(()=>arPrototype.actor.config.sha256));
   // Load the real runtime and SLAM chunk from the package without starting a
   // camera. The desktop synthetic-camera attempt failed before tracking;
   // this check does not establish physical-camera or tracking correctness.
   await page.evaluate(()=>new Promise((resolve,reject)=>{
    if(window.XR8){resolve();return;}
    const existing=document.querySelector('script[src*="vendor/xr/xr.js"]');
    const script=existing||document.createElement('script');if(!existing)script.src=new URL('./vendor/xr/xr.js',location.href);script.dataset.preloadChunks='slam';
    const done=()=>{if(window.XR8)resolve();};addEventListener('xrloaded',done,{once:true});script.onload=done;script.onerror=()=>reject(new Error('Runtime load failed'));if(!existing)document.head.append(script);
   }));
   await page.evaluate(()=>XR8.loadChunk('slam'));
   assert.equal(await page.evaluate(()=>typeof XR8.XrController.pipelineModule),'function');
   const xr=await context.newPage();
   xr.on('pageerror',e=>errors.push(e.message));
   // XRCrashRecorder optionally posts a boot report. The static server deliberately has no API.
   const reports=[];
   xr.on('response',r=>{
    if(r.request().method()==='POST'&&r.url()===origin+prefix+'report'&&r.status()===405)reports.push(405);
    else if(r.status()>=400)failed.push({url:r.url(),status:r.status()});
   });
   await xr.goto(origin+prefix+'xr/');
   await xr.waitForFunction(()=>window.xrAssets&&document.querySelector('#xr-build').textContent);
   assert.equal(await xr.locator('#entrance-effect option').count(),8);
   assert.deepEqual(unexpected,[]);
   assert.deepEqual(errors,[]);assert.deepEqual(failed,[]);
   results.push({prefix,preview:true,mobileStageRequests:0,xrLanding:true,unexpected,offlineReportStatus:reports,modelCacheVersioned:true,runtimeAndSlamLoaded:true,physicalCameraStarted:false});
   await context.close();
   // Separate desktop context explicitly requests the optional loaders. No import map or remote origins.
   const desktop=await browser.newPage({viewport:{width:1050,height:680}});
   const external=[],resources=new Set(),base=origin+prefix;
   desktop.on('pageerror',e=>errors.push(e.message));
   desktop.on('response',r=>{
    if(r.status()===405&&r.request().method()==='POST'&&r.url()===base+'report')return;
    if(r.status()>=400)failed.push({url:r.url(),status:r.status()});
    if(r.ok()&&r.url().startsWith(base))resources.add(new URL(r.url()).pathname.slice(prefix.length));
   });
   await desktop.context().route('**/*',route=>{
    const url=new URL(route.request().url());
    if(wrongBase(url,origin,prefix)){external.push(url.href);return route.abort();}
    return route.continue();
   });
   await desktop.goto(origin+prefix+'xr/');
   const modules=await desktop.evaluate(async()=>{
    const base=new URL('../vendor/three/',location.href);
    const load=file=>import(new URL(file,base).href);
    const [three,gltf,ktx,hdr,mesh]=await Promise.all(['build/three.module.min.js',
     'examples/jsm/loaders/GLTFLoader.js','examples/jsm/loaders/KTX2Loader.js','examples/jsm/loaders/RGBELoader.js',
     'examples/jsm/libs/meshopt_decoder.module.js'].map(load));
    await mesh.MeshoptDecoder.ready;
    const wasm=await fetch(new URL('examples/jsm/libs/basis/basis_transcoder.wasm',base));
    return [three.REVISION,typeof gltf.GLTFLoader,typeof ktx.KTX2Loader,typeof hdr.RGBELoader,
     mesh.MeshoptDecoder.supported,WebAssembly.validate(await wasm.arrayBuffer())];
   });
   assert.deepEqual(modules,['170','function','function','function',true,true]);
   const review=await checkReview(desktop,base);
   const renders=await checkStudio(desktop,review.main,stages);
   for(const name of ['content/catalog.json','content/stages/catalog.json','content/stages/_shared/lumina-sc.woff2',
       'xr/objects/stage/intro.json','xr/review/style.css','xr/review/app.js',
       ...stages.flatMap(id=>['content/stages/'+id+'/stage.glb','content/stages/'+id+'/house.hdr','xr/review/'+id+'.jpg'])]){
    assert.ok(resources.has(name),'Missing response '+name+' at '+prefix);
   }
   const local=localActor&&prefix==='/4dgs/'?await checkStudio(desktop,review.local,[stages.at(-1)],localActor):null;
   assert.deepEqual(external,[]);assert.deepEqual(errors,[]);assert.deepEqual(failed,[]);
   Object.assign(results.at(-1),{modules,reviewActors:review.actors,headsetLaunch:true,decodedThumbnails:review.decodedThumbnails,external,renders,local});
   await desktop.close();
  }
  const report={result:'PASS',bundle,packagedFiles:true,physicalTrackingValidated:false,results};
  fs.writeFileSync(path.join(reportRoot,'ar-release.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
 }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
})().catch(e=>{console.error(e);process.exitCode=1});
