// Passive sampling of only the task page. Does not reload, recenter, place,
// stop the camera or save any camera pixels while the user is testing.
const fs=require('node:fs');
const {chromium}=require('C:/Users/123/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
(async()=>{
 const browser=await chromium.connectOverCDP('http://127.0.0.1:19223',{timeout:8000}),samples=[];
 let endReason='duration-complete';
 try{
  const page=browser.contexts()[0].pages().find(p=>p.url().startsWith('https://192.168.0.100:8443/ar/'));
  if(!page)throw new Error('No task AR page');
  for(let i=0;i<45;i++){
   if(!page.url().startsWith('https://192.168.0.100:8443/ar/')){endReason='left-task-page';break;}
   let sample;
   try{sample=await page.evaluate(()=>{
    const s=arPrototype.state;return {time:new Date().toISOString(),build:s.build,phase:s.phase,tracking:s.tracking,reason:s.reason,
     fps:s.fps,frames:s.frames,normalForMs:s.normalForMs,rawHitTypes:s.rawHitTypes,rawHitCount:s.rawHitCount,
     groundReason:s.groundReason,groundOffset:s.groundOffset,placementType:s.placementType,recenters:s.recenters,
     content:s.content,actor:s.actor,renderReady:s.renderReady,renderCamera:s.renderCamera,stabilization:s.stabilization,uiCollapsed:s.uiCollapsed,
     candidate:arPrototype.candidate,anchor:s.anchor,camera:s.camera,error:s.error,canPlace:!document.querySelector('#place').disabled};
   });}catch(error){
    if(/Execution context was destroyed|closed|navigation/i.test(error.message)){endReason='navigation-or-tab-closed';break;}
    throw error;
   }
   samples.push(sample);
   if(i%5===0)console.log(JSON.stringify(sample));await page.waitForTimeout(1000);
  }
 }finally{
  const file='test-results/ar-floor-observation-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';
  fs.writeFileSync(file,JSON.stringify({physicalObservationRequiresUserConfirmation:true,endReason,samples},null,2));
  console.log(JSON.stringify({file,samples:samples.length,normal:samples.filter(s=>s.tracking==='NORMAL').length,
   canPlace:samples.filter(s=>s.canPlace).length,placed:samples.filter(s=>s.anchor).length}));await browser.close();
 }
})().catch(e=>{console.error(e);process.exitCode=1});
