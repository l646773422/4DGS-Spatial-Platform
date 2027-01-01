const fs=require('node:fs'),path=require('node:path');
const { tryLoadPlaywright } = require('./resolve-playwright.cjs');
const pw = tryLoadPlaywright();
if (!pw.ok) { console.log(`SKIP: test-ar-adb.cjs (${pw.reason})`); process.exit(0); }
const { chromium } = pw;
const root=path.resolve(__dirname, '../..'),origin=process.argv[2]||'http://localhost:8765';
(async()=>{
 const browser=await chromium.connectOverCDP('http://127.0.0.1:19223',{timeout:10000});
 // Reuse only the explicit task page opened through ADB, never other tabs.
 const context=browser.contexts()[0];
 const page=context.pages().find(p=>p.url().startsWith(origin+'/ar/'));
 if(!page)throw new Error('The task AR page is not open on Android');
 const errors=[],requests=[];
 page.on('pageerror',e=>errors.push(e.message.slice(0,500)));
 page.on('console',m=>{if(m.type()==='error')errors.push(m.text().replace(/data:[^ ]+/g,'[data URI]').slice(0,500));});
 page.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().startsWith(origin))requests.push(new URL(r.url()).origin);});
 await context.grantPermissions(['camera','accelerometer','gyroscope','magnetometer'],{origin});
 const navigation=await page.goto(origin+'/ar/');await page.waitForFunction(()=>!!window.arPrototype);
 const security=await navigation.securityDetails();
 console.log('Android page',await page.evaluate(()=>({secure:isSecureContext,userAgent:navigator.userAgent})));
 await page.click('#start');
 for(let i=0;i<10;i++){
  await page.waitForTimeout(1500);
  const snapshot=await page.evaluate(()=>({phase:arPrototype.state.phase,mode:arPrototype.state.mode,tracking:arPrototype.state.tracking,
   cameraStatus:arPrototype.state.cameraStatus,frames:arPrototype.state.frames,fps:arPrototype.state.fps,hitType:arPrototype.state.hitType,error:arPrototype.state.error,events:arPrototype.state.events.slice(-3)}));
  console.log(JSON.stringify(snapshot));if(snapshot.error||snapshot.frames>120)break;
 }
 const state=await page.evaluate(()=>structuredClone(arPrototype.state));
 try{await page.screenshot({path:path.join(root,'test-results/ar-android.png'),timeout:4000});}catch{console.log('Android CDP screenshot unavailable; JSON diagnostics retained.');}
 const report={device:'OPPO Find N5 PKH120 / Android 16 / Chrome 138',transport:origin,security,
  certificateErrorsIgnored:false,lanCertificateTrustVerified:origin.startsWith('https://192.168.'),physicalWalkaroundValidated:false,state,errors,externalOrigins:[...new Set(requests)]};
 fs.writeFileSync(path.join(root,'test-results/ar-android.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify({phase:state.phase,frames:state.frames,error:state.error,errors,externalOrigins:report.externalOrigins},null,2));
 // Leave the hardware camera stopped and the landing page ready for tomorrow.
 await page.evaluate(()=>window.XR8?.stop());await page.goto(origin+'/ar/',{waitUntil:'domcontentloaded',timeout:10000});
 await browser.close();
 if(state.error||!state.frames)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
