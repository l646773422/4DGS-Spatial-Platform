'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');
const {makeRightHand}=require('./right-hand.cjs');
const id='snow-sunrise-16k';
run('snow-premiere',async({page,origin,token,static:offline,screenshot,frame})=>{
 const rows=[];
 for(const pico of [true,false]){
  await page.goto(offline+'/ar/xr/premiere.html?show='+id+(pico?'&renderMode=pico':''));
  await page.waitForSelector('#enter:enabled');
  assert.equal(await page.locator('#venues button[data-show="snow-sunrise-16k"]').filter({hasText:'雪原日出'}).count(),1);
  if(pico)await screenshot('foyer');
  await page.click('#enter');
  await page.waitForFunction(()=>premiere.scene?.canPerform&&premiere.session.renderer.stage?.primed,null,{timeout:90000});
  await page.evaluate(()=>premiere.scene.boot);
  await page.evaluate(()=>{
   const s=premiere.scene;
   s.startFromPlaque();s.director.playing=false;s.director.seek(4.1);
  });
  await frame(10);
  if(pico){
   await page.waitForFunction(()=>premiere.scene.snapshot.opening?.plaqueAlpha===0);
   await screenshot('tunnel');
   assert.equal(await page.evaluate(()=>premiere.scene.snapshot.line.introVariant),'antigravity');
  }
  await page.evaluate(()=>premiere.scene.director.seek(25));
  await frame(12);
  const row=await page.evaluate(()=>{
   const {stageId,hdr,msaaSamples,fov}=__premiereDiag(),s=premiere.session;
   const cube=s.renderer.stage.box.A.getObjectByName('Grounded snow').material.uniforms.landscape.value;
   return {stageId,hdr,msaaSamples,fov,face:cube.userData.faceSize,error:s.gl.getError(),
    height:premiere.scene.snapshot.motions[0].transform.height};
  });
  console.log(row);
  assert.equal(row.stageId,id);assert.equal(row.error,0);assert.equal(row.hdr,!pico);
  assert.equal(row.fov,pico?92:49);assert.ok(row.height>1);
  assert.ok([2048,4096].includes(row.face));rows.push(row);
  await screenshot(pico?'front':'hdr');
  if(pico){
   for(const yaw of [90,180,270,0]){
    await page.evaluate(y=>premiere.session.rig.yaw=y*Math.PI/180,yaw);
    await frame(4);
    if(yaw)await screenshot('yaw-'+yaw);
   }
   await page.click('#palmDancer');
   await page.waitForFunction(()=>premiere.scene.palmAnchor&&premiere.scene.palmScan===1);
   assert.equal(await page.evaluate(()=>premiere.scene.snapshot.motions[0].transform.height),.15);
   await screenshot('palm');
   await page.click('#palmDancer');
   await page.waitForFunction(()=>!premiere.scene.palmAnchor&&premiere.scene.palmScan===1);
   // Desktop has no XR input sources. Supply a deterministic right-hand
   // sample at the ownership boundary and render the live recognizer's UI.
   await page.evaluate(joints=>{
    const s=premiere.scene,place=s.placeActor.bind(s);
    s.placeActor=(state,actor,frame,dt)=>place(state,actor,frame,dt,{joints});
   },makeRightHand({origin:[.14,1.38,3.78]}));
   await page.waitForFunction(()=>premiere.scene.snapshot.telekinesis?.strength===1);
   await screenshot('ring');
  }
  await page.evaluate(()=>premiere.scene.command({action:'exit'}));
  await page.waitForFunction(()=>!premiere.scene);
 }
 await page.goto(origin+'/ar/xr/editor/?show='+id+'#token='+token);
 await page.waitForFunction(()=>window.showEditor?.ready&&showEditor.session?.renderer.stage?.primed,null,{timeout:90000});
 assert.equal(await page.evaluate(()=>showEditor.show.stage.id),id);
 await screenshot('editor');
 return rows;
},{width:1680,height:1400});
