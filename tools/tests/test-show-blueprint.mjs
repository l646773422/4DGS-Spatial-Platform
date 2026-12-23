import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {
 deriveBlueprint,validateShowBlueprint,compileCueSheet,evaluateBlueprintAtTime,assertCueSheet,
 classifyChange,changedTiers,resolveAnchor,STAGES
} from '../../ar/xr/show-blueprint.js';
import {schema as jsSchema,defaults as jsDefaults} from '../../ar/xr/show-blueprint-data.js';

assert.deepEqual(jsSchema,JSON.parse(readFileSync(new URL('../../ar/xr/show-blueprint.schema.json',import.meta.url),'utf8')));
assert.deepEqual(jsDefaults,JSON.parse(readFileSync(new URL('../../ar/xr/show-defaults.json',import.meta.url),'utf8')));

const defaults=Object.keys(STAGES).map(id=>{
 const doc=JSON.parse(readFileSync(new URL('../../ar/content/stages/'+id+'/show.json',import.meta.url)));
 const show=deriveBlueprint(doc);
 const result=validateShowBlueprint(show);
 assert.deepEqual(result.errors,[]);
 assert.equal(result.budget.picoVerdict,'pass');
 const sheet=compileCueSheet(show);
 assertCueSheet(sheet.line);
 assert.equal(sheet.line.coreUntilSec,show.entryMode==='first-light'?0:3.45);
 assert.equal(sheet.line.firstDownbeatSec,doc.shortForm.awakenAtSec+sheet.line.mainOffsetSec);
 assert.equal(sheet.line.petalUntilSec,doc.shortForm.freezeAtSec+sheet.line.mainOffsetSec);
 assert.equal(sheet.effects['particle-swarm'].motif,doc.programme.motif);
 assert.equal(sheet.effects['floating-emblem'].motif,doc.programme.motif);
 return show;
});
assert.deepEqual(defaults.map(show=>show.stage.id),jsSchema.$defs.stageId.enum);
assert.equal(defaults[4].stage.id,'neon-arena');
const snow=defaults.find(show=>show.id==='snow-sunrise-16k');
assert.equal(compileCueSheet(snow).line.introVariant,'antigravity');
assert.equal(compileCueSheet(snow).line.introDuration,18);
for(const key of ['allowPalmMode','allowXrayLens','allowTelekinesis'])assert.equal(snow.interactions[key],true);
const example=readFileSync(new URL('../../docs/show-editor/DESIGN.md',import.meta.url),'utf8').replaceAll('\r\n','\n').split('```json\n')[1]?.split('```')[0];
const show=JSON.parse(example);
const valid=validateShowBlueprint(show);
assert.deepEqual(valid.errors,[]);
assert.equal(valid.budget.propSplats,14770);
assert.equal(valid.budget.maxSinglePropSplats,13038);
assert.equal(resolveAnchor('end+0.1',show.timeline),28);
assert.equal(resolveAnchor('start-1',show.timeline),0);
assert.throws(()=>resolveAnchor('bad+1',show.timeline));
const sheet=compileCueSheet(show);
assert.equal(sheet.effects['floating-emblem'].motif,undefined);
for(const [t,alpha] of [[5,0],[6,0],[6.175,.5],[7,1],[26.2,0]]){
 const frame=evaluateBlueprintAtTime(show,sheet,t);
 assert.ok(Math.abs(frame.effects['follow-shaft'].intensity-alpha)<1e-6);
 assert.ok(Math.abs(frame.props[0].opacity-alpha)<1e-6);
}
const change=edit=>{const next=structuredClone(show);edit(next);return next;};
const bad=[
 [s=>s.stage.id='off','/stage/id'],[s=>s.stage.id='studio','/stage/id'],
 [s=>s.id='index','/id'],[s=>s.id='default','/id'],[s=>s.id='../../x','/id'],
 [s=>s.props[0].position=[0,0,0],'/props/0'],[s=>s.props[0].tableId='no-table','/props/0/tableId'],
 [s=>s.tables[0].scale=2,'/tables/0/scale'],[s=>s.cast.push(s.cast[0]),'/cast'],
 [s=>s.cast[0].playbackRate=2,'/cast/0/playbackRate'],[s=>s.cast[0].position[0]=NaN,'/cast/0/position/0'],
 [s=>s.effects[0].end='show+1','/effects/0/end'],[s=>s.effects[0].end=-1,'/effects/0'],
 [s=>s.effects[2].motif='lotus','/effects/2/motif'],[s=>s.effects[2].id=s.tables[0].id,'/effects/2/id'],
 [s=>s.timeline.freezeAtSec=12.12,'/timeline/freezeAtSec'],[s=>s.timeline.clipPeriod=0,'/timeline/clipPeriod'],
 [s=>s.timeline.duration=181,'/timeline/duration'],[s=>s.timeline.bpm=39,'/timeline/bpm'],
 [s=>s.audio.source={kind:'local-media',mediaId:'../mine'},'/audio/source'],
 [s=>s.audio.fit='stretch','/audio/fit'],[s=>s.title='  ','/title']
];
for(const [edit,pointer] of bad){
 const {errors}=validateShowBlueprint(change(edit));
 assert.ok(errors.some(e=>e.pointer.startsWith(pointer)),JSON.stringify({pointer,errors}));
}
const parity=spawnSync(process.env.PYTHON??'python',['-c',`
import json,sys
from pathlib import Path
from show_blueprint import STAGES,derive,validate
builtins,example,invalid=json.load(sys.stdin.buffer)
assert builtins==[derive(Path('ar'),stage) for stage in STAGES]
validate(example)
for i,show in enumerate(invalid):
    try:
        validate(show)
    except ValueError:
        continue
    raise AssertionError('Server accepted invalid variant '+str(i))
`],{input:JSON.stringify([defaults,show,bad.map(([edit])=>change(edit))]),encoding:'utf8'});
assert.equal(parity.status,0,parity.stderr);
assert.ok(validateShowBlueprint(change(s=>s.props[0]['x-vendor']={a:1})).ok);
const tiers=[
 [s=>s.timeline.awakenAtSec=7,'hot'],[s=>s.props[0].slot.z=.02,'hot'],
 [s=>s.effects[2].motif='prism','spectacle'],[s=>s.props[0].behavior='decor','props'],
 [s=>s.audio.offsetSec=-1,'audio'],[s=>s.cast[0].source.assetId='other','actor'],
 [s=>s.stage.id='prism-nova','stage']
];
for(const [edit,tier] of tiers)assert.equal(classifyChange(show,change(edit)),tier);
const multiple=change(s=>tiers.forEach(([edit])=>edit(s)));
for(const tier of ['spectacle','props','audio','actor','stage'])assert.ok(changedTiers(show,multiple).has(tier));
const later=compileCueSheet(change(s=>s.timeline.awakenAtSec=7));
assert.equal(later.props[0].appear,7);
assert.equal(later.effects['twilight-sky'].end,7.1);
const hidden=compileCueSheet(change(s=>{s.effects[1].enabled=false;s.effects[2].enabled=false;}));
assert.equal(hidden.interactions.allowIgnite,false);assert.equal(hidden.interactions.allowPetalPick,false);
const large=validateShowBlueprint(show,{objects:[{id:'shiba',splats:103000}]});
assert.equal(large.budget.picoVerdict,'block');
const audio=change(s=>s.audio.source={kind:'local-media',mediaId:'song'});
const streaming=validateShowBlueprint(audio,{audio:[{id:'song',bytes:180*48000*4}]});
assert.equal(streaming.budget.audioPcmBytes,2*8*48000*8);
const brief={audio:[{id:'song',bytes:48000*4}]};
assert.equal(validateShowBlueprint(audio,brief).budget.audioPcmBytes,48000*8);
audio.audio.fit='loop';
assert.equal(validateShowBlueprint(audio,brief).budget.audioPcmBytes,2*8*48000*8);
audio.audio.fit='pad';audio.audio.offsetSec=-2;
assert.equal(validateShowBlueprint(audio,brief).budget.audioPcmBytes,3*48000*8);
const dir=mkdtempSync(join(tmpdir(),'blueprint-'));
try{
 const file=join(dir,'next.json'),prior=join(dir,'previous.json');
 const run=(value,...args)=>{
  writeFileSync(file,JSON.stringify(value));
  return spawnSync(process.execPath,['tools/shows/validate-show.cjs',file,...args],{encoding:'utf8'});
 };
 writeFileSync(prior,JSON.stringify(show));
 const ok=run(show,'--against',prior);
 assert.equal(ok.status,0,ok.stderr);assert.match(ok.stdout,/14770/);
 assert.match(run(change(s=>s.cast=[])).stderr,/\/cast/);
 for(const edit of [s=>s.props.pop(),s=>s.props[0].slot.x=.05,s=>s.tables[0].locked=false]){
  const result=run(change(edit),'--against',prior);
  assert.notEqual(result.status,0);assert.match(result.stderr,/locked/);
 }
}finally{rmSync(dir,{recursive:true,force:true});}
console.log('PASS · '+defaults.length+' derived shows, design example, '+bad.length+' invalid inputs, anchors, budgets, tiers and locked CLI');
