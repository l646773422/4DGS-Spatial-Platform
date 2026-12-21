const {run}=require('./show-browser.cjs');
const {inspectFrame,stop}=require('./test-stage-switch.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');
const fs=require('node:fs'),assert=require('node:assert/strict');
const stage=process.argv.find(a=>a.startsWith('--stage='))?.slice(8)??'prism-nova';
run('upgrade-xr-intro',async({page,origin,file,token})=>{
 // The classic room entry deliberately always starts with its stage off.
 // Exercise the authored opening in the theatre, including session teardown.
 const show=await (await fetch(origin+'/api/shows/'+stage)).json();
 show.id='xr-opening';show.opening={enabled:true};
 const saved=await fetch(origin+'/api/shows/'+show.id,{method:'PUT',
  headers:{'If-None-Match':'*',Authorization:'Bearer '+token},body:JSON.stringify(show)});
 assert.ok(saved.ok,await saved.text());
 const report={};
 await page.addInitScript(mockXR);
 for(const mode of ['float','direct']){
  const results=report[mode]=[];
  const snap=async label=>{
   const {png,...result}=await page.evaluate(inspectFrame);
   fs.writeFileSync(file(mode+'-'+label+'.png'),Buffer.from(png,'base64'));
   result.label=label;
   const s=await page.evaluate(()=>{
    const r=premiere.host.renderer.renderScene;
    return {state:r.opening,position:r.stageRoot.center,phase:r.display.phase};
   });
   results.push({...result,...s});
   assert.deepEqual(result.sessionErrors,[]);assert.equal(result.glError,0);
   assert.deepEqual(result.eyes.map(e=>e.width),[500,524]);
   for(const e of result.eyes)assert.ok(e.colored>e.pixels*.009,'empty eye '+JSON.stringify(e));
   return s;
  };
  const q=new URLSearchParams({profile:'v2',show:show.id,path:mode,motion:mode==='float'?'normal':'reduced'});
  await page.goto(origin+'/ar/xr/premiere.html?'+q);
  await page.click('#enter');
  const until=(fn,ms=20000)=>page.waitForFunction(fn,undefined,{timeout:ms});
  await until(()=>premiere.host.renderer?.renderScene?.opening?.tunnelAlpha>.8,60000);
  if(mode==='float')assert.ok((await snap('tunnel')).state.tunnelAlpha>.8);
  await until(()=>premiere.host.renderer.renderScene.opening?.canTurn);
  await page.evaluate(()=>premiere.scene.command({action:'play'}));
  await page.waitForFunction(()=>!premiere.scene.snapshot.clock.playing);
  const hold=await snap('card');
  assert.equal(hold.state.info.stage,show.title);
  assert.ok(!('count' in hold.state.info)&&!('fps' in hold.state.info));
  assert.equal(hold.state.reducedMotion,mode==='direct');
  await page.evaluate(()=>{fakeXR.viewerX=.34;});
  await page.waitForTimeout(280);
  const side=await snap('side');
  assert.deepEqual(side.position,hold.position);assert.equal(side.state.time,hold.state.time);
  await page.evaluate(([x,y,z])=>{
   premiere.scene.command({action:'play'});
   fakeXR.aimAt([x+.54,y+1.59,z+.14]);
   if(premiere.host.renderer.renderScene.opening.reducedMotion){
    fakeXR.setHand({'wrist':[.15,1.25,-.38],'index-finger-tip':[x+.54,y+1.59,z+.14],'thumb-tip':[x+.55,y+1.59,z+.14]});
   }else fakeXR.session.press();
  },hold.position);
  await until(()=>premiere.host.renderer.renderScene.opening?.turn>.22,4000);
  await page.evaluate(()=>{fakeXR.setHand(null);fakeXR.session.release();});
  await until(()=>premiere.host.renderer.renderScene.opening?.title>.57);
  const title=await snap('title');
  assert.equal(title.state.canTurn,false);
  await until(()=>!premiere.host.renderer.renderScene.opening&&premiere.host.renderer.renderScene.actorTime>.15);
  const actor=await snap('performer');assert.equal(actor.phase,'visible');
  // Returning to the foyer starts a fresh actor preflight. Finish that
  // request before navigating to the next mode, including under load.
  const generation=await page.evaluate(()=>premiere.preflight.generation);
  await stop(page);
  await page.waitForFunction(g=>premiere.preflight?.generation>g,generation);
  console.log('PASS',mode,'two eyes, room pose, card, title, performer, teardown');
 }
 return report;
}).catch(e=>{console.error(e);process.exitCode=1;});
