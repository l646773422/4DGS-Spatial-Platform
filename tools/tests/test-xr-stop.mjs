import test from 'node:test';
import assert from 'node:assert/strict';
import {SessionDiagnostics} from '../../ar/spatial/diagnostics.js';
import {WebXRSessionHost,xrLayerOptions} from '../../ar/spatial/webxr-host.js';

function fixture(t,callbacks={}){
 const diag=new SessionDiagnostics('test');
 const errors=[],order=[];
 const makeSession=()=>Object.assign(new EventTarget(),{
  visibilityState:'visible',inputSources:[],updateRenderState(state){this.renderState=state;},requestReferenceSpace:async()=>new EventTarget(),
  requestAnimationFrame(fn){this.tick=fn;return ++this.serial;},serial:0,cancelAnimationFrame(){},
  async end(){order.push('end:'+diag.current.stopReason);this.dispatchEvent(new Event('end'));}
 });
 const session=makeSession();
 let requests=0;
 const renderer={render(){order.push('render');return 2;},dispose(){order.push('dispose');},clear(){}};
 function makeCanvas(){
  const canvas=new EventTarget();
  const gl={lost:false,compatible:0,isContextLost(){return this.lost;},
   async makeXRCompatible(){this.compatible++;},getParameter(){},getContextAttributes(){return canvas.attrs;},
   bindFramebuffer(target,fb){this.framebuffer=fb;},useProgram(){},
   getExtension(name){if(name==='WEBGL_lose_context')return {loseContext:()=>{this.lost=true;}};}};
  canvas.getContext=(type,attrs)=>{canvas.attrs??=attrs;return gl;};
  canvas.cloneNode=makeCanvas;
  return canvas;
 }
 const canvas=makeCanvas();
 const install=(target,key,value)=>{
  const prev=Object.getOwnPropertyDescriptor(target,key);
  Object.defineProperty(target,key,{value,configurable:true});
  t.after(()=>{if(prev)Object.defineProperty(target,key,prev);else delete target[key];});
 };
 install(globalThis,'document',{getElementById:()=>null});
 install(globalThis,'navigator',{xr:{requestSession:async()=>requests++?makeSession():session}});
 install(globalThis,'XRWebGLLayer',class{
  constructor(session,gl,options){this.antialias=options.antialias;this.scale=options.framebufferScaleFactor;}
  framebufferWidth=1024;framebufferHeight=512;framebuffer={};
  getViewport(){return {x:0,y:0,width:512,height:512};}
 });
 install(globalThis,'__xrRecorder',{recordError:(stage,err)=>errors.push([stage,err.message])});
 const host=new WebXRSessionHost(canvas,diag,{
  frame:()=>({}),end(){order.push('released');},...callbacks
 },{rendererFactory:()=>renderer});
 const matrix=Array(16).fill(0),transform={matrix,inverse:{matrix}};
 const views=['left','right'].map(eye=>({eye,transform,projectionMatrix:matrix}));
 const tick=()=>host.session.tick(host.session.serial*16,{getViewerPose:()=>({views,transform})});
 return {host,diag,session,renderer,tick,errors,order,canvas};
}

test('healthy XR exits detach the layer and reuse one context across different layer settings',async t=>{
 const {host,diag,canvas,order}=fixture(t);
 let gl,previous;
 for(const [mode,accumulation,scale,aa] of [
  ['immersive-ar','direct',.85,true],['immersive-vr','float',.6,false],['immersive-ar','direct',1,true]
 ]){
  Object.assign(host.options,{accumulation,antialias:true,renderScale:scale});
  await host.start('premiere',mode);
  gl??=host.gl;
  assert.equal(host.gl,gl);
  assert.equal(canvas.attrs.antialias,false);
  assert.notEqual(host.layer,previous);
  assert.equal(host.layer.antialias,aa);
  assert.equal(host.layer.scale,scale);
  assert.deepEqual(host.session.renderState,{baseLayer:host.layer,depthNear:.05,depthFar:220});
  previous=host.layer;
  gl.bindFramebuffer(gl.FRAMEBUFFER,host.layer.framebuffer);
  await host.stop();
  assert.equal(gl.isContextLost(),false);
  assert.equal(gl.framebuffer,null);
  assert.equal(host.canvas,canvas);
  assert.equal(host.gl,null);
  assert.equal(host.layer,null);
  assert.deepEqual(diag.current.secondary,[]);
 }
 assert.equal(gl.compatible,3);
 assert.equal(order.filter(x=>x==='dispose').length,3);
});

test('a lost context is replaced once, even before the loss event, and a retry renders',async t=>{
 const {host,canvas,tick,diag}=fixture(t);
 await host.start('premiere');
 host.gl.lost=true;
 await host.stop();
 const fresh=host.canvas;
 assert.notEqual(fresh,canvas);
 canvas.dispatchEvent(new Event('webglcontextlost'));
 await host.start('premiere');
 assert.equal(host.canvas,fresh);
 tick();
 assert.equal(diag.current.lastRenderedViews,2);
 fresh.dispatchEvent(new Event('webglcontextlost'));
 assert.equal(diag.current.stopReason,'contextlost');
 assert.notEqual(host.canvas,fresh);
 await host.start('premiere');
 tick();
 assert.equal(diag.current.lastRenderedViews,2);
 await host.stop();
});

