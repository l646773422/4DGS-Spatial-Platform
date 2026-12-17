import assert from 'node:assert/strict';
import test from 'node:test';
import {FrameEvidence} from '../../ar/xr/premiere/frame-evidence.js';

function setup(){
 const marks=[],clock={time:22,line:{awakenAtSec:24}};
 const frames=new FrameEvidence(()=>clock,(tag,data)=>marks.push({tag,...data}));
 let id=0;
 const draw=(time,frame,options={})=>{
  const {clip=time-24,playing=true,count=250,fps=25,errors=0,eyes=2,now=time*1000}=options;
  frames.begin(++id,now+4,'visible',now);
  frames.pose(true);
  frames.step('input');frames.step('audio');
  clock.time=time;
  frames.scene({clock:{time,playing,actorClipTime:clip}});
  frames.step('stage.update');frames.step('beforeRender');frames.step('clear');
  frames.target({frameCount:count,fps,clockTargetFrame:Math.floor(clip*fps)%count});
  for(const eye of ['left','right'].slice(0,eyes)){
   frames.step('A');
   if(frame!==null)frames.draw(eye,frame);
   frames.step('C');frames.eye(eye);
  }
  if(!errors)frames.step('measure');
  if(errors<3)frames.step('rAF');
  frames.end(errors);
 };
 const unpack=()=>{
  const {columns,rows}=frames.pack();
  return rows.map(row=>Object.fromEntries(columns.map((key,i)=>[key,row[i]])));
 };
 return {frames,marks,clock,draw,unpack};
}

test('capture both clocks and partial-eye failures across 24s, then freeze',()=>{
 const {draw,marks,unpack,frames}=setup();
 for(const t of [22.9,23,23.5,23.99,24,24.04,24.5])draw(t,t<=24?0:1);
 draw(24.52,1,{errors:1,eyes:1});
 draw(24.54,1,{errors:2,eyes:1});
 draw(24.56,1,{errors:3,eyes:1});
 frames.freeze();
 const rows=unpack();
 assert.deepEqual(marks.map(m=>m.tag),['awaken-0.5','awaken','first-frame-change','awaken+0.5']);
 const row=rows.find(r=>r.clockOut===24);
 assert.equal(row.clockIn,23.99);assert.equal(row.intervalMs,10);assert.equal(row.predictedDisplayTime,24004);
 assert.equal(row.pose,true);assert.equal(row.eyeMask,3);assert.equal(row.actorEyeMask,3);
 const last=rows.at(-1);
 assert.equal(last.lastCompletedStep,'C');assert.equal(last.renderedViews,1);assert.equal(last.eyeMask,1);
 assert.equal(last.consecutiveFrameErrors,3);assert.equal(last.targetFrame,14);assert.equal(last.drawnFrame,1);
 assert.equal(last.actorClipTime,.56);
 frames.begin(99,1,'hidden');frames.step('clear');frames.end(0);
 assert.deepEqual(unpack(),rows);
});

test('preserve the whole brightening window and only a bounded recent tail',()=>{
 const {draw,unpack,frames}=setup();
 for(let i=0;i<650;i++)draw(22+i/90,i%250);
 const rows=unpack();
 assert.ok(rows.length<=352);
 assert.ok(rows.filter(r=>r.clockOut>=23&&r.clockOut<=25.5).length>=225);
 assert.equal(rows.at(-1).frameId,650);
 frames.begin(651,31000,'hidden',30993);frames.pose(false);frames.step('clear');
 frames.freeze();
 assert.equal(unpack().at(-1).pose,false);
 assert.equal(unpack().at(-1).renderedViews,0);
});

test('flag sustained frame 17 while the target advances, not pauses or a healthy loop wrap',()=>{
 const {draw,marks}=setup();
 for(let i=0;i<75;i++)draw(24+i/30,17,{playing:false});
 const stalls=()=>marks.filter(m=>m.tag==='actor-stall');
 assert.equal(stalls().length,0);
 for(let i=0;i<40;i++)draw(33.2+i/30,Math.floor((9.2+i/30)*25+1e-6)%250);
 assert.equal(stalls().length,0);
 for(let i=0;i<100;i++)draw(35.92+i/30,17);
 assert.equal(stalls().length,1);
 const [stall]=stalls();
 assert.equal(stall.drawnFrame,17);assert.ok(stall.targetFrame>=73);
 assert.ok(stall.lagFrames>10&&stall.durationMs>=1000);
 for(let i=0;i<40;i++)draw(41+i/30,Math.floor((17+i/30)*25+1e-6)%250);
 for(let i=0;i<40;i++)draw(43+i/30,17);
 assert.equal(stalls().length,2);
});

test('missing draws do not masquerade as frame zero',()=>{
 const {draw,unpack}=setup();
 draw(24.2,null);
 const row=unpack()[0];
 assert.equal(row.actorEyeMask,0);assert.equal(row.drawnFrame,null);assert.equal(row.targetFrame,5);
});

test('a frozen clip and a player a few frames ahead do not count as a sustained stall',()=>{
 const {draw,marks}=setup();
 for(let i=0;i<60;i++)draw(26+i/30,17,{clip:2});
 for(let i=0;i<80;i++){
  const clip=8.5+i/30;
  draw(28+i/30,(Math.floor(clip*25)+3)%250,{clip});
 }
 assert.equal(marks.filter(m=>m.tag==='actor-stall').length,0);
 for(let i=0;i<60;i++)draw(31+i/30,17,{clip:6+i/30});
 const stalls=marks.filter(m=>m.tag==='actor-stall');
 assert.equal(stalls.length,1);
 assert.equal(stalls[0].lastDrawnFrame,17);
 assert.ok(stalls[0].lagFrames>125);
});
