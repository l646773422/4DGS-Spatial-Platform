'use strict';
const fs=require('node:fs'),path=require('node:path');
const device=process.argv.includes('--pico');
async function capture(page,out){
 await page.evaluate(async()=>{
  const {audioTest}=await import('/v2/audio-test.js');
  const b=document.createElement('button');document.body.prepend(b);
  b.textContent='测试音频';b.onclick=()=>{window.audioRun=audioTest();};
 });
 await page.getByRole('button',{name:'测试音频'}).click();
 const result=await page.evaluate(()=>window.audioRun);
 fs.mkdirSync(out,{recursive:true});
 fs.writeFileSync(path.join(out,'audio.json'),JSON.stringify(result,null,2)+'\n');
 console.log(out,result);
}
const run=device?require('./pico.cjs').pico('http://localhost:18768/v2/probe.html?audio=1',({page,output})=>capture(page,output)):
 require('../studio-test.cjs').run('v2-audio',async({page,origin,out})=>{
  await page.goto(origin+'/v2/probe.html');
  await capture(page,out);
 });
run.catch(e=>{console.error(e);process.exitCode=1});
