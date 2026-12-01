const assert=require('node:assert/strict');

const contact=[.004,.044,.038],release=[-.004,-.012,.018];
const thumb=[-.015,.047,.039],index=[.026,.073,.020];

function pose(time,{middle=contact,middleDistal=null,thumbTip=thumb,indexTip=index,shift=0}={}){
 const joints=[];
 joints[0]=[-.01,-.07,0];joints[4]=thumbTip;joints[8]=indexTip;
 joints[9]=[0,.01,0];joints[11]=middleDistal;joints[12]=middle;
 const gap=Math.hypot(...indexTip.map((v,i)=>v-thumbTip[i]));
 return {time,gap,joints:joints.map(point=>point&&[point[0]+shift,point[1],point[2]])};
}

(async()=>{
 const {updateSnap}=await import('../ar/xr/objects/hand-interaction.js');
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
 console.log(`PASS: ${cases.length} snap traces, including sparse contact, pad contact, index proximity, slow release and recoil`);
})().catch(error=>{console.error(error);process.exitCode=1;});
