// Exercise the real launcher from a checkout or an unpacked, relocated ZIP.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {spawn,spawnSync}=require('node:child_process');
const {createInterface}=require('node:readline');
const root=path.resolve(__dirname,'../..');
const arg=(name,fallback)=>process.argv.find(s=>s.startsWith('--'+name+'='))?.slice(name.length+3)??fallback;
const cwd=path.resolve(arg('root',root));
const web=fs.existsSync(path.join(cwd,'4dgs','release.json'))?'4dgs':'ar';
const program=web==='ar'?'tools/stages/review.py':'review.py';
const python=process.env.PYTHON||'python';
const output=path.resolve(arg('out','test-results/stage-upgrade/launch-'+web));
const config={cwd,windowsHide:true,env:{...process.env,PYTHONUTF8:'1'}};
function preview(args){
 return spawn(python,['-u',program,'--no-browser',...args],{...config,stdio:['ignore','pipe','inherit']});
}
(async()=>{
 fs.mkdirSync(output,{recursive:true});
 const first=process.platform==='win32'?spawnSync('cmd.exe',['/d','/c','Start-Lumina.cmd','--verify'],
  {...config,encoding:'utf8',timeout:30000}):spawnSync(python,[program,'--verify'],{...config,encoding:'utf8'});
 assert.equal(first.status,0,first.stderr);assert.match(first.stdout,/Verified /);
 const server=preview(['--port','0']);
 let browser;
 try{
  const home=await new Promise((resolve,reject)=>{
   const stop=setTimeout(()=>reject(Error('server startup timed out')),15000);
   const lines=createInterface({input:server.stdout});
   lines.once('line',line=>{clearTimeout(stop);resolve(new URL(line));});
   server.once('error',reject);server.once('exit',code=>reject(Error('Server exited '+code)));
  });
  const {origin}=home;
  assert.equal(home.pathname,'/ar/xr/review.html');
  const version=first.stdout.split(/\s+/)[1];
  const another=spawnSync(python,[program,'--no-browser','--port',home.port],{...config,encoding:'utf8',timeout:10000});
  assert.equal(another.status,0,another.stderr);assert.equal(another.stdout.trim(),home.href);
  const report={version,launcher:first.stdout.trim(),prefixes:[],blocked:[],errors:[]};
  const action=(url,options={})=>fetch(origin+url,options);
  for(const route of ['/../review.py','/4dgs/../Start-Lumina.cmd','/ar/.git/config','/dist/actor.gsseq','/reports/not-found.json']){
   assert.equal((await action(route)).status,404);report.blocked.push(route);
  }
  const post=(content,sender=origin)=>action('/ar/report',{method:'POST',headers:{origin:sender,'Content-Type':'application/json'},body:content});
  assert.equal((await post('{}','http://unrelated.invalid')).status,403);
  assert.equal((await post('[]')).status,400);
  assert.equal((await post(' '.repeat(66000))).status,413);
  const diagnostic={probe:'stage-server',device:'模拟'};
  const write=await post(JSON.stringify(diagnostic));assert.equal(write.status,201);
  const result=await write.json();assert.ok(result.saved);
  const saved=path.join(cwd,web==='ar'?'test-results/ar-reports':'reports',result.id);
  assert.deepEqual(JSON.parse(fs.readFileSync(saved)),diagnostic);
  assert.equal((await action('/reports/'+result.id)).status,404);
  report.reportOutsideWebRoot=true;
  const model='content/id01/model.ftc';
  const local=fs.readFileSync(path.join(cwd,web,model));
  for(const range of ['0-7','30-63','-19','0-']){
   const response=await action('/4dgs/'+model,{headers:{Range:'bytes='+range}});
   assert.equal(response.status,206);
   const [l,h]=range.split('-');
   const from=l?Number(l):local.length-Number(h),to=l&&h?Number(h)+1:local.length;
   assert.equal(response.headers.get('content-range'),'bytes '+from+'-'+(to-1)+'/'+local.length);
   assert.ok(local.subarray(from,to).equals(Buffer.from(await response.arrayBuffer())));
  }
  assert.equal((await action('/ar/'+model,{headers:{Range:'bytes='+local.length+'-'}})).status,416);
  report.ranges=true;
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  const page=await browser.newPage({viewport:{width:1280,height:820}});
  report.browser=browser.version();
  page.on('pageerror',e=>report.errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')report.errors.push(m.text());});
  page.on('response',r=>{if(r.status()>=400)report.errors.push(r.status()+' '+r.url());});
  page.on('request',r=>{if(!r.url().startsWith(origin+'/')&&!/^(blob:|data:)/.test(r.url()))report.errors.push(r.url());});
  for(const prefix of ['/','/ar/','/4dgs/']){
   const response=await page.goto(origin+prefix+'xr/review.html?intro=instant');
   assert.equal(response.headers()['x-lumina-stage'],version);
   await page.waitForSelector('#desktop[href]');
   await page.evaluate(()=>Promise.all([...document.images].map(i=>i.decode())));
   const headset=()=>page.locator('#headset').evaluate(a=>a.href);
   const builtIn=new URL(await headset());
   assert.equal(builtIn.pathname,prefix+'xr/premiere.html');
   assert.equal(builtIn.searchParams.get('profile'),'v2');
   assert.equal(builtIn.searchParams.get('show'),'prism-nova');
   await page.selectOption('#actor','local-3dgs-sequence');
   const localPicker=new URL(await headset());
   assert.equal(localPicker.pathname,prefix+'xr/');
   assert.equal(localPicker.searchParams.get('content'),'local-3dgs-sequence');
   await page.selectOption('#actor','id01');
   await page.click('#desktop');
   assert.ok(page.url().startsWith(origin+prefix+'xr/studio.html?'));
   await page.waitForFunction(()=>window.studio?.session?.renderer?.diagnosticsSnapshot().motions[0]?.drawnFrames>10,null,{timeout:60000});
   const captures=await page.evaluate(()=>{
    const {stage,model}=studio.diagnostics();
    return {stage:stage.id,calls:stage.calls,model,secure:isSecureContext,gl:studio.session.gl.getError()};
   });
   assert.ok(captures.secure&&captures.calls>0);
   assert.deepEqual([captures.stage,captures.gl],['prism-nova',0]);
   report.prefixes.push({prefix,...captures});
   await page.click('#review');await page.waitForSelector('#desktop[href]');
  }
  // A fresh PICO-like user agent should default to Direct and the light tier.
  const mobile=await browser.newPage({userAgent:'Mozilla/5.0 (Linux; Android 14; PICO 4) Chrome/135',viewport:{width:1100,height:740}});
  await mobile.goto(home.href);await mobile.waitForSelector('#headset[href]');
  const params=new URL(mobile.url()).searchParams;
  assert.deepEqual(['tier','path','adaptive'].map(k=>params.get(k)),['lite','direct','on']);
  report.androidDefaults=[params.get('tier'),params.get('path'),params.get('adaptive')];
  fs.writeFileSync(path.join(output,'launcher.json'),JSON.stringify(report,null,2));
  assert.deepEqual(report.errors,[]);
  console.log('PASS',report.launcher,'/ /ar/ /4dgs/ review, studio, local reporting, range and duplicate launch');
 }finally{await browser?.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
