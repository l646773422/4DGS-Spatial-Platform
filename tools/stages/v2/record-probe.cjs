'use strict';
const fs=require('node:fs'),path=require('node:path');
const {run}=require('../studio-test.cjs');
const {execFileSync}=require('node:child_process');
run('v2-n0-recording',async({root,page,origin,save,file})=>{
 const tools=path.join(root,'dist/stage-tools');
 const bin=path.join(tools,fs.readdirSync(tools).find(x=>x.startsWith('ffmpeg-')),'bin');
 const raw=file('capture.webm'),mp4=file('graybox.mp4');
 fs.writeFileSync(raw,'');
 await page.exposeFunction('writeChunk',data=>fs.appendFileSync(raw,Buffer.from(data,'base64')));
 await page.goto(origin+'/v2/probe.html');
 const {png,report}=await page.evaluate(async()=>{
  const {record}=await import('./optics.js');
  return record(document.querySelector('canvas'),writeChunk);
 });
 fs.writeFileSync(file('stereo.png'),Buffer.from(png,'base64'));
 execFileSync(path.join(bin,'ffmpeg.exe'),['-v','error','-y','-i',raw,'-c:v','libx264','-crf','17','-pix_fmt','yuv420p','-c:a','aac','-b:a','160k','-movflags','+faststart',mp4]);
 const info=JSON.parse(execFileSync(path.join(bin,'ffprobe.exe'),['-v','error','-show_entries','stream=codec_name,codec_type,width,height,duration,channels,sample_rate,nb_frames','-of','json',mp4],{encoding:'utf8'}));
 if(!info.streams.some(x=>x.codec_type==='audio'&&Number(x.duration)>5.8)||!info.streams.some(x=>x.codec_type==='video'&&Number(x.nb_frames)>70))throw Error('Missing media track');
 const audio=execFileSync(path.join(bin,'ffmpeg.exe'),['-v','error','-i',mp4,'-vn','-f','f32le','-ac','1','pipe:1'],{maxBuffer:8*1024*1024});
 const mono=new Float32Array(audio.buffer,audio.byteOffset,audio.length/4);
 report.rms=Math.sqrt(mono.reduce((n,v)=>n+v*v,0)/mono.length);
 if(report.rms<.001)throw Error('Silent capture');
 report.streams=info.streams;
 save('recording',report);console.log(report);
},{args:['--autoplay-policy=no-user-gesture-required']}).catch(e=>{console.error(e);process.exitCode=1;});
