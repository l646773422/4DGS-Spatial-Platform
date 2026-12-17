import assert from 'node:assert/strict';
import test from 'node:test';
import {ThreeStageHost} from '../../ar/xr/objects/stage/three-stage-host.js';
import {XRObjectRenderer} from '../../ar/xr/objects/renderer.js';
import {FrameEvidence} from '../../ar/xr/premiere/frame-evidence.js';
import {checkPendingError} from '../../ar/spatial/gl-state.js';

test('an old GL error belongs to the boundary preceding allocation and is read only once',()=>{
 let calls=0;
 const gl={NO_ERROR:0,getError(){calls++;return 1282;}};
 const target={slotId:3,frameIndex:19,uploadGen:5};
 assert.throws(()=>checkPendingError(gl,target),error=>{
  assert.equal(error.context.stage,'before-allocation');
  assert.equal(error.context.glError,1282);assert.equal(error.context.frameIndex,19);
  assert.equal(error.context.slotId,3);assert.equal(error.context.uploadGen,5);
  return true;
 });
 assert.equal(calls,1);
});

test('first shader failure retains stage, program, pass and eye across subsequent attempts',()=>{
 const gl={getProgramInfoLog:()=>null,getShaderInfoLog:shader=>shader};
 const program={};
 const stage=Object.assign(Object.create(ThreeStageHost.prototype),{
  id:'prism-nova',pass:'C',eye:'right',frameId:45,
  renderer:{info:{programs:[{id:7,program,name:'StageMaterial'}]}}
 });
 stage.shaderError(gl,program,'bad vertex','bad fragment');
 const error=stage.error;
 stage.pass='A';stage.shaderError(gl,{},'later','later');
 assert.equal(stage.error,error);assert.match(error.stack,/bad vertex/);
 assert.match(error.message,/bad fragment/);
 const info=error.context;
 assert.equal(info.pass,'C');assert.equal(info.eye,'right');assert.equal(info.frameId,45);
 assert.equal(info.programId,7);assert.equal(info.stageId,'prism-nova');
});

test('opt-in GL samples are sparse, and a stereo frame reads each boundary at most once',()=>{
 let gets=0;
 const gl={getError(){return ++gets===4?1285:0;}};
 const points=[],clock={time:22,line:{awakenAtSec:24}};
 const play=probe=>{
  const frames=new FrameEvidence(()=>clock,(tag,data)=>points.push({tag,...data}),probe);
  for(let i=0;i<360;i++){
   const time=clock.time=22+i/90;
   frames.begin(i+1,time*1000,'visible',time*1000);
   frames.scene({clock:{time,actorClipTime:0,playing:true}});
   for(const step of ['stage.update','beforeRender','clear','A','actor','C','A','actor','C','measure','rAF'])frames.step(step);
   frames.end();
  }
 };
 play();assert.equal(gets,0);
 points.length=0;play(()=>gl);
 assert.ok(gets>0&&gets<=24);
 const point=points.find(p=>p.tag==='awaken-0.5');
 assert.ok(point.gl.some(row=>row.code===1285));
 assert.equal(point.gl.filter(row=>row.after==='A').length,1);
 assert.equal(point.gl.filter(row=>row.after==='C').length,1);
});

test('eye submissions use the uploaded order or expanded anchor index even if the player clock advanced',()=>{
 const eyes=[],evidence={draw:(eye,frame)=>eyes.push([eye,frame])};
 const stage=Object.create(XRObjectRenderer.prototype);
 const renderer={lastDrawStats:{programKind:'sog',orderMeta:{frameIndex:17}}};
 const actor={renderer,metrics:{currentFrame:48,drawnFrames:0},drawView(){this.metrics.drawnFrames++;}};
 const layer={actor,animation:{slot:{}},primary:true};
 stage.drawActor({eye:'left'},layer,{},evidence);
 renderer.lastDrawStats={programKind:'anchor',orderMeta:null};
 renderer.anchorEngine={expandedFrameIndex:19};
 stage.drawActor({eye:'right'},layer,{},evidence);
 actor.drawView=()=>{};
 stage.drawActor({eye:'right'},layer,{},evidence);
 assert.deepEqual(eyes,[['left',17],['right',19]]);
});
