const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname, '../..');
const out=path.join(root,process.argv.includes('--archive')?'docs/stage-upgrade/evidence':'test-results/stage-upgrade','depth-proxy');
const fixtures=['ar/content/id01/model.ftc','dist/I3DV_Anchor_690_v3.gsseq'];
const sha256=file=>crypto.createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex');

function metrics(rows,key){
 const counts={};
 for(const row of rows)for(const [name,value] of Object.entries(row[key]))counts[name]=(counts[name]??0)+value;
 const pct=(n,d)=>+(100*n/d).toFixed(2);
 const c=counts;
 return {views:rows.length,iou:pct(c.intersection,c.union),falseBlock:pct(c.falseBlock,c.covered),
  hardEdge:pct(c.hardEdge,c.covered),leak:pct(c.leak,c.opaque),softError:pct(c.softError,c.softUnion)};
}
function summarize(rows){
 const result=[];
 for(const id of ['id01','anchor-v3'])for(const source of ['direct','float'])for(const key of ['envelope','torso','torsoBand']){
  const views=rows.filter(r=>r.id===id&&r.path===source);
  result.push({id,path:source,proxy:key,...metrics(views,key)});
 }
 return result;
}

(async()=>{
 const server=spawn(process.env.PYTHON||'python',['-u','tools/stages/serve-probe.py','--port','0'],
  {cwd:root,windowsHide:true,stdio:['ignore','pipe','ignore']});
 let browser;
 try{
  const port=await new Promise((resolve,reject)=>{
   server.stdout.once('data',d=>resolve(Number(d.toString().trim())));
   server.once('error',reject);server.once('exit',code=>reject(Error('probe server exited '+code)));
  });
  const origin='http://127.0.0.1:'+port;
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe',
   args:process.argv.includes('--software')?['--use-angle=swiftshader','--enable-unsafe-swiftshader']:[]});
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',message=>{
   if(message.type()==='error'||/GL_INVALID/.test(message.text()))errors.push(message.text());
   if(message.text().startsWith('Depth proxy'))console.log(message.text());
  });
  await page.route(origin+'/depth-proxy.html',route=>route.fulfill({contentType:'text/html',body:'<canvas width="512" height="512"></canvas>'}));
  await page.route(origin+'/depth-proxy.js',route=>route.fulfill({path:path.join(root,'tools/stages/depth-proxy.js'),contentType:'text/javascript'}));
  await page.goto(origin+'/depth-proxy.html');
  const {png,rows,...options}=await page.evaluate(async()=>await (await import('/depth-proxy.js')).runDepthProxy());
  assert.deepEqual(errors,[]);
  assert.equal(rows.length,(8+10)*3*2*2);
  assert.equal(new Set(rows.map(r=>[r.id,r.index,r.yaw,r.eye,r.path].join('/'))).size,rows.length);
  assert.deepEqual(options.controls,{noProxyBackPlatePassed:108,proxyFrontPlatePassed:216});
  assert.equal(options.glError,0);
  const v3=rows.filter(r=>r.id==='anchor-v3');
  assert.ok(v3.every(r=>r.points>200000));
  assert.equal(new Set(v3.map(r=>r.sourceFrame)).size,10);
  for(const row of rows){
   for(const key of ['envelope','torso','torsoBand']){
    const c=row[key];
    assert.ok(c.opaque>0&&c.covered>0&&c.intersection>0&&c.intersection<=c.union);
    assert.ok(c.leak<=c.opaque&&c.falseBlock+c.hardEdge<=c.covered);
    assert.ok(c.softError>=0&&c.softError<=c.softUnion);
   }
  }
  const summary=summarize(rows);
  const environment={...options,engine:browser.version(),inputs:Object.fromEntries(fixtures.map(file=>[file,sha256(file)])),
   renderer:'Desktop WebGL2, simulated 64 mm IPD. This test measures proxy accuracy only.'};
  fs.mkdirSync(out,{recursive:true});
  fs.writeFileSync(path.join(out,'summary.json'),JSON.stringify({environment,summary},null,2)+'\n');
  fs.writeFileSync(path.join(out,'views.jsonl'),rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
  fs.writeFileSync(path.join(out,'masks.png'),Buffer.from(png,'base64'));
  console.table(summary);
  console.log('PASS: measurement valid for',rows.length,'actor images. Review occlusion error before enabling a depth proxy.',out);
 }finally{await browser?.close();server.kill();}
})().catch(error=>{console.error(error);process.exitCode=1;});
