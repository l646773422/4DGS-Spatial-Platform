const {run}=require('./stages/studio-test.cjs');
const {inspectFrame,stop}=require('./test-stage-switch.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');
const fs=require('node:fs'),assert=require('node:assert/strict');
const stage=process.argv.find(a=>a.startsWith('--stage='))?.slice(8)??'prism-nova';
run('intro-xr/'+stage,async({page,origin,file,save})=>{
 await page.addInitScript(mockXR);
 for(const mode of ['float','direct']){
  const results=[];
  const snap=async label=>{
   const {png,...result}=await page.evaluate(inspectFrame);
   fs.writeFileSync(file(mode+'-'+label+'.png'),Buffer.from(png,'base64'));
   result.label=label;
   const s=await page.evaluate(()=>{
    const r=xrAssets.host.renderer.renderScene;
    return {state:r.opening,position:r.stageRoot.center,phase:r.display.phase};
   });
   results.push({...result,...s});save(mode,results);
   assert.deepEqual(result.sessionErrors,[]);assert.equal(result.glError,0);
   assert.deepEqual(result.eyes.map(e=>e.width),[500,524]);
   for(const e of result.eyes)assert.ok(e.colored>e.pixels*.009,'empty eye '+JSON.stringify(e));
   return s;
  };
  const q=new URLSearchParams({stage,path:mode,content:'id01',tier:'lite',showcase:1,mode:'interactive',
   intro:mode==='float'?'wormhole-full':'holo-totem',motion:mode==='float'?'normal':'reduced'});
  await page.goto(origin+'/ar/xr/?'+q);
  await page.click('#start-ar');
  const until=(fn,ms=20000)=>page.waitForFunction(fn,undefined,{timeout:ms});
  await until(()=>xrAssets.host.renderer?.renderScene?.opening?.time>.45,60000);
  if(mode==='float')assert.ok((await snap('tunnel')).state.tunnelAlpha>.8);
  await until(()=>xrAssets.host.renderer.renderScene.opening?.waiting);
  const hold=await snap('card');
  assert.ok(hold.state.info.count>0&&hold.state.info.fps>0);
  assert.equal(hold.state.reducedMotion,mode==='direct');
  await page.evaluate(()=>{fakeXR.viewerX=.34;});
  await page.waitForTimeout(280);
  const side=await snap('side');
  assert.deepEqual(side.position,hold.position);assert.equal(side.state.time,hold.state.time);
  await page.evaluate(([x,y,z])=>{
   fakeXR.aimAt([x+.54,y+1.59,z+.14]);
   if(xrAssets.host.renderer.renderScene.opening.reducedMotion){
    fakeXR.setHand({'wrist':[.15,1.25,-.38],'index-finger-tip':[.21,1.39,-.44],'thumb-tip':[.219,1.39,-.44]});
   }else fakeXR.session.press();
  },hold.position);
  await until(()=>xrAssets.host.renderer.renderScene.opening?.turn>.22,4000);
  await page.evaluate(()=>{fakeXR.setHand(null);fakeXR.session.release();});
  await until(()=>xrAssets.host.renderer.renderScene.opening?.title>.57);
  const title=await snap('title');
  assert.equal(title.state.waiting,false);
  await until(()=>!xrAssets.host.renderer.renderScene.opening&&xrAssets.host.renderer.renderScene.actorTime>.15);
  const actor=await snap('performer');assert.equal(actor.phase,'visible');
  await stop(page);
  console.log('PASS',mode,'two eyes, room pose, card, title, performer, teardown');
 }
}).catch(e=>{console.error(e);process.exitCode=1;});
