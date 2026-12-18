// Integration of the single scene clock, room anchor, lens, and interruptible switch.
const assert=require('node:assert/strict');
(async()=>{
 const {StageDirector}=await import('../../ar/xr/objects/stage/director.js');
 let samples=0,warmed=false;
 const d=new StageDirector({syncTrack(){samples++;return null;},pauseTrack(){}});
 const transform={anchor:{x:0,y:.1,z:0},yaw:0};
 const scene={media:{stageWarmed:()=>warmed},stageStatus:'loading',stageConfig:{id:'studio',transition:'blueprint'},
  intro:{reducedMotion:false},canPerform:true,playbackRate:1,motions:[{transform}],lastSnapTime:-Infinity};
 const viewerMatrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,1.6,4.2,1];
 const tick=(time,visibility='visible')=>d.tick({viewerMatrix,spaceId:1,time,visibility},scene);
 tick(0);
 scene.stageStatus='ready';tick(100);tick(150);
 assert.equal(samples,0,'preheat should not advance the show');
 warmed=true;tick(200);
 const playing=tick(300);
 assert.ok(Math.abs(playing.actorTime-.1)<1e-8);
 assert.equal(playing.stageState.pulse,0);
 assert.deepEqual(playing.stageRoot.center,[0,.1,0]);
 const count=samples;
 tick(310,'visible-blurred');tick(370,'visible-blurred');tick(930,'hidden');
 assert.equal(samples,count);
 assert.equal(tick(10000).clock.time,playing.clock.time);
 scene.playbackRate=.35;
 assert.ok(Math.abs(tick(11000).clock.time-.45)<1e-8);
 scene.playbackRate=0;
 d.target=0;
 const partial=tick(11100);
 assert.ok(partial.stageState.reveal>0&&partial.stageState.reveal<1);
 d.target=1;
 assert.equal(tick(11200).stageState.reveal,1);
 d.target=0;scene.intro.reducedMotion=true;
 assert.equal(tick(11230).stageState.reveal,0);
 assert.equal(d.clock.time,partial.clock.time);
 d.toggleLens(.05,-.05);
 scene.lastSnapTime=11255;
 assert.equal(tick(11255).stageState.pulse,1);
 assert.deepEqual(scene.activeLens.normal,[0,0,1]);
 assert.equal(scene.activeLens.center[0],.05);
 d.seek(3.3);assert.equal(tick(11270).actorTime,3.3);
 scene.canPerform=false;tick(11285);
 scene.canPerform=true;assert.equal(tick(11300).actorTime,0);
 d.reset();assert.equal(tick(11400).actorTime,0);
 assert.equal(d.viewerLens,false);
 scene.playbackRate=1;scene.profile='premiere-v2';
 scene.motions[0].entry={id:'solo'};
 scene.media.readMotion=()=>({points:240000});
 for(let i=1;i<=1000;i++){
  const {stageState}=tick(11400+i*30);
  if(i===200){
   assert.equal(stageState.adaptive.level,1);
   assert.equal(stageState.opticsV2.detailPbr,.5);
   assert.equal(stageState.opticsV2.sunShadow,false);
   assert.ok(stageState.effects.beams&&stageState.effects.particles);
  }
 }
 assert.equal(d.adaptive.thermalSource,'pressure');assert.equal(d.adaptive.level,4);
 d.start({preset:'wormhole-full',mode:'auto'},require('../../ar/xr/objects/stage/intro.json'));
 const replay=tick(41430);
 assert.equal(replay.stageState.quality,'lite');assert.equal(replay.opening.quality,'lite');
 // Reset, reload and token replacement are not actor changes. A different source releases pressure only.
 d.reset();scene.stageConfig.id='prism-nova';
 scene.motions[0]={transform,entry:{id:'solo'},token:'reloaded'};
 assert.equal(tick(41460).stageState.adaptive.thermalSource,'pressure');
 scene.motions[0].entry={id:'id01'};
 assert.equal(tick(41490).stageState.adaptive.thermalLock,false);
 assert.equal(d.adaptive.pressureMs,0);
 const source={id:'local-file-sequence',localSequence:{frames:[{file:{}}]}};
 scene.motions[0].entry=source;tick(41520);
 d.adaptive.lockThermal('pressure');
 scene.motions[0].entry={...source,localSequence:{frames:[{file:{}}]}};
 assert.equal(tick(41550).stageState.adaptive.thermalSource,'none');
 d.adaptive.lockThermal('host');
 scene.motions[0].entry={id:'id01'};d.reset();
 assert.equal(tick(41580).stageState.adaptive.thermalSource,'host');
 d.dispose();assert.equal(d.clock.audio,null);
 console.log('PASS director warmup, visibility, anchoring, clock, reduced motion, reversal, snap, lens, replay');
})().catch(e=>{console.error(e);process.exitCode=1;});

