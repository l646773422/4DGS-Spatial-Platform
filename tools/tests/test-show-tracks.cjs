'use strict';
const {run}=require('./show-browser.cjs');
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');

run('upgrade-tracks',async({page,origin,wifi,token,ranges})=>{
 const show=await (await fetch(origin+'/api/shows/prism-nova')).json();
 show.id='three-tracks';show.opening={enabled:true};
 delete show.audio.source;
 const write=(path,method,body,headers)=>fetch(origin+'/api/'+path,{
  method,body,headers:{...headers,Authorization:'Bearer '+token}
 });
 const ids=[];
 for(const [slot,hz,seconds] of [['introTrack',150,20],['transitionCue',750,1],['mainTrack',310,28]]){
  const pcm=Buffer.alloc(seconds*192000);
  for(let i=0;i<pcm.length;i+=4){
   const n=Math.round(4800*Math.sin(2*Math.PI*hz*i/192000));
   pcm.writeInt16LE(n,i);pcm.writeInt16LE(-n,i+2);
  }
  const meta={sampleRate:48000,channels:2,bpm:120,durationSec:seconds,originalName:slot+'.wav',firstDownbeatSec:0,
   bytes:pcm.length,sha256:createHash('sha256').update(pcm).digest('hex')};
  const response=await write('local-media/audio','POST',pcm,{'X-Track-Meta':encodeURIComponent(JSON.stringify(meta))});
  assert.ok(response.ok);
  const {id}=await response.json();
  ids.push(id);show.audio[slot]={kind:'local-media',mediaId:id};
 }
 const save=body=>write('shows/'+show.id,'PUT',JSON.stringify(body),{'If-None-Match':'*'});
 const bad=structuredClone(show);bad.audio.introTrack.mediaId='missing';
 assert.equal((await save(bad)).status,400);
 const saved=await save(show);
 assert.ok(saved.ok,await saved.text());
 await page.goto(wifi+'/ar/xr/premiere.html?profile=v2&show='+show.id);
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.time>.05);
 const report=await page.evaluate(async()=>{
  const {scene,audio}=premiere,d=scene.director,stream=audio.track.windows;
  function sample(t){
   const i=Math.floor(t/8),buffer=stream.blocks.get(i);
   const start=Math.round((t-i*8)*48000);
   const l=buffer.getChannelData(0),r=buffer.getChannelData(1);
   let count=0,error=0;
   for(let k=start+1;k<start+9600;k++){
    if(l[k-1]<=0&&l[k]>0)count++;
    error=Math.max(error,Math.abs(l[k]+r[k]));
   }
   return {t,hz:count*5,error,windows:stream.blocks.size};
  }
  const {awakenAtSec,transitionSec}=scene.snapshot.line;
  const poses=[1,12.7].map(sample);
  for(const t of [transitionSec+.24,awakenAtSec+.2,24.25,3.1,awakenAtSec+2.9,33.1]){
   d.seek(t);
   const i=Math.floor(t/8),start=performance.now();
   while(!stream.blocks.has(i)||d.clock.time<t+.1){
    if(performance.now()-start>6000)throw Error('PCM seek stalled '+t);
    await new Promise(requestAnimationFrame);
   }
   poses.push(sample(t));
  }
  return {poses,custom:!audio.chime,peak:audio.ledger.peak};
 });
 assert.deepEqual(report.poses.map(sample=>sample.hz),[150,150,750,310,310,150,310,310]);
 assert.ok(report.custom&&report.poses.every(sample=>!sample.error&&sample.windows<=2));
 assert.ok(report.peak<24*1024**2);
 for(const id of ids)assert.ok(ranges.some(r=>r.path.endsWith('/'+id+'/track.pcm')));
 const pieces=ranges.map(r=>{
  const [,lo,hi]=/^bytes (\d+)-(\d+)\//.exec(r.range);
  assert.ok(r.status===206&&/^"[^"]+"$/.test(r.etag));
  return +hi-lo+1;
 });
 report.largestRead=Math.max(...pieces);
 assert.ok(report.largestRead<=96000);
 return report;
}).catch(error=>{console.error(error);process.exitCode=1;});
