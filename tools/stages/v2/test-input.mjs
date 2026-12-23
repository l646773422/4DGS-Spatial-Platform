import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compileCueSheet,deriveBlueprint} from '../../../ar/xr/show-blueprint.js';
import {InputOwnershipStack,palmAxes} from '../../../ar/xr/premiere/input.js';
import {StagePillV2,rows,hitDock,keyCenter} from '../../../ar/xr/premiere/dock.js';
import {sub,unit,norm} from '../../../ar/objects/hand-space.js';
import {PremiereScene} from '../../../ar/xr/premiere/scene.js';
import R from '../../../ar/vendor/objects/rapier.js';
const viewerMatrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,1.6,0,1];
const ray=at=>({origin:[0,1.44,0],direction:unit(sub(at,[0,1.44,0]))});
const dock=new StagePillV2(),stack=new InputOwnershipStack();
let time=0;
function tick(inputs=[],dt=16,more={}){
 const frame={viewerMatrix,inputs,time:time+=dt,spaceId:'r'};
 dock.place(frame);
 const view=stack.update(frame,{dock,performing:true,...more});
 assert.deepEqual(view.rays,[]);
 return view;
}
const actions=v=>v.commands.map(c=>c.action);
const controller=(at,pressed=false,handedness='right')=>({id:1,kind:'controller',handedness,ray:ray(at),buttons:[{pressed}]});
const away=[0,1.65,-1];
function hand(side,at=away,pressed=false,offset=0){
 const j=[],sign=side==='left'?-1:1,x=.047*sign+offset;
 j[0]=[x,1.3,-.38];j[9]=[x,1.3,-.46];j[5]=[x+.034*sign,1.3,-.46];j[17]=[x-.034*sign,1.3,-.46];
 j[4]=[x+.07*sign,1.4,-.49];j[8]=[x+(pressed?.062:0)*sign,1.4,-.49];j[12]=[x,1.38,-.54];
 return {id:1,kind:'hand',handedness:side,joints:j,ray:ray(at)};
}
tick();
for(const side of ['left','right']){
 const p=palmAxes(hand(side).joints,side);
 assert.ok(p.normal[1]>.999);
 for(const kind of ['controller','hand']){
  const make=(at,down)=>kind==='hand'?hand(side,at,down):controller(at,down,side);
  tick();dock.expanded=false;
  const fixed=dock.pose;
  for(const row of rows){
   assert.ok(row.step>.11);
   for(const key of row.ids){
    const at=keyCenter(dock.pose,key);
    const hit=hitDock(dock.pose,dock.expanded,ray(at));
    assert.equal(hit.id,key);assert.ok(norm(sub(hit.at,at))<1e-6);
    assert.deepEqual(actions(tick([make(at,false)])),[]);
    const press=tick([make(at,true)]);
    assert.deepEqual(actions(press),[key]);
    if(key==='more')dock.expanded=true;
    const moved=tick([make(away,true)]);
    assert.deepEqual(Object.values(moved.owners),[1]);assert.deepEqual(actions(moved),[]);
    tick([make(away,false)]);
   }
  }
  dock.place({viewerMatrix:viewerMatrix.map((a,i)=>[0,10].includes(i)?-a:a),spaceId:'r',time});
  assert.equal(dock.pose,fixed);
  // An obsolete invitation supplied by a v1 caller must never take a press.
  tick([make(away,false)],16,{petal:away});
  assert.ok(!actions(tick([make(away,true)],16,{petal:away})).includes('petal'));
  tick();
  for(const [action,more] of [['ignite',{core:away}],['grab',{prop:away}]]){
   tick([make(away,false)],16,more);
   assert.deepEqual(actions(tick([make(away,true)],16,more)),[action]);
   if(action==='grab'){
    assert.deepEqual(actions(tick([make(keyCenter(dock.pose,'exit'),true)])),['hold']);
    assert.deepEqual(actions(tick([make(away,false)])),['throw']);
   }
   tick();
  }
 }
}
const left=hand('left'),right=hand('right'),pair=[left,right];
tick();tick(pair);
assert.equal(tick(pair,156).palm,null);
assert.ok(tick(pair,124).palm);
tick();
const bridge=structuredClone(pair);
for(const [i,h] of bridge.entries()){
 h.joints[4]=[.02*i,1.38,-.41];h.joints[8]=[.02*i,1.49,-.41];h.joints[12]=[0,1.26,-.49];
}
assert.ok(tick(bridge).ring);
assert.deepEqual(Object.values(tick([left]).owners),[4]);
tick();tick([],700);
// Keep the ray on the stage even when the hand drops out of view.
function snapHand(side,[x,y,z],closed){
 const h=hand(side),[wx,wy,wz]=h.joints[0];
 h.joints=h.joints.map(([a,b,c])=>[a+x-wx,b+y-wy,c+z-wz]);
 if(closed)h.joints[12]=h.joints[4];
 return h;
}
const lookingDown=[1,0,0,0,0,.6,-.8,0,0,.8,.6,0,0,1.6,0,1];
for(const side of ['left','right']){
 const x=side==='left'?-.18:.18,chest=[x,1.32,-.4],low=[x,.76,-.36],raised=[x,1.14,-.36];
 const closed=snapHand(side,chest,true),open=snapHand(side,chest,false);
 for(const standby of [true,false]){
  const input=new InputOwnershipStack();
  const sample=(h,dt=16,matrix=viewerMatrix)=>input.update(
   {inputs:[h],time:time+=dt,viewerMatrix:matrix,spaceId:'zone'},
   {dock,standby,performing:!standby,interactions:{allowWaveRipple:false}});
  const blocked=(h,dt,matrix)=>{
   const v=sample(h,dt,matrix);
   assert.deepEqual(actions(v),[]);
   assert.equal(v.charge,undefined);
   assert.ok(!Object.values(v.owners).includes(5));
  };
  const outside=[low,[x,1.02,-.36],[x*3,1.38,-.06],[x,1.38,.25],[x,1.32,-.92],[.02,1.58,-.13]];
  if(!standby)outside.push(raised);
  for(const pos of outside){
   for(const matrix of [viewerMatrix,lookingDown]){
    const hold=snapHand(side,pos,true);
    for(const dt of [16,60,300,300,300])blocked(hold,dt,matrix);
    blocked(snapHand(side,pos,false),16,matrix);
    blocked(open);
   }
  }
  if(!standby){
   const hanging=structuredClone(closed);
   hanging.joints[9]=[x,1.24,-.4];
   blocked(hanging);
  }
  // Rotating the viewer changes the valid direction, even if the ray is unchanged.
  const turned=[0,0,-1,0,0,1,0,0,1,0,0,0,1,1.6,1,1];
  const front=[.6,1.32,1+x];
  const rotated=snapHand(side,front,true);
  sample(rotated,16,turned);sample(rotated,60,turned);
  assert.deepEqual(actions(sample(snapHand(side,front,false),16,turned)),['snap']);
  input.reset();
  const occluded=snapHand(side,low,true);
  occluded.joints[8]=null;
  for(const lowered of [snapHand(side,low,false),snapHand(side,low,true),occluded]){
   for(const charged of [false,true]){
    sample(closed);sample(closed,60);
    if(charged)for(let i=0;i<3;i++)sample(closed,310);
    blocked(lowered);
    blocked(open);
   }
  }
  for(const dt of [16,80]){
   input.reset();sample(closed);
   blocked(open,dt);
  }
  input.reset();sample(closed);sample(closed,30);
  assert.deepEqual(actions(sample(open,20)),[],side+' short contact');
  for(const index of [0,4,12]){
   input.reset();sample(closed);sample(closed,60);
   const spike=structuredClone(open);
   spike.joints[index][0]+=.25;
   assert.deepEqual(actions(sample(spike)),[],side+' tracking spike '+index);
   assert.deepEqual(actions(sample(open)),[]);
  }
  const partial=structuredClone(open);
  partial.joints[12]=[...open.joints[4]];partial.joints[12][2]-=.042;
  input.reset();sample(closed);sample(closed,40);
  assert.deepEqual(actions(sample(partial)),[]);
  assert.deepEqual(actions(sample(open)),['snap']);
  for(const pos of standby?[chest,raised]:[chest]){
   for(const charged of [false,true]){
    const hold=snapHand(side,pos,true);
    input.reset();sample(hold);
    for(let i=0;i<(charged?60:4);i++)sample(hold);
    assert.deepEqual(actions(sample(snapHand(side,pos,false))),[charged?'charge':'snap']);
   }
  }
 }
}
for(const [hold,name] of [[120,'snap'],[400,null],[960,'charge']]){
 tick();tick([right]);
 const close=structuredClone(right);close.joints[12]=close.joints[4];
 tick([close]);
 for(let n=100;n<hold;n+=100)tick([close],100);
 assert.deepEqual(actions(tick([right],hold%100||100)),name?[name]:[]);
}
for(const side of ['left','right']){
 const at=keyCenter(dock.pose,'exit'),open=hand(side,at),sign=side==='left'?-1:1;
 const contact=hand(side,at),j=contact.joints,[x,y,z]=j[4];
 // Both endpoints are over 24 mm away. Only the pad between them contacts the thumb.
 j[8]=[x+.024*sign,y,z];j[11]=[x,y+.017,z+.018];j[12]=[x,y-.018,z+.018];
 const hold=hand(side,at);
 hold.joints[8]=[x+.032*sign,y,z];hold.joints[12]=[x,y,z+.029];
 const jitter=structuredClone(contact);
 jitter.joints[8]=[x+.013*sign,y,z];
 const spike=hand(side,at);
 spike.joints[8]=j[8];
 const missing=structuredClone(contact);
 missing.joints[12]=null;
 tick();
 assert.deepEqual(actions(tick([contact])),[]);
 const started=tick([contact],300);
 assert.equal(started.charge?.phase,'charging',side+' entered with fingers together');
 for(const inputs of [[spike],[jitter],[missing],[]]){
  const interrupted=tick(inputs);
  assert.deepEqual(actions(interrupted),[]);
  assert.deepEqual(interrupted.charge,started.charge);
 }
 const resumed=tick([hold],100);
 assert.ok(resumed.charge.progress>started.charge.progress);
 assert.ok(tick([contact],300).charge.progress>resumed.charge.progress);
 assert.equal(tick([contact],300).charge.phase,'ready');
 assert.deepEqual(actions(tick([open])),['charge']);
 assert.deepEqual(actions(tick([open])),[]);
 const releasing=hand(side,at);
 releasing.joints[12]=[x,y,z+.035];
 tick();tick([contact]);tick([contact],45);
 assert.deepEqual(actions(tick([releasing],20)),[]);
 assert.deepEqual(actions(tick([open],50)),['snap'],side+' released over two frames');
 tick();tick([contact]);tick([missing]);
 assert.deepEqual(actions(tick([open],50)),[],side+' no snap on reacquisition');
 tick();
 tick([contact]);tick([contact],300);
 assert.ok(tick([],100).charge);
 assert.equal(tick([],221).charge,undefined);
 assert.deepEqual(actions(tick([open])),[]);
 tick([contact]);tick([contact],300);
 assert.deepEqual(actions(tick([open],140)),[]);
 assert.equal(tick([open]).charge,undefined);
 tick([contact]);tick([contact],300);tick([contact],400);
 assert.deepEqual(actions(tick([open],501)),[]);

 const pinch=hand(side,at,true);
 pinch.joints[12]=[x,y,z+.005];
 tick();
 assert.deepEqual(actions(tick([pinch])),[]);
 assert.equal(tick([pinch],300).charge,undefined);
 assert.deepEqual(actions(tick([open])),[]);
 assert.deepEqual(actions(tick([pinch])),['exit']);
 assert.deepEqual(actions(tick([open])),[]);
 const closeIndex=hand(side,at);
 closeIndex.joints[8]=[x+.022*sign,y,z];closeIndex.joints[12]=[x,y,z+.021];
 assert.deepEqual(actions(tick([closeIndex])),['exit'],side+' index and middle almost equidistant');
 assert.deepEqual(actions(tick([open])),[]);
 tick();
 assert.deepEqual(actions(tick([hand(side,away,true)],16,{prop:away})),[]);
}
tick();tick([left]);
assert.deepEqual(actions(tick([hand('left',away,false,.06)],20)),['wave']);
assert.deepEqual(actions(tick([left],20)),[]);
const exit=keyCenter(dock.pose,'exit');
tick([hand('left',exit)]);
assert.deepEqual(actions(tick([controller(exit,true,'left')])),[]);
tick([controller(exit,false,'left')]);
assert.deepEqual(actions(tick([controller(exit,true,'left')])),['exit']);
tick();assert.deepEqual(actions(tick([controller(exit,true,'left')])),[]);
assert.deepEqual(actions(tick([controller(away,true)],16,{performing:false})),[]);
await R.init();
const sounds=[];
const audio={releaseVenue(){},stopCharge(){},pulse(){},stinger:i=>sounds.push(i)};
const scene=new PremiereScene(R,[],{audio});
scene.blueprint=deriveBlueprint(JSON.parse(readFileSync(new URL('../../../ar/content/stages/neon-arena/show.json',import.meta.url))));
scene.blueprint.opening={enabled:true,variant:'antigravity',startMode:'interactive'};
const director=scene.director=scene.createDirector();
director.clock.select(compileCueSheet(scene.blueprint).line);
assert.equal(director.clock.line.awakenAtSec,24);
scene.replay();
const route=(inputs,dt=16)=>{
 const v=tick(inputs,dt,{standby:scene.standby,performing:false});
 scene.lastFrameTime=time;
 for(const command of v.commands)scene.command(command);
 return v;
};
for(const target of [away,...['play','replay','seek'].map(id=>keyCenter(dock.pose,id))]){
 for(const make of [controller,(at,down)=>hand('right',at,down)]){
  tick();route([make(target,false)]);
  const press=route([make(target,true)]);
  assert.deepEqual(actions(press),[]);
  assert.equal(press.scrub,undefined);
  assert.ok(scene.standby);
 }
}
const close=structuredClone(right);
close.joints[12]=close.joints[4];
const flick=(delay,hold=115)=>{
 route([right],delay);
 route([close]);
 for(let n=100;n<hold;n+=100)route([close],100);
 return route([right],hold%100||100);
};
tick();
assert.deepEqual(actions(flick(16)),['snap']);
assert.ok(!scene.standby&&director.playing);
director.clock.seek(1);
flick(600);
assert.ok(!scene.standby&&director.playing);
flick(500);
assert.ok(scene.standby&&!director.playing);
assert.equal(director.clock.time,0);
assert.equal(sounds.length,2);
flick(400);
assert.ok(scene.standby);
assert.deepEqual(actions(flick(500,960)),['charge']);
assert.ok(!scene.standby&&director.playing);
for(const t of [23.8,27,39]){
 director.clock.seek(t);
 director.clock.preview(t+.1);
 flick(1250);
 assert.ok(scene.standby&&!director.playing);
 assert.equal(director.clock.time,0);
 assert.equal(director.clock.previewSeekTime,null);
 flick(810);
 assert.ok(!scene.standby&&director.playing);
}
scene.dispose();
console.log('PASS · L/R Dock, props, retired emblem, star, palm, lens, wave, snap zones, contact duration, tracking spikes, distal contact, tracking gaps, pinch, cooldown, repeated returns, no rays');
