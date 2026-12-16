'use strict';
const fs=require('node:fs'),path=require('node:path');
const device=process.argv.includes('--pico');
async function capture(page,out){
 await page.waitForFunction(()=>typeof window.runProbe==='function');
 const {report,images}=await page.evaluate(device=>window.runProbe({device}),device);
 fs.mkdirSync(out,{recursive:true});
 fs.writeFileSync(path.join(out,'optics.json'),JSON.stringify(report,null,2)+'\n');
 for(const [k,png] of Object.entries(images))fs.writeFileSync(path.join(out,k+'.png'),Buffer.from(png,'base64'));
 console.log(out,report);
}
const run=device?require('./pico.cjs').pico('http://localhost:18768/v2/probe.html?n0=1',({page,output})=>capture(page,output)):
 require('../studio-test.cjs').run('v2-n0-optics',async({page,origin,out})=>{
  await page.goto(origin+'/v2/probe.html');
  await capture(page,out);
 });
run.catch(e=>{console.error(e);process.exitCode=1});
