const path=require('node:path'),{pathToFileURL}=require('node:url'),assert=require('node:assert/strict');
(async()=>{
 const load=async file=>import(pathToFileURL(path.resolve(file)).href);
 const {estimateGroundHit}=await load('ar/ground.js');
 const {perspective,cameraView,multiply}=await load('ar/gl-renderer.js');
 for(const aspect of [.46,1,2.1])for(const x of [.2,.5,.8]){
  const projection=perspective(aspect);projection[8]=.12;projection[9]=-.07;
  const reality={position:{x:.3,y:1.2,z:.2},rotation:{x:-Math.sin(Math.PI/8),y:0,z:0,w:Math.cos(Math.PI/8)},intrinsics:projection};
  const result=estimateGroundHit(reality,{x,y:.6});assert.equal(result.reason,null);assert.equal(result.hit.position.y,0);
  const m=multiply(projection,cameraView(reality.position,reality.rotation)),p=result.hit.position;
  const v=[p.x,p.y,p.z,1],clip=[0,0,0,0];for(let r=0;r<4;r++)for(let c=0;c<4;c++)clip[r]+=m[c*4+r]*v[c];
  assert.ok(Math.abs((clip[0]/clip[3]+1)/2-x)<1e-5);
  assert.ok(Math.abs((1-clip[1]/clip[3])/2-.6)<1e-5);
  assert.equal(estimateGroundHit(reality,{height:.2,x,y:.6}).hit.position.y,.2);
 }
 const reality={position:{x:0,y:1,z:0},rotation:{x:0,y:0,z:0,w:1},intrinsics:perspective(1)};
 assert.equal(estimateGroundHit(reality,{x:.5,y:.5}).reason,'look-down');
 assert.equal(estimateGroundHit({...reality,intrinsics:new Float32Array(16)}).reason,'invalid-camera');
 assert.equal(estimateGroundHit(reality,{height:2}).reason,'camera-below-floor');
 assert.equal(estimateGroundHit(reality,{y:.6}).reason,'too-far');
 console.log('PASS: calibrated ray/ground projection round-trip, asymmetric intrinsics, manual height, invalid camera and shallow gaze guards');
})().catch(e=>{console.error(e);process.exitCode=1});
