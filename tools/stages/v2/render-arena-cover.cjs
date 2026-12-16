// Render the product thumbnail directly from the offline theatre. Only
// --write publishes the selected frame. Contact frames stay under test-results.
const {run}=require('../../tests/show-browser.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
run('upgrade-cover',async({page,origin,file,root,frame})=>{
 const target=path.join(root,'ar/xr/review/neon-arena.jpg');
 if(!fs.existsSync(target))await page.route('**/review/neon-arena.jpg',route=>route.fulfill({status:204}));
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&show=neon-arena');
 await page.click('#enter');
 await page.waitForFunction(()=>{
  const alert=document.querySelector('#notice').textContent;
  if(alert&&!document.querySelector('#enter').disabled&&!premiere.scene)throw Error(alert);
  return premiere.scene?.snapshot?.clock.time>.05;
 });
 const times=process.argv.includes('--write')?[Number(process.argv.at(-1))]:[6.7,8.27,12.84,16.82,18.05,18.67,20.34,24.71];
 const frames=[];
 for(const time of times){
  await page.evaluate(t=>{
   premiere.scene.director.playing=false;premiere.scene.director.seek(t);
  },time);
  await frame(9);
  const {encoded,error,stage,shown}=await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>{
   const source=document.getElementById('output');
   const canvas=document.createElement('canvas');
   canvas.width=1280;canvas.height=720;
   canvas.getContext('2d').drawImage(source,0,0,canvas.width,canvas.height);
   let quality=.935,encoded;
   do{encoded=canvas.toDataURL('image/jpeg',quality).split(',')[1];quality-=.035;}while(encoded.length>335000&&quality>.5);
   resolve({encoded,error:premiere.session.gl.getError(),stage:premiere.scene.blueprint.stage.id,shown:premiere.scene.snapshot.clock.time});
  })));
  const data=Buffer.from(encoded,'base64');
  assert.equal(stage,'neon-arena');assert.ok(Math.abs(shown-time)<.01);assert.equal(error,0);
  assert.ok(data.length>24000&&data.length<=250*1024);
  fs.writeFileSync(file(time+'.jpg'),data);
  if(process.argv.includes('--write'))fs.writeFileSync(target,data);
  frames.push({time,bytes:data.length});
 }
 return frames;
},{width:1440,height:810}).catch(error=>{console.error(error);process.exitCode=1;});
