const assert=require('node:assert/strict');

(async()=>{
 const [{default:R},{XRObjectScene},{capturePreset,validatePreset,liftCorruptedFloorPreset,inspectPresetLocalSequence,LOCAL_SEQUENCE_ASSET_ID},{demoObject},{TABLE_ENTRY},{translated},{isFloor,findRoomFloor,rectangularPlane},{buttons},{openingStatus}]=await Promise.all([
  import('../../ar/vendor/objects/rapier.js'),import('../../ar/xr/objects/scene.js'),import('../../ar/xr/objects/scene-preset.js'),
  import('../../ar/objects/assets.js'),import('../../ar/xr/objects/table.js'),import('../../ar/spatial/math.js'),import('../../ar/xr/objects/room.js'),import('../../ar/xr/objects/panel.js'),import('../../ar/xr/objects/curtain.js')
 ]);
 await R.init();
 const cup=demoObject('cup'),ball=demoObject('ball'),entries=[cup,ball].map(({id,name})=>({id,name,kind:'object'}));
 const dance={id:'dance',kind:'motion',name:'dance',defaultHeight:1.2};
 const assets=new Map([[cup.id,cup],[ball.id,ball]]),released=[];
 const options={virtual:true,load:async entry=>assets.get(entry.id),loadTableAsset:async()=>cup,
  media:{loadMotion:async()=>Symbol(),releaseMotion:token=>released.push(token),readMotion(){}}};
 const make=extra=>new XRObjectScene(R,[...entries,TABLE_ENTRY,dance],{...options,...extra});
 const frame=(scene,spaceId='first',viewerMatrix=translated(-2,1.6,4),roomWait=null)=>scene.frame({time:10,spaceId,viewerMatrix,planes:[],inputs:[],roomWait});
 const flush=()=>new Promise(resolve=>setImmediate(resolve));
 const editor=make(),scenes=[editor];
 try{
  frame(editor);
  assert.equal(editor.ui.performance.size,'stage','The editor starts at the saved stage size');
  const matrix=translated(-2,.75,2);
  const prop=editor.physics.spawn(ball,[-1.9,.79,2.1],[0,.6,0,.8],1.5);
  editor.tables.push({kind:'table',id:1,entry:TABLE_ENTRY,asset:cup,fixedPose:matrix,props:[prop]});
  editor.physics.spawn(cup,[-2.2,.06,3],[.6,0,0,.8],2);
  const surface={right:[1,0,0],normal:[0,1,0],front:[0,0,1],origin:{x:-2,y:0,z:3}};
  const transform={surface,height:1.2,yaw:.3,anchor:{x:-2.6,y:0,z:1}};
  editor.motions.push({entry:dance,token:Symbol(),transform,onFloor:true},{entry:dance,token:Symbol(),transform,onFloor:true});
  assert.equal(buttons(editor.ui).find(button=>button.id==='opening')?.label,'开场牌','The editor exposes the plaque controls');
  editor.action({id:'opening',enabled:true});
  const preview=frame(editor).openingPreview;
  assert.ok(preview&&preview.scale===1);
  editor.action({id:'opening:up',enabled:true});
  editor.action({id:'opening:bigger',enabled:true});
  assert.ok(Math.abs(editor.openingLayout.pose[13]-preview.pose[13]-.1)<.00001);
  const preset=JSON.parse(JSON.stringify(capturePreset(editor)));
  assert.deepEqual(preset.objects.map(p=>p.table),[0,null]);
  assert.equal(preset.opening.scale,1.1);
  assert.throws(()=>validatePreset({...preset,opening:{...preset.opening,scale:0}}));
  for(const layout of [preset,{...preset,opening:undefined}]){
   const loadingShow=make({preset:layout,show:true});scenes.push(loadingShow);
   const locating=frame(loadingShow,'first',undefined,'正在找回舞台');
   assert.equal(locating.state.opening,true,'Room location displays the opening plaque');
   const loading=frame(loadingShow);
   assert.equal(loading.state.opening,true,'The same opening plaque displays asset loading');
   assert.equal(loading.state.presetStatus,'正在加载展示桌');
   assert.equal(loading.panelSize[0],1.96*(layout.opening?.scale??1));
   await flush();
   const ready=frame(loadingShow);
   assert.equal(ready.state.performance.size,'palm','The show starts with palm dancer enabled');
   assert.deepEqual(Array.from(loading.panel),Array.from(ready.panel),'The plaque stays in the same place after loading');
  }
  // Reopen at a different location facing 90 degrees left of the author's heading.
  const viewer=translated(3,1.5,-3);viewer[0]=viewer[10]=0;viewer[2]=-1;viewer[8]=1;
  const restored=make({preset});scenes.push(restored);frame(restored,'second',viewer);await flush();
  assert.equal(restored.menu,'home');
  assert.equal(restored.count,5);
  assert.equal(restored.motions[0].transform.yaw,.3+Math.PI/2);
  assert.equal(restored.motions[0].transform.surface.spaceId,'second');
  const roundTrip=capturePreset(restored);
  for(const [i,prop] of roundTrip.objects.entries()){
   assert.equal(prop.size,preset.objects[i].size);
   prop.pose.forEach((value,k)=>assert.ok(Math.abs(value-preset.objects[i].pose[k])<.00001));
  }
  assert.deepEqual(roundTrip.tables,preset.tables);
  assert.equal(roundTrip.opening.scale,preset.opening.scale);
  roundTrip.opening.pose.forEach((value,i)=>assert.ok(Math.abs(value-preset.opening.pose[i])<.00001));
  const adjusted=restored.tables[0],sibling=restored.motions[1].transform;
  const otherYaw=sibling.yaw,otherHeight=sibling.height;
  restored.tune(restored.motions[0],'turn-right');restored.tune(restored.motions[0],'size-down');
  assert.equal(sibling.yaw,otherYaw);assert.equal(sibling.height,otherHeight);
  const outside=restored.physics.instances[1],outsidePosition=outside.body.translation();
  const topProp=adjusted.props[0],top=adjusted.fixedPose[13],position=topProp.body.translation();
  topProp.body.setTranslation({...position,y:position.y+top-restored.physics.bottomHeight(topProp)},true);
  restored.tune(adjusted,'size-up');restored.tune(adjusted,'turn-right');
  assert.equal(adjusted.sizeScale,1.01);
  assert.ok(Math.abs(adjusted.fixedPose[13]-restored.physics.bottomHeight(topProp))<1e-5);
  assert.deepEqual(outside.body.translation(),outsidePosition);
  assert.equal(topProp.sizeScale,preset.objects[0].size);
  const resized=capturePreset(restored);
  assert.deepEqual(resized.tableScales,[1.01]);
  const replay=make({preset:resized,show:true});scenes.push(replay);frame(replay);await flush();
  assert.equal(replay.tables[0].sizeScale,1.01);
  assert.equal(replay.room.surfaces.get(replay.tables[0].planeId).plane.polygon[0][0],-.29*1.01);
  const old=structuredClone(preset);delete old.tableScales;delete old.opening;
  assert.equal(validatePreset(old),old);
  restored.action({id:'opening',enabled:true});restored.action({id:'opening:auto',enabled:true});
  assert.equal(capturePreset(restored).opening,undefined,'Restoring automatic placement removes the override');
  restored.removeTable(restored.tables[0]);
  assert.deepEqual(restored.physics.instances.map(p=>p.asset.id),['cup']);
  // A missing second actor must release the first and keep the stage empty for retry.
  const broken=structuredClone(preset);broken.motions[1].asset='missing';
  const failed=make({preset:broken,show:true});scenes.push(failed);frame(failed);await flush();
  assert.equal(failed.menu,'preset-error');assert.match(failed.status,/missing/);
  assert.equal(failed.count,0);assert.equal(released.length,1);
  broken.motions[1].asset='dance';failed.action({id:'retry-preset',enabled:true});await flush();
  assert.equal(failed.menu,'show');assert.equal(failed.count,5);assert.equal(failed.display.phase,'hidden');
  // Simulate a loader that resolves after disposal despite its abort signal.
  let finish;
  const cancelled=make({preset,media:{...options.media,loadMotion:()=>new Promise(resolve=>{finish=resolve;})}});
  frame(cancelled);await flush();cancelled.dispose();const stale=Symbol();finish(stale);await flush();
  assert.ok(released.includes(stale));assert.equal(cancelled.count,0);
  assert.throws(()=>validatePreset({...preset,version:2}));
  assert.throws(()=>validatePreset({...preset,version:2},2),'A room layout requires a persistent handle');
  const roomPreset=validatePreset({...preset,version:2,anchorHandle:'floor-anchor'},2);
  assert.throws(()=>validatePreset(roomPreset),'Practice and room layouts stay separate');
  const {RoomAnchor}=await import('../../ar/spatial/room-anchor.js');
  let tracked=true,restores=0;
  const anchor={anchorSpace:{},requestPersistentHandle:async()=>'floor-anchor',delete(){}};
  const session={restorePersistentAnchor:async handle=>{restores++;assert.equal(handle,'floor-anchor');return anchor;}};
  const tracking=new RoomAnchor(session,'floor-anchor');
  await flush();
  const ref={getOffsetReferenceSpace:pose=>({pose})},live={getPose:()=>tracked?{transform:{matrix:viewer}}:null};
  assert.deepEqual(tracking.referenceFor(live,ref).pose.matrix,viewer);
  tracked=false;assert.equal(tracking.referenceFor(live,ref),null,'Lost tracking never falls back to an entry pose');
  tracked=true;assert.equal(tracking.referenceFor(live,ref).pose.matrix,viewer);
  assert.equal(restores,1);
  tracking.dispose();
  const deleted=[],fresh=new RoomAnchor({deletePersistentAnchor:async handle=>deleted.push(handle)},null);
  await fresh.acquire(async()=>anchor);
  await assert.rejects(fresh.save(()=>{throw Error('Storage full');}),/Storage full/);
  assert.deepEqual(deleted,['floor-anchor']);assert.equal(fresh.handle,null);
  assert.equal(await fresh.save(handle=>handle),'floor-anchor');fresh.dispose();

  // PICO Space Pro regression: eye-height anchor (+1.48 m in local-floor) is pinned to floor Y,
  // jitter under 0.5 mm reuses the cached offset space, and fallback floor detection handles drifted floor_height.
  const origXR=globalThis.XRRigidTransform;
  globalThis.XRRigidTransform=class{
   constructor({x=0,y=0,z=0}={},{x:qx=0,y:qy=0,z:qz=0,w:qw=1}={}){
    const xx=qx*qx,yy=qy*qy,zz=qz*qz,xy=qx*qy,xz=qx*qz,yz=qy*qz,wx=qw*qx,wy=qw*qy,wz=qw*qz;
    this.matrix=new Float32Array([1-2*(yy+zz),2*(xy+wz),2*(xz-wy),0,2*(xy-wz),1-2*(xx+zz),2*(yz+wx),0,2*(xz+wy),2*(yz-wx),1-2*(xx+yy),0,x,y,z,1]);
   }
  };
  try{
   const yaw=.5,half=yaw/2,eyeMatrix=new XRRigidTransform({x:1.2,y:1.48,z:-.8},{x:0,y:Math.sin(half),z:0,w:Math.cos(half)}).matrix;
   const jittered=Float32Array.from(eyeMatrix);jittered[12]+=.0001;
   let currentEye=eyeMatrix,builds=0;
   const eyeRoom=new RoomAnchor(session,'floor-anchor');
   await flush();
   const floorPlane=rectangularPlane('native-floor',translated(0,0,0),2,2,null);
   const driftedFloor=rectangularPlane('drifted-floor',translated(0,-.25,0),2,2,null);
   const smallTable=rectangularPlane('small-table',translated(0,-.4,0),.4,.4,'table');
   assert.equal(findRoomFloor([smallTable,driftedFloor])?.id,'drifted-floor','Fallback floor ignores small/table planes');
   const eyeRef={getOffsetReferenceSpace:transform=>{builds++;return {transform};}};
   const offsetA=eyeRoom.referenceFor({getPose:()=>({transform:{matrix:currentEye}})},eyeRef,()=>floorPlane);
   assert.ok(Math.abs(offsetA.transform.matrix[12]-1.2)<1e-6&&Math.abs(offsetA.transform.matrix[13])<1e-6&&Math.abs(offsetA.transform.matrix[14]+.8)<1e-6);
   assert.equal(offsetA.transform.matrix[5],1);
   assert.ok(Math.abs(Math.atan2(offsetA.transform.matrix[8],offsetA.transform.matrix[10])-yaw)<1e-5);
   assert.equal(isFloor(rectangularPlane('floor-in-room',translated(0,floorPlane.matrix[13]-offsetA.transform.matrix[13],0),2,2,null)),true);
   currentEye=jittered;
   const offsetB=eyeRoom.referenceFor({getPose:()=>({transform:{matrix:currentEye}})},eyeRef,()=>floorPlane);
   assert.equal(offsetB,offsetA,'Sub-millimeter anchor jitter does not allocate a new offset space');
   assert.equal(builds,1);
   eyeRoom.dispose();
  }finally{
   if(origXR===undefined)delete globalThis.XRRigidTransform;else globalThis.XRRigidTransform=origXR;
  }

  // Legacy corrupted v2 preset recovery: uniformly lifts entries authored relative to eye-height (~ -1.48 m).
  const corrupted=validatePreset({
   version:2,anchorHandle:'pico-eye-anchor',effects:{entrance:'scan',exit:'ash'},
   portals:{a:{center:[.2,-1.46,-.8],normal:[0,1,0],right:[1,0,0],up:[0,0,-1],radius:.24}},
   opening:{pose:Array.from(translated(0,.47,-1)),scale:1},
   tables:[],
   objects:[{asset:cup.id,size:1,pose:Array.from(translated(.3,-1.44,-.9)),table:null}],
   motions:[{asset:dance.id,pose:Array.from(translated(0,-1.48,-1.2)),height:1.6,yaw:0,onFloor:false}]
  },2);
  const recovered=liftCorruptedFloorPreset(corrupted);
  assert.equal(recovered.motions[0].pose[13],0);
  assert.equal(recovered.motions[0].onFloor,true);
  assert.ok(Math.abs(recovered.objects[0].pose[13]-.04)<1e-6);
  assert.ok(Math.abs(recovered.portals.a.center[1]-.02)<1e-6);
  assert.ok(Math.abs(recovered.opening.pose[13]-1.95)<1e-6);
  assert.equal(liftCorruptedFloorPreset(roomPreset),roomPreset,'Valid floor-relative presets are left unchanged');

  assert.throws(()=>validatePreset({...preset,tables:[]}));

  // Local 3DGS sequence preset metadata, inspection, and graceful missing-file restoration
  {
   const localEntry={
    id:LOCAL_SEQUENCE_ASSET_ID,kind:'motion',name:'Latin_Test · 本地',defaultHeight:1.6,
    localSequence:{name:'Latin_Test',kind:'gsseq',frames:new Array(50),fps:25},
   };
   const seqEditor=new XRObjectScene(R,[...entries,localEntry],{...options});scenes.push(seqEditor);
   frame(seqEditor);
   seqEditor.physics.spawn(cup,[0,.06,-1.2],[0,0,0,1],1);
   const seqTransform={surface:{right:[1,0,0],normal:[0,1,0],front:[0,0,1],origin:{x:0,y:0,z:-1.5}},height:1.6,yaw:0,anchor:{x:0,y:0,z:-1.5}};
   seqEditor.motions.push({entry:localEntry,token:Symbol(),transform:seqTransform,onFloor:true});
   const localPreset=JSON.parse(JSON.stringify(capturePreset(seqEditor)));
   assert.deepEqual(localPreset.motions[0].localSequence,{name:'Latin_Test',kind:'gsseq',frames:50,fps:25});
   assert.equal(validatePreset(localPreset),localPreset);
   assert.deepEqual(inspectPresetLocalSequence(localPreset),{required:true,count:1,names:['Latin_Test'],kind:'gsseq'});

   const legacyLocalPreset=structuredClone(localPreset);
   delete legacyLocalPreset.motions[0].localSequence;
   assert.equal(validatePreset(legacyLocalPreset),legacyLocalPreset);
   assert.deepEqual(inspectPresetLocalSequence(legacyLocalPreset),{required:true,count:1,names:[],kind:null});
   assert.deepEqual(inspectPresetLocalSequence(preset),{required:false,count:0,names:[],kind:null});

   // 1) Edit mode with other props & missing local-3dgs-sequence -> succeeds into home with warning status
   const editMissingWithProp=make({preset:localPreset,show:false});scenes.push(editMissingWithProp);
   frame(editMissingWithProp);await flush();
   assert.equal(editMissingWithProp.menu,'home');
   assert.equal(editMissingWithProp.physics.instances.length,1);
   assert.equal(editMissingWithProp.motions.length,0);
   assert.match(editMissingWithProp.status,/已跳过缺失的本地序列.*Latin_Test/);

   // 2) Edit mode with ONLY missing local-3dgs-sequence -> enters empty home editor instead of preset-error
   const localOnlyPreset={...localPreset,objects:[],tables:[]};
   const editMissingOnly=make({preset:localOnlyPreset,show:false});scenes.push(editMissingOnly);
   frame(editMissingOnly);await flush();
   assert.equal(editMissingOnly.menu,'home');
   assert.equal(editMissingOnly.count,0);
   assert.match(editMissingOnly.status,/已跳过缺失的本地序列.*Latin_Test/);

   // 3) Show mode with other revealable assets & missing local sequence -> enters show with warning status
   const showMissingWithProp=make({preset:localPreset,show:true});scenes.push(showMissingWithProp);
   frame(showMissingWithProp);await flush();
   assert.equal(showMissingWithProp.menu,'show');
   assert.equal(showMissingWithProp.physics.instances.length,1);
   assert.equal(showMissingWithProp.motions.length,0);
   assert.match(showMissingWithProp.status,/已跳过缺失的本地序列.*Latin_Test/);

   // 4) Show mode with ONLY missing local sequence -> actionable error on HUD and opening plaque
   const showMissingOnly=make({preset:localOnlyPreset,show:true});scenes.push(showMissingOnly);
   frame(showMissingOnly);await flush();
   assert.equal(showMissingOnly.menu,'preset-error');
   assert.match(showMissingOnly.status,/未选择或文件已删除/);
   assert.match(showMissingOnly.status,/Latin_Test/);
   assert.equal(openingStatus(showMissingOnly.ui),showMissingOnly.status);

   // 5) Deleted/unreadable local sequence file during loadMotion in edit mode -> skips gracefully
   const unreadableScene=new XRObjectScene(R,[...entries,localEntry],{
    ...options,
    media:{
     ...options.media,
     loadMotion:async entry=>{
      if(entry.id===LOCAL_SEQUENCE_ASSET_ID)throw new DOMException('file deleted','NotReadableError');
      return Symbol();
     },
    },
   });
   scenes.push(unreadableScene);
   unreadableScene.preset=localPreset;
   frame(unreadableScene);await flush();
   assert.equal(unreadableScene.menu,'home');
   assert.equal(unreadableScene.physics.instances.length,1);
   assert.equal(unreadableScene.motions.length,0);
   assert.match(unreadableScene.status,/已跳过缺失的本地序列.*Latin_Test/);

   // A selected file with a corrupt frame or a failed GPU upload needs its real diagnostic.
   for(const error of [new Error('4DV1 帧数据被截断'),new Error('GPU 纹理分配失败'),new DOMException('cancelled','AbortError')]){
    const failed=new XRObjectScene(R,[...entries,localEntry],{
     ...options,preset:localPreset,media:{...options.media,loadMotion:async()=>{throw error;}},
    });
    scenes.push(failed);
    frame(failed);await flush();
    assert.equal(failed.menu,'preset-error');
    assert.equal(failed.status,error.message);
    assert.equal(failed.physics.instances.length,0);
   }
  }

  console.log('PASS: relative transforms, resized and rotated props, duplicate actors, table ownership, failed loads, retry and cancellation, local-sequence fallback');
 }finally{for(const scene of scenes)scene.dispose();}
})().catch(error=>{console.error(error);process.exitCode=1;});
