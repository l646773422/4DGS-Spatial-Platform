const assert=require('node:assert/strict');

const contact=[.004,.044,.038],release=[-.004,-.012,.018];
const thumb=[-.015,.047,.039],index=[.026,.073,.020];

async function checkDemonstration(){
 const {loadHandProfile}=await import('../ar/xr/objects/virtual-hand.js');
 const {animateDemonstration}=await import('../ar/xr/objects/snap-demonstration.js');
 const {snapDemonstration,GUIDE_DELAY}=await import('../ar/xr/objects/curtain.js');
 const {point,identity,inverseRigid,distance}=await import('../ar/spatial/math.js');
 const readFile=require('node:fs/promises').readFile,fetch=global.fetch;
 let mesh;
 try{
  global.fetch=async url=>new Response(await readFile(url));
  mesh=await loadHandProfile('right');
 }finally{global.fetch=fetch;}
 mesh.palette=new Float32Array(16*mesh.jointOrder.length);
 const rest=mesh.inverseBindings.map(bind=>inverseRigid(bind).slice(12,15));
 let initial,openGap,closedGap,releasedGap,maxError=0;
 for(let elapsed=0;elapsed<=4650;elapsed+=10){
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
  if(elapsed===3000)releasedGap=gap;
 }
 assert.ok(maxError<.0001,`Snap demonstration bone length changed by ${(maxError*1000).toFixed(2)} mm`);
 assert.ok(closedGap<.012&&openGap>closedGap+.025&&releasedGap>closedGap+.025,'The thumb and middle finger meet and separate during the demonstration');
}

function pose(time,{middle=contact,middleDistal=null,thumbTip=thumb,indexTip=index,shift=0,palmLengthScale=1}={}){
 const joints=[];
 joints[0]=[-.01*palmLengthScale,.01-.08*palmLengthScale,0];joints[4]=thumbTip;joints[8]=indexTip;
 joints[9]=[0,.01,0];joints[11]=middleDistal;joints[12]=middle;
 const gap=indexTip?Math.hypot(...indexTip.map((v,i)=>v-thumbTip[i])):null;
 return {time,gap,joints:joints.map(point=>point&&[point[0]+shift,point[1],point[2]])};
}

(async()=>{
 const {updateSnap,snapFeedback}=await import('../ar/xr/objects/hand-interaction.js');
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
 const hold=(options,length=38)=>Array.from({length},(_,i)=>pose(i*20,options));
 const charged=hold();
 const soft={middle:[.004,.035,.031],thumbTip:[-.031,.055,.045]};
 const replay=(frames,mode='charge')=>{
  const state={snap:null,last:null};
  return frames.map(sample=>{
   const detected=updateSnap(state,sample,mode),feedback=snapFeedback(state,sample.time);
   state.last=sample;return {detected,feedback};
  });
 };
 const guided=replay([...charged,pose(760,soft),pose(800,soft)]);
 assert.equal(guided[5].feedback,null,'Brief contact stays quiet');
 assert.equal(guided[6].feedback?.phase,'charging');
 assert.ok(guided[15].feedback?.progress>0&&guided[15].feedback?.progress<1);
 assert.equal(guided[35].feedback?.phase,'charging');
 assert.equal(guided[36].feedback?.phase,'ready');
 assert.equal(guided[36].feedback?.readyFor,0,'The mist burst starts when charge becomes ready');
 assert.equal(guided[37].feedback?.readyFor,20,'The ready cue advances while holding');
 assert.equal(guided[37].detected,false,'Holding a charged contact does not trigger it');
 assert.equal(guided[38].detected,true,'A charged release accepts a small separation');
 assert.equal(guided[38].feedback?.phase,'released');
 assert.deepEqual(guided[38].feedback.position,guided[37].feedback.position);
 assert.ok(guided[39].feedback?.progress>guided[38].feedback?.progress,'The release pulse advances');
 assert.equal(replay([...charged,pose(760,soft)],'quick').at(-1).detected,false,'The same release requires charged confidence');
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
 const gentleThumb={thumbTip:[-.048,.047,.039]};
 const releases=[
  ['thumb moves alone',[...charged,pose(760,gentleThumb)]],
  ['slow opening after ready',[...charged,...slowRelease.map(sample=>({...sample,time:sample.time+720}))]],
  ['opening after holding for two seconds',[...hold(undefined,101),pose(2020,gentleThumb)]],
  ['index touches thumb during opening',[...charged,pose(760,{...gentleThumb,indexTip:[-.047,.05,.04]})]],
  ['index tracking drops during opening',[...charged,pose(760,{...gentleThumb,indexTip:null})]],
  ['pad slides out of contact',[...hold(sideContact),pose(760,{...sideContact,thumbTip:[-.04,.028,.024]})]],
 ];
 for(const [name,frames] of releases)assert.equal(replay(frames).filter(sample=>sample.detected).length,1,name);
 const guarded=[
  ['very short contact',[pose(0),pose(20,opened)]],
  ['release just before ready',[...charged.slice(0,36),pose(720,opened)]],
  ['jitter while ready',[...charged,pose(760,{thumbTip:[-.019,.048,.039]})]],
  ['ordinary index pinch',hold(touchingIndex)],
  ['index tracking missing throughout charge',hold({indexTip:null})],
  ['tracking loss after ready',[...charged,pose(760,{middle:null}),pose(780,opened)]],
  ['stale tracked release',[...charged,pose(900,opened)]],
  ['optional distal tracking drops while still touching',[...hold(sideContact),pose(760,{...sideContact,middleDistal:null})]],
 ];
 for(const [name,frames] of guarded)assert.ok(replay(frames).every(sample=>!sample.detected),name);
 await checkDemonstration();
 console.log('PASS: snap recognition and full-cycle right-hand demonstration with fixed finger lengths');
})().catch(error=>{console.error(error);process.exitCode=1;});
