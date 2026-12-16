const {run}=require('../stages/studio-test.cjs');
const assert=require('node:assert/strict'),path=require('node:path');
const arg=(name,fallback)=>process.argv.find(x=>x.startsWith('--'+name+'='))?.slice(name.length+3)||fallback;
const id=arg('stage','prism-nova'),actor=arg('actor','v3'),tier=arg('tier','high'),mode=arg('path','float');
const width=+arg('width','1920'),height=Math.round(width*9/16);
const unlimited=!process.argv.includes('--vsync');
const args=unlimited?['--disable-frame-rate-limit','--disable-gpu-vsync']:[];
run('budget/'+[id,actor,tier,mode,width,unlimited?'uncapped':'vsync'].join('-'),async({page,browser,open,ready,root,frames,save,check})=>{
 const local=actor==='v3';
 await open('stage='+id+'&content='+(local?'id01':actor)+'&path='+mode+'&tier='+tier,local?'id01':actor);
 if(local){
  await page.setInputFiles('#file',path.join(root,'dist/I3DV_Anchor_690_v3.gsseq'));
  await ready('local-3dgs-sequence');
 }
 await page.keyboard.press('h');
 await frames(25);
 const details=await page.evaluate(()=>{
  const gl=studio.session.gl;
  return {gpu:gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL??gl.RENDERER),
   timer:!!gl.getExtension('EXT_disjoint_timer_query_webgl2'),view:studio.diagnostics()};
 });
 assert.equal(details.view.width,width);assert.equal(details.view.height,height);
 assert.equal(details.view.stage.id,id);
 if(tier==='high')assert.equal(details.view.hdr,true);
 const result={id,actor,tier,mode,width,height,completion:'one pixel readback after each resolved frame',args,browser:browser.version(),...details,shots:[]};
 for(let i=0;i<5;i++){
  await page.evaluate(i=>studio.rig.cut(i),i);
  await page.waitForTimeout(1300);
  const record=await page.evaluate(async()=>{
   const s=studio.session;
   const actor=()=>s.renderer.motions.get(s.scene.motions[0].token);
   const gl=s.gl,times=[],ids=new Set(),stamps=[];
   let first,last,displays=0;
   const read=()=>{
    const pixel=new Uint8Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
    return pixel[3];
   };
   read();
   const start=s.frameId;
   await new Promise((resolve,reject)=>{
    function sample(time){
     if(document.hidden||!s.scene.director.playing||s.gl.isContextLost()||s.scene.stageStatus!=='ready')return reject(Error('Interrupted'));
     if(s.frameId===start+displays)return requestAnimationFrame(sample);
     // An uncapped callback alone can run far ahead of actual device work.
     // Complete and read this resolved canvas before accepting an interval.
     read();
     const now=performance.now();
     if(first==null)first=now;
     if(last!=null)times.push(now-last);
     last=now;stamps.push(time);
     ids.add(actor().metrics.currentFrame??actor().metrics.segment);
     displays=s.frameId-start;
     if(times.length<360||now-first<2500)requestAnimationFrame(sample);else resolve();
    }
    requestAnimationFrame(sample);
   });
   const alpha=read(),wall=performance.now()-first;
   const stats=studio.diagnostics(),render=s.renderer.diagnosticsSnapshot();
   const sorted=times.slice().sort((a,b)=>a-b);
   const p=t=>sorted[Math.ceil(t*sorted.length)-1];
   return {stats,ids:[...ids],alpha,displays,wall,hz:1000*times.length/wall,p50:p(.5),p95:p(.95),p99:p(.99),max:sorted.at(-1),
    rendered:render.motions[0],intervals:times,raf:stamps};
  });
  result.shots.push(record);
  save('report',result);
  const r=record.stats.stage;
  console.log('CAM',i+1,record.hz.toFixed(1),'Hz',record.p50.toFixed(2),record.p95.toFixed(2),record.p99.toFixed(2),'ms',
   r.calls,r.triangles,'tris',record.rendered.points,'splats');
  assert.ok(record.intervals.length>=360&&record.wall>=2500);
  assert.ok(r.calls<=80&&r.triangles<=90000);
  assert.ok(r.ledger.textureBytes<=35*1048576);
  assert.ok(record.rendered.drawnFrames>350&&record.rendered.points>0);
  if(local){assert.equal(record.ids.length,10);assert.ok(record.rendered.anchors>0);}
  await check();
 }
 result.target=result.shots.every(r=>r.hz>=72&&r.p95<=13.9);
 save('report',result);
 console.log(result.target?'72 Hz desktop throughput PASS':'72 Hz desktop throughput NOT MET',details.gpu);
 if(unlimited)assert.ok(result.target,'Sustained desktop throughput below target');
},{viewport:{width,height},args}).catch(e=>{console.error(e);process.exitCode=1;});

