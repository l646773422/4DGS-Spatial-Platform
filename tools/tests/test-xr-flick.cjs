const assert=require('node:assert/strict');

(async()=>{
 const [{default:R},{ObjectPhysics},{demoObject},{XRRoom,practicePlanes},{translated},{updateFlick}]=await Promise.all([
  import('../../ar/vendor/objects/rapier.js'),import('../../ar/objects/physics.js'),import('../../ar/objects/assets.js'),
  import('../../ar/xr/objects/room.js'),import('../../ar/spatial/math.js'),import('../../ar/xr/objects/hand-interaction.js')
 ]);
 await R.init();
 function ballOnFloor(blocked,handPadding=0){
  const physics=new ObjectPhysics(R,{handPadding}),room=new XRRoom(physics);
  room.update(practicePlanes(translated(0,1.6,0),false));
  if(blocked)physics.world.createCollider(R.ColliderDesc.cuboid(.006,.12,.12).setTranslation(-.07,.10,-1));
  const ball=physics.spawn(demoObject('ball'),[0,.045,-1],[0,0,0,1],1);
  for(let time=0;time<700;time+=16.7)physics.advance(time);
  return {physics,ball};
 }

 for(const [padding,blocked] of [[0,false],[.02,false],[.02,true]]){
  const {physics,ball}=ballOnFloor(blocked,padding);
  try{
   const {x,y,z}=ball.body.translation(),edge=z+ball.asset.primitive.radius+.012;
   assert.equal(physics.aim([-.22,y,edge],[1,0,0],true)?.item??null,padding&&!blocked?ball:null,
    'The XR tolerance catches a near miss and respects the wall');
   assert.equal(physics.contact([x,y,edge],0)?.item??null,padding?ball:null);
   assert.ok(Math.abs(physics.bottomHeight(ball))<.004,'Hand padding leaves physical floor contact in place');
  }finally{physics.dispose();}
 }
 const from=[-.14,.011,-1],to=[.02,.004,-1];
 for(const blocked of [false,true]){
  const {physics,ball}=ballOnFloor(blocked);
  try{
   const visible=physics.aim([-.22,ball.body.translation().y,-1],[1,0,0],true);
   assert.equal(visible?.item??null,blocked?null:ball,'A performance ray stops at the first solid surface');
   assert.equal(physics.flick(from,to,1),!blocked);
   assert.equal(physics.flickCount,blocked?0:1);
   assert.ok(blocked?Math.abs(ball.body.linvel().x)<.01:ball.body.linvel().x>.25);
  }finally{physics.dispose();}
 }

 const bent={reach:.049,extension:.80},straight={reach:.066,extension:.98};
 const state={flick:'waiting',last:null},strikes=[];
 const physics={flick:(from,to,speed)=>{strikes.push({from,to,speed});return true;}};
 const sample=(time,x,index,other=bent)=>{
  const pose={time,tip:index?[x,0,0]:null,fingers:[index,other,other,null]};
  const hit=updateFlick(physics,state,pose);state.last=pose;return hit;
 };
 assert.equal(sample(0,0,bent),false);
 assert.equal(sample(30,.025,bent),false,'Moving a bent finger with the hand must not strike');
 assert.equal(sample(60,.043,straight),true,'The first flick can begin with the index bent');
 assert.equal(sample(90,.061,straight),false,'A single stroke applies only one impulse');

 assert.equal(sample(120,.04,bent),false);
 assert.equal(sample(150,.04,null),false);
 assert.equal(sample(180,.062,straight),false,'Tracking recovery must not re-use a previous stroke');
 assert.equal(sample(210,.04,bent),false);
 assert.equal(sample(240,.062,straight,straight),false,'Opening several fingers together must not strike');
 assert.equal(strikes.length,1);
 console.log('PASS: ground-grazing flick moves a real Rapier ball, solid wall blocks it, first bent stroke works once, no wrist-sweep or tracking-recovery strike');
})().catch(error=>{console.error(error);process.exitCode=1;});
