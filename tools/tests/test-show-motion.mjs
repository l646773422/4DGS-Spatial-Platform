import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {compileCueSheet,deriveBlueprint,evaluateBlueprintAtTime,validateShowBlueprint} from '../../ar/xr/show-blueprint.js';
import {History} from '../../ar/xr/editor/history.js';

import {directStage,lighting,stageZones} from '../../ar/xr/premiere/score.js';
import {ShowTransport} from '../../ar/xr/premiere/transport.js';
import {refractionAt} from '../../ar/xr/objects/stage/nova-refraction.js';

const base=deriveBlueprint(JSON.parse(readFileSync(new URL('../../ar/content/stages/celestial-pavilion/show.json',import.meta.url))));
const edit=change=>{const show=structuredClone(base);change(show);return show;};
const frame=(show,t,options)=>evaluateBlueprintAtTime(show,compileCueSheet(show),t,options);
const density=(show,t)=>frame(show,t).effects['particle-swarm'].density;
assert.equal(base.schemaVersion,2);
assert.equal(base.entryMode,'statue-awaken');
for(const [time,kind] of [[.7,'lift'],[2.3,'sleeve'],[5,'low'],[6.7,'open']]){
 for(const start of [6,18]){
  const action=frame(base,start+time).actions[kind];
  assert.equal(action.take,start===6?'first':'second');
  assert.ok(action.weight>.99);
 }
}
assert.ok(density(base,18.15)>density(base,20.3)*3);
for(const t of [16,16.9,17.95])assert.equal(density(base,t),0);
assert.equal(frame(base,17).actions.lift,undefined);
assert.ok(frame(base,19.4,{clipLength:5}).actions.lift);
assert.ok(!frame(base,18.7,{sourceSha256:'0'.repeat(64)}).actions.lift);
const changeSource=edit(s=>s.cast[0].source={kind:'local-media',mediaId:'dance'});
assert.equal(validateShowBlueprint(changeSource).warnings.length,4);
assert.deepEqual(frame(changeSource,18.7).actions,{});
assert.deepEqual(frame(edit(s=>s.actionCues[0].take='first'),18.7).actions,{});
const curve=edit(s=>s.curves.particleDensity=[
 {id:'b',at:'awaken+2',value:2,interpolation:'step'},
 {id:'a',at:6,value:0,interpolation:'linear'},
 {id:'c',at:'petal',value:0,interpolation:'smooth'}]);
assert.equal(density(curve,7),1);assert.equal(density(curve,11.9),2);assert.equal(density(curve,12),0);
curve.curves.particleDensity[1].interpolation='smooth';
assert.equal(density(curve,6.5),.3125);
const old=edit(s=>{
 s.schemaVersion=1;delete s.entryMode;delete s.curves;delete s.actionCues;
});
assert.equal(density(old,7),1);assert.equal(frame(old,18).lightIntensity,1);assert.deepEqual(frame(old,18).actions,{});
const invalid=[
 edit(s=>s.curves.particleDensity[0].at=s.curves.particleDensity[1].at),
 edit(s=>{s.curves.lightIntensity[0].at='release+0.3';s.curves.lightIntensity[1].at=18.3;}),
 edit(s=>{s.curves.lightIntensity[0].at='end+1';s.curves.lightIntensity[1].at=29;}),
 edit(s=>s.actionCues[0].actorClipTime=-1),edit(s=>s.entryMode='unknown'),
 edit(s=>s.actionCues[0].id=s.effects[0].id),edit(s=>s.curves.particleDensity[0].value=8),
 edit(s=>s.actionCues[1].sourceSha256='invalid'),edit(s=>s.actionCues[1].duration=0),
 edit(s=>s.curves.lightIntensity[0].interpolation='bezier')
];
for(const show of invalid)assert.ok(validateShowBlueprint(show).errors.length);
const py=spawnSync(process.env.PYTHON||'python',['-c',`
import json,sys
from show_blueprint import validate
valid,invalid=json.load(sys.stdin.buffer)
for item in valid: validate(item)
for i,item in enumerate(invalid):
    try: validate(item)
    except ValueError: continue
    raise AssertionError(f'Accepted invalid motion {i}')
`],{input:JSON.stringify([[base,curve,old,changeSource],invalid]),encoding:'utf8'});
assert.equal(py.status,0,py.stderr);
const history=new History(edit(s=>{s.actionCues[0].locked=s.curves.particleDensity[0].locked=true;}));
assert.throws(()=>history.edit(s=>s.actionCues.shift()),/锁定/);
assert.throws(()=>history.edit(s=>s.curves.particleDensity[0].at=1),/锁定/);
console.log('PASS · v1 compatibility, shared JS/Python validation, envelopes, locked keys, asset-bound actions');

const middle=stageZones(.52);
assert.equal(middle.edge,1);assert.equal(middle.far,0);
assert.ok(middle.wings>0&&middle.wings<1);
for(let i=0;i<=100;i++){
 const {edge,wings,far}=stageZones(i/100);
 assert.ok(edge>=wings&&wings>=far);
}
const line=compileCueSheet(base).line,played=[],cancelled=[];
const transport=new ShowTransport({pool:{cancel:type=>cancelled.push(type)},stinger:(...args)=>played.push(args)},line);
const tick=t=>transport.tick({time:t*1000});
tick(0);tick(12.03);
const hand=[-.1,1,-.32],lamp=[-2,1,-2.6];
const cue=transport.trigger({position:hand,replyPosition:lamp,side:'left'});
assert.equal(cue.at,12.25);assert.deepEqual(played[0].slice(1),[hand,.105,null,'preview']);
assert.deepEqual(played[1].slice(1),[lamp,.65,12.25]);
const respond=t=>{
 const clock=tick(t);
 const state=lighting(clock,{line},{blueprint:base,lastCue:cue,intro:{}});
 return directStage({...state,house:1},frame(base,clock.time),clock,cue,false);
};
assert.deepEqual(respond(12.21).lamp,[0,0,0,0]);
const reply=respond(12.32);
assert.ok(reply.response>0); // The petal breeze still follows the quantised chime.
assert.deepEqual(reply.lamp,[0,0,0,0]);
transport.seek(12.32);assert.deepEqual(respond(12.32).lamp,[0,0,0,0]);
assert.ok(cancelled.includes('phrase'));
assert.equal(refractionAt(line,18.249)[2],0);
assert.equal(refractionAt(line,18.25)[2],1);
assert.equal(refractionAt(line,16.25)[2],0);
console.log('PASS · quantized spatial answer, seek cancellation, half-beat delay, three-layer reveal');
