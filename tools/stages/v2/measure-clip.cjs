const {run}=require('../studio-test.cjs');
run('v2-clip',async({page,origin,save})=>{
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2');
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.time>.12);
 const measurements=await page.evaluate(async()=>{
  const {scene,session}=premiere,out=[];
  scene.director.playing=false;
  const wait=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  const u=session.renderer.stage.box.grounding.uniforms;
  for(let i=0;i<=40;i++){
   const t=6+i/4;scene.director.seek(t);
   for(let k=0;k<9;k++)await wait();
   out.push([t,...Array.from(u.uContactBody.value).slice(0,2).map(v=>+v.toFixed(3))]);
  }
  return out;
 });
 save('body',measurements);console.log(JSON.stringify(measurements));
},{viewport:{width:960,height:540}}).catch(e=>{console.error(e);process.exitCode=1});
