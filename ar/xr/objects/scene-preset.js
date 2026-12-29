import {poseMatrix} from '../../objects/physics.js';
import {inverseRigid,multiply} from '../../spatial/math.js';
import {surfaceFromPlane} from '../../spatial/placement.js';
import {surfaceMatrix} from '../../surfaces.js';
import {TABLE_ENTRY,tabletop} from './table.js';
import {createConsole} from './console.js';
import {OPENING_SCALE,openingPose} from './curtain.js';
import {serializePortals,restorePortals} from './portals.js';

export const PRESET_KEY='4dgs-xr-vr-scene';
export const ROOM_PRESET_KEY='4dgs-xr-anchored-room';
export const LOCAL_SEQUENCE_ASSET_ID='local-3dgs-sequence';
const FILE_ACCESS_ERRORS=new Set(['NotReadableError','NotFoundError','NotAllowedError','SecurityError']);
export const MAX_PROPS=32;
export const PRESET_SCHEMA_VERSION=3;
export const STAGE_IDS=Object.freeze(['off','studio','prism-nova','celestial-pavilion','abyssal-aurora','cyber-observatory','neon-arena','snowfield-sunrise','steppe-horizon','dunhuang-grotto','snow-sunrise-16k','panorama-meadow','basketball-arena','cycles-alpine','splat-stage','cinema-dome','bistro-plaza','royal-palace-3d','mirrored-hall-3d','sponza-courtyard','xiata-valley','yangshuo-karst','xiata-ancient-path','art-gallery','heidu-mountain','coastal-retreat','beachfront-cinema','madagascar-island','seychelles-beach','minimalist-black']);
export const INTRO_PRESETS=Object.freeze(['wormhole-full','wormhole-express','holo-totem','stage-materialize','instant']);
export const INTRO_MODES=Object.freeze(['auto','hybrid','interactive']);

// Persist user selections only. The show clock, loaded assets and temporary
// performer poses belong to the session, not to the saved layout.
function showSettings(stageConfig,intro){
 return {
  schemaVersion:PRESET_SCHEMA_VERSION,
  stageConfig:{id:stageConfig?.id??'off',transition:stageConfig?.transition??'blueprint'},
  intro:{preset:intro?.preset??'wormhole-full',mode:intro?.mode??'hybrid',reducedMotion:intro?.reducedMotion??false}
 };
}
const yawOf=m=>Math.atan2(m[8],m[10]);
const positive=n=>Number.isFinite(n)&&n>0;
const assetId=id=>typeof id==='string'&&id.length>0;
const vec3=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
const validLocalSequence=ls=>ls===undefined||(typeof ls==='object'&&ls!==null&&assetId(ls.name)&&
 (ls.kind===undefined||typeof ls.kind==='string')&&
 (ls.frames===undefined||(Number.isInteger(ls.frames)&&ls.frames>=0))&&
 (ls.fps===undefined||positive(ls.fps)));
const validPortal=p=>p&&vec3(p.center)&&vec3(p.normal)&&vec3(p.right)&&vec3(p.up)&&positive(p.radius);
const validPortals=portals=>portals===undefined||(typeof portals==='object'&&portals!==null&&
 (portals.a===undefined||validPortal(portals.a))&&(portals.b===undefined||validPortal(portals.b)));
const pose=m=>Array.isArray(m)&&m.length===16&&m.every(Number.isFinite)&&
 m[3]===0&&m[7]===0&&m[11]===0&&m[15]===1&&
 [0,4,8].every(i=>Math.abs(Math.hypot(m[i],m[i+1],m[i+2])-1)<.001);

