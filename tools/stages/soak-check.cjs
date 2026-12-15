'use strict';
// Run without a headset, a CDP listener or a real ADB process.
const assert=require('node:assert/strict');
const {withDevice,authorized,debugSocket,project,waitForSession}=require('./pico-soak.cjs');
const {candidate,profile,attach,chromium}=require('./soak-pico.cjs');
const {evidence,summarize}=require('./soak-report.cjs');

async function simulated({devices='swan device',brand='PICO',route='',socket='@weblayer_devtools_remote_234',open=true,fail=false,signal}={}){
 const calls=[];
 const adb=async(...args)=>{
  if(args[0]==='devices')return devices;
  assert.deepEqual(args.slice(0,2),['-s','swan']);
  const key=args.slice(2).join(' ');
  calls.push(key);
  switch(key){
   case 'shell getprop ro.product.manufacturer':return brand;
   case 'shell getprop ro.product.model':return 'example';
   case 'shell getprop ro.product.brand':return brand;
   case 'reverse --list':return route;
   case 'reverse --no-rebind tcp:18768 tcp:18768':return '';
   case "shell am start -a android.intent.action.VIEW -d '"+project+"'":return 'ok';
   case 'shell cat /proc/net/unix':return socket;
   case 'forward tcp:0 localabstract:weblayer_devtools_remote_234':return '41119';
   case 'forward --remove tcp:41119':
   case 'reverse --remove tcp:18768':return '';
   default:throw Error('Unexpected device command '+key);
  }
 };
 let error;
 try{
  await withDevice({adb,open,signal,notify(){}},async({serial,endpoint})=>{
   assert.equal(serial,'swan');
   assert.equal(endpoint,'http://127.0.0.1:41119');
   calls.push('attached');
   if(fail)throw Error('simulated connection loss');
  });
 }catch(e){error=e;}
 return {calls,error};
}

// A disposable desktop browser, an ephemeral loopback endpoint and a mocked
// opt-in page verify the actual CDP client. No USB calls or physical browser.
async function cdpGuard(){
 const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
 const reserved=net.createServer();
 await new Promise((resolve,reject)=>reserved.once('error',reject).listen(0,'127.0.0.1',resolve));
 const port=reserved.address().port;
 await new Promise(resolve=>reserved.close(resolve));
 const browser=await chromium.launch({headless:true,
  executablePath:process.env.CHROME_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args:['--remote-debugging-address=127.0.0.1','--remote-debugging-port='+port]});
 try{
  const page=await browser.newPage(),root=path.resolve(__dirname,'../..');
  // An intercepted local HTML document cannot trigger any external request.
  await page.route('**/*',route=>route.request().url()===project?
   route.fulfill({contentType:'text/html',body:'<canvas></canvas>'}):route.abort());
  await page.goto(project);
  await page.evaluate(()=>{
   const renderer={gl:document.querySelector('canvas').getContext('webgl2'),stage:{warmed:true},
    motions:new Map([[0,{metrics:{drawnFrames:20}}]])};
   const scene={preview:false,showcaseEntry:{},director:{},changeVenue(){}};
   const session={environmentBlendMode:'alpha-blend'};
   window.fakeXR={session};
   window.xrObjects={scene,host:{phase:'running',renderer,session,
    state:{current:{sessionMode:'immersive-ar',lastRenderedViews:2,errors:[]}}}};
  });
  const endpoint='http://127.0.0.1:'+port;
  delete process.env.XR_ADB_SERIAL;
  process.env.XR_CDP=endpoint;
  await waitForSession(endpoint,new AbortController().signal);
  const {install}=require('./soak-driver.cjs');
  let verified=false;
  await attach({name:'soak/cdp-guard',root,record:async candidatePage=>{
   assert.equal(candidatePage.url(),project);
   await assert.rejects(candidatePage.evaluate(install,{mode:'pico'}),/Native PICO WebXR session required/);
   verified=true;
  }});
  assert.ok(verified&&browser.isConnected()&&!page.isClosed());
  assert.ok(await page.evaluate(()=>!window.__stageSoak&&window.xrObjects.host.phase==='running'));
  const out=path.join(root,'test-results/stage-upgrade/soak/cdp-guard');
  fs.writeFileSync(path.join(out,'check.json'),JSON.stringify({mode:'desktop-cdp-negative-test',
   connectedTwice:true,rejectedMockAsNative:true,originalTabStillActive:true,hardware:false},null,2)+'\n');
  console.log('CDP loopback attachment, native-session rejection and disconnect passed.');
 }finally{await browser.close();}
}

