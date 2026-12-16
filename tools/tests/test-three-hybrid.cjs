const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {validateProbe}=require('../stages/assert-probe.cjs');
const {spawn}=require('node:child_process');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname, '../..');
const out=path.resolve(root,process.env.STAGE_PROBE_OUT||'test-results/stage-upgrade');
fs.mkdirSync(out,{recursive:true});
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
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  const baseline=process.argv.includes('--baseline');
  const quick=process.argv.includes('--quick');
  for(const pass of baseline?['direct','float']:['direct','float','float-stencil']){
   const stencil=pass.endsWith('-stencil'),mode=pass.split('-')[0];
   const page=await browser.newPage();
   const errors=[],requests=[];
   page.on('pageerror',e=>errors.push(e.message));
   page.on('console',m=>{if(m.type()==='error'||/GL_INVALID/.test(m.text())){errors.push(m.text());console.error(m.text().slice(0,360));}});
   page.on('request',req=>requests.push(req.url()));
   const name=(process.argv.includes('--quick')?'quick-':'desktop-')+(baseline?'baseline-':'stage-')+pass;
   await page.goto(origin+'/probe.html?desktop=1&path='+mode+'&stage='+(baseline?'off':'probe')+(quick?'&quick':'')+(stencil?'&stencil=1':''));
   await page.waitForFunction(()=>window.probe?.png||window.probe?.stats.errors.length,null,{timeout:100000});
   const result=await page.evaluate(()=>probe.report());
   fs.writeFileSync(path.join(out,name+'.json'),JSON.stringify(result,null,2));
   console.log(name,result.meanHz,result.p95,result.diagnostics?.canary,result.diagnostics?.depth);
   assert.deepEqual(result.errors,[]);assert.deepEqual(errors,[]);
   fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(await page.evaluate(()=>probe.png),'base64'));
   assert.ok(requests.every(u=>u.startsWith(origin+'/')||u.startsWith('blob:')));
   assert.equal(requests.some(u=>u.includes('/vendor/three/')),!baseline);
   validateProbe(result,{quick,stencil});
   await page.evaluate(()=>probe.dispose());await page.close();
  }
  if(!baseline)await verifyHost(browser,origin);
 }finally{await browser?.close();server.kill();}
})().catch(error=>{console.error(error);process.exitCode=1;});

// Exercise the same button, session lifetime, 16-bit layer and visibility path
// as pico.cjs. This is still a desktop mock. It cannot supply device timings.
async function verifyHost(browser,origin){
 const {mockXR}=require('./test-xr-check-ui.cjs');
 for(const [mode,vr] of [['float',false],['direct',true]]){
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(mockXR);
  await page.goto(origin+'/probe.html?stage=probe&path='+mode+(vr?'&vr=1':''));
  await page.evaluate(vr=>{
   const request=navigator.xr.requestSession.bind(navigator.xr);
   navigator.xr.requestSession=async(...args)=>{
    const session=await request(...args);
    session.environmentBlendMode=vr?'opaque':'alpha-blend';
    return session;
   };
   window.XRWebGLLayer=class extends XRWebGLLayer{
    constructor(session,gl,options){super(session,gl,options);this.antialias=options.antialias;}
   };
   fakeXR.viewerYaw=.55;
  },vr);
  await page.click('#start');
  await page.waitForFunction(()=>probe.report().diagnostics?.pixels||probe.stats.errors.length||probe.state.current?.errors.length,
   null,{timeout:60000});
  const run=await page.evaluate(()=>({...probe.report(),activated:fakeXR.requests[0].activated,
   antialias:probe.host.layer?.antialias,glError:probe.host.gl?.getError(),provider:'Desktop mock WebXRSessionHost, no physical XR device'}));
  const name='mock-session-'+mode+(vr?'-vr':'-ar');
  fs.writeFileSync(path.join(out,name+'.json'),JSON.stringify(run,null,2));
  assert.deepEqual(errors,[]);
  assert.equal(run.activated,true);
  assert.equal(run.sessionMode,vr?'immersive-vr':'immersive-ar');
  validateProbe(run,{quick:true,mockSession:true});
  if(mode==='float')assert.equal(run.diagnostics.depth.depth,16);
  await page.evaluate(()=>probe.stop());
  await page.waitForFunction(()=>probe.host.phase==='idle'&&fakeXR.session.ended);
  await page.close();
  console.log(name,'PASS');
 }
}
