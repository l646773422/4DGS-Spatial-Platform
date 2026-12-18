// Render original actor-free covers using the production scene and camera.
const {locate}=require('../tests/triptych-tools.cjs');
const {run}=require('./studio-test.cjs');
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const {execFileSync}=require('node:child_process');
run('covers',async({page,open,frames,root,file,pixels,check,save})=>{
 const dir=process.env.STAGE_TOOLS_DIR||process.env.STAGE_TOOLS||locate('stage-tools');
 const bin=dir&&fs.readdirSync(dir).find(s=>s.startsWith('ffmpeg-'));
 const ff=process.env.FFMPEG??(bin?path.join(dir,bin,'bin/ffmpeg.exe'):'ffmpeg');
 const out=path.join(root,'ar/xr/review');
 fs.mkdirSync(out,{recursive:true});
 await open('stage=prism-nova&content=id01&path=float&tier=high&preview=1');
 await page.keyboard.press('h');
 const params={
  'prism-nova':[[0,1.56,4.38],[0,1.24,0],53,10.42],
  'celestial-pavilion':[[0,1.42,4.74],[0,1.29,0],48,7.4],
  'abyssal-aurora':[[0,1.41,4.54],[0,1.33,0],52,12.7],
  'cyber-observatory':[[0,1.53,4.28],[0,1.37,0],49,6.24],
  'neon-arena':[[0,1.16,4.72],[0,1.28,0],42,9.8],
  'snowfield-sunrise':[[0,1.55,4.2],[0,1.25,0],49,10.2],
  'steppe-horizon':[[0,1.55,4.2],[0,1.25,0],49,10.2],
  'dunhuang-grotto':[[0,1.55,4.2],[0,1.25,0],49,10.2]
 };
 const results={},requested=process.argv.slice(2);
 for(const id of requested)assert.ok(Object.hasOwn(params,id),'Unknown stage '+id);
 for(const [id,setup] of Object.entries(params)){
  if(requested.length&&!requested.includes(id))continue;
  await page.evaluate(async([id,[pos,focus,fov,time]])=>{
   if(studio.diagnostics().stage?.id!==id)await studio.select(id);
   const s=studio.session.scene,d=s.director;
   d.playing=false;d.seek(time);d.reveal=d.target=1;
   s.display={phase:'hidden',progress:0,transition:null};
   const r=studio.rig;r.free();r.camera.position.fromArray(pos);r.focus.fromArray(focus);r.camera.fov=fov;
  },[id,setup]);
  await page.waitForFunction(id=>{
   const s=studio.diagnostics().stage;
   return s?.ready&&s.id===id;
  },id);
  await frames(8);await check();
  assert.equal(await page.evaluate(()=>studio.session.renderer.motionFrames.length),0);
  await pixels(id);
  results[id]=await page.evaluate(()=>studio.diagnostics());
  const cover=path.join(out,id+'.jpg');
  for(let q=2;q<=12;q++){
   execFileSync(ff,['-nostdin','-v','error','-y','-i',file(id+'.png'),'-vf','scale=1600:-2:flags=lanczos',
    '-q:v',String(q),'-frames:v','1',cover],{windowsHide:true});
   if(fs.statSync(cover).size<=200000)break;
  }
  assert.ok(fs.statSync(cover).size<=200000,'Cover too large');
  console.log(id,results[id].stage.calls);
 }
 save('camera',results);
},{viewport:{width:1920,height:1080}}).catch(e=>{console.error(e);process.exitCode=1;});
