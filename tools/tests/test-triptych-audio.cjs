'use strict';
require('./triptych-tools.cjs');
const {run}=require('./show-browser.cjs');
const assert=require('node:assert/strict');

async function mix(id){
 const rate=48000,ctx=new OfflineAudioContext(2,rate,rate);
 const {ProgrammeReader}=await import('./premiere/programme-track.js');
 const root=new URL('../content/stages/'+id+'/',location.href);
 const {audio,shortForm:line}=await (await fetch(new URL('show.json',root))).json();
 const read=async name=>ctx.decodeAudioData(await (await fetch(new URL('audio/'+name,root))).arrayBuffer());
 const ir=await read(audio.ir);
 const formats={};
 for(const ext of ['ogg','m4a']){
  const main=await read(audio.main+'.'+ext);
  const stings=[];
  for(const name of audio.stingers){
   const clip=await read(name+'.'+ext);
   stings.push([clip.numberOfChannels,clip.length]);
  }
  const reader=new ProgrammeReader({main:{buffer:main}},line,{offsetSec:0,fit:'loop'});
  let maxError=0,maxStep=0,minRms=Infinity;
  // Compare both channels against the two authored takes, including the pickup
  // across a streaming block boundary. Cover five complete A/B cycles.
  for(let turn=1;turn<=10;turn++){
   const boundary=(6+turn*10)*rate;
   const head=(turn%2?18:6)*rate,tail=(turn%2?16:28)*rate;
   let energy=0;
   for(const [start,end] of [[-24000,-4800],[-4800,24000]]){
    const block=ctx.createBuffer(2,end-start,rate);
    await reader.render(block,boundary+start,new AbortController().signal);
    for(let channel=0;channel<2;channel++){
     const source=main.getChannelData(channel),out=block.getChannelData(channel);
     for(let i=start;i<end;i++){
      const v=out[i-start],w=Math.min(1,Math.max(0,1+i/(.38*rate)));
      const weight=Math.sin(w*Math.PI*.5)**2;
      const target=i>=0?source[head+i]:source[tail+i]*(1-weight)+source[head+i]*weight;
      maxError=Math.max(maxError,Math.abs(v-target));
      if(i===0)maxStep=Math.max(maxStep,Math.abs(v-out[-start-1]));
      energy+=v*v;
     }
    }
   }
   minRms=Math.min(minRms,Math.sqrt(energy/(2*rate)));
  }
  formats[ext]={samples:main.length,channels:main.numberOfChannels,stings,maxStep,maxError,minRms};
 }
 return {ir:ir.length,formats};
}

process.env.SHOW_TEST_GROUP='triptych';
run('audio-joins',async({static:offline,page,save})=>{
 await page.goto(offline+'/ar/xr/premiere.html?profile=v2&motion=reduced');
 await page.waitForFunction(()=>window.premiere?.preflight);
 const result={};
 for(const id of ['snowfield-sunrise','steppe-horizon','dunhuang-grotto']){
  const recording=result[id]=await page.evaluate(mix,id);
  save('measured',result);
  assert.equal(recording.ir,Math.round(48000*({'snowfield-sunrise':.45,'steppe-horizon':.77,'dunhuang-grotto':1.8})[id]));
  for(const [ext,r] of Object.entries(recording.formats)){
   assert.equal(r.channels,2);
   assert.ok(r.samples>=28*48000&&r.samples<28*48000+1500,id+' '+ext+' length '+r.samples);
   assert.equal(r.stings.length,8);
   assert.ok(r.stings.every(([channels,length])=>channels===1&&length>=.6*48000&&length<=1.5*48000));
   assert.ok(Number.isFinite(r.maxError)&&r.maxError<1e-6,id+' '+ext+' mix '+r.maxError);
   assert.ok(r.maxStep<.04&&r.minRms>.004,id+' '+ext+' boundary '+r.maxStep);
  }
 }
 return result;
}).catch(e=>{console.error(e);process.exitCode=1;});
