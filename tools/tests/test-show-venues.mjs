import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {compileCueSheet,deriveBlueprint,evaluateBlueprintAtTime} from '../../ar/xr/show-blueprint.js';

const fixture=id=>deriveBlueprint(JSON.parse(readFileSync(new URL('../../ar/content/stages/'+id+'/show.json',import.meta.url))));
const abyss=fixture('abyssal-aurora'),orbit=fixture('cyber-observatory');
function view(show){
 const compiled=compileCueSheet(show);
 return (time,options)=>evaluateBlueprintAtTime(show,compiled,time,options);
}
const sea=view(abyss);
for(let i=0;i<120;i++){
 const {tide}=sea(16+i/60);
 assert.equal(tide.flowTime,16);assert.ok(tide.bubbleAge<0);
}
assert.equal(sea(18).tide.bubbleAge,0);
assert.equal(sea(18.31).tide.flowTime,16);
assert.ok(sea(18.7).tide.flowTime>16);
assert.equal(sea(17).tide.flowTime,16);
assert.equal(view({...abyss,opening:{enabled:true}})(32).tide.flowTime,16);
const space=view(orbit);
for(const at of [6.7,18.7]){
 const beat=60/orbit.timeline.bpm;
 const take=at<16?'first':'second';
 assert.ok(space(at-.25).alignment.mix<1);
 for(let i=0;i<60;i++){
  const cue=space(at+i*beat/60).alignment;
  assert.equal(cue.held,true);assert.equal(cue.mix,1);assert.equal(cue.take,take);
  assert.equal(cue.rotationTime,at);
 }
 assert.ok(!space(at+beat).alignment.held);
 assert.ok(space(at+beat+.31).alignment.mix<1);
 assert.equal(space(at,{sourceSha256:'0'.repeat(64)}).alignment,null);
}
assert.equal(space(16).alignment,null);
assert.equal(space(19.4,{clipLength:5}).alignment.at,19.4);
assert.equal(view({...orbit,actionCues:[]})(6.7).alignment,null);
assert.ok(view({...orbit,opening:{enabled:true}})(20.7).alignment.held);
console.log('PASS · frozen sea, delayed currents, clip-aware one-beat alignment on both takes');
