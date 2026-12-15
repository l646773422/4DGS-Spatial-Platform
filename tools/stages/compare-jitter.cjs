// Matched ABBA / BAAB browser controls. No XR session is opened.
const fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {captureProbe,selectProbe,output,endpoint,origin}=require('./pico.cjs');
const {analyze}=require('./analyze-jitter.cjs');
const order=[
 ['direct',true],['float',false],['float',true],['direct',false],
 ['direct',false],['float',true],['float',false],['direct',true]
];

async function compare(pico){
 const out=path.join(output,'compare-'+(pico?'pico-browser':'desktop')+'-'+Date.now());
 const trials=[];
 fs.mkdirSync(out,{recursive:true});
 console.log(out);
 let server,browser,page,url;
 try{
  if(pico){
   browser=await chromium.connectOverCDP(endpoint,{timeout:8000});
   page=await selectProbe(browser);
  }else{
   server=spawn(process.env.PYTHON||'python',['-u','tools/stages/serve-probe.py','--port','0'],
    {cwd:path.resolve(__dirname,'../..'),windowsHide:true,stdio:['ignore','pipe','ignore']});
   const port=await new Promise((resolve,reject)=>{
    server.stdout.once('data',d=>resolve(Number(d.toString().trim())));
    server.once('error',reject);server.once('exit',code=>reject(Error('probe server exited '+code)));
   });
   url='http://127.0.0.1:'+port+'/probe.html';
   browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
   page=await browser.newPage();
  }
  for(const [mode,stage] of order){
   const query=new URLSearchParams({desktop:'1',path:mode,stage:stage?'probe':'off'});
   const {run,name}=await captureProbe(page,query,{url,out,local:!pico});
   const result=analyze(run);
   const valid=!run.failure&&!result.issues.length;
   trials.push({name,valid,...result});
   if(!valid){
    process.exitCode=1;
    console.error(run.failure||result.issues);
   }
   if(page.isClosed()||pico&&page.url().split('?')[0]!==origin)break;
  }
 }finally{
  const complete=trials.length===order.length&&trials.every(t=>t.valid);
  fs.writeFileSync(path.join(out,'comparison.json'),JSON.stringify({complete,trials},null,2));
  if(!complete)process.exitCode=1;
  await browser?.close();
  server?.kill();
 }
}
if(require.main===module)compare(process.argv.includes('--pico')).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={order};
