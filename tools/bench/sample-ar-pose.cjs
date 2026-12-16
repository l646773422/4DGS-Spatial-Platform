// Passive high-frequency pose capture for a future stationary / walking A/B.
// Does not start, pause, reload, recenter or place anything; no camera pixels.
const fs=require('node:fs');
const {chromium}=require('C:/Users/123/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
(async()=>{
 const browser=await chromium.connectOverCDP('http://127.0.0.1:19223',{timeout:10000}),samples=[];let endReason='complete';
 const seconds=Math.max(2,Math.min(60,Number(process.argv[2])||12));
 try{
  const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('https://192.168.0.100:8443/ar/'));
  if(!page||await page.evaluate(()=>window.arPrototype?.state.mode)!=='ar')throw new Error('Task AR camera is not running; no changes made');
  for(let elapsed=0;elapsed<seconds;elapsed+=2){
   if(!page.url().startsWith('https://192.168.0.100:8443/ar/')){endReason='left-task-page';break;}
   try{samples.push(...await page.evaluate(duration=>new Promise(resolve=>{
    const rows=[];let frame=-1,raf,done=false;
    const tick=()=>{if(done)return;const s=window.arPrototype?.state;if(s&&s.frames!==frame){
     frame=s.frames;rows.push({t:performance.now(),frame,build:s.build,tracking:s.tracking,renderReady:s.renderReady,
      camera:structuredClone(s.camera),renderCamera:structuredClone(s.renderCamera),stabilization:structuredClone(s.stabilization),
      anchor:structuredClone(s.anchor),actorTime:s.actor?.time,playing:s.actor?.playing});
    }raf=requestAnimationFrame(tick);};tick();
    setTimeout(()=>{done=true;cancelAnimationFrame(raf);resolve(rows);},duration);
   }),Math.min(2,seconds-elapsed)*1000));}
   catch(error){if(/navigation|closed|context was destroyed/i.test(error.message)){endReason='navigation-or-closed';break;}throw error;}
  }
 }finally{
  const file='test-results/ar-pose-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';
  fs.writeFileSync(file,JSON.stringify({physicalObservationRequiresUserConfirmation:true,endReason,samples},null,2));
  console.log(JSON.stringify({file,samples:samples.length,endReason}));await browser.close();
 }
})().catch(e=>{console.error(e);process.exitCode=1});