// version still identifies a viewer-relative practice layout (1) or a
// persistent anchored room (2). schemaVersion is independent of that choice.
// Reading old storage never writes to localStorage or mutates the source.
export function migratePreset(source,expectedVersion=source?.version){
 const schema=source?.schemaVersion;
 const legacy=schema===undefined||schema===source?.version;
 const preset=legacy?{...source,...showSettings()}:source;
 const {stageConfig, intro}=preset??{};
 if(![1,2].includes(expectedVersion)||preset?.schemaVersion!==PRESET_SCHEMA_VERSION||
  !STAGE_IDS.includes(stageConfig?.id)||!['blueprint','instant'].includes(stageConfig?.transition)||
  !INTRO_PRESETS.includes(intro?.preset)||!INTRO_MODES.includes(intro?.mode)||typeof intro?.reducedMotion!=='boolean'){
  throw new Error('VR 场景存档版本或演出配置无效');
 }
 const {version,tables,objects,motions,consoles,effects,opening,portals,environment,statueHold,stageLight}=preset??{};
 const validEnv=environment===undefined||(typeof environment==='object'&&environment!==null&&assetId(environment.id)&&
  (environment.transition===undefined||['rift','portal'].includes(environment.transition))&&
  (environment.yaw===undefined||Number.isFinite(environment.yaw))&&
  (environment.grounded===undefined||typeof environment.grounded==='boolean'));
 const validConsoles=consoles===undefined||(Array.isArray(consoles)&&consoles.every(c=>c&&pose(c.pose)&&positive(c.size)&&(c.onFloor===undefined||typeof c.onFloor==='boolean')));
 if(version!==expectedVersion||(version===2&&!assetId(preset.anchorHandle))||![tables,objects,motions].every(Array.isArray)||!effects||!validConsoles||
  tables.length+objects.length+(consoles?.length??0)>MAX_PROPS||tables.length+objects.length+motions.length+(consoles?.length??0)===0||
  (opening!==undefined&&(!pose(opening?.pose)||!Number.isFinite(opening.scale)||opening.scale<OPENING_SCALE[0]||opening.scale>OPENING_SCALE[1]))||
  (statueHold!==undefined&&typeof statueHold!=='boolean')||(stageLight!==undefined&&typeof stageLight!=='boolean')||!validPortals(portals)||!validEnv||
  !tables.every(pose)||(preset.tableScales!==undefined&&(!Array.isArray(preset.tableScales)||preset.tableScales.length!==tables.length||!preset.tableScales.every(positive)))||!objects.every(p=>p&&assetId(p.asset)&&pose(p.pose)&&positive(p.size)&&
   (p.table===null||Number.isInteger(p.table)&&p.table>=0&&p.table<tables.length))||
  !motions.every(m=>m&&assetId(m.asset)&&pose(m.pose)&&positive(m.height)&&Number.isFinite(m.yaw)&&validLocalSequence(m.localSequence))){
  throw new Error('VR 场景存档格式无效');
 }
 return preset;
}

export function validatePreset(preset,expectedVersion=1){
 return migratePreset(preset,expectedVersion);
}

export function inspectPresetLocalSequence(preset){
 const matches=(preset?.motions??[]).filter(m=>m?.asset===LOCAL_SEQUENCE_ASSET_ID);
 const names=[...new Set(matches.map(m=>m.localSequence?.name).filter(assetId))];
 const kind=matches.find(m=>typeof m.localSequence?.kind==='string')?.localSequence.kind??null;
 return {required:matches.length>0,count:matches.length,names,kind};
}

export function capturePreset(scene){
 const inverse=inverseRigid(scene.entryPose);
 const local=matrix=>Array.from(multiply(inverse,matrix));
 const owners=new Map();
 const opening=scene.openingLayout;
 const portals=serializePortals(scene.portals,inverse);
 const env=scene.vrEnv&&scene.vrEnv.id!=='mr'?{id:scene.vrEnv.id,transition:scene.vrEnv.transition,yaw:scene.vrEnv.yaw,grounded:scene.vrEnv.grounded!==false}:null;
 const consoles=scene.consoles?.length?scene.consoles.map(item=>({pose:local(item.fixedPose),size:item.sizeScale??1,onFloor:item.onFloor!==false})):undefined;
 scene.tables.forEach((table,index)=>table.props.forEach(prop=>owners.set(prop,index)));
 return validatePreset({version:1,...showSettings(scene.stageConfig,scene.intro),effects:{...scene.effects},...(scene.stageLight?{stageLight:true}:{}),...(env?{environment:env}:{}),...(portals?{portals}:{}),...(consoles?{consoles}:{}),...(opening?{opening:{pose:local(opening.pose),scale:opening.scale}}:{}),
  tables:scene.tables.map(table=>local(table.fixedPose)),
  tableScales:scene.tables.map(table=>table.sizeScale??1),
  objects:scene.physics.instances.map(item=>({asset:item.asset.id,size:item.sizeScale,
   pose:local(poseMatrix(item.body)),table:owners.get(item)??null})),
  motions:scene.motions.map(({entry,transform:{anchor,surface,height,yaw},onFloor})=>{
   let localSequence;
   if(entry.id===LOCAL_SEQUENCE_ASSET_ID){
    if(entry.localSequence&&assetId(entry.localSequence.name)){
     localSequence={
      name:entry.localSequence.name,
      kind:entry.localSequence.kind,
      frames:entry.localSequence.frames?.length??0,
      fps:entry.localSequence.fps??25,
     };
    }else if(assetId(entry.name)){
     localSequence={name:entry.name};
    }
   }
   return {
    asset:entry.id,pose:local(surfaceMatrix(anchor,1,0,surface)),height,yaw:yaw-yawOf(scene.entryPose),onFloor,
    ...(localSequence?{localSequence}:{}),
   };
  })
 });
}

