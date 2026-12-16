import assert from 'node:assert/strict';
import {ShowTransport,sampleCue,shortForm} from '../../../ar/xr/premiere/transport.js';

const cue=(t,len=10)=>sampleCue(shortForm,t,len);
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,a+' != '+b);
for(const [t,fx,act,a] of [[0,'gather',0,0],[5.999,'statue',0,0],[6,'awaken',1,0],
 [6.4,'awaken',1,.4],[7,null,1,1],[15.999,null,1,9.999],[16,null,2,9.9999],
 [17.999,null,2,9.9999],[18,null,3,0],[26.2,'dissolve',3,8.2],[28,'dissolve',3,10]]){
 const s=cue(t);near(s.actorClipTime,a);near(cue(t,16).actorClipTime,a*1.6);
 assert.equal(s.actorFx,fx);assert.equal(s.act,act);assert.equal(s.ended,t===28);
}
const t=new ShowTransport();
const tick=(time,options)=>t.tick({time:time*1000},options);
tick(0);assert.equal(t.trigger(),null);
near(tick(6).actorClipTime,0);
near(t.trigger().at,6.25);assert.equal(t.trigger(),null);
assert.equal(tick(6.25).events.length,1);assert.equal(tick(6.26).events.length,0);
tick(6.5);tick(6.5,{timeScale:.28});
const slow=tick(7.5,{timeScale:.28});near(slow.time,6.78);near(slow.actorClipTime,.78);
tick(8,{hidden:true});near(tick(510).time,6.78);
t.pause();near(tick(600).time,6.78);t.resume();tick(610);near(tick(611).time,7.78);
assert.ok(t.trigger());t.preview(17.4);assert.equal(t.pending.length,0);
near(tick(620).stageTime,17.4);near(t.scoreTime,7.78);t.commitPreview(18);tick(630);
near(tick(635).actorClipTime,5);assert.equal(tick(641).ended,true);
near(t.scoreTime,28);assert.equal(t.running,false);assert.equal(t.trigger(),null);
t.replay();tick(650);near(tick(656).time,6);
assert.throws(()=>t.select({...shortForm,bpm:0}));assert.throws(()=>t.seek(Infinity));
t.dispose();
console.log('PASS · three clocks, 11 boundaries × 2 clips, rate, muted fallback, seek + cancel, pause, replay');
