import {XRObjectRenderer} from '/ar/xr/objects/renderer.js';
import {identity,translated,inverseRigid,multiply,invert4,point} from '/ar/spatial/math.js';

function stereo(){
 const views=[0,1].map(i=>{
  const width=i?524:500,height=512;
  const matrix=translated(i?.032:-.032,0,0),p=new Float32Array(16);
  const near=.05,far=30;
  p[0]=2*height/width;p[5]=2;p[8]=i?-.018:.018;
  p[10]=(far+near)/(near-far);p[11]=-1;p[14]=2*far*near/(near-far);
  return {eye:i?'right':'left',viewport:{width,height,x:i?500:0,y:0},
   matrix,viewMatrix:inverseRigid(matrix),projection:p};
 });
 return {spaceId:'desktop',viewerMatrix:identity(),views,planes:[],inputs:[],
  environmentBlendMode:'alpha-blend',framebufferWidth:1024,framebufferHeight:512};
}

function target(gl,stencil){
 const fb=gl.createFramebuffer();
 gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
 const attach=(format,attachment)=>{
  const rb=gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER,rb);
  gl.renderbufferStorage(gl.RENDERBUFFER,format,1024,512);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER,attachment,gl.RENDERBUFFER,rb);
 };
 attach(gl.RGBA8,gl.COLOR_ATTACHMENT0);
 if(stencil)attach(gl.DEPTH24_STENCIL8,gl.DEPTH_STENCIL_ATTACHMENT);
 else attach(gl.DEPTH_COMPONENT24,gl.DEPTH_ATTACHMENT);
 if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('Incomplete test FBO');
 gl.bindFramebuffer(gl.FRAMEBUFFER,null);
 return fb;
}

function screenshot(gl,fb){
 gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
 const out=document.createElement('canvas');
 out.width=1024;out.height=512;
 const ctx=out.getContext('2d'),im=ctx.createImageData(1024,512),data=new Uint8Array(1024*512*4);
 gl.readPixels(0,0,1024,512,gl.RGBA,gl.UNSIGNED_BYTE,data);
 for(let j=0;j<512;j++)im.data.set(data.subarray(j*4096,(j+1)*4096),(511-j)*4096);
 ctx.putImageData(im,0,0);
 return out.toDataURL().split(',')[1];
}

export async function desktop(probe,params){
 const canvas=document.querySelector('#xr');
 const gl=canvas.getContext('webgl2',{antialias:false,alpha:true,preserveDrawingBuffer:true});
 const renderer=new XRObjectRenderer(gl,'high');
 const f=stereo(),buffers=[target(gl,params.get('stencil')==='1'),target(gl,params.get('stencil')==='1')];
 const syncQueries={getError:0,getParameter:0};
 let counting=false;
 for(const key of Object.keys(syncQueries)){
  const call=gl[key].bind(gl);
  gl[key]=(...args)=>{if(counting)syncQueries[key]++;return call(...args);};
 }
 const r=probe.state.begin('desktop',{});
 Object.assign(r,{views:f.views,framebuffer:{width:1024,height:512},environmentBlendMode:f.environmentBlendMode});
 await probe.load(renderer);
 await new Promise((resolve,reject)=>{
  function tick(time){
   try{
    f.time=time;f.frameId=++r.frames;
    const scene=probe.frame(f);
    if(!scene){requestAnimationFrame(tick);return;}
    const fb=buffers[r.frames%2];
    counting=probe.stats.intervals.length>0;
    renderer.render(f,scene,fb);
    counting=false;
    if(renderer.stage){
     const {renderer:three,xrRT}=renderer.stage;
     if(three.properties.get(xrRT).__webglFramebuffer!=null||three.getRenderTarget()!=null)
      throw Error('External target retained outside draw');
    }
    if(probe.stats.done||params.has('quick')&&r.frames>=10){
     probe.stats.syncQueries=syncQueries;
     probe.stats.glError=gl.getError();
     probe.png=screenshot(gl,fb);
     probe.dispose=()=>{
      renderer.dispose();
      if(!buffers.every(b=>gl.isFramebuffer(b))||gl.getError())throw Error('Borrowed framebuffer damaged at dispose');
     };
     resolve();
    }else requestAnimationFrame(tick);
   }catch(error){reject(error);}
  }
  requestAnimationFrame(tick);
 });
}

