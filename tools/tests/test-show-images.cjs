'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');

run('upgrade-images',async({page,origin,wifi,token,screenshot,frame,requests})=>{
 await page.goto(origin+'/api/local-media');
 const test=await page.evaluate(async token=>{
  const {ShowApi}=await import('/ar/xr/editor/api.js');
  const {prepareImage}=await import('/ar/xr/editor/image-prep.js');
  const {validateShowBlueprint}=await import('/ar/xr/show-blueprint.js');
  location.hash='token='+token;
  const api=await new ShowApi().open();
  const pictures=[];
  for(const name of ['夜航','定妆','题字','剧照']){
   const c=document.createElement('canvas');
   const wide=name!=='定妆';
   c.width=wide?2400:1200;c.height=wide?1020:1800;
   const ctx=c.getContext('2d');
   if(name==='夜航'||name==='题字'){
    ctx.fillStyle=name==='夜航'?'#ffffff':'#fdd68e';ctx.textAlign='center';
    ctx.font='bold 800px KaiTi,serif';
    ctx.fillText(name==='夜航'?name:'水月',1200,792,2180);
   }else{
    const wash=ctx.createLinearGradient(0,0,c.width,c.height);
    wash.addColorStop(0,'#092151');wash.addColorStop(1,'#ec6160');ctx.fillStyle=wash;
    ctx.fillRect(0,0,c.width,c.height);
    ctx.translate(c.width/2,c.height*.47);
    ctx.fillStyle='#f9d382';ctx.beginPath();ctx.arc(0,0,414,0,2*Math.PI);ctx.fill();
    ctx.fillStyle='#7d3157';ctx.beginPath();ctx.arc(132,-55,380,0,2*Math.PI);ctx.fill();
    for(let i=0;i<15;i++){
     ctx.strokeStyle='#f89';ctx.lineWidth=10;ctx.beginPath();ctx.moveTo(-1200,i*39);
     ctx.bezierCurveTo(-570,945+i*14,230,-222+i*24,1200,130+i*42);ctx.stroke();
    }
   }
   const type=name==='剧照'?'image/jpeg':'image/png';
   const blob=await new Promise(r=>c.toBlob(r,type));
   const file=new File([blob],name+(type==='image/png'?'.png':'.jpg'),{type});
   pictures.push((await api.uploadImage(await prepareImage(file))).data);
  }
  await api.media();
  const {show}=await api.library.get('celestial-pavilion');
  show.id='image-proof';show.title='夜航';
  const [logo,portrait,signature,still]=pictures.map(v=>v.id);
  show.opening={enabled:true,title:'月下',subtitle:'光落入水，舟已启程',logo,
   pages:[{title:'月影',body:'侧灯初亮',image:still},{title:'回响',body:'月光越过水面',image:portrait}],
   artist:{name:'水月',portrait,signature,tags:['现代舞','水袖'],radar:[37,62,44,89,63]}};
  const errors=validateShowBlueprint(show,{...api.catalog,images:[]}).errors.map(e=>e.pointer);
  const valid=validateShowBlueprint(show,api.catalog);
  if(valid.errors.length)throw Error(JSON.stringify(valid.errors));
  await api.save(show);
  return {pictures,errors,id:show.id};
 },token);
 assert.deepEqual(test.errors,['/opening/logo','/opening/artist/portrait','/opening/artist/signature',
  '/opening/pages/0/image','/opening/pages/1/image']);
 for(const image of test.pictures){
  assert.equal(Math.max(image.width,image.height),1024);
  assert.ok(image.bytes<=2097152);
  const file=wifi+'/ar/content/local-media/images/'+image.id+'/image.png';
  const head=await fetch(file,{method:'HEAD'});
  assert.equal(head.status,200);assert.equal(head.headers.get('etag'),'"'+image.sha256+'"');
  const res=await fetch(file,{headers:{Range:'bytes=0-7'}});
  assert.equal(res.status,206);assert.equal(Buffer.from(await res.arrayBuffer()).toString('hex'),'89504e470d0a1a0a');
 }
 const post=async(origin,auth)=>fetch(origin+'/api/local-media/images',{method:'POST',headers:auth?{Authorization:'Bearer '+token}:{},body:'no'});
 assert.equal((await post(wifi,true)).status,405);
 assert.equal((await post(origin,false)).status,403);
 await page.goto(wifi+'/ar/xr/premiere.html?profile=v2&show='+test.id);
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.time>.05,null,{timeout:45000});
 const seek=async t=>{
  await page.evaluate(t=>{const d=premiere.scene.director;d.playing=false;d.seek(t);},t);
  await frame(7);
  assert.equal(await page.evaluate(()=>premiere.session.gl.getError()),0);
 };
 await seek(5.18);await screenshot('spread');
 await seek(7.14);await screenshot('profile');
 await seek(11.7);await screenshot('logo');
 assert.equal(requests.filter(s=>s.endsWith('/image.png')).length,4);
 const stats=await page.evaluate(async()=>{
  const scene=premiere.scene,s=scene.snapshot;
  const {sampleTitle}=await import('/ar/xr/objects/stage/intro-type.js');
  const config=s.opening.config;
  const art=s.artwork,logo=art.get(config.logo);
  const canvas=document.createElement('canvas');
  canvas.width=logo.width;canvas.height=logo.height;
  const ctx=canvas.getContext('2d');
  ctx.drawImage(logo,0,0);
  const alpha=ctx.getImageData(0,0,1,1).data[3];
  const shape=sampleTitle(config).count,type=sampleTitle({...config,logo:null}).count;
  const before=scene.blueprint;
  await scene.applyBlueprint({...before,title:'新标题'});
  const reused=scene.artwork===art;
  await scene.applyBlueprint({...before,opening:{...before.opening,enabled:false}});
  return {shape,type,alpha,reused,released:logo.width===0,before:art.size,after:scene.artwork.size};
 });
 assert.notEqual(stats.shape,stats.type);assert.ok(stats.shape>1000);assert.equal(stats.alpha,0);
 assert.ok(stats.released&&stats.reused&&stats.before===4&&stats.after===2);
 await seek(1.67);await screenshot('sign');
 const cleanup=await page.evaluate(async()=>{
  const s=premiere.scene,images=[...s.artwork.values()];
  await s.applyBlueprint({...s.blueprint,opening:{enabled:false}});
  return {closed:images.filter(v=>!v.width).length,images:s.artwork.size,lost:premiere.session.gl.isContextLost()};
 });
 assert.deepEqual(cleanup,{closed:2,images:0,lost:false});
 await seek(1.67);await screenshot('fallback');
 return {...test,stats,cleanup,pcUnauthorized:403,wifiPost:405};
},{width:1366,height:768}).catch(e=>{console.error(e);process.exitCode=1;});
