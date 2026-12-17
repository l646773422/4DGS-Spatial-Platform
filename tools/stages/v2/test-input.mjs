import assert from 'node:assert/strict';
import {InputOwnershipStack,palmAxes} from '../../../ar/xr/premiere/input.js';
import {StagePillV2,rows,hitDock,keyCenter} from '../../../ar/xr/premiere/dock.js';
import {sub,unit,norm} from '../../../ar/objects/hand-space.js';
const viewerMatrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,1.6,0,1];
const ray=at=>({origin:[0,1.44,0],direction:unit(sub(at,[0,1.44,0]))});
const dock=new StagePillV2(),stack=new InputOwnershipStack();
let time=0;
function tick(inputs=[],dt=16,more={}){
 const frame={viewerMatrix,inputs,time:time+=dt,spaceId:'r'};
 dock.place(frame);
 const view=stack.update(frame,{dock,performing:true,...more});
 assert.ok(view.rays.length<=1);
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
    assert.deepEqual(actions(press),[key]);assert.equal(press.rays.length,1);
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
for(const [hold,name] of [[120,'snap'],[400,null],[960,'charge']]){
 tick();tick([right]);
 const close=structuredClone(right);close.joints[12]=close.joints[4];
 tick([close]);
 for(let n=100;n<hold;n+=100)tick([close],100);
 assert.deepEqual(actions(tick([right],hold%100||100)),name?[name]:[]);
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
console.log('PASS · L/R × hands/single trigger, 44 UI paths, props, retired emblem, star, palm, lens lockout, wave, fused snap, reconnect');