import {createCanary} from './canary.js';
import {animateDemonstration} from '/ar/xr/objects/snap-demonstration.js';

function pose({center,yaw}){
 const m=translated(...center);
 m[0]=m[10]=Math.cos(yaw);m[8]=Math.sin(yaw);m[2]=-m[8];
 return m;
}

function handInput(mesh,root){
 // Convert the bundled articulated snap pose to the same joint input used by XRVirtualHands.
 animateDemonstration(mesh,multiply(root,translated(.065,.95,2.06)),{closing:.35});
 const joints=[];
 mesh.jointOrder.forEach((joint,i)=>{
  joints[joint]=multiply(mesh.palette.subarray(i*16,i*16+16),invert4(mesh.inverseBindings[i]));
 });
 return {kind:'hand',handedness:'left',jointMatrices:joints};
}

function lensAt(root){
 return {mode:1,style:'core',clock:0,opacity:1,radius:.225,
  center:point(root,[-.162,.88,1.02]),normal:Array.from(root.slice(8,11)),
  right:Array.from(root.slice(0,3)),up:[0,1,0]};
}

export async function install(renderer,fixture,signal,params){
 const gl=renderer.gl,canary=createCanary(gl),hands=renderer.virtualHands;
 await renderer.enableProbe(signal,{canary});
 hands.prepare(true,[]);
 await hands.loading;signal.throwIfAborted();
 if(hands.status!=='ready')throw Error('Native hand mesh did not load');
 const actor=renderer.motions.get(fixture.motions[0].token);
 const results={};
 const render=renderer.render.bind(renderer);
 let n=0,validated=false;
 renderer.render=(f,scene,fb)=>{
  const count=render(f,scene,fb);
  if(!validated&&n>=6&&actor.metrics.points>0){
   validated=true;
   try{
    Object.assign(results,measure(renderer,render,f,scene,fb,params));
    canary.stop();
    renderer.stage.canary=null;
    render(f,scene,fb);
   }catch(error){
    window.probe.stats.errors.push(String(error.stack||error));
    throw error;
   }
  }
  return count;
 };
 return {
  prepare(f){
   n++;
   const m=pose(fixture.stageRoot);
   fixture.lens=lensAt(m);
   fixture.virtualHand=true;
   fixture.handInputs=[handInput(hands.meshes.get('left'),m)];
   fixture.playbackRate=validated?1:0;
   return validated;
  },
  report(){
   return {...results,canary:canary.report(),depth:actor.renderer.depthProbe,
    allocations:actor.renderer.accumAllocations,draws:renderer.stage.renderer.info.render.calls};
  }
 };
}

