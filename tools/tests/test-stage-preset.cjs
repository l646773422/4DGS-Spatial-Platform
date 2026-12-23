const assert=require('node:assert/strict');

(async()=>{
 const {migratePreset,capturePreset,validatePreset,restorePreset,LOCAL_SEQUENCE_ASSET_ID,
  STAGE_IDS,INTRO_PRESETS,INTRO_MODES}=await import('../../ar/xr/objects/scene-preset.js');
 const {StageRoot,STAGE_VIEW_DISTANCE}=await import('../../ar/xr/objects/stage/stage-root.js');
 const {translated,point}=await import('../../ar/spatial/math.js');
 const legacy={
  version:1,effects:{entrance:'scan',exit:'ash'},tables:[],objects:[],
  environment:{id:'snow-sunrise',transition:'portal',yaw:.27,grounded:true},
  motions:[{asset:LOCAL_SEQUENCE_ASSET_ID,height:1.6,yaw:.6,onFloor:true,
   localSequence:{kind:'gsseq',name:'anchor-v3',frames:10,fps:25},pose:[...translated(2,0,-3)]}]
 };
 for(const source of [legacy,{...legacy,version:2,anchorHandle:'persistent-floor'}]){
  const original=structuredClone(source);
  const saved=validatePreset(source,source.version);
  assert.deepEqual(source,original,'Reading a legacy preset must not rewrite user data');
  assert.equal(saved.schemaVersion,3);
  assert.equal(saved.version,source.version);
  assert.equal(saved.anchorHandle,source.anchorHandle);
  assert.deepEqual(saved.stageConfig,{id:'off',transition:'blueprint'});
  assert.deepEqual(saved.intro,{preset:'wormhole-full',mode:'hybrid',reducedMotion:false});
  assert.deepEqual(saved.environment,source.environment);
  assert.deepEqual(saved.motions,source.motions);
  assert.deepEqual(saved.effects,source.effects);
  assert.equal(migratePreset(saved),saved,'Migration must be idempotent');
  assert.deepEqual(migratePreset({...source,schemaVersion:source.version}),saved);
  assert.throws(()=>validatePreset(source,source.version===1?2:1));
 }
 const base=migratePreset(legacy);
 for(const bad of [
  {version:3},{version:2,anchorHandle:''},{schemaVersion:0},{schemaVersion:4},
  {stageConfig:{...base.stageConfig,id:'../prism-nova'}},
  {stageConfig:{...base.stageConfig,transition:'rift'}},
  {intro:{...base.intro,mode:'manual'}},{intro:{...base.intro,reducedMotion:1}},
  {intro:{...base.intro,preset:'scan'}},{environment:{...base.environment,transition:'blueprint'}}
 ])assert.throws(()=>migratePreset({...base,...bad}));
 assert.deepEqual(STAGE_IDS,['off','studio','prism-nova','celestial-pavilion','abyssal-aurora','cyber-observatory','neon-arena','snowfield-sunrise','steppe-horizon','dunhuang-grotto','snow-sunrise-16k']);
 assert.deepEqual(INTRO_PRESETS,['wormhole-full','wormhole-express','holo-totem','stage-materialize','instant']);
 assert.deepEqual(INTRO_MODES,['auto','hybrid','interactive']);
 const entry={id:LOCAL_SEQUENCE_ASSET_ID,kind:'motion',name:'anchor',localSequence:{
  ...legacy.motions[0].localSequence,frames:new Array(10)}};
 const cubemaps=[];
 const scene=()=>({
  entryPose:translated(0,0,0),spaceId:'test',items:[entry],motionSerial:0,
  effects:{...legacy.effects},physics:{instances:[]},environments:[{id:'snow-sunrise',kind:'cubemap'}],
  media:{loadMotion:async()=>Symbol(),loadEnvironment:async env=>cubemaps.push(env.id)},
  applyEnvironmentConfig(config){this.vrEnv=config;}
 });
 const signal=new AbortController().signal;
 let passes=0;
 for(const id of STAGE_IDS.slice(1))for(const preset of INTRO_PRESETS)for(const mode of INTRO_MODES){
  const config={...base,stageConfig:{id,transition:mode==='auto'?'instant':'blueprint'},intro:{preset,mode,reducedMotion:mode==='interactive'}};
  const target=scene();
  await restorePreset(target,config,signal);
  assert.notEqual(target.stageConfig,config.stageConfig);
  assert.notEqual(target.intro,config.intro);
  target.intro.elapsed=2;
  target.stageConfig.runtime={session:'private'};
  const saved=validatePreset(JSON.parse(JSON.stringify(capturePreset(target))));
  assert.deepEqual(saved.stageConfig,config.stageConfig);
  assert.deepEqual(saved.intro,config.intro);
  assert.deepEqual(saved.environment,config.environment);
  assert.deepEqual(saved.effects,config.effects);
  assert.deepEqual(saved.motions[0].localSequence,config.motions[0].localSequence);
  passes++;
 }
 assert.deepEqual(cubemaps,[],'An active stage must not preload the legacy background');
 const override=scene();
 override.stageConfig={id:'off',transition:'instant'};
 await restorePreset(override,{...base,stageConfig:{id:'prism-nova',transition:'blueprint'}},signal);
 assert.deepEqual(cubemaps,['snow-sunrise']);
 assert.equal(override.stageConfig.id,'off');
 const invalid=scene();
 await assert.rejects(restorePreset(invalid,base,AbortSignal.abort()),{name:'AbortError'});
 assert.equal(invalid.stageConfig,undefined);
 assert.equal(invalid.vrEnv,undefined);

 const stage=new StageRoot();
 const frame={spaceId:'floor',viewerMatrix:translated(1,1.6,2)};
 assert.equal(STAGE_VIEW_DISTANCE,4.2);
 const first=stage.update(frame);
 assert.deepEqual(first.center,[1,0,2-4.2]);
 assert.ok(Math.hypot(1-first.center[0],2-first.center[2])>3.2);
 const rotated=translated(3,1.5,-3);
 rotated[0]=rotated[10]=0;rotated[2]=-1;rotated[8]=1;
 const moved={...frame,viewerMatrix:rotated};
 assert.equal(stage.update(moved),first,'Viewer motion cannot drag the stage');
 stage.reset();
 const repositioned=stage.update(moved);
 assert.equal(repositioned.yaw,Math.PI/2);
 assert.ok(Math.abs(repositioned.center[0]-(3-4.2))<1e-6);
 assert.ok(Math.abs(repositioned.center[2]+3)<1e-6);

 // The anchor offset is already in viewer/actor coordinates, even when the
 // browser recreated the underlying offset reference without a new spaceId.
 const layout={layoutId:Symbol(),stageCenter:[2,20,-3],floorY:.05,yaw:Math.PI/2};
 const placed=stage.update(frame,layout);
 assert.deepEqual(placed.center,[2,.05,-3]);
 assert.deepEqual(point(placed.matrix,[0,0,1]),[3,.05,-3]);
 assert.deepEqual(point(placed.matrix,[1,0,0]),[2,.05,-4]);
 layout.stageCenter[0]=9;
 assert.deepEqual(placed.center,[2,.05,-3]);
 const temporary={...layout,stageCenter:[.1,.4,.3],floorY:1.2,yaw:-1};
 assert.equal(stage.update(moved,temporary),placed);
 assert.equal(stage.update({...moved,roomWait:'pending'},temporary),null);
 assert.equal(stage.update(moved,temporary),placed);
 assert.deepEqual(stage.update(moved,{...layout,layoutId:Symbol()}).center,[9,.05,-3]);
 const next={...moved,spaceId:'new-room'};
 assert.equal(stage.update({...next,roomWait:'pending'},layout),null);
 assert.equal(stage.update(next,layout).spaceId,'new-room');
 stage.reset();
 assert.throws(()=>stage.update(next,{...layout,yaw:NaN}),RangeError);
 assert.throws(()=>stage.update(next,{stageCenter:[0,Infinity,1]}),RangeError);
 assert.equal(passes,15*(STAGE_IDS.length-1));
 console.log('PASS · schema v3 migration, '+passes+' stage/intro persistence round trips, explicit off, room coordinates and stable placement');
})().catch(e=>{console.error(e);process.exitCode=1;});
