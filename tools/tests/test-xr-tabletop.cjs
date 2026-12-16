const assert=require('node:assert/strict');

(async()=>{
 const [{default:R},{XRObjectScene},{rectangularPlane},{translated},{demoObject},{buttons}]=await Promise.all([
  import('../../ar/vendor/objects/rapier.js'),import('../../ar/xr/objects/scene.js'),import('../../ar/xr/objects/room.js'),
  import('../../ar/spatial/math.js'),import('../../ar/objects/assets.js'),import('../../ar/xr/objects/panel.js')
 ]);
 await R.init();
 const cup={id:'cup',name:'Cup',kind:'object'},animation={id:'motion',name:'Motion',kind:'motion',defaultHeight:.4};
 const scene=new XRObjectScene(R,[cup,animation],{virtual:false,load:async()=>demoObject('cup'),
  media:{loadMotion:async()=>Symbol('motion'),releaseMotion(){},readMotion(){}},exit(){}});
 const floor=rectangularPlane('native-floor',translated(0,.065,0),4,4,null);
 const ceiling=rectangularPlane('native-ceiling',translated(0,2.98,0),4,4,null);
 const viewerMatrix=translated(0,1.6,0),down=(x,z)=>({origin:[x,1.45,z],direction:[0,-1,0]});
 const action=id=>scene.action({id,enabled:true});
 let time=0,planes=[floor,ceiling];
 const frame=(inputs=[])=>scene.frame({time:time+=16.7,spaceId:'room',planes,viewerMatrix,inputs});
 const hand=(tip,ray,closed)=>{
  const joints=Array(25).fill(null);
  joints[0]=[tip[0]-.03,tip[1]-.08,tip[2]];
  joints[4]=[tip[0]-(closed?.012:.06),tip[1],tip[2]];joints[8]=tip;
  return {id:'right',kind:'hand',handedness:'right',joints,ray};
 };
 const pinch=(tip,ray=down(tip[0],tip[2]))=>{
  frame([hand(tip,ray,false)]);
  return frame([hand(tip,ray,true)]);
 };
 try{
  frame();action('room');
  const roomView=frame();
  assert.deepEqual(roomView.guides.map(plane=>plane.id),['native-floor','native-ceiling'],'Room view must draw the two browser planes');
  assert.deepEqual(buttons(roomView.state).map(button=>button.id),['back'],'Room view only displays browser diagnostics');
  action('back');await scene.stage(cup);
  const target=down(-.65,-.85),tip=[-.65,1.15,-.85];
  assert.deepEqual(buttons(frame([hand(tip,target,false)]).state).map(button=>button.id),['cancel']);
  assert.equal(scene.report().aimedSurface,'地面');

  const tableHeight=.76;
  planes.push(rectangularPlane('native-table',translated(-.65,tableHeight,-.85),.25,.2,null));
  frame([hand(tip,down(-1.2,-.85),false)]);
  assert.equal(scene.report().aimedSurface,'地面','The tabletop has finite edges');
  assert.equal(scene.report().nativeRaised,1);
  frame([hand(tip,target,false)]);
  assert.equal(scene.report().aimedSurface,'水平面','An unlabeled tabletop works as soon as the browser returns it');
  pinch(tip,target);
  for(let i=0;i<65;i++)frame();
  const rest=scene.report().objects[0];
  assert.ok(rest.position.y>tableHeight&&rest.position.y<tableHeight+.12,'The static asset settles on the tabletop');
  assert.ok(Math.abs(rest.velocity.y)<.03);

  await scene.stage(animation);pinch([-.75,1.15,-.9],down(-.75,-.9));
  assert.ok(Math.abs(scene.report().motions[0].position.y-tableHeight)<.0001,'The animation starts at tabletop height');
  action('raise-floor');
  assert.ok(Math.abs(scene.report().motions[0].position.y-tableHeight)<.0001);
  assert.ok(Math.abs(scene.report().objects[0].position.y-rest.position.y)<.0001);
  console.log('PASS: read-only room plane view, immediate placement on an unlabeled WebXR tabletop, floor fallback and offset');
 }finally{scene.dispose();}
})().catch(error=>{console.error(error);process.exitCode=1;});
