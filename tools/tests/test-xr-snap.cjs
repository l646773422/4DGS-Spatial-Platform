const assert=require('node:assert/strict');

const contact=[.004,.044,.038],release=[-.004,-.012,.018];
const thumb=[-.015,.047,.039],index=[.026,.073,.020];

async function checkSceneHands(){
 const [{default:R},{XRObjectScene},{demoObject},{translated}]=await Promise.all([
  import('../../ar/vendor/objects/rapier.js'),import('../../ar/xr/objects/scene.js'),
  import('../../ar/objects/assets.js'),import('../../ar/spatial/math.js')
 ]);
 await R.init();
 const skinChanges=[];
 const scene=new XRObjectScene(R,[],{virtual:true,media:{},onHandSkinChange:skin=>skinChanges.push(skin)});
 const viewerMatrix=translated(0,1.6,0);
 const hand=(side,joints,ray)=>({id:side,kind:'hand',handedness:side,joints:Array.from({length:21},(_,i)=>joints[i]??null),ray});
 const frame=(time,...inputs)=>scene.frame({time,viewerMatrix,spaceId:'room',planes:[],inputs});
 const snap=(side,time,options)=>hand(side,pose(time,options).joints);
 const aim={origin:[-.25,1.2,-.2],direction:[0,0,-1]};
 const pinch=(closed)=>hand('right',[[0,1,0],null,null,null,[0,1.1,0],null,null,null,[closed?.012:.06,1.1,0]],aim);
 try{
  assert.equal(scene.handSkin,'titanium','New XR scenes default to titanium virtual hand skin');
  assert.equal(scene.ui.handSkin,'titanium','UI exposes default titanium virtual hand skin');
  scene.action({id:'hand-skin:frosted',enabled:true});
  assert.equal(scene.handSkin,'frosted','Selecting hand-skin:frosted updates scene.handSkin');
  scene.action({id:'hand-skin:cycle',enabled:true});
  assert.equal(scene.handSkin,'titanium','Cycling hand-skin switches back to titanium');
  assert.deepEqual(skinChanges,['frosted','titanium'],'Hand skin switches notify onHandSkinChange');
  frame(0);
  scene.physics.spawn(demoObject('cup'),[-.6,1,-.85],[0,0,0,1],1);
  for(let time=20;time<=1460;time+=20)frame(time,snap('right',time));
  assert.equal(frame(1480,snap('right',1480,{middle:release})).snapDetected,false,'A right-hand snap cannot reveal the scene');
  for(let time=1500;time<=2980;time+=20)frame(time,pinch(false),snap('left',time));
  for(let time=3000;time<=4040;time+=20){
   frame(time,pinch(false),snap('left',time,{indexTip:thumb}));
  }
  assert.equal(scene.ui.snapPhase,'ready','Touching the index finger leaves a completed charge ready');
  assert.equal(scene.ui.presentation,false,'A ready snap takes priority over the left-hand menu hold');
  const result=frame(4060,pinch(true),snap('left',4060,{middle:release,indexTip:thumb}));
  assert.equal(result.snapDetected,true,'A left-hand release triggers even when the right hand pinches');
  assert.equal(result.display.phase,'revealing','A simultaneous right-hand pinch cannot swallow the release');
  scene.snapMode='quick';
  frame(4360,snap('left',4360));
  assert.equal(frame(4380,snap('left',4380,{middle:release})).display.phase,'hiding','Quick snaps also use the left hand');

  for(const phase of ['visible','revealing']){
   scene.reset('room');scene.show=true;scene.menu='show';
   scene.physics.spawn(demoObject('cup'),[-.6,1,-.85],[0,0,0,1],1);
   let exits=0;scene.exit=()=>{exits++;};
   frame(5000,snap('left',5000));
   assert.equal(frame(5020,snap('left',5020,{middle:release})).display.phase,'revealing');
   const cueTime=phase==='visible'?7500:5400;
   for(let time=5040;time<cueTime;time+=20)frame(time);
   assert.equal(scene.display.phase,phase);
   frame(cueTime,snap('left',cueTime));
   let time=cueTime+20;
   const outro=frame(time,snap('left',time,{middle:release}));
   assert.equal(outro.display.phase,'hiding',`A left-hand snap during ${phase} starts the outro`);
   assert.equal(outro.display.transition.direction,'exit');
   assert.equal(exits,0,'The outro plays before the session ends');
   for(let i=0;i<130;i++)frame(time+=20);
   assert.equal(exits,0,'The finished outro keeps the session open');
   assert.equal(scene.ui.opening,true,'The opening plaque returns between shows');
   frame(time+=20,snap('left',time));
   assert.equal(frame(time+=20,snap('left',time,{middle:release})).display.phase,'revealing','The next snap starts another show');
  }

  scene.reset('room');scene.show=false;
  scene.display={phase:'visible',progress:1,transition:null};
  const first=scene.physics.spawn(demoObject('ball'),[-.6,1,-.85],[0,0,0,1],1);
  scene.physics.spawn(demoObject('cup'),[.4,1,-1.2],[0,0,0,1],1);
  const aimAtProp=closed=>({...pinch(closed),ray:{origin:[-.6,1,-.2],direction:[0,0,-1]}});
  frame(21980);
  assert.equal(frame(22000,aimAtProp(false)).rays.length,1,'The editor shows its aim ray in touch mode');
  const picked=frame(22020,aimAtProp(true));
  assert.equal(picked.state.selectedId,`object:${first.id}`,'A distant edit pinch selects the aimed prop');
  assert.equal(scene.held,null,'An editor selection leaves the distant prop in place');

  scene.reset('room');scene.snapMode='charge';
  scene.physics.spawn(demoObject('ball'),[-.6,1,-.85],[0,0,0,1],1);
  for(let time=23000;time<=24600;time+=20){
   if(time>=23700&&time<=23920)frame(time);
   else frame(time,snap('left',time));
  }
  for(let time=24620;time<=24720;time+=20)frame(time,snap('left',time));
  assert.equal(scene.ui.snapPhase,'ready','The charge survives a short loss of the entire left hand');
  for(let time=24740;time<25080;time+=20)assert.equal(frame(time).snapDetected,false,'Tracking loss alone is not a release');
  assert.equal(frame(25080,snap('left',25080,{middle:release})).snapDetected,true);
 }finally{scene.dispose();}
}

 async function checkDemonstration(){
 const {loadHandProfile,XRVirtualHands,HAND_SKINS,DEFAULT_HAND_SKIN,handSkinFor}=await import('../../ar/xr/objects/virtual-hand.js');
 const {animateDemonstration}=await import('../../ar/xr/objects/snap-demonstration.js');
 const {snapDemonstration,GUIDE_DELAY}=await import('../../ar/xr/objects/curtain.js');
 const {point,identity,inverseRigid,distance}=await import('../../ar/spatial/math.js');
 const readFile=require('node:fs/promises').readFile,fetch=global.fetch;
 let mesh,rightMesh;
 try{
  global.fetch=async url=>new Response(await readFile(url));
  [mesh,rightMesh]=await Promise.all([loadHandProfile('left'),loadHandProfile('right')]);
 }finally{global.fetch=fetch;}
 assert.equal(mesh.layout.length,4,'Virtual hand GLBs expose POSITION, NORMAL, JOINTS_0, WEIGHTS_0');
 assert.equal(mesh.layout[0].count,1910,'Ultraleap left hand has 1910 vertices');
 assert.equal(rightMesh.layout[0].count,1910,'Ultraleap right hand has 1910 vertices');
 assert.equal(mesh.index.count,3780*3,'Ultraleap left hand has 3780 triangles');
 assert.deepEqual(HAND_SKINS.map(s=>s.id),['titanium','frosted'],'Only curated titanium and frosted skins are exposed');
 assert.equal(DEFAULT_HAND_SKIN,'titanium','Default hand skin is titanium');
 assert.equal(handSkinFor('unknown').id,'titanium','Unknown hand skin falls back to default titanium');
 assert.equal(handSkinFor('frosted').id,'frosted','handSkinFor resolves frosted skin');
 const probeHands=new XRVirtualHands(null);
 assert.equal(probeHands.skin,'titanium','XRVirtualHands initializes with default titanium skin');
 probeHands.setSkin('frosted');
 assert.equal(probeHands.skin,'frosted','XRVirtualHands.setSkin switches to frosted');
 probeHands.setSkin('bad');
 assert.equal(probeHands.skin,'titanium','XRVirtualHands.setSkin falls back to titanium for invalid input');
 probeHands.setEnvironment({id:'mr',reveal:0});
 const mrSky0=probeHands.skyColor[0];
 probeHands.setEnvironment({id:'snow-sunrise',reveal:1});
 assert.ok(probeHands.skyColor[0]>mrSky0&&probeHands.groundColor[2]>probeHands.groundColor[0],'Snow sunrise environment cools/brightens hand bounce lighting');
 probeHands.setEnvironment({id:'mr',reveal:0});
 mesh.palette=new Float32Array(16*mesh.jointOrder.length);
 const rest=mesh.inverseBindings.map(bind=>inverseRigid(bind).slice(12,15));
 let initial,openGap,closedGap,releasedGap,maxError=0;
 assert.equal(snapDemonstration(GUIDE_DELAY+2289).phase,'charge');
 assert.equal(snapDemonstration(GUIDE_DELAY+2290).phase,'gold');
 for(let elapsed=0;elapsed<=5290;elapsed+=10){
  const guide=snapDemonstration(GUIDE_DELAY+elapsed);
  animateDemonstration(mesh,identity(),guide);
  const joints=[];
  mesh.jointOrder.forEach((joint,i)=>{joints[joint]=point(mesh.palette.subarray(i*16,i*16+16),rest[i]);});
  const lengths=joints.slice(1).map((p,i)=>distance(p,joints[[1,5,10,15,20].includes(i+1)?0:i]));
  initial??=lengths;
  lengths.forEach((l,i)=>{maxError=Math.max(maxError,Math.abs(l-initial[i]));});
  const gap=distance(joints[4],joints[14]);
  if(elapsed===0)openGap=gap;
  if(guide.phase==='gold')closedGap=gap;
  if(elapsed===3200)releasedGap=gap;
 }
 assert.ok(maxError<.0001,`Snap demonstration bone length changed by ${(maxError*1000).toFixed(2)} mm`);
 assert.ok(closedGap<.012&&openGap>closedGap+.025&&releasedGap>closedGap+.025,'The thumb and middle finger meet and separate during the demonstration');
}

