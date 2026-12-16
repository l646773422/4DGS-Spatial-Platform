'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {pico}=require('./pico.cjs');
pico('http://localhost:18768/ar/xr/premiere.html?profile=v2',async({page,output})=>{
 await page.waitForSelector('#enter:enabled');
 const initial=await page.evaluate(()=>({
  files:performance.getEntriesByType('resource').map(e=>e.name),
  label:document.getElementById('device').textContent,
  audio:!!premiere.audio.ctx,secure:isSecureContext
 }));
 assert.ok(initial.secure&&!initial.audio&&!initial.files.some(url=>/\.glb|\/three\/|\.wasm/.test(url)));
 await page.screenshot({path:path.join(output,'foyer.png'),timeout:9000}).catch(()=>{});
 await page.evaluate(()=>{
  const xr=navigator.xr,request=xr.requestSession.bind(xr);
  xr.requestSession=(...args)=>{
   window.unlockedOnRequest=!!premiere.audio.ctx&&navigator.userActivation.isActive;
   return request(...args);
  };
  // Keep this unattended measurement quiet within the application only.
  const ensure=premiere.audio.ensureContext.bind(premiere.audio);
  premiere.audio.ensureContext=()=>{
   const fresh=!premiere.audio.ctx,ctx=ensure();
   if(fresh){
    const out=ctx.createGain();out.gain.value=.0001;
    premiere.audio.compressor.disconnect();premiere.audio.compressor.connect(out);out.connect(ctx.destination);
   }
   return ctx;
  };
 });
 const vr=process.argv.includes('--vr');
 if(vr&&!await page.isVisible('#vrOnly'))assert.match(initial.label,/VR 模式/);
 await page.click(vr&&await page.isVisible('#vrOnly')?'#vrOnly':'#enter');
 const stage=async()=>page.evaluate(()=>({
  unlocked:window.unlockedOnRequest,phase:premiere.host.phase,session:premiere.diagnostics.current,
  time:premiere.scene?.snapshot?.clock.time,clock:premiere.scene?.snapshot?.clock.source,
  ledger:premiere.host.renderer?.diagnosticsSnapshot().ledger,
  pcm:premiere.audio.ledger,timing:premiere.report()
 }));
 let last;
 const samples=[];
 for(let i=0;i<60;i++){
  await page.waitForTimeout(500);last=await stage();
  samples.push({frames:last.session?.frames,phase:last.phase,t:last.time});
  if(last.phase==='idle'||last.time>=27||i>=39&&last.phase==='starting')break;
 }
 fs.writeFileSync(path.join(output,'premiere.json'),JSON.stringify({initial,last,samples},null,2));
 console.log(initial.label,last.unlocked,last.phase,last.session?.errors,last.session?.frames);
 assert.equal(last.unlocked,true);
 if(last.phase==='running')await page.evaluate(()=>premiere.host.stop());
 if(!(last.time>=27&&last.session.viewCount===2&&!last.session.errors.length))process.exitCode=1;
}).catch(e=>{console.error(e);process.exitCode=1});