test('MSAA belongs to the Direct XR layer only. Report the foveation the device accepted',async t=>{
 const {host,diag,canvas}=fixture(t);
 const sets=[];
 Object.defineProperty(XRWebGLLayer.prototype,'fixedFoveation',{
  get(){return this.value??.25;},
  set(value){sets.push(value);this.value=Math.round(value*2)/2;}
 });
 for(const [query,path,msaa,actual] of [
  ['', 'direct',false,.25],['xrMsaa=1&foveation=.63','direct',true,.5],
  ['xrMsaa=1&foveation=0','float',false,0],['xrMsaa=0&foveation=1','direct',false,1],
  ['xrMsaa=true&foveation=','direct',false,.25],['foveation=-1','direct',false,.25],
  ['foveation=1.01','direct',false,.25],['foveation=NaN','direct',false,.25]
 ]){
  Object.assign(host.options,xrLayerOptions(new URLSearchParams(query),path));
  await host.start('premiere');
  assert.equal(canvas.attrs.antialias,false);
  assert.equal(host.layer.antialias,msaa);
  assert.equal(diag.current.layerOptions.layerAntialias,msaa);
  assert.deepEqual(diag.current.layerOptions.fixedFoveation,{supported:true,actual});
  await host.stop('user-exit');
 }
 assert.deepEqual(sets,[.63,0,1]);
 for(const [query,path,msaa,actual] of [
  ['','direct',true,.5],['xrMsaa=0&foveation=off','direct',false,0],['','float',false,.5],['foveation=.75','direct',true,1]
 ]){
  Object.assign(host.options,xrLayerOptions(new URLSearchParams(query),path,{defaultAntialias:true,defaultFoveation:.5}));
  await host.start('premiere');
  assert.equal(canvas.attrs.antialias,false);
  assert.equal(host.layer.antialias,msaa);
  assert.equal(diag.current.layerOptions.layerAntialias,msaa);
  assert.deepEqual(diag.current.layerOptions.fixedFoveation,{supported:true,actual});
  await host.stop('user-exit');
 }
});

test('ordinary AR keeps its defaults and a missing foveation API is observable',async t=>{
 const {host,diag}=fixture(t);
 await host.start('hands','immersive-ar');
 assert.equal(host.layer.antialias,false);
 assert.deepEqual(diag.current.layerOptions.fixedFoveation,{supported:false,actual:null});
 await host.stop('user-exit');
});

test('a runtime can decline MSAA and reject a foveation request without aborting entry',async t=>{
 const {host,diag}=fixture(t);
 Object.defineProperty(globalThis,'XRWebGLLayer',{value:class extends XRWebGLLayer{
  antialias=false;
  get fixedFoveation(){return null;}
  set fixedFoveation(value){throw new DOMException('Disabled','NotSupportedError');}
 }});
 Object.assign(host.options,xrLayerOptions(new URLSearchParams('xrMsaa=1&foveation=.5'),'direct'));
 await host.start('premiere');
 assert.equal(host.phase,'running');
 assert.equal(diag.current.layerOptions.layerAntialias,false);
 assert.deepEqual(diag.current.layerOptions.fixedFoveation,{supported:true,actual:null,error:'NotSupportedError'});
 await host.stop('user-exit');
});

test('a recovered frame error is reported once and a user exit stays clean',async t=>{
 const {host,diag,tick,errors,order}=fixture(t);
 await host.start('premiere');
 host.callbacks.frame=()=>{throw Error('transient');};
 tick();
 host.callbacks.frame=()=>({});
 tick();await host.stop('user-exit');
 assert.deepEqual(errors,[['frame','transient']]);
 assert.equal(diag.current.stopReason,'user-exit');
 assert.equal(diag.current.firstFatal,null);
 assert.equal(diag.current.stopIntent.frameId,2);
 assert.deepEqual(order,['render','end:user-exit','dispose','released']);
});

test('the first error of the fatal streak survives secondary release failures',async t=>{
 const {host,diag,renderer,tick,order,errors}=fixture(t,{beforeRelease(){throw Error('scene cleanup');}});
 await host.start('premiere');
 const root=Error('bad row',{cause:Error('worker stack')});
 const frames=[Error('recovered'),null,root,Error('later'),Error('third')];
 host.callbacks.frame=()=>{const error=frames.shift();if(error)throw error;return {};};
 renderer.dispose=()=>{throw Error('renderer cleanup');};
 for(let i=0;i<5;++i)tick();
 const {stopReason,firstFatal,secondary}=diag.current;
 assert.equal(stopReason,'frame-errors');
 assert.equal(firstFatal.message,'bad row');assert.equal(firstFatal.frameId,3);
 assert.equal(firstFatal.stack,root.stack);assert.equal(firstFatal.cause.stack,root.cause.stack);
 assert.deepEqual(secondary.map(e=>e.message),['scene cleanup','renderer cleanup']);
 assert.equal(errors.filter(([stage])=>stage==='frame').length,4);
 assert.deepEqual(order,['render','end:frame-errors','released']);
 assert.equal(host.phase,'idle');
});