function pose(time,{middle=contact,middleDistal=null,thumbTip=thumb,indexTip=index,shift=0,palmLengthScale=1,missingWrist=false}={}){
 const joints=[];
 joints[0]=missingWrist?null:[-.01*palmLengthScale,.01-.08*palmLengthScale,0];joints[4]=thumbTip;joints[8]=indexTip;
 joints[9]=[0,.01,0];joints[11]=middleDistal;joints[12]=middle;
 const gap=indexTip?Math.hypot(...indexTip.map((v,i)=>v-thumbTip[i])):null;
 return {time,gap,joints:joints.map(point=>point&&[point[0]+shift,point[1],point[2]])};
}

(async()=>{
 const {updateSnap,snapFeedback}=await import('../../ar/xr/objects/hand-interaction.js');
 const opened={middle:release};
 const sideContact={middle:[.004,.062,.04],middleDistal:[-.004,.022,.025],thumbTip:[-.013,.028,.024]};
 const sideRelease={...opened,middleDistal:[-.01,-.001,.016],thumbTip:[-.036,.043,.045]};
 const nearbyIndex={indexTip:[-.034,.064,.048]};
 const touchingIndex={indexTip:[-.019,.05,.043]};
 const slowRelease=Array.from({length:30},(_,i)=>pose(40+i*20,{
  middle:contact.map((v,j)=>v+(release[j]-v)*(i+1)/30),
 }));
 const cases=[
  ['ordinary snap',1,[pose(0),pose(20),pose(40,opened)]],
  ['only one sampled contact frame',1,[pose(0),pose(34,opened)]],
  ['finger pad contact away from the tip',1,[pose(0,sideContact),pose(20,sideContact),pose(54,sideRelease)]],
  ['relaxed index finger close to the thumb',1,[pose(0,nearbyIndex),pose(20,nearbyIndex),pose(55,{...nearbyIndex,...opened})]],
  ['late but continuous release sample',1,[pose(0),pose(20),pose(132,opened)]],
  ['recoil and then a separate snap',2,[pose(0),pose(34,opened),pose(68),pose(102,opened),pose(230),pose(264,opened)]],
  ['held contact',0,[pose(0),pose(20),pose(40)]],
  ['whole-hand movement',0,[pose(0),pose(20),pose(40,{shift:.15})]],
  ['thumb moves away without middle-finger curl',0,[pose(0),pose(20),pose(40,{thumbTip:[-.052,.048,.055]})]],
  ['slow opening',0,[pose(0),pose(20),...slowRelease]],
  ['thumb-index pinch',0,[pose(0,touchingIndex),pose(20,touchingIndex),pose(40,{...touchingIndex,...opened})]],
  ['lost joint before the release',0,[pose(0),pose(20),pose(40,{middle:null}),pose(60,opened)]],
  ['stale contact',0,[pose(0),pose(20),pose(200,opened)]],
 ];
 const failures=[];
 for(const [name,expected,frames] of cases){
  const state={snap:null,last:null};let detected=0;
  for(const sample of frames){if(updateSnap(state,sample))detected++;state.last=sample;}
  if(detected!==expected)failures.push({name,detected,expected});
 }
 assert.deepEqual(failures,[]);
 const readyFrame=72,releaseTime=1480;
 const hold=(options,length=readyFrame+2)=>Array.from({length},(_,i)=>pose(i*20,options));
 const charged=hold();
 const soft={middle:[.004,.035,.031],thumbTip:[-.031,.055,.045]};
 const replay=(frames,mode='charge')=>{
  const state={snap:null,last:null};
  return frames.map(sample=>{
   const detected=updateSnap(state,sample,mode),feedback=snapFeedback(state,sample.time);
   state.last=sample;return {detected,feedback};
  });
 };
 assert.equal(replay(hold(undefined,37)).at(-1).feedback?.phase,'charging','The charge is still building at the old 720 ms threshold');
 const guided=replay([...charged,pose(releaseTime,soft),pose(releaseTime+40,soft)]);
 assert.equal(guided[5].feedback,null,'Brief contact stays quiet');
 assert.equal(guided[6].feedback?.phase,'charging');
 assert.ok(guided[15].feedback?.progress>0&&guided[15].feedback?.progress<1);
 assert.equal(guided[readyFrame-1].feedback?.phase,'charging');
 assert.equal(guided[readyFrame].feedback?.phase,'ready');
 assert.equal(guided[readyFrame].feedback?.readyFor,0,'The mist burst starts when charge becomes ready');
 const [held,openedCharge,flash]=guided.slice(readyFrame+1);
 assert.equal(held.feedback?.readyFor,20,'The ready cue advances while holding');
 assert.equal(held.detected,false,'Holding a charged contact does not trigger it');
 assert.equal(openedCharge.detected,true,'A charged release accepts a small separation');
 assert.equal(openedCharge.feedback?.phase,'released');
 assert.deepEqual(openedCharge.feedback.position,held.feedback.position);
 assert.ok(flash.feedback?.progress>openedCharge.feedback?.progress,'The release pulse advances');
 assert.equal(replay([...charged,pose(releaseTime,soft)],'quick').at(-1).detected,false,'The same release requires charged confidence');
 const nearOpen={thumbTip:[-.024,.044,.038]};
 const outsideScaledContact={thumbTip:[-.018,.044,.038]};
 const outsideMetreContact={...outsideScaledContact,palmLengthScale:1.3};
 for(const [name,options] of [['28 mm open hand',nearOpen],['22 mm on typical palm',outsideScaledContact],
  ['22 mm on a large palm',outsideMetreContact]]){
  assert.ok(replay(hold(options)).every(({feedback,detected})=>!feedback&&!detected),name);
 }
 const drift=(start,options)=>hold(options).map((_,i)=>pose(start+i*20,options));
 assert.ok(replay([...charged.slice(0,5),...drift(100,outsideScaledContact)]).every(({feedback})=>!feedback),
  'Loose proximity before the cue resets contact');
 assert.equal(replay([...charged.slice(0,10),...drift(200,nearOpen)]).at(-1).feedback,null,
  'Drifting away during charge cancels the cue');
 assert.equal(replay([...charged.slice(0,10),...drift(200,outsideScaledContact)]).at(-1).feedback?.phase,'ready',
  'Small tracking drift after the cue keeps a deliberate charge');
 assert.equal(replay([...charged.slice(0,10),...drift(200,{thumbTip:[-.020,.044,.038]})]).at(-1).feedback?.phase,'ready',
  'A started charge tolerates a 24 mm gap');
 assert.equal(replay(hold({thumbTip:[-.009,.047,.039],indexTip:[-.032,.047,.039]})).at(-1).feedback?.phase,'ready',
  'Clear thumb–middle contact can start with the index nearby');
 assert.equal(replay([...charged.slice(0,10),...drift(200,{indexTip:[-.038,.047,.039]})]).at(-1).feedback?.phase,'ready',
  'Relaxing the index beside the middle finger does not break the charge');
 assert.equal(replay([...charged.slice(0,10),...drift(200,{missingWrist:true,indexTip:null})]).at(-1).feedback?.phase,'ready',
  'Established contact keeps counting while the thumb and middle finger are still tracked');
 const gentleThumb={thumbTip:[-.048,.047,.039]};
 const interrupted=Array.from({length:78},(_,i)=>pose(i*20,i>=25&&i<=28?{middle:null}:undefined));
 const resumed=replay(interrupted);
 assert.equal(resumed[72].feedback?.phase,'charging','Missing frames do not count toward the charge');
 assert.equal(resumed.at(-1).feedback?.phase,'ready','A brief loss of middle-finger tracking preserves the charge');
 const releases=[
  ['thumb moves alone',[...charged,pose(releaseTime,gentleThumb)]],
  ['slow opening after ready',[...charged,...slowRelease.map(sample=>({...sample,time:sample.time+1440}))]],
  ['opening after holding for five seconds',[...hold(undefined,251),pose(5020,gentleThumb)]],
  ['index touches thumb during opening',[...charged,pose(releaseTime,{...gentleThumb,indexTip:[-.047,.05,.04]})]],
  ['index tracking drops during opening',[...charged,pose(releaseTime,{...gentleThumb,indexTip:null})]],
  ['wrist and index are occluded during opening',[...charged,pose(releaseTime,{...opened,missingWrist:true,indexTip:null})]],
  ['middle tracking drops briefly during opening',[...charged,pose(releaseTime,{middle:null}),pose(releaseTime+20,opened)]],
  ['pad slides out of contact',[...hold(sideContact),pose(releaseTime,{...sideContact,thumbTip:[-.04,.028,.024]})]],
 ];
 for(const [name,frames] of releases)assert.equal(replay(frames).filter(sample=>sample.detected).length,1,name);
 const guarded=[
  ['very short contact',[pose(0),pose(20,opened)]],
  ['release just before ready',[...charged.slice(0,readyFrame),pose(1440,opened)]],
  ['jitter while ready',[...charged,pose(releaseTime,{thumbTip:[-.019,.048,.039]})]],
  ['ordinary index pinch',hold(touchingIndex)],
  ['index tracking missing throughout charge',hold({indexTip:null})],
  ['long tracking loss after ready',[...charged,pose(releaseTime,{middle:null}),pose(releaseTime+680,opened)]],
  ['stale tracked release',[...charged,pose(releaseTime+680,opened)]],
  ['optional distal tracking drops while still touching',[...hold(sideContact),pose(releaseTime,{...sideContact,middleDistal:null})]],
 ];
 for(const [name,frames] of guarded)assert.ok(replay(frames).every(sample=>!sample.detected),name);
 await checkSceneHands();
 await checkDemonstration();
 console.log('PASS: 1440 ms charge, transient hand tracking, left-hand release, snap outro and replay');
})().catch(error=>{console.error(error);process.exitCode=1;});