function measure(renderer,render,f,scene,fb,params){
 const gl=renderer.gl;
 const snapshots={};
 const root=pose(scene.stageRoot);
 const cases=[
  ['empty',{motions:[],lens:null,virtualHand:false}],
  ['wall',{lens:null,virtualHand:false}],
  ['open',{lens:null,virtualHand:false,probe:{wall:false}}],
  ['openEmpty',{motions:[],lens:null,virtualHand:false,probe:{wall:false}}],
  ['hand',{lens:null}],
  ['handEmpty',{motions:[],lens:null}],
  ['hole',{motions:[],virtualHand:false}],
  ['cut',{virtualHand:false}],
  ['noStars',{motions:[],lens:null,virtualHand:false,probe:{stars:false}}],
  ['noBeam',{lens:null,virtualHand:false,probe:{beam:false}}],
  ['noBeamEmpty',{motions:[],lens:null,virtualHand:false,probe:{beam:false}}]
 ];
 if(params.has('desktop'))cases.push(['opaque',{motions:[],virtualHand:false},'opaque'],
  ['additive',{motions:[],virtualHand:false},'additive']);
 const regions=f.views.map(({viewport:v})=>{
  const scale=Math.min(1,600/v.height),w=Math.round(v.width*scale),h=Math.round(v.height*scale);
  // On real hardware limit retained readback to a centre crop.
  return {x:v.x+Math.floor((v.width-w)/2),y:v.y+Math.floor((v.height-h)/2),w,h};
 });
 const tags=[],lowAlpha=[];
 // Read both modes at the same frozen actor pose. Keep a small per-eye band for comparison.

 for(const [name,changes,blend] of cases){
  const frame=blend?{...f,environmentBlendMode:blend}:f;
  render(frame,{...scene,...changes,probe:{...changes.probe,freeze:true}},fb);
  gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
  snapshots[name]=regions.map(({x,y,w,h},i)=>{
   const data=new Uint8Array(w*h*4);
   gl.readPixels(x,y,w,h,gl.RGBA,gl.UNSIGNED_BYTE,data);
   if(name==='open'){
    let count=0,total=0;
    for(let j=3;j<data.length;j+=4)if(data[j]>79&&data[j]<112){count++;total+=data[j]-79;}
    lowAlpha.push({count,meanAboveGlass:count?total/count:0});
   }
   if(name==='wall'){
    const v=f.views[i].viewport,tag=new Uint8Array(4);
    gl.readPixels(v.x+Math.floor(.04*v.width),v.y+Math.floor(.96*v.height),1,1,gl.RGBA,gl.UNSIGNED_BYTE,tag);
    tags.push(Array.from(tag));
   }
   return data;
  });
  const error=gl.getError();
  if(error)throw Error(name+' GL error '+error);
 }
 const pixels=f.views.map((view,i)=>{
  const {x,y,w,h}=regions[i],v=view.viewport;
  const data=Object.fromEntries(Object.entries(snapshots).map(([k,a])=>[k,a[i]]));
  const offset=p=>{
   const mv=multiply(view.viewMatrix,root),q=point(mv,p),c=point(view.projection,q);
   const u=v.x+Math.floor((1-c[0]/q[2])*v.width/2)-x;
   const t=v.y+Math.floor((1-c[1]/q[2])*v.height/2)-y;
   return u<0||u>=w||t<0||t>=h?-1:(t*w+u)*4;
  };
  const rgb=(k,p)=>Array.from(data[k].slice(offset(p),offset(p)+4));
  const diff=(a,b,j)=>Math.max(...[0,1,2].map(k=>Math.abs(data[a][j+k]-data[b][j+k])));
  const m={eye:view.eye,tag:tags[i],covered:0,leaks:0,handPixels:0,handOccluded:0,
   clearPixels:0,revealed:0,additiveChanged:0,alphaDrift:0,beamChanges:0,beamOccluded:0,opaqueHoles:0,
   cards:[0,1,2,3,4].map(j=>rgb('empty',[-.94+.16*j,1.62,-.107])),
   glass:rgb('empty',[.65,1.22,-.52]),hole:rgb('hole',[-.25,.88,.45])};
  for(let j=0;j<w*h*4;j+=4){
   const wall=data.empty[j]===48&&data.empty[j+1]===96&&data.empty[j+2]===115;
   if(wall&&diff('open','openEmpty',j)>15){
    m.covered++;if(diff('wall','empty',j)>1)m.leaks++;
   }
   if(diff('handEmpty','empty',j)>8){
    m.handPixels++;
    if(diff('wall','empty',j)>15&&diff('hand','handEmpty',j)<3)m.handOccluded++;
   }
   if(wall&&data.hole[j+3]===0){
    m.clearPixels++;if(data.cut[j+3]>10)m.revealed++;
   }
   if(diff('empty','noStars',j)>4)m.additiveChanged++;
   if(data.empty[j+3]!==data.noStars[j+3])m.alphaDrift++;
   if(diff('wall','noBeam',j)>8)m.beamChanges++;
   if(diff('empty','noBeamEmpty',j)>15&&diff('wall','empty',j)>15&&diff('wall','noBeam',j)<=2)m.beamOccluded++;
   if(wall&&data.opaque&&data.opaque[j+3]!==255)m.opaqueHoles++;
  }
  if(data.opaque){
   m.opaque=rgb('opaque',[-.25,.88,.45]);
   m.additive=rgb('additive',[-.25,.88,.45]);
  }
  return m;
 });
 return {pixels,lowAlpha};
}