export function presetOpeningPose(preset,origin,viewer){
 if(preset.opening)return multiply(origin,preset.opening.pose);
 const saved=preset.motions[0],table=preset.tables[0],prop=preset.objects[0],consoleItem=preset.consoles?.[0];
 const position=matrix=>{const [x,y,z]=multiply(origin,matrix).slice(12,15);return {x,y,z};};
 const actor=saved?{anchor:position(saved.pose),height:saved.height,yaw:saved.yaw+yawOf(origin)}:null;
 return openingPose(actor,table&&multiply(origin,table),(prop&&position(prop.pose))||(consoleItem&&position(consoleItem.pose)),viewer);
}

export function liftCorruptedFloorPreset(preset){
 if(!preset)return preset;
 const ys=[...preset.tables.map(m=>m[13]),...preset.objects.map(o=>o.pose[13]),...preset.motions.map(m=>m.pose[13]),...(preset.consoles??[]).map(c=>c.pose[13])];
 if(!ys.length||!ys.every(y=>y<-.45))return preset;
 const liftY=preset.motions.length?-Math.min(...preset.motions.map(m=>m.pose[13])):
  preset.tables.length?.75-Math.min(...preset.tables.map(t=>t[13])):
  preset.consoles?.length?-Math.min(...preset.consoles.map(c=>c.pose[13])):
  -Math.min(...preset.objects.map(o=>o.pose[13]))+.04;
 const raisePose=m=>{const next=[...m];next[13]+=liftY;return next;};
 const portals=preset.portals?Object.fromEntries(Object.entries(preset.portals).map(([id,p])=>
  [id,p?{...p,center:[p.center[0],p.center[1]+liftY,p.center[2]]}:p])):undefined;
 return {
  ...preset,
  ...(portals?{portals}:{}),
  ...(preset.consoles?{consoles:preset.consoles.map(c=>({...c,pose:raisePose(c.pose),onFloor:c.onFloor!==false||Math.abs(c.pose[13]+liftY)<.15}))}:{}),
  ...(preset.opening?{opening:{...preset.opening,pose:raisePose(preset.opening.pose)}}:{}),
  tables:preset.tables.map(raisePose),
  objects:preset.objects.map(o=>({...o,pose:raisePose(o.pose)})),
  motions:preset.motions.map(m=>{
   const nextPose=raisePose(m.pose);
   return {...m,pose:nextPose,onFloor:m.onFloor||Math.abs(nextPose[13])<.15};
  })
 };
}

