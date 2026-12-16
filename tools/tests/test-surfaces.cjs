const assert=require('node:assert/strict');
(async()=>{
 const {surfaceFrame,surfaceMatrix,intersectSurface,SurfacePlacement}=await import('../../ar/surfaces.js');
 const {perspective,modelMatrix}=await import('../../ar/gl-renderer.js');
 const {actorTransform}=await import('../../ar/actor.js');
 const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,`${a} != ${b}`);
 const dot=(a,b)=>a.reduce((sum,v,k)=>sum+v*b[k],0);
 const apply=(m,p)=>Array.from({length:3},(_,r)=>m[r]*p[0]+m[4+r]*p[1]+m[8+r]*p[2]+m[12+r]);
 const origin={x:1.2,y:.8,z:-2};
 assert.deepEqual([...surfaceMatrix(origin,.7,.4)],[...modelMatrix(origin,.7,.4)]);
 const config={referenceHeight:2,pivot:[.3,-.2,.1],sourceRight:[1,0,0],sourceUp:[0,1,0],sourceFront:[0,0,1]};
 for(const tilt of [-150,-90,-25,0,25,90,150])for(const heading of [-135,0,47,180]){
  const plane={origin,...surfaceFrame(tilt,heading)};
  for(const axis of [plane.right,plane.normal,plane.front])near(dot(axis,axis),1);
  near(dot(plane.right,plane.normal),0);near(dot(plane.normal,plane.front),0);
  const m=actorTransform(config,origin,.6,.4,plane),pivot=apply(m,config.pivot),top=apply(m,[.3,1.8,.1]);
  for(let k=0;k<3;k++){near(pivot[k],[origin.x,origin.y,origin.z][k]);near(top[k]-pivot[k],plane.normal[k]*.6);}
  const upright=actorTransform(config,origin,.6,.4,plane,'upright');
  near(apply(upright,[.3,1.8,.1])[1]-origin.y,.6);
 }
 const reality={position:{x:0,y:1,z:1},rotation:{x:-Math.sin(Math.PI/8),y:0,z:0,w:Math.cos(Math.PI/8)},intrinsics:perspective(1)};
 const session=new SurfacePlacement();assert.equal(session.confirm(),false);
 for(const kind of ['floor','table','slope','wall']){
  session.reset(kind);assert.ok(session.seed(reality));
  const original=structuredClone(session.plane);
  assert.ok(session.lock());assert.ok(session.confirm());
  const anchor={...session.anchor};
  session.aim({...reality,position:{x:3,y:2,z:0}});
  assert.deepEqual(session.anchor,anchor,'Viewing from elsewhere cannot rewrite the placed world position');
  session.configure({distance:3});assert.deepEqual(session.plane,original,'A locked plane cannot be recalibrated accidentally');
  session.setOffset(.03);
  for(const [k,key] of ['x','y','z'].entries())near(session.anchor[key]-anchor[key],original.normal[k]*.03);
  session.move();assert.equal(session.phase,'preview');assert.deepEqual(session.plane,original);assert.ok(session.confirm());
  for(const key of ['x','y','z'])near(session.anchor[key],anchor[key]+original.normal[['x','y','z'].indexOf(key)]*.03);
 }
 session.reset('table');session.seed(reality);session.configure({lift:.15,tilt:40,heading:60});
 near(session.plane.origin.y,session.capture.eye.y+session.capture.ray.y*.8+.15);
 const result=intersectSurface(reality,session.plane);assert.ok(result.hit);
 near(dot([result.hit.position.x-session.plane.origin.x,result.hit.position.y-session.plane.origin.y,result.hit.position.z-session.plane.origin.z],session.plane.normal),0);
 session.reset('floor');assert.ok(session.selectPoint(reality,{x:.7,y:.65}));
 const selected={...session.target};
 assert.deepEqual(session.aim({...reality,position:{x:1,y:1.2,z:1}}).hit.position,selected,'A tapped selection stays in world space before confirmation');
 session.reset('table');session.seed(reality);
 const reference={...session.plane.origin};session.reset('table');session.seed(reality,{referencePoint:reference});
 assert.equal(session.plane.reference,'FEATURE_POINT');assert.equal(session.plane.source,'MANUAL_SURFACE');
 for(const key of ['x','y','z'])near(session.plane.origin[key],reference[key]);
 session.reset('table');session.seed(reality,{referencePoint:{x:100,y:1,z:1}});
 assert.equal(session.plane.reference,'MANUAL_DISTANCE','Unrelated or invalid feature points must not determine a surface');
 session.reset();assert.equal(session.anchor,null);assert.equal(session.plane,null);
 for(const tilt of [0,30,90]){
  const plane={id:'bounded',kind:'table',origin:{x:1,y:.6,z:-1},...surfaceFrame(tilt,25),halfWidth:.3,halfDepth:.2};
  assert.ok(session.selectPlane(plane,plane.origin));
  session.setTarget(Object.fromEntries(['x','y','z'].map((key,k)=>[key,plane.origin[key]+plane.right[k]*4-plane.front[k]*3+plane.normal[k]*2])));
  for(const [k,key] of ['x','y','z'].entries())near(session.target[key],plane.origin[key]+plane.right[k]*.3-plane.front[k]*.2);
  const final={...session.target};assert.ok(session.confirm());assert.deepEqual(session.anchor,final);
  assert.equal(session.setTarget(plane.origin),false,'A confirmed anchor ignores point adjustments');
 }
 console.log('Arbitrary surface frames, actor foot pivot, upright alignment, fixed anchors, normal offsets and reset: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
