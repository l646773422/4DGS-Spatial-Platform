#!/usr/bin/env node
// Desktop-only SOG2 experiment. Run with --input <file.gsseq> --frames 9,110,130.
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {parseArgs}=require('node:util');
const {inflateSync}=require('node:zlib');
const {bootstrapDiffCI}=require('./bench-compare.cjs');
const {encodePng,compareRgba,buildDiffRgba}=require('../build/png-codec.cjs');

// At four repeats this workload left the desktop GPU idle long enough to change clocks between queries.
const defaults={width:4406,height:2040,fov:80,distance:2.5,pairs:9,samples:20,repeats:16};
const {values}=parseArgs({options:{help:{type:'boolean'},control:{type:'boolean'},...Object.fromEntries(
 [...Object.keys(defaults),'input','out','frames'].map(key=>[key,{type:'string'}]))}});
if(values.help){
 console.log('node tools/bench/bench-splat-prepass.cjs --input <SOG2.gsseq> --out <directory> --frames 9,110,130');
 console.log('Optional --control renders the production path on both sides. Stereo defaults',defaults);
 process.exit(0);
}
const selected=(values.frames??'9,110,130').split(',');
assert.ok(selected.every(s=>/^\d+$/.test(s)),'Use comma-separated zero-based frame indices');
const options={frames:selected.map(Number),control:!!values.control};
assert.equal(new Set(options.frames).size,options.frames.length,'Duplicate frame indices');
for(const [key,value] of Object.entries(defaults)){
 const n=Number(values[key]??value);
 assert.ok(n>0&&Number.isFinite(n)&&(key==='distance'||Number.isInteger(n)),'Invalid '+key);
 options[key]=n;
}
assert.ok(options.width%2===0&&options.fov<180&&options.frames.every(i=>Number.isInteger(i)&&i>=0));
const input=path.resolve(values.input??process.env.LATIN_GSSEQ??'dist/LatinSolo_Cropped_v2.gsseq');
process.env.STUDIO_OUT=path.resolve(values.out??path.join(__dirname,'../../test-results/bench/splat-prepass'));
const median=values=>{
 const a=values.slice().sort((a,b)=>a-b);
 return (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2;
};

function pixels(a,b){
 const {width,height}=options;
 assert.equal(a.length,width*height*4);assert.equal(b.length,a.length);
 const stats=compareRgba(a,b,width,height);
 const eyes=['left','right'].map(eye=>({eye,foreground:0,max:0,changed:0,over1:0}));
 for(let i=0;i<a.length;i+=4){
  const eye=eyes[(i/4)%width<width/2?0:1];
  if(a[i+3]||b[i+3])eye.foreground++;
  let delta=0;
  for(let j=i;j<i+4;j++)delta=Math.max(delta,Math.abs(a[j]-b[j]));
  if(delta)eye.changed++;
  if(delta>1)eye.over1++;
  eye.max=Math.max(eye.max,delta);
 }
 assert.ok(eyes.every(eye=>eye.foreground>0),'Empty eye');
 return {...stats,eyes,sha256:[a,b].map(bytes=>createHash('sha256').update(bytes).digest('hex'))};
}

function timings({runs,before,after}){
 const direct=runs.map(row=>median(row.direct.times)),prepass=runs.map(row=>median(row.prepass.times));
 const ci=bootstrapDiffCI(direct,prepass,{paired:true,iterations:10000});
 const reference=[median(before.times),median(after.times)];
 const driftPct=100*(reference[1]/reference[0]-1);
 const delta=median(prepass.map((t,i)=>t-direct[i]));
 return {direct,prepass,delta,ci,reference,driftPct};
}

async function main(){
 const {run}=require('../stages/studio-test.cjs');
 const hash=createHash('sha256');
 for await(const chunk of fs.createReadStream(input))hash.update(chunk);
 const source={file:path.basename(input),bytes:fs.statSync(input).size,sha256:hash.digest('hex')};
 await run('splat-prepass',async({page,browser,origin,save,file,out})=>{
  const results=[];
  await page.route('**/tools/bench/probe.html',route=>route.fulfill({
   contentType:'text/html',body:'<!doctype html><input type="file"><canvas></canvas>'}));
  for(const name of ['splat-prepass.js','splat-prepass-probe.js']){
   await page.route('**/tools/bench/'+name,route=>route.fulfill({
    contentType:'text/javascript',path:path.join(__dirname,name)}));
  }
  await page.exposeFunction('saveFrame',({a,b,...data})=>{
   const {index,points,shCoeffs}=data;
   const [base,candidate]=[a,b].map(s=>inflateSync(Buffer.from(s,'base64')));
   const error=pixels(base,candidate),timing=timings(data);
   for(const [name,rgba] of [['direct',base],[options.control?'control':'prepass',candidate],['diff16',buildDiffRgba(base,candidate,16)]]){
    fs.writeFileSync(file(index+'-'+name+'.png'),encodePng(rgba,options.width,options.height));
   }
   const {runs,before,after,...info}=data;
   results.push({...info,error,timing});
   save('frame-'+index,{...data,error,timing});
   const {baseMedian,candMedian,pctDelta}=timing.ci;
   console.log(JSON.stringify({index,points,shCoeffs,baseMedian,candMedian,pctDelta,
    max:error.eyes.map(e=>e.max),driftPct:timing.driftPct}));
  });
  await page.goto(origin+'/tools/bench/probe.html');
  await page.setInputFiles('input',input);
  await page.evaluate(async options=>(await import('./splat-prepass-probe.js')).runProbe(options),options);
  assert.equal(results.length,options.frames.length);
  save('summary',{source,chrome:browser.version(),options,results});
  console.log('Saved',out);
  for(const row of results){
   if(options.control)assert.ok(row.error.exact,'Non-deterministic control at frame '+row.index);
   assert.ok(row.error.eyes.every(eye=>eye.max<=1),'RGBA difference exceeds one code value at frame '+row.index);
   assert.ok(Math.abs(row.timing.driftPct)<=12,'Unstable GPU reference at frame '+row.index);
  }
 });
}

main().catch(error=>{console.error(error);process.exitCode=1;});
