'use strict';
require('./triptych-tools.cjs');
const {run}=require('./show-browser.cjs');
const assert=require('node:assert/strict');

const natural=['snowfield-sunrise','steppe-horizon','dunhuang-grotto'];
const drafts=['opening-antigravity','latin-neon-arena'];
const sizes=[[320,687],[390,844],[768,1024],[1024,768],[1280,720],[1440,900],[1920,1080]];
process.env.SHOW_TEST_GROUP='triptych';
run('foyer',async({origin,static:offline,wifi,token,page,file,save,frame})=>{
 const media=[];
 page.on('request',request=>{
  const path=new URL(request.url()).pathname;
  if(/\.(glb|hdr|gsseq|ftc|ogg|m4a|pcm|wav)$/.test(path))media.push([request.method(),path]);
 });
 const view=async(url,query,number)=>{
  await page.goto(url+'/ar/xr/premiere.html?profile=v2&motion=reduced'+query);
  await page.waitForFunction(()=>window.premiere?.preflight);
  await page.evaluate(()=>Promise.all(Array.from(document.images,img=>img.decode())));
  assert.equal(await page.locator('#pickLatin').isVisible(),false);
  const ids=await page.locator('#venues .programme').evaluateAll(rows=>rows.map(r=>r.dataset.show));
  assert.equal(ids.length,number);
  assert.equal(new Set(ids).size,number);
  assert.ok(natural.every(id=>ids.includes(id)));
  return ids;
 };
 const builtins=await view(offline,'&show=snowfield-sunrise',8);
 const layouts=[];
 for(const [width,height] of sizes){
  await page.setViewportSize({width,height});await frame(3);
  const report=await page.evaluate(()=>{
   const foyer=document.querySelector('#foyer'),grid=document.querySelector('#venues');
   const rows=Array.from(grid.querySelectorAll('button'));
   const rect=el=>el.getBoundingClientRect();
   const clipped=el=>rect(el).right>innerWidth+.5||rect(el).left<-.5;
   const outside=Array.from(document.querySelectorAll('header,nav a,nav button,section,#castBar>*:not([hidden]),.programme'))
    .filter(clipped).map(el=>el.id||el.className||el.tagName);
   return {width:innerWidth,height:innerHeight,total:foyer.clientHeight,columns:getComputedStyle(grid).gridTemplateColumns.split(' ').length,
    outside,hidden:grid.scrollHeight-grid.clientHeight,titleClip:rows.filter(btn=>{
     const label=btn.querySelector('span');return label.scrollWidth>label.clientWidth+1;
    }).map(btn=>btn.dataset.show),narrow:rect(document.querySelector('.brand')).right>rect(document.querySelector('nav')).left};
  });
  layouts.push(report);save('layouts',layouts);
  await page.screenshot({path:file('static-'+width+'.png'),fullPage:true});
  assert.deepEqual(report.outside,[]);assert.equal(report.narrow,false);
  assert.ok(report.hidden<=1,'cropped grid '+width);
  assert.deepEqual(report.titleClip,[]);
  if(width>850)assert.ok(report.total<=height,'scroll required at '+width);
  assert.equal(report.columns,width<=850?2:4);
  assert.equal(await page.getByRole('button',{name:'声音'}).count(),1);
 }
 for(const id of builtins){
  await page.click('[data-show="'+id+'"].programme');
  await page.waitForFunction(id=>premiere.preflight?.showId===id,id);
  assert.equal(await page.locator('#venues [aria-pressed=true]').getAttribute('data-show'),id);
  assert.match(await page.locator('#art img.selected').getAttribute('src'),new RegExp('/'+id+'\\.jpg$'));
 }
 for(const id of drafts){
  const source=id===drafts[0]?builtins[0]:'neon-arena';
  const draft=await (await fetch(origin+'/api/shows/'+source)).json();
  draft.id=id;draft.title=id===drafts[0]?'序章演示':'拉丁独舞';
  const res=await fetch(origin+'/api/shows/'+id,{method:'PUT',body:JSON.stringify(draft),
   headers:{Authorization:'Bearer '+token,'If-None-Match':'*'}});
  assert.ok(res.ok,await res.text());
 }
 const curated=await view(wifi,'',6);
 assert.deepEqual(curated,[builtins[0],...drafts,...natural]);
 await page.screenshot({path:file('curated.png')});
 const all=await view(origin,'&all=1',10);
 assert.deepEqual(new Set(all),new Set([...builtins,...drafts]));
 await page.screenshot({path:file('all.png')});
 assert.deepEqual(await view(wifi,'&show=cyber-observatory',10),all);
 assert.ok(media.length>=builtins.length);
 for(const request of media)assert.deepEqual(request,['HEAD','/ar/content/id01/model.ftc']);
 return {builtins,curated,all,layouts};
}).catch(e=>{console.error(e);process.exitCode=1;});
