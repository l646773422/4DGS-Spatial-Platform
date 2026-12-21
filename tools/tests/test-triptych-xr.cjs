'use strict';
// A real WebGL2 pipeline in a simulated layer. No hardware cadence is inferred.
const {locate}=require('./triptych-tools.cjs');
const {run}=require('./show-browser.cjs');
const {mockXR}=require('./test-xr-check-ui.cjs');
const {inspectFrame}=require('./test-stage-switch.cjs');
const assert=require('node:assert/strict');
const {writeFileSync}=require('node:fs');
const scenes=['snowfield-sunrise','steppe-horizon','dunhuang-grotto'];
const flags=new URLSearchParams(process.env.TRIPTYCH_FLAGS);
const latin=process.env.LATIN_GSSEQ||locate('LatinSolo_Cropped_v2.gsseq');

function meterEyes(){
 const r=premiere.host.renderer,{stage}=r;
 const render=r.render,draw=stage.draw,actor=r.motions.values().next().value;
 const {optics}=actor.renderer,shadow=optics.beginShadow;
 r.render=function(...args){
  window.stereo={views:{},shadows:0};
  return render.apply(this,args);
 };
 optics.beginShadow=function(...args){
  stereo.shadows++;
  return shadow.apply(this,args);
 };
 stage.draw=function(pass,view,...args){
  const info=this.renderer.info.render;
  const v=stereo.views[view.viewport.x]??={calls:0,triangles:0};
  const calls=info.calls,triangles=info.triangles;
  const result=draw.call(this,pass,view,...args);
  v.calls+=info.calls-calls;
  v.triangles+=info.triangles-triangles;
  return result;
 };
}

