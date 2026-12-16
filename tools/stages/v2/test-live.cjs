'use strict';
const {pico}=require('./pico.cjs'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
pico('http://localhost:18768/v2/probe.html?live=1',async({page,output,wake})=>{
 const records=[];
 const matrix=process.argv.includes('--matrix');
 const modes=matrix?[
  {solo:true,path:'direct',reflection:false,depth:false},
  {solo:true,path:'float',reflection:false,depth:false},
  {solo:true,path:'float',reflection:true,depth:false},
  {solo:true,path:'float',reflection:true,depth:true}
 ]:[{solo:true},{solo:false}];
 const selected=process.argv.find(x=>x.startsWith('--index='));
 for(const [index,options] of modes.entries()){
  if(selected&&index!==Number(selected.split('=')[1]))continue;
  wake();await page.reload();
  const result=await page.evaluate(async opts=>(await import('./optics.js')).record(document.querySelector('canvas'),null,opts),options);
  fs.writeFileSync(path.join(output,(matrix?'mode'+index:'live'+result.actors)+'.json'),JSON.stringify(result,null,2));
  console.log({...result,series:undefined,intervals:undefined});
  records.push(result);
 }
 assert.ok(records.length>0);
 for(const m of records){
  assert.ok(m.frames>100&&m.maxMs<1000,'Insufficient frames or interrupted');
  assert.equal(m.glError,0);assert.equal(m.seen.length,10);
  assert.ok(m.memory<215*1048576);
  assert.ok(m.actualChanges/m.expectedChanges>.95,'Clip cadence');
 }
}).catch(e=>{console.error(e);process.exitCode=1;});
