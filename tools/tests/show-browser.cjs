'use strict';
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {createInterface}=require('node:readline');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'../..');

async function run(name,test,viewport={width:1440,height:900},args=[]){
 const group=(process.env.SHOW_UPGRADE||name.startsWith('upgrade-'))?'show-upgrade':'show-editor';
 const out=path.join(root,'test-results',process.env.SHOW_TEST_GROUP||group,name);
 fs.mkdirSync(out,{recursive:true});
 const server=spawn(process.env.PYTHON||'python',['-u','tools/tests/show-editor-server.py'],{
  cwd:root,windowsHide:true,stdio:['pipe','pipe','inherit']});
 const stopped=once(server,'exit');
 const file=key=>path.join(out,key);
 const save=(key,data)=>fs.writeFileSync(file(key+'.json'),JSON.stringify(data,null,2));
 const errors=[],requests=[],ranges=[],expected=new Set();
 let browser,page;
 try{
  const info=await Promise.race([
   once(createInterface({input:server.stdout}),'line').then(([line])=>JSON.parse(line)),
   stopped.then(()=>{throw Error('Server startup failed');})
  ]);
  const origins=[info.origin,info.wifi,info.static];
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE,args});
  page=await browser.newPage({viewport});
  page.setDefaultTimeout(30000);
  const fail=s=>{errors.push(String(s));console.error(String(s).slice(0,600));};
  page.on('pageerror',e=>fail(e.stack));
  page.on('console',m=>{
   if(m.type()==='error'||/GL_INVALID|INVALID_(ENUM|VALUE|OPERATION)|WebGL: too many errors|THREE.WebGLProgram/.test(m.text())){
    if([...expected].some(code=>m.text().includes('status of '+code)))return;
    fail(m.text());
   }
  });
  page.on('requestfailed',r=>fail(r.url()+' '+r.failure()?.errorText));
  page.on('request',r=>{
   const url=new URL(r.url());
   if(!origins.includes(url.origin)&&!['blob:','data:'].includes(url.protocol))fail('Third party request '+r.url());
   if(url.protocol.startsWith('http'))requests.push(url.pathname);
  });
  page.on('response',r=>{
   if(r.status()>=400&&!expected.has(r.status()))fail(r.status()+' '+r.url());
   if(/\.(?:gsseq|pcm)(?:$|\?)/.test(r.url()))ranges.push({path:new URL(r.url()).pathname,
    status:r.status(),range:r.headers()['content-range'],etag:r.headers().etag});
  });
  const frame=async(n=2)=>page.evaluate(n=>new Promise(resolve=>{
   const tick=()=>--n<=0?resolve():requestAnimationFrame(tick);
   requestAnimationFrame(tick);
  }),n);
  const screenshot=key=>page.screenshot({path:file(key+'.png')});
  const result=await test({...info,page,browser,root,file,frame,screenshot,save,requests,ranges,expected});
  assert.deepEqual(errors,[]);
  assert.equal(expected.size,0);
  save('result',result);console.log(JSON.stringify(result));
 }catch(error){
  await page?.screenshot({path:file('failure.png')}).catch(()=>{});
  if(page)console.log(await page.evaluate(()=>[document.querySelector('#notice')?.textContent,
   document.querySelector('[role=status]')?.textContent,window.premiere?.scene?.stageStatus]).catch(()=>null));
  throw error;
 }finally{
  save('network',{errors,ranges,requests});
  await browser?.close();server.stdin.end();
  await stopped;
 }
}
module.exports={run};
