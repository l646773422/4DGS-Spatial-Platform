const assert=require('node:assert/strict');
(async()=>{
 const {fitSurfacePlanes,SurfaceDiscovery,pickSurface}=await import('../../ar/surface-detection.js');
 const {surfaceFrame}=await import('../../ar/surfaces.js');
 const {perspective,lookAt}=await import('../../ar/gl-renderer.js');
 const {worldRay}=await import('../../ar/ground.js');
 const eye={x:0,y:1.5,z:0};
 const cloud=(kind,tilt,origin)=>{
  const frame=surfaceFrame(tilt,0),points=[];
  for(let i=-4;i<=4;i++)for(let j=-4;j<=4;j++)points.push({confidence:1,position:Object.fromEntries(['x','y','z'].map((key,k)=>
   [key,origin[key]+frame.right[k]*i*.08+frame.front[k]*j*.08+frame.normal[k]*Math.sin(i*3+j)*.004]))});
  return points;
 };
 const reality={position:eye,rotation:{x:-Math.sin(Math.PI/8),y:0,z:0,w:Math.cos(Math.PI/8)},intrinsics:perspective(1)};
 for(const [kind,tilt] of [['table',0],['wall',90],['slope',30]]){
  const points=cloud(kind,tilt,{x:0,y:.65,z:-.9}),planes=fitSurfacePlanes(points,eye);
  assert.equal(planes.length,1);assert.equal(planes[0].kind,kind);
  assert.ok(planes[0].rms<.005);assert.ok(planes[0].support>=70);
  const discovery=new SurfaceDiscovery();
  discovery.update({...reality,worldPoints:points},0);discovery.update({...reality,worldPoints:points},300);
  assert.equal(discovery.planes.some(p=>p.kind===kind),false,'A candidate requires three observations');
  discovery.update({...reality,worldPoints:points},600);
  const plane=discovery.planes.find(p=>p.kind===kind);assert.ok(plane);
  const selected=pickSurface(reality,[plane],{x:.5,y:.5});assert.ok(selected);
  assert.equal(selected.plane.kind,kind);
  assert.equal(pickSurface(reality,[plane],{x:.01,y:.01}),null,'Taps outside the visible patch cannot select its infinite plane');
  discovery.update({...reality,worldPoints:[]},2000);
  assert.equal(discovery.planes.some(p=>p.kind===kind),false,'Missing evidence expires');
  discovery.reset();assert.deepEqual(discovery.planes,[]);
 }
 const table=fitSurfacePlanes(cloud('table',0,{x:0,y:.65,z:-.9}),eye)[0];
 const floor={...table,kind:'floor',origin:{x:0,y:0,z:-1.6},halfWidth:3,halfDepth:3};
 assert.equal(pickSurface(reality,[floor,table],{x:.5,y:.5}).plane.kind,'table','Closer table wins over the ground behind it');
 assert.deepEqual(fitSurfacePlanes([{position:{x:0,y:0,z:0},confidence:1}],eye),[]);
 assert.deepEqual(fitSurfacePlanes(Array.from({length:40},(_,i)=>({position:{x:i/50,y:.5,z:-1},confidence:1})),eye),[],'Collinear points cannot establish a patch');
 assert.deepEqual(fitSurfacePlanes(cloud('table',0,{x:0,y:.65,z:-.9}).map(p=>({...p,confidence:.1})),eye),[]);
 const empty=new SurfaceDiscovery();
 assert.deepEqual(empty.update({...reality,rotation:{x:0,y:0,z:0,w:1},worldPoints:[]},0),[],'No usable evidence or nearby ground means no selectable plane');
 const mixed=[...cloud('table',0,{x:-.7,y:.7,z:-1}),...cloud('wall',90,{x:.7,y:.7,z:-1.5})];
 assert.deepEqual(fitSurfacePlanes(mixed,eye).map(p=>p.kind).sort(),['table','wall']);
 const view=lookAt([eye.x,eye.y,eye.z],[0,.5,-1]);
 const ray=worldRay({position:eye,intrinsics:perspective(1),view},.5,.5);
 assert.ok(Math.abs(ray.y+Math.SQRT1_2)<1e-6&&Math.abs(ray.z+Math.SQRT1_2)<1e-6);
 console.log('Point-supported planes, stable observations, bounded picking, nearest surface, expiry and desktop rays: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
