import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {Group} from '../../ar/vendor/three/build/three.module.min.js';
import {WIDGET_TRIANGLES,deriveBlueprint,compileCueSheet,evaluateBlueprintAtTime,validateShowBlueprint} from '../../ar/xr/show-blueprint.js';
import {createWidgets} from '../../ar/xr/objects/stage/widgets.js';
import {History} from '../../ar/xr/editor/history.js';

const base=deriveBlueprint(JSON.parse(readFileSync(new URL('../../ar/content/stages/neon-arena/show.json',import.meta.url))));
const show=change=>{const copy=structuredClone(base);change(copy);return copy;};
const doubled=show(s=>s.widgets.push({...s.widgets[0],id:'other-clock',countdown:10}));
const {budget}=validateShowBlueprint(doubled);
assert.deepEqual([budget.propSplats,budget.widgetDraws,budget.widgetTriangles],[0,6,1770]);
const parent=new Group(),widgets=createWidgets(parent);
const compiled=compileCueSheet(doubled);
function draw(time){
 const evaluated=evaluateBlueprintAtTime(doubled,compiled,time);
 widgets.update({evaluated,clock:{time},stageState:{reveal:1,light:1},intro:{}});
 return evaluated.widgets;
}
assert.equal(draw(2)[0].opacity,0);assert.equal(widgets.stats.draws,0);
for(const t of [6,7.1,18,27.9,7.1]){
 const sample=draw(t);
 assert.equal(sample[0].remaining,Math.ceil(28-t));
 assert.equal(sample.at(-1).remaining,Math.max(0,Math.ceil(14-t)));
 assert.deepEqual(widgets.stats,{draws:6,triangles:1770,instances:7,splats:0});
}
for(const [id,cost] of Object.entries(WIDGET_TRIANGLES)){
 const mesh=parent.getObjectByName('Widget '+id);
 assert.equal(mesh.geometry.index.count/3,cost);
 assert.equal(mesh.geometry.instanceCount,id==='scoreboard'?2:1);
}
widgets.dispose();assert.equal(widgets.bytes,0);assert.equal(parent.children.length,0);
const locked=new History(show(s=>s.widgets[0].locked=true));
assert.throws(()=>locked.edit(s=>s.widgets.shift()),/锁定/);
const invalid=[
 show(s=>s.widgets[0].type='custom'),show(s=>s.widgets[2].color=[2,3,2]),
 show(s=>s.widgets[0].id=s.actionCues[0].id),show(s=>s.widgets[1].appear='end'),
 show(s=>s.widgets=Array.from({length:21},(_,i)=>({...s.widgets[2],id:'balloons-'+i})))
];
for(const value of invalid)assert.ok(!validateShowBlueprint(value).ok);
assert.equal(validateShowBlueprint(invalid.at(-1)).budget.picoVerdict,'block');
const check=spawnSync(process.env.PYTHON||'python',['-c',`
import json,sys
from pathlib import Path
from show_blueprint import derive,validate
base,good,bad=json.load(sys.stdin.buffer)
assert derive(Path("ar"),"neon-arena")==base
validate(good)
for value in bad:
    try: validate(value)
    except ValueError: continue
    raise AssertionError('accepted malformed widget')
`],{input:JSON.stringify([base,doubled,invalid]),encoding:'utf8'});
assert.equal(check.status,0,check.stderr);
console.log('PASS · six batched widgets, JS/Python parity, budget, lock, countdown, teardown');
