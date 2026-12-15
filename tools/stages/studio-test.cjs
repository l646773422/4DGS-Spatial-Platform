const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..','..');
async function run(name,test,settings={}){
 const out=path.resolve(root,process.env.STUDIO_OUT||'test-results/stage-upgrade/'+name);
 fs.mkdirSync(out,{recursive:true});
 const server=spawn(process.env.PYTHON||'python',['-u','tools/stages/serve-probe.py','--port','0'],
  {cwd:root,windowsHide:true,stdio:['ignore','pipe','ignore']});
 let browser;
 try{
  const port=await new Promise((resolve,reject)=>{
   server.stdout.once('data',d=>resolve(Number(d.toString().trim())));
   server.once('error',reject);server.once('exit',code=>reject(Error('Server exited '+code)));
  });
  const origin='http://127.0.0.1:'+port;
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args:settings.args||[]});
  const page=await browser.newPage({viewport:settings.viewport||{width:1536,height:936}});
  const errors=[],requests=[];
  function fail(e){errors.push(String(e));console.error(String(e).slice(0,480));}
  page.on('pageerror',e=>fail(e.stack));
  page.on('console',m=>{if(m.type()==='error'||/GL_INVALID|INVALID_(ENUM|VALUE|OPERATION)|WebGL: too many errors|THREE.WebGLProgram/.test(m.text()))fail(m.text());});
  page.on('request',req=>requests.push(req.url()));
  page.on('response',r=>{if(r.status()>=400)fail(r.status()+' '+r.url());});
  const file=f=>path.join(out,f);
  const save=(name,data)=>fs.writeFileSync(file(name+'.json'),JSON.stringify(data,null,2));
  const ready=async(id='id01')=>page.waitForFunction(id=>{
   if(document.getElementById("restore")?.hidden===false)throw Error(document.getElementById("notice").textContent);
   const d=window.studio?.diagnostics();
   return d?.model===id&&d.stage?.ready&&d.intervals>=10;
  },id,{timeout:90000});
  const frames=async n=>page.evaluate(n=>new Promise(resolve=>{
   const end=studio.session.frameId+n;
   let checks=0;
   function next(){
    if(studio.session.frameId>=end)return resolve();
    if(++checks>n+180)throw Error('Render loop interrupted');
    requestAnimationFrame(next);
   }
   next();
  }),n);
  const pixels=async label=>{
   const png=await page.evaluate(()=>document.querySelector('#output').toDataURL().split(',')[1]);
   fs.writeFileSync(file(label+'.png'),Buffer.from(png,'base64'));
  };
  const check=async()=>{
   assert.deepEqual(errors,[]);
   assert.ok(requests.every(u=>u.startsWith(origin+'/')||/^(blob:|data:)/.test(u)),'third-party request');
   assert.equal(await page.evaluate(()=>window.studio?.session?.gl.getError()??0),0);
  };
  const open=async(query='',id='id01')=>{
   await page.goto(origin+'/ar/xr/studio.html?'+query);await ready(id);
  };
  try{await test({page,origin,root,out,file,save,ready,open,frames,pixels,check,requests,browser});await check();}
  catch(e){
   await page.screenshot({path:file('failure.png')}).catch(()=>{});
   console.log(await page.evaluate(()=>[document.querySelector('#notice')?.textContent,window.studio?.diagnostics()]).catch(()=>{}));
   throw e;
  }finally{save('network',{errors,requests:requests.map(u=>u.replace(origin,''))});}
 }finally{await browser?.close();server.kill();}
}
module.exports={run};

