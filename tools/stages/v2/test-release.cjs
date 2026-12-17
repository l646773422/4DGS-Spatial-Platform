'use strict';
// Start the actual portable service under a relocated path. Block external requests.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {spawn,execFileSync}=require('node:child_process');
const {createInterface}=require('node:readline');
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const arg=name=>path.resolve(process.argv.find(s=>s.startsWith('--'+name+'=')).slice(name.length+3));
const cwd=arg('root'),out=arg('out'),opts={cwd,windowsHide:true,timeout:35000,encoding:'utf8'};
const run=async()=>{
 const release=JSON.parse(fs.readFileSync(path.join(cwd,'4dgs','release.json')));
 const report={version:release.version,verified:[],errors:[],stages:[],prefixes:[]};
 for(const name of ['Start-Premiere.cmd','Start-PICO-Premiere.cmd']){
  assert.ok(fs.existsSync(path.join(cwd,name)));
  if(process.platform==='win32'){
   const check=execFileSync('cmd.exe',['/d','/c',name,'--verify'],opts);
   assert.ok(check.includes('Verified '+release.version));
   report.verified.push(name);
  }
 }
 assert.ok(!release.files.some(f=>/\.(gseq|gsseq)$|cast-ext\//i.test(f.path)));
 const server=spawn(process.env.PYTHON||'python',['-u','review.py','--premiere','--port','0','--no-browser'],
  {cwd,windowsHide:true,stdio:['ignore','pipe','inherit']});
 let browser;
 try{
  const home=await new Promise((resolve,reject)=>{
   const timeout=setTimeout(()=>reject(Error('Server not ready')),20000);
   const lines=createInterface({input:server.stdout});
   lines.on('line',line=>{
    if(line.startsWith('http://')){clearTimeout(timeout);resolve(new URL(line));}
   });
   server.once('exit',code=>{clearTimeout(timeout);reject(Error('Server exited '+code));});
  });
  assert.equal(home.pathname+home.search,'/ar/xr/premiere.html?profile=v2');
  assert.equal(home.hostname,'127.0.0.1');
  const {origin}=home;
  for(const name of ['reports','review.py','content/cast-ext/catalog.json','Start-Premiere.cmd']){
   assert.equal((await fetch(origin+'/'+name)).status,404);
  }
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE});
  const page=await browser.newPage({viewport:{width:1440,height:810}});
  report.chromium=browser.version();
  page.on('pageerror',e=>report.errors.push(e.message));
  page.on('response',r=>{if(r.status()>=400)report.errors.push(r.status()+' '+r.url());});
  page.on('console',m=>{if(m.type()==='error')report.errors.push(m.text());});
  const requests=[];
  await page.route('**/*',route=>{
   const url=route.request().url();
   if(!url.startsWith(origin+'/')&&!/^(blob:|data:)/.test(url)){
    report.errors.push('External request '+url);return route.abort();
   }
   requests.push(url.slice(origin.length));return route.continue();
  });
  // The normal handheld landing must remain independent from the production.
  const phone=await browser.newPage({userAgent:'Mozilla/5.0 (Linux; Android 14; Mobile) Chrome/138.0.0.0 Mobile Safari/537.36',viewport:{width:390,height:844}});
  const phoneFiles=[];
  phone.on('request',req=>phoneFiles.push(req.url().replace(origin,'')));
  phone.on('pageerror',e=>report.errors.push(e.message));
  await phone.goto(origin+'/ar/',{waitUntil:'networkidle'});
  assert.ok(phoneFiles.length>1&&!phoneFiles.some(u=>/\/three\/|\/stages\/|\/premiere[./]|\.(ogg|m4a|glb|hdr)$/.test(u)));
  report.phoneFiles=phoneFiles;await phone.close();
  const {STAGES}=await import('../../../ar/xr/show-blueprint.js');
  const stages=Object.keys(STAGES);
 for(const prefix of ['/','/4dgs/','/ar/']){
   const start=requests.length;
   const response=await page.goto(origin+prefix+'xr/premiere.html?profile=v2');
   assert.equal(response.headers()['x-lumina-stage'],release.version);
   await page.waitForSelector('#enter:enabled');
   assert.equal(await page.locator('.programme').count(),stages.length);
   report.prefixes.push(prefix);
   assert.ok(!requests.slice(start).some(u=>/\/three\/|\.wasm|\.glb|\.hdr/.test(u)));
   await page.click('#enter');
   for(const id of stages){
    if(id!==stages[0])await page.evaluate(()=>premiere.scene.command({action:'venue'}));
    await page.waitForFunction(id=>premiere.scene?.stageConfig?.id===id&&!premiere.scene.venueChange&&(premiere.scene.snapshot?.clock.time>.12||premiere.scene.standby&&premiere.scene.canPerform),id,{timeout:50000});
    if(await page.evaluate(()=>premiere.scene.standby)){
     await page.keyboard.press('s');
     await page.waitForFunction(()=>!premiere.scene.standby&&premiere.scene.snapshot.clock.time>.12);
    }
    await page.evaluate(()=>premiere.scene.director.seek(12.5));
    await page.waitForFunction(()=>premiere.scene.snapshot.clock.time>=12.5&&premiere.audio.trackVoice);
    await page.click('#output',{position:{x:720,y:395}});
    const result=await page.evaluate(()=>{
     const {scene,audio,session}=premiere;
     return {id:scene.stageConfig.id,profile:scene.profile,gl:session.gl.getError(),pcm:audio.ledger,
      age:scene.snapshot.stageState.solarAge,widgets:session.renderer.stage.box.widgets?.stats,mixer:session.renderer.stage.box.mixer?.time,hit:!!(scene.petal||scene.lastCue),camera:session.rig.camera.position.toArray(),selector:!!document.querySelector('#camera')};
    });
    assert.equal(result.gl,0);assert.equal(result.profile,'premiere-v2');assert.equal(result.id,id);
    assert.ok(!result.hit&&!result.selector&&result.pcm.peak<=24*1048576);
    assert.deepEqual(result.camera,[0,1.55,4.2]);
    if(id==='neon-arena'){
     assert.deepEqual(result.widgets,{draws:6,instances:6,triangles:1756,splats:0});
     assert.ok(requests.slice(start).includes(prefix+'content/stages/'+id+'/manifest.json'));
    }else{
     if(id==='dunhuang-grotto')assert.ok(Math.abs(result.mixer-(result.age-2.6))<1e-4);
     else assert.ok(result.mixer>=12);
     assert.ok(requests.slice(start).includes(prefix+'content/stages/'+id+'/premiere/stage.glb'));
    }
    report.stages.push({...result,prefix});
   }
   assert.deepEqual(report.stages.slice(-stages.length).map(s=>s.id),stages);
   await page.evaluate(()=>premiere.scene.command({action:'exit'}));
   await page.waitForSelector('#foyer');
  }
  report.requests=requests.length;
  assert.deepEqual(report.errors,[]);
  console.log('PASS Premiere',release.version,report.stages.length,'stages',report.requests,'local requests');
 }finally{
  await browser?.close();server.kill();
  fs.writeFileSync(path.join(out,'premiere.json'),JSON.stringify(report,null,2));
 }
};
run().catch(e=>{console.error(e);process.exitCode=1});
