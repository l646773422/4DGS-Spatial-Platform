'use strict';
const fs=require('node:fs'),path=require('node:path');
const {promisify}=require('node:util');
const exec=promisify(require('node:child_process').execFile);
// Prefer the user's selected/project dependency. This workstation also ships
// a local Playwright installation with the runtime, usable entirely offline.
if(!process.env.PLAYWRIGHT_MODULE){
 const bundled=path.join(require('node:os').homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
 try{require.resolve('playwright');}
 catch{
  if(!fs.existsSync(path.join(bundled,'package.json')))throw Error('Install Playwright or set PLAYWRIGHT_MODULE to the local package directory.');
  process.env.PLAYWRIGHT_MODULE=bundled;
 }
}
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {endpoint}=require('./pico.cjs');

const standard='stage=prism-nova&showcase=1&preview=1&intro=wormhole-full&mode=auto&motion=normal&content=id01&tier=lite&path=direct&soak=1';
function profile(env){
 const quality=env.XR_SOAK_TIER??'lite',mode=env.XR_SOAK_PATH??'direct';
 if(!['high','lite'].includes(quality)||!['float','direct'].includes(mode))throw Error('Choose high/lite and direct/float');
 return standard.replace('tier=lite','tier='+quality).replace('path=direct','path='+mode);
}
const isLoopback=url=>url.protocol==='http:'&&['127.0.0.1','localhost'].includes(url.hostname)&&
 !url.password&&!url.username&&!url.hash;

function candidate(href,query,port='18768'){
 try{
  const url=new URL(href);
  const expected=new URLSearchParams(query);
  expected.sort();url.searchParams.sort();
  return isLoopback(url)&&url.port===port&&url.pathname==='/ar/xr/'&&
   url.searchParams.toString()===expected.toString()&&url.searchParams.get('soak')==='1';
 }catch{return false;}
}

// An explicit device serial is optional. Store the battery reading and OS
// thermal status only. Neither of these is a GPU junction temperature.
function thermal(out,serial){
 if(!serial)return ()=>{};
 const read=async service=>(await exec('adb',['-s',serial,'shell','dumpsys',service],
  {windowsHide:true,timeout:6500,maxBuffer:4*1024*1024})).stdout;
 const number=(text,re)=>text.match(re)?.[1]??null;
 async function log(){
  const row={utc:new Date().toISOString(),batteryC:null,thermalStatus:null};
  const result=await Promise.allSettled([read('battery'),read('thermalservice')]);
  const battery=number(result[0].value??'',/\btemperature:\s*(-?\d+)/i);
  const status=number(result[1].value??'',/Thermal Status:\s*(\d+)/i);
  if(battery!==null)row.batteryC=Number(battery)/10;
  if(status!==null)row.thermalStatus=Number(status);
  row.available=result.map(r=>r.status==='fulfilled');
  fs.appendFileSync(path.join(out,'thermal.ndjson'),JSON.stringify(row)+'\n');
 }
 let pending;
 const sample=()=>{pending=log().catch(e=>console.warn('Thermal sample failed',e.code));};
 sample();
 const interval=setInterval(sample,60000);
 return async()=>{clearInterval(interval);await pending;};
}

async function attach({name,record,root}){
 const query=profile(process.env);
 const url=new URL(process.env.XR_CDP||endpoint);
 if(!isLoopback(url)||url.pathname!=='/'||!url.port||url.search)throw Error('Set XR_CDP to a forwarded HTTP loopback port');
 const browser=await chromium.connectOverCDP(url.href,{timeout:10000,noDefaults:true});
 try{
  const pages=browser.contexts().flatMap(c=>c.pages()).filter(p=>candidate(p.url(),query));
  if(pages.length!==1)throw Error('Expected exactly one authorized showcase. Open http://localhost:18768/ar/xr/?'+query+' and enter immersive AR first.');
  const out=path.join(root,'test-results/stage-upgrade',name);
  fs.mkdirSync(out,{recursive:true});
  const stop=thermal(out,process.env.XR_ADB_SERIAL);
  try{
   // The browser-side preflight also requires an active native XRSession,
   // alpha-blend, two submitted eyes, a real layer and the PICO user agent.
   await record(pages[0],out,stop);
  }finally{await stop();}
 }finally{
  // Playwright's connectOverCDP client disconnects here. No tab navigation,
  // synthetic activation, session.end(), immersive screenshot or reload.
  await browser.close();
 }
}
module.exports={attach,candidate,profile,chromium};
