'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict');
const {run}=require('../studio-test.cjs');
const {mockXR}=require('../../tests/test-xr-check-ui.cjs');
const stage=process.argv[2]||'celestial-pavilion';
run('v2-immersive-mirror',async({page,origin,save,file})=>{
 await page.addInitScript(mockXR);
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2&reflection=1&coreDepth=1&path=float&adaptive=off&stage='+stage);
 await page.click('#enter');
 await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.time>.12,null,{timeout:60000});
 const {data,shots}=await page.evaluate(async stage=>{
  const {scene,host,diagnostics}=premiere,d=scene.director;
  const at=9.06;
  d.playing=false;d.seek(at);
  // The pedestal still pulses on XR time when the score is paused.
  const {consoles}=host.renderer,draw=consoles.drawOpaque.bind(consoles);
  consoles.drawOpaque=(view,state)=>draw(view,state,at*1000);
  const opts=d.adaptive.opticalOptions;
  const {gl,framebuffer,framebufferWidth:w,framebufferHeight:h}=fakeXR.layer;
  const step=async(n=4)=>{
   const target=diagnostics.current.frames+n;
   for(let i=0;i<300;i++){
    if(diagnostics.current.frames>=target)return;
    await new Promise(r=>setTimeout(r,8));
   }
   throw Error('No new XR frames');
  };
  const read=()=>{
   const rgba=new Uint8Array(w*h*4);
   gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
   return rgba;
  };
  const image=bytes=>{
   const c=document.createElement('canvas');c.width=w;c.height=h;
   const ctx=c.getContext('2d'),buf=ctx.createImageData(w,h);
   for(let i=0;i<h;i++)buf.data.set(bytes.subarray(i*w*4,(i+1)*w*4),(h-1-i)*w*4);
   ctx.putImageData(buf,0,0);
   return c.toDataURL().split(',')[1];
  };
  // Move the viewer above the outer edge while retaining the original
  // world anchor. Asymmetric projections and eye widths come from mockXR.
  fakeXR.session.ref.origin=stage==='celestial-pavilion'?[0,.92,-3.8]:[0,.21,0];
  fakeXR.aimAt([0,4,-4]);
  await step(24);
  const reflected=read();
  const active=scene.snapshot.stageState.opticsV2;
  opts.reflection=false;await step(7);
  const plain=read();await step(4);
  const repeat=read(),delta=[0,0],drift=[0,0],above=[0,0],strength=[0,0];
  const change=new Uint8Array(w*h*4);
  for(let j=0;j<plain.length;j+=4){
   const e=(j/4)%w<500?0:1;
   let diff=0,repeatDiff=0;
   for(let k=0;k<3;k++){
    diff+=Math.abs(plain[j+k]-reflected[j+k]);repeatDiff+=Math.abs(plain[j+k]-repeat[j+k]);
    change[j+k]=Math.min(255,Math.abs(plain[j+k]-reflected[j+k])*5);
   }
   change[j+3]=255;
   if(repeatDiff>6)drift[e]++;
   if(diff>6){
    delta[e]++;strength[e]+=diff;
    if(Math.floor(j/4/w)>h*.52)above[e]++;
   }
  }
  d.toggleLens();opts.reflection=true;await step(10);const lens=read();
  scene.command({action:'palm'});await step(6);
  const height=scene.snapshot.motions[0].transform.height;
  const data={stage:scene.snapshot.stageState.id,w,h,height,drift,delta,above,strength,active,errors:diagnostics.current.errors,
   glError:gl.getError(),ledger:host.renderer.diagnosticsSnapshot().ledger};
  const shots={reflected:image(reflected),off:image(plain),difference:image(change),lens:image(lens)};
  await host.stop();return {data,shots};
 },stage);
 for(const [k,v] of Object.entries(shots))fs.writeFileSync(file(k+'.png'),Buffer.from(v,'base64'));
 save('reflection',data);console.log(data);
 assert.equal(data.stage,stage);
 assert.equal(data.height,.15);assert.ok(data.active.reflection&&data.active.coreDepth);
 assert.ok(data.delta.every((n,i)=>n>80&&n>5*data.drift[i]&&data.above[i]<=2));
 assert.equal(data.glError,0);assert.deepEqual(data.errors,[]);
}).catch(e=>{console.error(e);process.exitCode=1});
