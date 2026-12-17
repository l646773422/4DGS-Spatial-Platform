'use strict';
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');
const {packFrameToSog2}=require('../converters/pack-gs4d-gsseq-v2.cjs');
const {packFrameTo4dv1,mortonOrder}=require('../converters/pack-gs4d-gsseq-v4.cjs');

function generate(dir,version,codec,payload){
 const folder=path.join(dir,'clip-'+version);
 fs.mkdirSync(folder,{recursive:true});
 const start=4096,stride=Math.ceil(payload.length/8)*8;
 const frames=Array.from({length:6},(_,i)=>({offset:start+i*stride,byteLength:payload.length,sourceFrame:i}));
 const header=Buffer.alloc(start,32);
 header.write('GSEQ');header.writeUInt32LE(start-8,4);
 header.write(JSON.stringify({version,codec,fps:25,frames}),8);
 const file=fs.openSync(path.join(folder,'actor.gsseq'),'w');
 try{
  fs.writeSync(file,header);
  for(const frame of frames)fs.writeSync(file,payload,0,payload.length,frame.offset);
 }finally{fs.closeSync(file);}
}

run('show-sequences',async({page,root,origin,library,frame,ranges,token})=>{
 const dir=path.join(library,'local-media/sequences');
 const floats=(n,f)=>Float32Array.from({length:n},(_,i)=>f(i));
 const count=1536;
 const points={count,srcIdx:Uint32Array.from({length:count},(_,i)=>i),
  pos:floats(count*3,i=>Math.sin(i*.157)*(i%3===1?.8:.32)),
  logScale:floats(count*3,()=>-4),quat:floats(count*4,i=>+(i%4===0)),
  rgb:floats(count*3,i=>i%3===0?.91:.53),alpha:floats(count,()=>.85)};
 generate(dir,1,'ply',fs.readFileSync(path.join(root,'ar/content/objects/shiba/Shiba.ply')));
 generate(dir,2,'sog-quantized',packFrameToSog2(points,null));
 generate(dir,4,'chunk-4dv',packFrameTo4dv1(points,mortonOrder(points.pos,count,{}),null,0));
 const anchor=path.join(root,'dist/I3DV_Anchor_690_v3.gsseq');
 const folder=path.join(dir,'clip-3');
 fs.mkdirSync(folder);
 fs.copyFileSync(anchor,path.join(folder,'actor.gsseq'));
 execFileSync(process.env.PYTHON||'python',['tools/stages/v2/pack-v5.py',anchor,dir,'clip-5'],{cwd:root});
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2');
 await page.waitForFunction(async()=>(await (await fetch('/api/local-media')).json()).sequences.length===5);
 await page.click('#enter');
 await page.waitForFunction(()=>window.premiere?.scene?.snapshot?.clock.time>.12);
 await page.evaluate(()=>{premiere.scene.director.playing=false;premiere.scene.director.seek(8);});
 const results=[];
 for(const version of [1,2,3,4,5]){
  await page.evaluate(async version=>{
   const scene=premiere.scene,show=structuredClone(scene.blueprint);
   show.cast[0].source={kind:'local-media',mediaId:'clip-'+version};
   await scene.applyBlueprint(show);
  },version);
  await frame(12);
  await page.waitForFunction(()=>{
   const actor=[...premiere.session.renderer.motions.values()][0];
   return actor.metrics.ready&&actor.metrics.drawnFrames>1&&actor.plySequence.inFlightDecodes.size===0;
  });
  const sample=await page.evaluate(()=>{
   const {session,scene}=premiere;
   const [actor]=session.renderer.motions.values();
   const {reader,version,codec}=actor.plySequence.sequence;
   return {version,codec,drawn:actor.metrics.drawnFrames,points:actor.metrics.points,
    ...reader.stats,gl:session.gl.getError(),tier:scene.lastChange,time:scene.director.clock.time,
    actors:session.renderer.motions.size,recoveries:actor.metrics.recoveries};
  });
  assert.equal(sample.version,version);assert.equal(sample.tier,'actor');assert.equal(sample.actors,1);
  assert.ok(sample.points>0&&sample.reads>2&&sample.largest<=8*1024*1024);
  assert.equal(sample.cancelled,0);assert.equal(sample.gl,0);assert.equal(sample.recoveries,0);assert.equal(sample.time,8);
  results.push(sample);
 }
 await page.mouse.move(125,160);
 assert.equal(await page.isVisible('#controls'),false);
 await page.keyboard.press('Escape');
 await page.waitForFunction(()=>!premiere.scene);
 await page.waitForSelector('#enter:enabled');
 await page.goto(origin+'/ar/xr/editor/#token='+token);
 await page.waitForFunction(()=>window.showEditor?.ready);
 await page.click('[data-select="actor-main"]');
 assert.equal(await page.locator('#inActorAsset option[value^="local/"]').count(),5);
 const before=await page.evaluate(()=>showEditor.session.scene.director.clock.time);
 await page.selectOption('#inActorAsset','local/clip-4');
 await page.waitForFunction(()=>{
  const [actor]=showEditor.session.renderer.motions.values();
  return showEditor.ready&&actor?.plySequence?.sequence.version===4&&actor.metrics.drawnFrames>1&&
   !actor.plySequence.inFlightDecodes.size;
 });
 assert.equal(await page.evaluate(()=>showEditor.show.cast[0].source.mediaId),'clip-4');
 await page.selectOption('#inActorAsset','catalog/id01');
 await page.waitForFunction(()=>showEditor.ready&&showEditor.session.scene.motions[0].entry.id==='id01');
 assert.equal(await page.evaluate(()=>showEditor.session.scene.director.clock.time),before);
 assert.equal(await page.evaluate(()=>showEditor.session.renderer.motions.size),1);
 assert.equal(await page.evaluate(()=>showEditor.session.gl.getError()),0);
 assert.ok(ranges.every(row=>row.status===206&&row.range&&row.etag));
 return {results,rangeRequests:ranges.length,editorRoundTrip:true};
}).catch(e=>{console.error(e);process.exitCode=1;});