async function test(){
 assert.equal(authorized('List of devices attached\na device\nb unauthorized'),'a');
 assert.throws(()=>authorized('a offline'));
 assert.throws(()=>authorized('a device\nb device'));
 assert.equal(authorized('a device\nb device','b'),'b');
 assert.throws(()=>authorized('a device\nb device','c'));
 const pair='@weblayer_devtools_remote_11\n@chrome_devtools_remote';
 assert.throws(()=>debugSocket(pair));
 assert.equal(debugSocket(pair,'weblayer_devtools_remote_11'),'weblayer_devtools_remote_11');
 assert.equal(debugSocket('@other_debug_socket'),undefined);
 const q=profile(process.env);
 assert.ok(candidate(project,q));
 assert.ok(candidate(project.replace('localhost','127.0.0.1'),q));
 assert.ok(!candidate(project.replace('localhost','other.example'),q));
 assert.ok(!candidate(project.replace('soak=1','soak=0'),q));
 assert.ok(!candidate(project.replace('18768','19644'),q));
 assert.ok(!candidate(project.replace('showcase=1','showcase=0'),q));
 assert.ok(!candidate(project+'&extra=1',q));
 assert.ok(!candidate(project.replace('/ar/xr/','/other/'),q));
 assert.ok(!candidate(project.replace('http:','file:'),q));
 assert.ok(!candidate('about:blank',q));
 assert.ok(profile({XR_SOAK_TIER:'high',XR_SOAK_PATH:'float'}).includes('tier=high&path=float'));
 assert.throws(()=>profile({XR_SOAK_PATH:"direct'&anything"}));
 const success=await simulated();
 assert.ifError(success.error);
 assert.deepEqual(success.calls.slice(-3),['attached','forward --remove tcp:41119','reverse --remove tcp:18768']);
 const lost=await simulated({fail:true});
 assert.match(lost.error.message,/connection loss/);
 assert.deepEqual(lost.calls.slice(-3),success.calls.slice(-3));
 const keep=await simulated({route:'UsbFfs tcp:18768 tcp:18768',open:false});
 assert.ifError(keep.error);
 assert.ok(keep.calls.includes('attached'));
 assert.ok(!keep.calls.some(c=>/am start|reverse --(remove|no-rebind)/.test(c)));
 for(const options of [{route:'UsbFfs tcp:18768 tcp:6000'},{devices:'old unauthorized'},
  {devices:'swan device\nsecond device'},{brand:'phone'},{signal:AbortSignal.abort()}]){
  const refused=await simulated(options);
  assert.ok(refused.error);
  assert.ok(!refused.calls.some(c=>/attached|am start|forward --remove|reverse --(remove|no-rebind)/.test(c)));
 }
 const ambiguous=await simulated({socket:pair});
 assert.match(ambiguous.error.message,/Several browser/);
 assert.equal(ambiguous.calls.at(-1),'reverse --remove tcp:18768');
 assert.ok(!ambiguous.calls.includes('attached'));
 console.log('Mock ADB launcher and consent gates passed. No headset connected by this test.');

 // Corrupt copies in memory only. Never rewrite the source results.
 if(process.argv.includes('--cdp'))await cdpGuard();
 for(const folder of process.argv.slice(2).filter(a=>a!=='--cdp')){
  const source=evidence(folder);
  assert.equal(summarize(source).status,'pass');
  const reject=mutate=>{
   const data=structuredClone(source);
   mutate(data);
   assert.equal(summarize(data).status,'fail');
  };
  reject(data=>{data.rows.at(-1).finished=false;});
  reject(data=>{data.rows.flatMap(r=>r.events).find(e=>e.phase==='show').chapters=15;});
  reject(data=>{data.rows.flatMap(r=>r.events).find(e=>e.released).released.textures=1;});
  reject(data=>{data.rows.flatMap(r=>r.batch)[1][3]=-1;});
  reject(data=>{data.meta.elapsed=0;});
  reject(data=>{data.meta.eyeSizes=[];});
  reject(data=>{data.meta.release.glError=1282;});
  reject(data=>{data.rows.flatMap(r=>r.samples).find(s=>s.reason==='steady').detail.allocatedBufferBytes+=4;});
  if(source.meta.duration>0)reject(data=>{
   const sample=data.rows.flatMap(r=>r.samples).find(s=>s.round===10&&s.reason==='periodic');
   sample.ledger.actorBytes+=40;sample.ledger.trackedBytes+=40;
  });
  if(source.meta.mode==='desktop')reject(data=>{data.meta.release.afterGC.gl.Texture.reachable=1;});
  console.log('Rejected incomplete, corrupted and unreleased captures:',folder);
 }
}
test().catch(e=>{console.error(e);process.exitCode=1;});