process.env.SHOW_TEST_GROUP=process.env.TRIPTYCH_GROUP||'triptych';
run(process.env.TRIPTYCH_RUN||'stereo',async({page,origin,save,file})=>{
 assert.ok(latin,'LATIN_GSSEQ or dist/LatinSolo_Cropped_v2.gsseq required');
 await page.addInitScript(mockXR);
 const rows=[];
 async function frames(n=6){
  const target=await page.evaluate(n=>premiere.diagnostics.current.frames+n,n);
  await page.waitForFunction(k=>premiere.diagnostics.current.frames>=k,target,{timeout:15000});
 }
 for(const id of scenes){
  const clear=id===scenes[0];
  const params=clear?'&xrQuality=clear':'';
  await page.goto(origin+'/ar/xr/premiere.html?profile=v2&show='+id+params+'&'+flags);
  await page.waitForSelector('#vrOnly:visible');
  if(clear){
   await page.waitForFunction(()=>window.premiere?.preflight&&!document.querySelector('#localSeqInput').disabled);
   await page.setInputFiles('#localSeqInput',latin);
   await page.waitForFunction(()=>premiere.preflight?.castValue==='file');
   const pf=await page.evaluate(()=>premiere.preflight.result);
   assert.notEqual(pf.status,'error',pf.summary);
  }
  await page.evaluate(()=>fakeXR.scaleFramebuffer=true);
  await page.click('#enter');
  await page.waitForFunction(()=>premiere.scene?.standby&&premiere.host.renderer?.stage?.primed,null,{timeout:90000});
  const signAllocated=await page.evaluate(()=>{
   let sign=false;
   premiere.host.renderer.stage.box.C.traverse(o=>{if(o.material?.uniforms?.signMap?.value)sign=true;});
   return sign;
  });
  assert.equal(signAllocated,false,'a star sign cannot appear in a first-light show');
  await page.evaluate(meterEyes);
  await page.evaluate(()=>premiere.scene.command({action:'snap'}));
  await page.waitForFunction(()=>premiere.scene.snapshot.clock.time>.36);
  const shot=async(name,time,x=0,yaw=0)=>{
   await page.evaluate(([time,x,yaw])=>{
    const d=premiere.scene.director;
    d.playing=false;d.seek(time);
    fakeXR.viewerX=x;fakeXR.viewerYaw=yaw;
   },[time,x,yaw]);
   // The plaque dissolves on elapsed time even while the performance is
   // paused. Capture dawn after that overlay has left both eyes.
   if(name==='dawn')await page.waitForFunction(t=>{
    const s=premiere.scene.snapshot;
    return !s.opening&&s.clock.time===t;
   },time);
   await frames(8);
   if(time>=6)await page.waitForFunction(outside=>{
    const guide=premiere.host.renderer.stage.box.C.getObjectByName('Viewing zone');
    return guide.visible===outside&&(!outside||guide.children[1].material.opacity>.88);
   },Math.abs(x)>1.35);
   if(clear){
    await page.waitForFunction(()=>{
     const {host,scene}=premiere;
     const player=host.renderer.motionFrames[0]?.actor;
     return player?.metrics.currentFrame===Math.floor(scene.snapshot.clock.actorClipTime*25+1e-5)%250;
    });
    await frames(3);
   }
   const {eyes,png,glError,sessionErrors,center,borrowed}=await page.evaluate(inspectFrame);
   const sample=await page.evaluate(()=>{
    const {host,scene}=premiere,{stage,motionFrames}=host.renderer;
    const {zone,stageState}=scene.snapshot,{shadows,views}=stereo;
    const {framebufferWidth,framebufferHeight}=host.layer;
    return {shadows,views:Object.values(views),ledger:stage.diagnostics().ledger,
     size:[framebufferWidth,framebufferHeight],frame:motionFrames[0]?.actor.metrics.currentFrame,
     slot:motionFrames[0]?.actor.plySequence?.activeSlot?.slotId,shadow:motionFrames[0]?.shadow?.count,
     borrowed:!!stage.borrowing,guide:stage.box.C.getObjectByName('Viewing zone').visible,
     zone:zone?.outside,path:stageState.accumulation,level:scene.director.adaptive.level};
   });
   writeFileSync(file(id+'-'+name+'.png'),Buffer.from(png,'base64'));
   const row={id,name,time,eyes,glError,sessionErrors,center,...sample};
   rows.push(row);save('eyes',rows);
   console.log(id,name,sample.views,sample.shadows,sample.shadow);
   assert.equal(glError,0);assert.deepEqual(sessionErrors,[]);
   assert.ok(!borrowed&&!sample.borrowed);
   assert.deepEqual(eyes.map(e=>e.eye),['left','right']);
   assert.ok(eyes.every(e=>e.clear===0&&e.opaque>=e.pixels*.999),'incomplete VR background');
   if(id==='dunhuang-grotto'&&time<6){
    const lamps=await page.evaluate(async data=>{
     const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
     const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
     const ctx=new OffscreenCanvas(bitmap.width,bitmap.height).getContext('2d');
     ctx.drawImage(bitmap,0,0);bitmap.close();
     return premiere.diagnostics.current.views.map(({viewport:v})=>{
      const pixels=ctx.getImageData(v.x,0,v.width,v.height).data;
      let hits=0;
      for(let i=0;i<pixels.length;i+=4){
       const x=(i/4%v.width)/v.width;
       if(x>.026&&x<.31&&pixels[i]>210&&pixels[i+1]>115)hits++;
      }
      return hits;
     });
    },png);
    assert.ok(lamps.every(n=>n>2),'first flame clipped in one eye '+lamps);
    row.firstFlamePixels=lamps;
   }else assert.ok(eyes.every(e=>e.colored>e.pixels*.82),'unlit frame');
   assert.equal(sample.views.length,2);
   assert.deepEqual(sample.size,clear?[1024,512]:[870,435]);
   assert.equal(sample.path,'direct');
   assert.ok(sample.views.every(e=>e.calls>1&&e.calls<=28&&e.triangles>1&&e.triangles<=55000));
   assert.ok(sample.ledger.ktx2Bytes>0&&sample.ledger.ktx2Bytes<=24*1024**2);
   assert.equal(sample.ledger.environmentBytes,6*1024**2);
   assert.equal(sample.ledger.peakPmremBytes,16*1024**2);
   if(time>=6){
    assert.equal(sample.zone,Math.abs(x)>1.35);
    assert.equal(sample.guide,sample.zone);
    assert.equal(sample.shadows,1);
    assert.equal(sample.shadow,6144);
   }
   return row;
  };
  const dawn=await shot('dawn',1.3);
  for(const args of [['beat',6],['full',10.4],['left',11.21,-.92,.46],['rear',12,0,Math.PI],
   ['boundary',15,1.35,-.18],['outside',16,1.62,-.21],['back',60]]){
   const pose=await shot(...args);
   assert.deepEqual(pose.center,dawn.center);
  }
  await page.evaluate(()=>{
   premiere.scene.command({action:'play'});
   fakeXR.beforeFrame=()=>{fakeXR.viewerYaw+=.023;};
  });
  await frames(48);
  await page.evaluate(()=>{delete fakeXR.beforeFrame;fakeXR.viewerYaw=0;});
  await frames(14);
  const report=await page.evaluate(()=>premiere.report());
  save(id+'-measurement',report);
  assert.ok(report.continuousSteady.count>=30&&report.continuousSteady.turns.length);
  assert.equal(report.layerScale,clear?1:.85);
  assert.equal(report.actorScale,1);
  assert.ok(report.peakGpu<=175*1024**2&&report.peakLoadEstimate<=215*1024**2,
   'tracked and transient peak '+report.peakGpu+' / '+report.peakLoadEstimate);
  assert.ok(report.resources.some(e=>e.event==='stage-prefilter'&&e.peakPmremBytes===16*1024**2));
  assert.ok(report.resources.some(e=>e.event==='actor-upload'));
  if(clear)assert.ok(report.continuousSteady.windows.some(w=>w.distinctFrames>1&&w.last.slot!=null));
  const generation=await page.evaluate(async()=>{
   const before=premiere.preflight.generation;
   await fakeXR.session.end();
   return before;
  });
  await page.waitForSelector('#foyer:visible');
  // The returning foyer validates the selection again. Finish that request
  // before navigating away so the network assertions cover the entire run.
  await page.waitForFunction(previous=>premiere.preflight?.generation>previous,generation);
  assert.notEqual(await page.evaluate(()=>premiere.preflight.result.status),'error');
  const final=await page.evaluate(()=>premiere.report());
  save(id+'-measurement',final);
  assert.ok(final.resources.some(e=>e.event==='stage-release'));
  assert.ok(final.resources.some(e=>e.event==='actor-release'));
  assert.deepEqual(final.errors,[]);
 }
 return {pairs:rows.length,stages:scenes,hardware:false};
}).catch(e=>{console.error(e);process.exitCode=1;});
