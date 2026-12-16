'use strict';
// Measure the platform's session negotiation separately from application load.
// Only observes permission status. Does not change Android or browser grants.
const {pico}=require('./pico.cjs');
const fs=require('node:fs'),path=require('node:path');
const {setTimeout:sleep}=require('node:timers/promises');
const mode=process.argv.includes('--ar')?'immersive-ar':'immersive-vr';
pico('http://localhost:18768/v2/probe.html?cap='+mode,async({page,output})=>{
 const result=await page.evaluate(async mode=>{
  const report=window.xrCheck={mode,supported:await navigator.xr.isSessionSupported(mode),
   secure:window.isSecureContext,document:document.visibilityState,focus:document.hasFocus(),ticks:[],status:'idle'};
  try{report.permission=(await navigator.permissions.query({name:'xr-spatial-tracking'})).state;}catch{report.permission='unsupported';}
  document.querySelector('pre').textContent='独立检测 WebXR 会话 · '+mode;
  const button=document.createElement('button');
  button.style.cssText='font:30px sans-serif;padding:24px';
  document.body.prepend(button);button.textContent='检测头显会话';
  button.onclick=async e=>{
   report.gesture={trusted:e.isTrusted,active:navigator.userActivation.isActive};
   report.status='requested';
   const begin=performance.now();
   try{
    const session=window.probeSession=await navigator.xr.requestSession(mode,{requiredFeatures:['local-floor']});
    report.requestMs=performance.now()-begin;
    report.status='acquired';report.blend=session.environmentBlendMode;
    const canvas=document.querySelector('canvas');
    const gl=canvas.getContext('webgl2',{xrCompatible:true,alpha:true,antialias:false});
    await gl.makeXRCompatible();
    const layer=new XRWebGLLayer(session,gl,{alpha:true,antialias:false,depth:true});
    session.updateRenderState({baseLayer:layer});
    report.framebuffer=[layer.framebufferWidth,layer.framebufferHeight];
    const space=await session.requestReferenceSpace('local-floor');
    report.status='waiting';report.poses=0;
    session.addEventListener('end',()=>{report.ended=true;});
    function frame(t,f){
     const pose=f.getViewerPose(space);
     report.visibility=session.visibilityState;
     if(pose?.views.length===2)report.poses++;
     gl.bindFramebuffer(gl.FRAMEBUFFER,layer.framebuffer);
     gl.clearColor(.03,.05,.081,mode==='immersive-vr'?1:0);
     gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
     report.ticks.push(t);
     if(report.ticks.length>=361){
      report.status='measured';session.end();
     }else session.requestAnimationFrame(frame);
    }
    session.requestAnimationFrame(frame);
   }catch(e){report.status='error';report.error=String(e);}
  };
  return report;
 },mode);
 console.log(result);
 if(result.supported){
  await page.getByRole('button').click();
  for(let i=0;i<20;i++){
   await sleep(1000);
   const status=await page.evaluate(()=>xrCheck.status);
   if(['error','measured'].includes(status))break;
  }
 }
 const report=await page.evaluate(()=>{if(window.probeSession&&!xrCheck.ended)probeSession.end().catch(()=>{});return xrCheck;});
 console.log({...report,ticks:report.ticks.length});
 fs.writeFileSync(path.join(output,'negotiation.json'),JSON.stringify(report,null,2));
 if(report.status!=='measured'||report.poses<360)process.exitCode=1;
 // Closing just this test document cancels a pending, unattended permission UI.
 await page.close();
}).catch(e=>{console.error(e);process.exitCode=1;});
