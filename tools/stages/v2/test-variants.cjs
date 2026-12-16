'use strict';
// Use browser File slices from the real clips, including the 3.59 GB Chunk-4DV.
// Nothing from dist is published by the test server except its original v3 fixture.
const path=require('node:path'),assert=require('node:assert/strict');
const {run}=require('../studio-test.cjs');
const files=['id01','latin_250_259.gsseq','Latin_SOG_690_50_v2.gsseq','I3DV_Anchor_690_v3.gsseq','Latin_Solo_Person4D_GOP00-07_SH3_v4.gsseq'];
run('v2-variants',async({root,page,origin,save})=>{
 await page.goto(origin+'/v2/probe.html');
 await page.evaluate(()=>{
  const input=document.createElement('input');input.type='file';input.id='clip';document.body.append(input);
 });
 const results=[];
 for(const [version,file] of files.entries()){
  if(version)await page.setInputFiles('#clip',path.resolve(root,'dist',file));
  const row=await page.evaluate(async version=>{
   const [{ActorPlayer},{inspectGsseqFile},{ActorOptics,mirrorView},{identity,lookAt,perspective},{bindNative}]=await Promise.all([
    import('/ar/actor.js'),import('/ar/ply-sequence-source.js'),import('/ar/xr/objects/stage/optics-v2.js'),
    import('/ar/gl-renderer.js'),import('/ar/spatial/gl-state.js')
   ]);
   const gl=document.querySelector('canvas').getContext('webgl2',{antialias:false,depth:true});
   const p=perspective(1,56),view=lookAt([0,1.3,4.6],[0,-.36,0]),anchor={x:0,y:0,z:0};
   const size=512,viewport={x:0,y:0,width:size,height:size};
   const fb=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
   const buffers=[];
   for(const [fmt,att] of [[gl.RGBA8,gl.COLOR_ATTACHMENT0],[gl.DEPTH_COMPONENT24,gl.DEPTH_ATTACHMENT]]){
    const b=gl.createRenderbuffer();buffers.push(b);gl.bindRenderbuffer(gl.RENDERBUFFER,b);
    gl.renderbufferStorage(gl.RENDERBUFFER,fmt,size,size);gl.framebufferRenderbuffer(gl.FRAMEBUFFER,att,gl.RENDERBUFFER,b);
   }
   const actor=new ActorPlayer(gl);
   actor.createOptics=r=>new ActorOptics(r);
   const clip=version?await inspectGsseqFile(document.querySelector('#clip').files[0]):null;
   const content=clip?{id:clip.codec,name:clip.name,localSequence:clip}:
    {id:'id01',configUrl:location.origin+'/ar/content/id01/config.json'};
   const result={version,id:content.id,bytes:clip?.totalBytes,samples:[]};
   await actor.load(content);
   const r=actor.renderer;
   if(!actor.metrics.ready)throw Error(actor.metrics.error);
   const rgba=new Uint8Array(4*size*size);
   const stats=()=>{
    gl.readPixels(0,0,size,size,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    let pixels=0,hash=2166136261;
    for(let i=0;i<rgba.length;i++){
     if(i%4===3&&rgba[i]>20)pixels++;
     hash=Math.imul(hash^rgba[i],16777619)>>>0;
    }
    const error=gl.getError();if(error)throw Error('GL '+error);
    return {hash,pixels};
   };
   actor.playing=false;
   const n=clip?.frames.length;
   const steps=clip?[0,n-1,Math.floor(n/2)]:[.1,9.8,5];
   try{
    for(const step of steps){
     const time=clip?(step+.1)/clip.fps:step;
     actor.seek(time);
     const deadline=performance.now()+30000;
     let frame;
     do{
      frame=actor.prepareFrame(view,anchor,1.65,0,performance.now());
      if(actor.metrics.error)throw Error(actor.metrics.error);
      const ftc=actor.resident?.entries[actor.resident.active]?.latest;
      if(frame?.slot?.active&&(clip?actor.metrics.currentFrame===step&&actor.metrics.viewReady:ftc&&Math.abs(ftc.time-frame.local)<.01))break;
      if(performance.now()>deadline)throw Error('Pose timeout '+JSON.stringify(actor.metrics));
      await new Promise(resolve=>requestAnimationFrame(resolve));
     }while(true);
     bindNative(gl,fb,viewport,null,6);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
     const mirror=mirrorView(view,identity(),-.38);
     const pass=actor.drawView(p,mirror.view,frame,{pass:'reflection',mirror,size});
     const reflected=stats();
     const accumulation=step===steps[1]?'direct':'float';
     const target={framebuffer:fb,viewport,accumulation,depthTest:true};
     actor.drawView(p,view,frame,target);
     const main=stats();
     actor.drawView(p,view,frame,{...target,pass:'depth'});
     if(stats().hash!==main.hash)throw Error('Depth stamp wrote color');
     const {points,floatAccum,programKind}=r.lastDrawStats;
     result.samples.push({step,points,programKind,floatAccum,accumulation,subset:pass.count,main,reflected});
    }
   }finally{
    actor.dispose();
    for(const b of buffers)gl.deleteRenderbuffer(b);
    gl.deleteFramebuffer(fb);
   }
   result.ledger=r.getMemoryLedger();
   return result;
  },version);
  results.push(row);save('variants',results);console.log(JSON.stringify(row));
  for(const shot of row.samples){
   assert.equal(shot.programKind,['float','float','sog','anchor','chunk4dv'][version]);
   assert.equal(shot.floatAccum,shot.accumulation==='float');
   assert.ok(shot.main.pixels>200&&shot.reflected.pixels>75&&shot.subset<=8192);
  }
  assert.equal(row.ledger.totalAllocatedBytes,0);
 }
}).catch(e=>{console.error(e);process.exitCode=1;});