// Load into an empty scene. Publish the layout together once every asset is ready.
export async function restorePreset(scene,preset,signal){
 signal.throwIfAborted();
 const layout=migratePreset(preset);
 const activePreset=scene.anchored&&layout.version===2?liftCorruptedFloorPreset(layout):layout;
 const stageEnabled=(scene.stageConfig?.id??activePreset.stageConfig.id)!=='off';
 const origin=scene.entryPose,motions=[],tables=[],objects=[],assets=new Map();
 const entryFor=(kind,id)=>{
  const entry=scene.items.find(item=>item.kind===kind&&item.id===id);
  if(!entry)throw new Error(`找不到资产 ${id}`);
  return entry;
 };
 try{
  scene.applyEnvironmentConfig?.(activePreset.environment??null);
  const envId=scene.vrEnv?.id??activePreset.environment?.id??'mr';
  // A Three stage and the legacy 2048 cubemap must never be resident together.
  if(!stageEnabled&&envId!=='mr'&&typeof scene.media?.loadEnvironment==='function'){
   const env=scene.environments?.find(item=>item.id===envId);
   if(env?.kind==='cubemap'||env?.kind==='panorama'){
    scene.status=`正在加载 VR 场景 · ${env.name}`;
    try{
     await scene.media.loadEnvironment(env,signal);
    }catch(error){
     if(signal.aborted)throw error;
     scene.applyEnvironmentConfig?.({...(activePreset.environment??{}),id:'astral-void'});
    }
    signal.throwIfAborted();
   }
  }else if(!stageEnabled&&envId==='mr'&&activePreset.consoles?.length&&scene.lastVrEnvId&&scene.lastVrEnvId!=='mr'&&typeof scene.media?.loadEnvironment==='function'){
   const consoleEnv=scene.environments?.find(item=>item.id===scene.lastVrEnvId);
   if(consoleEnv?.kind==='cubemap'||consoleEnv?.kind==='panorama'){
    scene.status=`正在加载 VR 场景 · ${consoleEnv.name}`;
    try{
     await scene.media.loadEnvironment(consoleEnv,signal);
    }catch(error){
     if(signal.aborted)throw error;
    }
    signal.throwIfAborted();
   }
  }
  const uniqueObjectIds=[...new Set(activePreset.objects.map(p=>p.asset))];
  const deferInstall=typeof scene.media?.installAll==='function';
  const staticAssets=[];
  if(activePreset.tables.length){
   scene.status='正在加载展示桌';
   const asset=await scene.loadTableAsset(signal,deferInstall);
   signal.throwIfAborted();
   staticAssets.push(asset);
   for(const [index,matrix] of activePreset.tables.entries()){
    const sizeScale=activePreset.tableScales?.[index]??1;
    const id=++scene.tableSerial,fixedPose=multiply(origin,matrix),plane=tabletop(id,fixedPose,sizeScale);
    tables.push({id,kind:'table',entry:TABLE_ENTRY,asset,fixedPose,sizeScale,planeId:plane.id,props:[],reveal:scene.show});
   }
  }else if(uniqueObjectIds.length){
   scene.status=`正在加载 ${entryFor('object',uniqueObjectIds[0]).name}`;
  }

  for(const id of uniqueObjectIds){
   const entry=entryFor('object',id);
   if(!activePreset.tables.length)scene.status=`正在加载 ${entry.name}`;
   const loaded=await scene.load(entry,signal,deferInstall);
   signal.throwIfAborted();
   assets.set(id,loaded);
   staticAssets.push(loaded);
  }
  if(deferInstall&&staticAssets.length)scene.media.installAll(staticAssets);

  const loadedMotions=[];
  const skippedLocalMotions=[];
  for(const saved of activePreset.motions){
   const entry=scene.items.find(item=>item.kind==='motion'&&item.id===saved.asset);
   if(!entry){
    if(saved.asset===LOCAL_SEQUENCE_ASSET_ID){
     skippedLocalMotions.push(saved.localSequence?.name||'本地 3DGS 序列');
     continue;
    }
    throw new Error(`找不到资产 ${saved.asset}`);
   }
   scene.status=`正在加载 ${entry.name}`;
   const matrix=multiply(origin,saved.pose);
   const surface=surfaceFromPlane({id:'preset',spaceId:scene.spaceId,matrix,orientation:'horizontal'},origin.slice(12,15));
   const transform={anchor:{...surface.origin},surface,height:saved.height,yaw:saved.yaw+yawOf(origin)};
   let token;
   try{
    token=await scene.media.loadMotion(entry,signal,progress=>{
     if(!signal.aborted&&progress.detail)scene.status=`${entry.name} · ${progress.detail}`;
    });
   }catch(error){
    if(!signal.aborted&&saved.asset===LOCAL_SEQUENCE_ASSET_ID&&FILE_ACCESS_ERRORS.has(error?.name)){
     skippedLocalMotions.push(saved.localSequence?.name||entry.localSequence?.name||'本地 3DGS 序列');
     continue;
    }
    throw error;
   }
   const motion={id:++scene.motionSerial,kind:'motion',entry,transform,token,onFloor:saved.onFloor};
   motions.push(motion);
   loadedMotions.push(motion);
   signal.throwIfAborted();
  }

  if(skippedLocalMotions.length>0&&scene.show){
   const hasRevealable=loadedMotions.length+activePreset.objects.length>0||tables.length>0;
   if(!hasRevealable){
    throw new Error(`本地 3DGS 序列「${skippedLocalMotions[0]}」未选择或文件已删除。请退出会话后在入口页重新选择本地文件，或点「继续编辑房间」替换资产。`);
   }
  }

  for(const table of tables)scene.room.update([tabletop(table.id,table.fixedPose,table.sizeScale)]);
  for(const saved of activePreset.objects){
   const prop=scene.physics.spawnAtPose(assets.get(saved.asset),multiply(origin,saved.pose),saved.size);
   objects.push(prop);
   prop.body.sleep();
   if(saved.table!==null)tables[saved.table].props.push(prop);
  }
  const consoles=(activePreset.consoles??[]).map(saved=>
   createConsole(++scene.consoleSerial,multiply(origin,saved.pose),{sizeScale:saved.size,onFloor:saved.onFloor!==false})
  );
  // Explicit launch settings (including stage=off) take precedence.
  scene.stageConfig??={...activePreset.stageConfig};
  scene.intro??={...activePreset.intro};
  scene.tables=tables;
  scene.consoles=consoles;
  scene.motions=loadedMotions;
  scene.portals=restorePortals(activePreset.portals,origin);
  scene.openingLayout=activePreset.opening?{pose:multiply(origin,activePreset.opening.pose),scale:activePreset.opening.scale}:null;
  return {skippedLocalMotions};
 }catch(error){
  for(const motion of motions)scene.media.releaseMotion(motion.token);
  if(!signal.aborted){
   for(const prop of objects)scene.physics.remove(prop);
   for(const table of tables)scene.room.remove(table.planeId);
  }
  throw error;
 }
}
