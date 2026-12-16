const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const bytes=file=>{const data=fs.readFileSync(file);return data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength);};
const near=(actual,expected,tolerance)=>assert.ok(Math.abs(actual-expected)<tolerance,`${actual} vs ${expected}`);

(async()=>{
  const {makeHand}=await import('./mobile-hand-fixture.mjs');
  const {perspective,cameraView}=await import('../../ar/gl-renderer.js');
  const {surfaceFrame}=await import('../../ar/surfaces.js');
  const {project,fitHand,handInWorld,calibrationSample}=await import('../../ar/objects/hand-space.js');
  const {ObjectPhysics,HandActions}=await import('../../ar/objects/physics.js');
  const {demoObject}=await import('../../ar/objects/assets.js');
  const {screenHand,attachedHand}=await import('../../ar/objects/screen-grab.js');
  const {placementPlane,physicalPlane}=await import('../../ar/objects/placement-planes.js');
  const {readObj,readPly}=await import('../../ar/objects/ply.js');
  const {point}=await import('../../ar/spatial/math.js');
  const {default:R}=await import('../../ar/vendor/objects/rapier.js');await R.init();
  const fields={x:1,y:2,z:3,rot_0:0,rot_1:2,rot_2:0,rot_3:0,scale_0:Math.log(.01),scale_1:Math.log(.03),scale_2:Math.log(.02),
    opacity:Math.log(3),f_dc_0:.2,f_dc_1:0,f_dc_2:-.2};
  for(const i of Array.from({length:45},(_,i)=>String(i)).sort())fields[`f_rest_${i}`]=Number(i);
  const header=new TextEncoder().encode(`ply\nformat binary_little_endian 1.0\nelement vertex 1\n${Object.keys(fields).map(k=>`property float ${k}`).join('\n')}\nend_header\n`);
  const input=new Uint8Array(header.length+Object.keys(fields).length*4);input.set(header);
  Object.values(fields).forEach((v,i)=>new DataView(input.buffer).setFloat32(header.length+i*4,v,true));
  const decoded=readPly(input.buffer);
  assert.deepEqual([...decoded.position],[1,2,3,.75]);assert.deepEqual([...decoded.rotation],[0,1,0,0]);
  near(decoded.size[1],.03,.000001);near(decoded.color[0],.55641896,.000001);
  assert.deepEqual([...decoded.sh.slice(0,9)],[0,15,30,1,16,31,2,17,32]);
  const physics=new ObjectPhysics(R),actions=new HandActions(physics);
  const table={id:'table-old',source:'FEATURE_ESTIMATED_PLANE',origin:{x:0,y:0,z:-.5},...surfaceFrame(),halfWidth:.38,halfDepth:.3,updated:1};
  physics.observe([table],1);
  const ball=physics.place(demoObject('ball'),{x:0,y:0,z:-.5},table);
  const center=[0,.037,-.5],eye={x:.042,y:.12,z:.02};
  const aspect=.56,projection=perspective(aspect),view=cameraView(eye,{x:0,y:0,z:0,w:1});
  projection[8]=.08;projection[9]=-.035;
  const marker=[-.06,0,-.43];
  const touch=makeHand(point(view,marker),false,projection,project);
  const calibration=fitHand(touch.image,touch.world,projection,aspect);
  assert.ok(calibration,'off-center projection must be fitted');
  const metric=calibrationSample(calibration,projection,view,marker,aspect);
  near(metric,1,.035);
  const pose=(target,pinched,time,camera=view)=>{
    const sample=makeHand(point(camera,target),pinched,projection,project);
    const fit=fitHand(sample.image,sample.world,projection,aspect);assert.ok(fit);
    return handInWorld(fit,projection,camera,metric,time);
  };
  const ray=Object.values(eye).map((v,k)=>center[k]+.27*(v-center[k]));
  assert.deepEqual(project(projection,point(view,ray)).map(x=>x.toFixed(5)),project(projection,point(view,center)).map(x=>x.toFixed(5)));
  actions.update(pose(ray,false,10));
  const miss=actions.update(pose(ray,true,80));assert.equal(miss.outcome,'miss');assert.ok(miss.distance>.075);
  actions.update(pose(center,false,155));
  const caught=actions.update(pose(center,true,225));assert.equal(caught.outcome,'grabbed');assert.equal(physics.held.item,ball);
  const savedContact=physics.held.local.slice();
  const movedView=cameraView({x:.105,y:.15,z:.03},{x:0,y:Math.sin(.07),z:0,w:Math.cos(.07)});
  const moved=pose(center,true,295,movedView);
  assert.ok(Math.hypot(...moved.tip.map((v,i)=>v-center[i]))<.018);
  actions.update(moved);assert.deepEqual(physics.held.local,savedContact);
  actions.cancel();assert.equal(physics.held,null);assert.ok(Math.hypot(...Object.values(ball.body.linvel()))<.001);
  actions.update(pose(center,true,360));assert.equal(physics.held,null,'Tracking recovery requires opening first');
  actions.update(pose(center,false,405));actions.update(pose(center,true,475));
  actions.update(pose(center,true,545));actions.update(pose(center,false,615));
  assert.ok(Math.hypot(...Object.values(ball.body.linvel()))<.001,'A stationary release retains no launch velocity');
  actions.update(pose(center,false,650));actions.update(pose(center,true,680));
  actions.update(pose([center[0]+.13,center[1]+.06,center[2]],true,745));
  actions.update(pose([center[0]+.18,center[1]+.07,center[2]],false,810));
  assert.ok(ball.body.linvel().x>1&&ball.body.linvel().y>.45,'A moving release transfers its direction');
  ball.body.setLinvel({x:0,y:0,z:0},true);ball.body.setAngvel({x:0,y:0,z:0},true);
  const block=physics.place(demoObject('box'),{x:.115,y:0,z:-.5},table);
  assert.notEqual(ball.id,block.id);

  let simulation=1000;
  const step=n=>{for(let i=0;i<n;i++)physics.advance(simulation+=17);};
  step(60);near(ball.body.translation().y,.035,.006);
  physics.observe([],simulation);step(72);near(ball.body.translation().y,.035,.006);
  physics.observe([{...table,id:'table-new',origin:{x:.005,y:.009,z:-.495},updated:simulation}],simulation);
  assert.equal(physics.planes.length,1,'Rediscovered table must reuse its collider');
  const f=(x,closed,time)=>{
    const landmarks=Array.from({length:21},()=>[x,.04,-.5]);
    landmarks[5]=[-.146,.04,-.5];landmarks[4]=closed?[x-.006,.04,-.5]:[x-.05,.04,-.5];
    landmarks[8]=[x,.04,-.5];return {landmarks,time,tip:landmarks[8],pinch:[(landmarks[4][0]+x)/2,.04,-.5],axes:surfaceFrameAxes()};
  };
  actions.update(f(-.14,false,920));actions.update(f(-.105,true,980));actions.update(f(.015,false,1045));
  assert.equal(physics.flickCount,1,'One sweep of an extended index crosses the small target');
  actions.update(f(.017,false,1100));actions.update(f(.025,false,1150));assert.equal(physics.flickCount,1);
  step(16);assert.ok(block.body.translation().x>.13,'The struck ball moves the neighboring block');
  ball.body.setLinvel({x:-2.1,y:0,z:0},true);
  step(55);assert.ok(ball.body.translation().y<-.2,'A finite table has an edge');
  physics.dispose();

  const room=new ObjectPhysics(R);
  const wall={id:'wall',source:table.source,origin:{x:.24,y:.25,z:-.5},...surfaceFrame(90,-90),halfWidth:.4,halfDepth:.3,updated:2};
  room.observe([table],0);
  const shooter=room.place(demoObject('ball'),table.origin,table);
  room.observe([wall],1300);assert.equal(room.planes.length,2);
  shooter.body.setLinvel({x:2.2,y:0,z:0},true);
  for(let i=0;i<22;i++)room.advance(i*17);
  assert.ok(shooter.body.translation().x<.24,'A wall discovered later blocks the moving object');
  room.dispose();

  const screenWorld=new ObjectPhysics(R),gesture=new HandActions(screenWorld);
  screenWorld.observe([table],1);
  const front=screenWorld.place(demoObject('cup'),{x:0,y:0,z:-.46},table);
  const back=screenWorld.place(demoObject('cup'),{x:0,y:0,z:-.68},table);
  for(let i=0;i<12;i++)screenWorld.advance(i*17);
  const faceView=cameraView({x:0,y:front.body.translation().y,z:0},{x:0,y:0,z:0,w:1});
  let heldDepth=null;
  const screenPose=(p,closed,time)=>{
    const {image}=makeHand(p,closed,projection,project);
    const update=screenHand(image.map(p=>[p.x,p.y]),{projection,view:faceView,aspect,time},screenWorld,heldDepth);
    const result=gesture.update(update.hand,update.gesture);
    heldDepth=result.phase==='held'?update.depth:null;
    return result;
  };
  screenPose([0,0,-.25],false,220);
  assert.equal(screenPose([0,0,-.25],true,285).outcome,'grabbed');
  assert.equal(screenWorld.held.item,front,'The front cup wins when two objects overlap on screen');
  assert.ok(heldDepth>.35&&heldDepth<.46,'Hold depth comes from the cup and stays independent of hand depth');
  screenPose([.04,.035,-.25],true,350);
  assert.ok(screenWorld.held.target.p[0]>.05&&screenWorld.held.target.p[1]>.07);
  assert.equal(screenPose([.04,.035,-.25],false,415).outcome,'released');
  assert.equal(screenWorld.held,null);assert.ok(Math.abs(back.body.linvel().x)<.02);
  screenWorld.dispose();

  const throwing=new ObjectPhysics(R),throwActions=new HandActions(throwing);
  const landing={...table,id:'landing',origin:{x:0,y:0,z:-.8},halfWidth:3,halfDepth:3};
  throwing.observe([landing],1);
  const thrownAsset=demoObject('cup');
  const fingerImage=makeHand([.06,.04,-.5],true,projection,project).image.map(({x,y})=>[x,y]);
  const attachment=attachedHand(fingerImage,{projection,view:faceView,aspect,time:0},.188,null);
  const midpoint=[0,1].map(k=>(fingerImage[4][k]+fingerImage[8][k])/2);
  assert.deepEqual(attachment.aim,midpoint);
  project(projection,point(faceView,attachment.hand.pinch)).forEach((value,k)=>near(value,midpoint[k],.000001));
  assert.notDeepEqual(attachment.hand.pinch,attachment.hand.motionPoint);
  const throwPose=(p,time,closed,motionPoint=p,item=null)=>throwActions.update({
    time,axes:surfaceFrameAxes(),pinch:p,motionPoint,viewDirection:[0,0,-1]
  },{
    closed,open:!closed,attach:hand=>throwing.attach(hand,item,thrownAsset,2)
  });
  throwPose([0,.52,-.7],0,false);
  assert.equal(throwPose([0,.52,-.7],65,true).phase,'held');
  const thrown=throwing.held.item;
  near(thrown.body.translation().y,.52,.00001);
  near(thrown.body.translation().z,-.7-.076,.0001);
  assert.ok(throwing.contact([0,.52,-.7],.0001)?.item===thrown,'The cup wall meets the pinch point');
  throwPose([.14,.58,-.74],130,true);
  for(let i=0;i<5;i++)throwing.advance(132+i*16.7);
  assert.ok(thrown.body.translation().x>.025,'The attached body follows the pinch');
  assert.equal(throwPose([.26,.62,-.82],195,false).outcome,'released');
  assert.ok(thrown.body.linvel().x>1&&thrown.body.linvel().z<-.35,'Opening preserves the direction of the swing');
  for(let i=0;i<400;i++)throwing.advance(212+i*16.7);
  assert.ok(thrown.body.translation().x>.35&&thrown.body.translation().y<.14&&thrown.body.translation().y>0);
  assert.ok(Math.hypot(...Object.values(thrown.body.linvel()))<.045,'The thrown cup settles on the detected surface');
  throwPose([0,.52,-.7],7000,false);
  throwPose([0,.52,-.7],7065,true,[0,.52,-.7],thrown);
  throwPose([.08,.52,-.7],7130,false,[0,.52,-.7]);
  assert.ok(Math.hypot(...Object.values(thrown.body.linvel()))<.001,'Separating the fingertips without moving the hand drops the cup');
  throwing.dispose();

  const scan={position:{x:0,y:.5,z:0},rotation:{x:-Math.sin(Math.PI/8),y:0,z:0,w:Math.cos(Math.PI/8)},intrinsics:projection};
  const slope={...table,id:'slope',...surfaceFrame(32,0),seen:3,support:50,rms:.004};
  const ground={...table,id:'ground',source:'ENGINE_ESTIMATED_GROUND',halfWidth:1.25,halfDepth:1.25};
  assert.equal(placementPlane(scan,[slope,wall,ground,table]).id,table.id);
  assert.equal(placementPlane(scan,[slope,wall,ground]).id,'ground');
  assert.equal(placementPlane(scan,[slope,wall]),null);
  assert.equal(physicalPlane(slope),false);assert.equal(physicalPlane({...slope,seen:5}),true);assert.equal(physicalPlane(wall),true);

  const root=path.join(__dirname, '../../ar/content/objects');
  const catalog=JSON.parse(fs.readFileSync(path.join(root,'catalog.json')));
  // The sixth asset is distributed separately. Exercise the same six real
  // pairs when installed without putting the optional PLY in the public catalog.
  const optional=JSON.parse(fs.readFileSync(path.join(root,'../optional-assets.manifest.json')));
  const humanPack=optional.objects.find(i=>i.id==='human_100k');
  assert.equal(humanPack.name,'人物 · 10万点');
  catalog.items.push(humanPack);
  assert.deepEqual(catalog.items.map(i=>i.name),['yes_hand','Jake','Kunkun','Shiba','Squirtle','人物 · 10万点']);
  const measurements=new ObjectPhysics(R);measurements.observe([table],0);
  for(const item of catalog.items){
    const asset=name=>path.join(root,item.resources[name].path);
    const gs=readPly(bytes(asset('ply'))),source=readObj(fs.readFileSync(asset('obj'),'utf8'));
    assert.ok(gs.count>1000&&(item.size<.5?source.triangles.length>gs.count:source.triangles.length>=36));
    const calibrated=readObj(fs.readFileSync(asset('physics'),'utf8'));
    const ranges=[0,1,2].map(k=>{
      const values=calibrated.vertices.filter((_,i)=>i%3===k);return Math.max(...values)-Math.min(...values);
    });
    near(Math.max(...ranges),item.size,.00001);
    const collider=JSON.parse(fs.readFileSync(asset('collider')));
    const hullEdges=[0,1,2].map(axis=>{
      const values=collider.hulls.flatMap(hull=>hull.filter((_,i)=>i%3===axis));return Math.max(...values)-Math.min(...values);
    });
    near(Math.max(...hullEdges),item.size,.002);
    const instance=measurements.place({...item,collider},table.origin,table);
    near(instance.body.mass(),collider.mass,.000001);
    const minimum=Math.min(...collider.hulls.map(h=>Math.min(...h.filter((_,i)=>i%3===1))));
    near(instance.body.translation().y+minimum,.002,.000001);
    if(item.id==='yes_hand'){
      const originalId=instance.id,before=instance.colliders[0].vertices();
      measurements.resize(instance,10);
      const scaled=instance.colliders[0].vertices();
      near(Math.max(...scaled),10*Math.max(...before),.0001);
      near(instance.body.translation().y+minimum*10,.002,.000001);
      assert.equal(instance.id,originalId);
      near(instance.body.mass(),collider.mass*1000,.0001);
      near(instance.body.principalInertia().x,collider.inertia[0]*1e5,.00003);
      measurements.resize(instance,1);
      near(instance.body.translation().y+minimum,.002,.000001);
    }
  }
  measurements.dispose();
  const standing=new ObjectPhysics(R);standing.observe([table],0);
  const humanItem=catalog.items.find(i=>i.id==='human_100k');
  const humanCollider=JSON.parse(fs.readFileSync(path.join(root,humanItem.resources.collider.path)));
  const human=standing.place({...humanItem,collider:humanCollider},table.origin,table);
  for(let i=0;i<180;i++)standing.advance((i+1)*17);
  const hPos=human.body.translation(),hRot=human.body.rotation();
  const hUpY=1-2*(hRot.x*hRot.x+hRot.z*hRot.z),hSpeed=Math.hypot(...Object.values(human.body.linvel()));
  assert.ok(hPos.y>=.84&&hPos.y<=.87,`human_100k settles upright at half-height: y=${hPos.y}`);
  assert.ok(hUpY>.999,`human_100k remains upright: upY=${hUpY}`);
  assert.ok(hSpeed<.02,`human_100k settles still: speed=${hSpeed}`);
  standing.dispose();
  console.log('PASS: spatial and screen grabs, fingertip attachment and ballistic landing, retained model ID with scaled support/collider/mass/inertia, horizontal guides and six real asset pairs');
})().catch(error=>{console.error(error);process.exitCode=1;});

function surfaceFrameAxes(){return [[1,0,0],[0,1,0],[0,0,1]];}
