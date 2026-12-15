const assert=require('node:assert/strict');
const {timingIssues}=require('./analyze-jitter.cjs');

function validateProbe(run,{headset=false,mockSession=false,quick=false,stencil=false}={}){
 assert.deepEqual(run.errors,[]);
 assert.deepEqual(run.sessionErrors,[]);
 assert.equal(run.glError,0);
 assert.equal(run.views?.length,2);
 assert.deepEqual(run.views.map(([eye])=>eye).sort(),['left','right']);
 const session=headset||mockSession;
 if(session){
  assert.equal(run.phase,'running');
  assert.equal(run.sessionAcquired,true);
  assert.equal(run.visibility,'visible');
  assert.equal(run.antialias,false);
  assert.ok(['immersive-ar','immersive-vr'].includes(run.sessionMode));
  assert.equal(run.blend,run.sessionMode==='immersive-ar'?'alpha-blend':'opaque','Verify compositor blend before signoff');
 }
 assert.equal(run.actualFloat,run.mode==='float','No silent fallback to Direct');
 assert.ok(run.anchors>30000&&run.points>200000&&run.mlpExpands>=1,'Real v3 GPU output required');
 if(!quick){
  assert.equal(run.samples,360);
  assert.deepEqual(timingIssues(run),[]);
  if(!headset)assert.deepEqual(run.syncQueries,{getError:0,getParameter:0});
  assert.ok(run.sourceFrames.length>=8);
  assert.ok(run.mlpExpands>1);
 }
 if(headset){
  assert.equal(quick,false,'A short run cannot pass XR timing');
  assert.equal(run.done,true);
  assert.ok(run.meanHz>=72&&run.p95<=13.9,'72 Hz gate');
 }
 if(!run.stage)return;
 const {canary,depth,allocations,pixels}=run.diagnostics;
 assert.equal(canary.slots,30);
 assert.deepEqual(canary.failures,[]);
 assert.ok(canary.hits.every(n=>n>=6));
 assert.equal(pixels.length,2);
 assert.deepEqual(pixels.map(p=>p.eye).sort(),['left','right']);
 if(run.mode==='float'){
  assert.equal(depth.supported,true);
  assert.equal(depth.error,0);assert.equal(depth.samples,0);
  assert.equal(depth.attempts,1);assert.equal(allocations,1);
  if(stencil)assert.ok(depth.stencil>0,'Stencil unavailable');
  if(!headset)assert.deepEqual([depth.width,depth.height],[524,512]);
 }
 for(const p of pixels){
  const label=p.eye+' '+run.mode;
  assert.deepEqual(p.tag,p.eye==='left'?[255,0,0,255]:[0,0,255,255],label+' marker');
  assert.ok(p.covered>100,label+' negative control for wall');
  assert.equal(p.leaks,0,label+' splats through wall');
  assert.ok(p.handPixels>100&&p.handOccluded>30,label+' native depth prepass');
  assert.ok(p.additiveChanged>10,label+' active additive layer');
  assert.equal(p.alphaDrift,0,label+' additive alpha');
  assert.ok(p.beamChanges>100,label+' back light');
  if(run.blend==='alpha-blend'){
   assert.deepEqual(p.hole,[0,0,0,0],label+' transparent punch');
   assert.ok(p.clearPixels>100&&p.revealed>10,label+' punched depth must admit splats');
  }else if(run.blend==='opaque'){
   assert.equal(p.clearPixels,0,label+' no passthrough in VR');
  }
  if(!session){
   assert.equal(p.opaqueHoles,0);
   assert.deepEqual(p.opaque,[48,96,115,255]);
   assert.ok(p.additive[2]<p.opaque[2]&&p.additive[3]===255);
   assert.equal(p.glass[3],79);
   assert.deepEqual(p.cards,[[16,16,16,255],[64,64,64,255],[128,128,128,255],[185,129,104,255],[240,240,240,255]]);
   assert.ok(p.beamOccluded>100,label+' foreground splats should obscure beam');
  }
 }
}

module.exports={validateProbe};
