const assert=require('node:assert/strict'),fs=require('node:fs');
const quaternion=angle=>({x:0,y:Math.sin(angle/2),z:0,w:Math.cos(angle/2)});
const pose=(x,y=1.5,z=0,turn=0)=>({position:{x,y,z},rotation:quaternion(turn)});
const rms=values=>Math.sqrt(values.reduce((s,x)=>s+x*x,0)/values.length);
(async()=>{
 const {PoseStabilizer}=await import('../../ar/pose-stabilizer.js'),dt=1000/60;
 const filter=new PoseStabilizer(),raw=[],filtered=[];
 for(let i=0;i<600;i++){
  const noise=.008*Math.sin(i*2.3)+.004*Math.sin(i*.9),p=filter.update(pose(noise,1.5+noise*.7,noise*.5),i*dt);
  assert.ok(p);if(i>60){raw.push(noise);filtered.push(p.position.x);}
 }
 const ratio=rms(filtered)/rms(raw);assert.ok(ratio<.45,`Stationary jitter ratio ${ratio}`);
 filter.reset('walk-test');let maximumLag=0;
 for(let i=0;i<300;i++){
  const x=i*dt/1000*.8,p=filter.update(pose(x),i*dt);assert.ok(p);
  const lag=Math.abs(p.position.x-x);maximumLag=Math.max(maximumLag,lag);assert.ok(lag<=.020001,'Walking lag must remain bounded');
 }
 filter.reset('rotation-test');let maximumAngle=0;
 for(let i=0;i<240;i++){
  const p=pose(0,1.5,0,i*.008);if(i%2)for(const k of ['x','y','z','w'])p.rotation[k]*=-1;
  const q=filter.update(p,i*dt).rotation,d=Math.min(1,Math.abs(q.x*p.rotation.x+q.y*p.rotation.y+q.z*p.rotation.z+q.w*p.rotation.w));
  const angle=2*Math.acos(d)*180/Math.PI;maximumAngle=Math.max(maximumAngle,angle);assert.ok(angle<=.40001,'Quaternion signs and angular lag');
 }
 filter.reset('spike-test');filter.update(pose(0),0);assert.equal(filter.update(pose(2),dt),null);
 assert.ok(Math.abs(filter.update(pose(0),2*dt).position.x)<1e-9,'Single outlier must not contaminate the next pose');
 filter.reset('relocalization-test');filter.update(pose(0),0);let recovered=null;
 for(let i=1;i<14;i++){const p=filter.update(pose(2),i*dt);if(p){recovered=p;break;}}
 assert.ok(recovered);assert.equal(recovered.position.x,2,'Persistent relocalization resets without interpolating across the room');
 filter.reset('short-relocalization-test');filter.update(pose(0),0);
 for(let i=1;i<=7;i++)assert.equal(filter.update(pose(.3),i*dt),null,'Rejected samples must not weaken the jump threshold as time accumulates');
 assert.ok(filter.update(pose(.3),9*dt));
 filter.reset('invalid-test');assert.equal(filter.update({position:{x:NaN,y:0,z:0},rotation:quaternion(0)},0),null);
 assert.equal(filter.update({position:{x:0,y:0,z:0},rotation:{x:0,y:0,z:0,w:0}},dt),null);
 filter.setMode('off');assert.equal(filter.update(pose(.5),0).position.x,.5);assert.equal(filter.update(pose(3),dt).position.x,3);
 filter.setMode('strong');assert.equal(filter.update(pose(4),0).position.x,4);assert.equal(filter.update(pose(5),1000).position.x,5,'Long frame gap must reseed');
 const report={result:'PASS',syntheticStationaryPositionRmsRatio:ratio,maximumWalkingPositionLagMeters:maximumLag,maximumRotationLagDegrees:maximumAngle,
  isolatedJumpRejected:true,persistentRelocalizationReseeded:true,physicalTrackingValidated:false};
 fs.writeFileSync('test-results/ar-pose-filter.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
})().catch(e=>{console.error(e);process.exitCode=1});