test('a stop inside scene.frame cannot draw, measure or reschedule on a released owner',async t=>{
 const {host,diag,tick,order,session}=fixture(t,{measure(){order.push('measure');}});
 await host.start('premiere');
 host.callbacks.frame=()=>{host.stop('actor-midshow',Error('decoder failed'));return {};};
 tick();
 assert.equal(diag.current.stopReason,'actor-midshow');
 assert.equal(diag.current.firstFatal.message,'decoder failed');
 assert.equal(diag.current.errors.length,1);
 assert.deepEqual(order,['end:actor-midshow','dispose','released']);
 assert.equal(session.serial,1);
});

test('external end and explicit stop are distinct',async t=>{
 const {host,diag,session,order}=fixture(t);
 await host.start('premiere');
 session.dispatchEvent(new Event('end'));session.dispatchEvent(new Event('end'));
 assert.equal(diag.current.stopReason,'native-end');
 assert.equal(diag.current.stopIntent,null);assert.equal(diag.current.firstFatal,null);
 assert.deepEqual(order,['dispose','released']);
});

test('pagehide while requestSession is pending cannot take over the next run',async t=>{
 const {host,diag,session,order}=fixture(t);
 let grant;
 navigator.xr.requestSession=()=>new Promise(resolve=>grant=resolve);
 const first=host.start('premiere');
 await host.stop('pagehide');
 assert.equal(host.phase,'idle');
 const stopped=diag.current;
 navigator.xr.requestSession=async()=>session;
 await host.start('premiere');
 let ended=0;
 grant({async end(){ended++;}});await first;
 assert.equal(stopped.stopReason,'pagehide');assert.equal(stopped.firstFatal,null);
 assert.equal(ended,1);assert.equal(host.session,session);assert.equal(host.phase,'running');
 assert.deepEqual(order,['released']);
});

test('user cancellation waits for the native prompt to settle before retry',async t=>{
 const {host,diag,session}=fixture(t);
 let grant;
 navigator.xr.requestSession=()=>new Promise(resolve=>grant=resolve);
 const pending=host.start('premiere');
 await host.stop('user-exit');
 assert.equal(host.phase,'stopping');
 let ended=0;
 session.end=async()=>{ended++;};
 grant(session);await pending;
 assert.equal(ended,1);assert.equal(host.phase,'idle');
 assert.equal(diag.current.stopReason,'user-exit');
 assert.equal(diag.current.firstFatal,null);
});

test('startup rejection and rAF failure are terminal even before a third frame',async t=>{
 const {host,diag,session,tick}=fixture(t);
 const request=navigator.xr.requestSession;
 navigator.xr.requestSession=async()=>{throw Error('not supported');};
 await host.start('premiere');
 assert.equal(diag.current.firstFatal.message,'not supported');
 assert.equal(diag.current.stopReason,'startup-failure');
 navigator.xr.requestSession=request;
 await host.start('premiere');
 session.requestAnimationFrame=()=>{throw Error('XR scheduler');};
 tick();
 assert.equal(diag.current.stopReason,'raf-failure');
 assert.equal(diag.current.firstFatal.stage,'rAF');
 assert.equal(host.phase,'idle');
});

test('context loss retains status, stage and actual intent when session.end rejects',async t=>{
 const {host,diag,session,canvas}=fixture(t);
 await host.start('premiere');
 session.end=async()=>{throw Error('already ended');};
 canvas.dispatchEvent(Object.assign(new Event('webglcontextlost'),{statusMessage:'gpu reset'}));
 await Promise.resolve();
 assert.equal(diag.current.stopReason,'contextlost');
 assert.equal(diag.current.firstFatal.context.statusMessage,'gpu reset');
 assert.equal(diag.current.firstFatal.context.phase,'running');
 assert.equal(diag.current.secondary[0].message,'already ended');
 assert.equal(host.phase,'idle');
});

test('a throwing XR timestamp getter stays inside the frame boundary',async t=>{
 const {host,diag,session,errors}=fixture(t,{evidence:()=>({begin(){},failure(){},step(){},end(){}})});
 await host.start('premiere');
 for(let i=0;i<3;i++)session.tick(i*16,{get predictedDisplayTime(){throw Error('invalid native frame');}});
 assert.equal(errors.length,3);
 assert.equal(diag.current.stopReason,'frame-errors');
 assert.equal(diag.current.firstFatal.frameId,1);
 assert.equal(diag.current.stopIntent.frameId,3);
 assert.equal(host.phase,'idle');
});
