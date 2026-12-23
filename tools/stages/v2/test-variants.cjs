'use strict';
// Use browser File slices from the real clips, including the 3.59 GB Chunk-4DV.
// Nothing from dist is published by the test server except its original v3 fixture.
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const {encodePng}=require('../../build/png-codec.cjs');
const {run}=require('../studio-test.cjs');
const files=['id01','latin_250_259.gsseq','Latin_SOG_690_50_v2.gsseq','I3DV_Anchor_690_v3.gsseq','Latin_Solo_Person4D_GOP00-07_SH3_v4.gsseq'];
run('v2-variants',async({root,page,origin,save,file:output})=>{
 await page.goto(origin+'/v2/probe.html');
 await page.evaluate(()=>{
  const input=document.createElement('input');input.type='file';input.id='clip';document.body.append(input);
 });
 const results=[];
 for(const [version,file] of files.entries()){
  if(version)await page.setInputFiles('#clip',path.resolve(root,'dist',file));
  const row=await page.evaluate(async({version,images})=>{
   const [{ActorPlayer},{inspectGsseqFile},{ActorOptics,mirrorView},{identity,lookAt,perspective},
    {bindNative},{program},{shadowCamera}]=await Promise.all([
    import('/ar/actor.js'),import('/ar/ply-sequence-source.js'),import('/ar/xr/objects/stage/optics-v2.js'),
    import('/ar/gl-renderer.js'),import('/ar/spatial/gl-state.js'),
    import('/ar/spatial/webgl-scene.js'),import('/ar/xr/objects/stage/sun-shadow.js')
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
   // A far-plane probe passes GREATER only where CORE_STAMP wrote a depth below one.
   const probe=program(gl,`#version 300 es
    void main(){gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,1.,1.);}`,
    `#version 300 es
    precision highp float;out vec4 color;void main(){color=vec4(1.);}`);
   actor.createOptics=r=>new ActorOptics(r);
   const clip=version?await inspectGsseqFile(document.querySelector('#clip').files[0]):null;
   const content=clip?{id:clip.codec,name:clip.name,localSequence:clip}:
    {id:'id01',configUrl:location.origin+'/ar/content/id01/config.json'};
   const result={version,id:content.id,bytes:clip?.totalBytes,samples:[]};
   await actor.load(content);
   const r=actor.renderer;
   if(!actor.metrics.ready)throw Error(actor.metrics.error);
   const clear=()=>{
    bindNative(gl,fb,viewport,null);
    gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
   };
   const stats=(label,side=size)=>{
    const rgba=new Uint8Array(4*side*side);
    gl.readPixels(0,0,side,side,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
    let pixels=0,hash=2166136261;
    for(let i=0;i<rgba.length;i++){
     if(label==='shadow'?i%4===0&&rgba[i]<255:i%4===3&&rgba[i]>20)pixels++;
     hash=Math.imul(hash^rgba[i],16777619)>>>0;
    }
    const error=gl.getError();if(error)throw Error('GL '+error);
    const shot={hash,pixels};
    if(images&&label){
     let raw='';
     for(let i=side-1;i>=0;i--)raw+=String.fromCharCode(...rgba.subarray(i*side*4,(i+1)*side*4));
     shot.rgba=btoa(raw);
    }
    return shot;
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
     clear();
     const empty=stats().hash;
     const target={framebuffer:fb,viewport,depthTest:true,accumulation:'direct'};
     actor.drawView(p,view,{...frame,opacity:0},target);
     if(!r.lastDrawStats.drawn||stats().hash!==empty)throw Error('Invisible warm-up must submit without writing color');
     const mirror=mirrorView(view,identity(),-.38);
     const pass=actor.drawView(p,mirror.view,frame,{pass:'reflection',mirror,size});
     const reflected=stats('reflected');
     const sun=shadowCamera(identity(),[0,.8,.6],[0,0,1/1.65]);
     const caster=actor.drawView(sun.projection,sun.view,frame,{pass:'shadow'});
     const shadow=stats('shadow',caster.viewport.width);
     const main={};
     for(const accumulation of ['direct','float']){
      clear();
      actor.drawView(p,view,frame,{...target,accumulation});
      if(!r.lastDrawStats.drawn||r.lastDrawStats.floatAccum!==(accumulation==='float'))throw Error('Unexpected '+accumulation+' path');
      main[accumulation]=stats(accumulation);
     }
     actor.drawView(p,view,frame,{...target,pass:'depth'});
     if(stats().hash!==main.float.hash)throw Error('Depth stamp wrote color');
     gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
     gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.GREATER);gl.useProgram(probe);gl.drawArrays(gl.TRIANGLES,0,3);
     const core=stats('core');
     const {points,programKind}=r.lastDrawStats;
     result.samples.push({step,points,programKind,subset:pass.count,casters:caster.count,...main,reflected,shadow,core});
    }
   }finally{
    gl.useProgram(null);gl.deleteProgram(probe);
    actor.dispose();
    for(const b of buffers)gl.deleteRenderbuffer(b);
    gl.deleteFramebuffer(fb);
   }
   result.ledger=r.getMemoryLedger();
   return result;
  },{version,images:process.argv.includes('--images')});
  for(const shot of row.samples){
   for(const label of ['direct','float','reflected','shadow','core']){
    const image=shot[label];
    if(!image.rgba)continue;
    const rgba=Buffer.from(image.rgba,'base64'),size=Math.sqrt(rgba.length/4);
    fs.writeFileSync(output('codec-'+version+'-'+shot.step+'-'+label+'.png'),encodePng(rgba,size,size));
    delete image.rgba;
   }
   assert.equal(shot.programKind,['float','float','sog','anchor','chunk4dv'][version]);
   assert.ok(shot.direct.pixels>200&&shot.float.pixels>200&&shot.reflected.pixels>75&&shot.subset<=8192);
   assert.ok(shot.casters<=8192&&shot.shadow.pixels>0&&shot.core.pixels>0,JSON.stringify(shot));
  }
  results.push(row);save('variants',results);console.log(JSON.stringify(row));
  assert.equal(row.ledger.totalAllocatedBytes,0);
 }
}).catch(e=>{console.error(e);process.exitCode=1;});
