'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');

function delayedFiles(){
 const releases=new Map();
 window.releaseFile=key=>releases.get(key)();
 window.choose=({key,count,holdAt,bad,invalid})=>{
  const b=new Uint8Array(512+4144+count*20),v=new DataView(b.buffer);
  const put=(at,text)=>b.set(new TextEncoder().encode(text),at);
  const header=JSON.stringify({version:2,codec:'sog-quantized',name:'private clip',fps:25,
   frames:[{offset:512,byteLength:b.length-512,points:count}]});
  put(0,invalid?'BAD!':'GSEQ');v.setUint32(4,header.length,true);put(8,header);
  put(512,'SOG2');v.setUint32(516,count,true);b[525]=bad?2:0;
  const file=new File([b],'same-private-name.gsseq',{lastModified:123});
  const slice=file.slice.bind(file);
  file.slice=(start,end)=>{
   const blob=slice(start,end);
   if(start!==holdAt)return blob;
   return {async arrayBuffer(){
    await new Promise(resolve=>releases.set(key,resolve));return blob.arrayBuffer();
   }};
  };
  const input=document.getElementById('localSeqInput');
  input.onchange({target:{files:[file],value:''}});
 };
 window.isWaiting=key=>releases.has(key);
}

run('premiere-selection',async({origin,page,frame})=>{
 await page.addInitScript(mockXR);
 await page.addInitScript(delayedFiles);
 await page.addInitScript(()=>{
  const fetchNow=window.fetch;
  let once=true;
  window.fetch=async(url,options)=>{
   if(window.mediaOffline&&String(url).endsWith('/api/local-media'))throw TypeError('network offline');
   if(once&&String(url).includes('/api/shows/celestial-pavilion')){
    once=false;await new Promise(resolve=>window.releaseLibrary=resolve);
   }
   return fetchNow(url,options);
  };
 });
 await page.goto(origin+'/ar/xr/premiere.html?show=celestial-pavilion&all=1');
 await page.waitForFunction(()=>window.releaseLibrary&&window.premiere&&!document.querySelector('#desktop').hidden);
 const locks=()=>page.evaluate(()=>['enter','vrOnly','desktop','retryLight'].map(id=>document.getElementById(id).disabled));
 const blocked=async()=>{
  assert.deepEqual(await locks(),[true,true,true,true]);
  await page.evaluate(()=>document.getElementById('enter').dispatchEvent(new MouseEvent('click')));
  assert.equal(await page.evaluate(()=>fakeXR.requests.length),0);
 };
 await blocked();
 await page.evaluate(()=>releaseLibrary());
 const status=async(name,count)=>page.waitForFunction(([name,count])=>document.getElementById('castPreflight').dataset.status===name&&
  (!count||premiere.preflight.result.metrics?.peakPoints===count),[name,count]);
 await status('ok');
 await page.evaluate(()=>{
  const select=document.getElementById('castSelect');
  select.add(new Option('offline clip','seq:offline'));
  select.value='seq:offline';select.onchange();
  window.mediaOffline=true;
 });
 await status('error');
 await page.locator('#castPreflight button').click();await status('unknown');await blocked();
 assert.equal(await page.inputValue('#castSelect'),'seq:offline');
 await page.evaluate(()=>window.mediaOffline=false);
 await page.locator('#castPreflight button').click();await status('error');
 assert.equal(await page.inputValue('#castSelect'),'seq:offline');
 const choose=async(key,count,opts={})=>{
  await page.evaluate(arg=>choose(arg),{key,count,...opts});
  if(opts.holdAt!=null)await page.waitForFunction(key=>isWaiting(key),key);
 };
 await choose('a',2,{bad:true});await status('error');
 await blocked();
 await choose('b',3,{holdAt:512});await status('checking');await blocked();
 await page.evaluate(()=>releaseFile('b'));await status('ok',3);
 const digest=()=>page.evaluate(()=>premiere.preflight.selection.mediaDigest);
 const firstDigest=await digest();
 assert.match(firstDigest,/^sample:[a-f0-9]{20}$/);
 await choose('c',4,{holdAt:0,bad:true});await blocked();
 await choose('d',5);await status('ok',5);
 assert.notEqual(await digest(),firstDigest);
 await page.evaluate(()=>releaseFile('c'));await frame(4);await status('ok',5);
 await choose('e',6,{holdAt:512});await blocked();
 await choose('f',7,{bad:true});await status('error');
 await page.evaluate(()=>releaseFile('e'));await frame(4);await status('error');await blocked();
 await choose('g',8);await status('ok',8);
 await choose('invalid',1,{invalid:true});await status('ok',8);
 assert.equal(await page.inputValue('#castSelect'),'file');
 assert.equal(await page.isEnabled('#enter'),true);
 await page.locator('#dismissNotice').focus();await page.keyboard.press('Enter');
 assert.equal(await page.isVisible('#notice'),false);
 await choose('old',9,{holdAt:0});
 await page.click('#venues [data-show="prism-nova"]');await status('ok');
 await page.evaluate(()=>releaseFile('old'));await frame(4);
 assert.equal(await page.inputValue('#castSelect'),'');
 assert.equal(await page.evaluate(()=>premiere.preflight.result.metrics.codec),'ftc');
 await page.click('#venues [data-show="celestial-pavilion"]');await status('ok',8);
 await page.selectOption('#castSelect','cat:id01');
 await page.waitForFunction(()=>premiere.preflight?.result?.metrics?.codec==='ftc');
 await page.evaluate(()=>{
  const b=document.getElementById('enter'),start=b.onclick,unlock=premiere.audio.unlock.bind(premiere.audio);
  fakeXR.delay=100;window.privileged=[];
  premiere.audio.unlock=()=>{privileged.push('audio');return unlock();};
  b.onclick=e=>{
   start(e);
   privileged.push(fakeXR.requests[0]?.activated?'activated':'late');
  };
 });
 await page.click('#enter');
 assert.deepEqual(await page.evaluate(()=>privileged),['audio','activated']);
 for(const id of ['castSelect','localSeqInput','pickLocalSeq'])assert.ok(await page.isDisabled('#'+id));
 await page.evaluate(()=>choose({count:10}));
 await page.waitForFunction(()=>premiere.scene?.canPerform,null,{timeout:60000});
 assert.equal(await page.evaluate(()=>premiere.scene.motions[0].entry.id),'id01');
 await page.evaluate(()=>premiere.host.stop('user-exit'));
 await page.waitForFunction(()=>!document.getElementById('enter').disabled);
 return {generation:await page.evaluate(()=>premiere.preflight.generation),activation:true};
});
