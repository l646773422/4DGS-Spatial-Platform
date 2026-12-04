import {poseMatrix} from '../../objects/physics.js';
import {inverseRigid,multiply} from '../../spatial/math.js';
import {surfaceFromPlane} from '../../spatial/placement.js';
import {surfaceMatrix} from '../../surfaces.js';
import {TABLE_ENTRY,tabletop} from './table.js';
import {OPENING_SCALE,openingPose} from './curtain.js';
import {serializePortals,restorePortals} from './portals.js';

export const PRESET_KEY='4dgs-xr-vr-scene';
export const ROOM_PRESET_KEY='4dgs-xr-anchored-room';
export const MAX_PROPS=32;
const yawOf=m=>Math.atan2(m[8],m[10]);
const positive=n=>Number.isFinite(n)&&n>0;
const assetId=id=>typeof id==='string'&&id.length>0;
const vec3=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
const validPortal=p=>p&&vec3(p.center)&&vec3(p.normal)&&vec3(p.right)&&vec3(p.up)&&positive(p.radius);
const validPortals=portals=>portals===undefined||(typeof portals==='object'&&portals!==null&&
 (portals.a===undefined||validPortal(portals.a))&&(portals.b===undefined||validPortal(portals.b)));
const pose=m=>Array.isArray(m)&&m.length===16&&m.every(Number.isFinite)&&
 m[3]===0&&m[7]===0&&m[11]===0&&m[15]===1&&
 [0,4,8].every(i=>Math.abs(Math.hypot(m[i],m[i+1],m[i+2])-1)<.001);

export function validatePreset(preset,expectedVersion=1){
 const {version,tables,objects,motions,effects,opening,portals,statueHold,stageLight}=preset??{};
 if(version!==expectedVersion||(version===2&&!assetId(preset.anchorHandle))||![tables,objects,motions].every(Array.isArray)||!effects||
  tables.length+objects.length>MAX_PROPS||tables.length+objects.length+motions.length===0||
  (opening!==undefined&&(!pose(opening?.pose)||!Number.isFinite(opening.scale)||opening.scale<OPENING_SCALE[0]||opening.scale>OPENING_SCALE[1]))||
  (statueHold!==undefined&&typeof statueHold!=='boolean')||(stageLight!==undefined&&typeof stageLight!=='boolean')||!validPortals(portals)||
  !tables.every(pose)||(preset.tableScales!==undefined&&(!Array.isArray(preset.tableScales)||preset.tableScales.length!==tables.length||!preset.tableScales.every(positive)))||!objects.every(p=>p&&assetId(p.asset)&&pose(p.pose)&&positive(p.size)&&
   (p.table===null||Number.isInteger(p.table)&&p.table>=0&&p.table<tables.length))||
  !motions.every(m=>m&&assetId(m.asset)&&pose(m.pose)&&positive(m.height)&&Number.isFinite(m.yaw))){
  throw new Error('VR 场景存档格式无效');
 }
 return preset;
}

export function capturePreset(scene){
 const inverse=inverseRigid(scene.entryPose);
 const local=matrix=>Array.from(multiply(inverse,matrix));
 const owners=new Map();
 const opening=scene.openingLayout;
 const portals=serializePortals(scene.portals,inverse);
 scene.tables.forEach((table,index)=>table.props.forEach(prop=>owners.set(prop,index)));
 return validatePreset({version:1,effects:{...scene.effects},...(scene.stageLight?{stageLight:true}:{}),...(portals?{portals}:{}),...(opening?{opening:{pose:local(opening.pose),scale:opening.scale}}:{}),
  tables:scene.tables.map(table=>local(table.fixedPose)),
  tableScales:scene.tables.map(table=>table.sizeScale??1),
  objects:scene.physics.instances.map(item=>({asset:item.asset.id,size:item.sizeScale,
   pose:local(poseMatrix(item.body)),table:owners.get(item)??null})),
  motions:scene.motions.map(({entry,transform:{anchor,surface,height,yaw},onFloor})=>({
   asset:entry.id,pose:local(surfaceMatrix(anchor,1,0,surface)),height,yaw:yaw-yawOf(scene.entryPose),onFloor
  }))
 });
}

export function presetOpeningPose(preset,origin,viewer){
 if(preset.opening)return multiply(origin,preset.opening.pose);
 const saved=preset.motions[0],table=preset.tables[0],prop=preset.objects[0];
 const position=matrix=>{const [x,y,z]=multiply(origin,matrix).slice(12,15);return {x,y,z};};
 const actor=saved?{anchor:position(saved.pose),height:saved.height,yaw:saved.yaw+yawOf(origin)}:null;
 return openingPose(actor,table&&multiply(origin,table),prop&&position(prop.pose),viewer);
}

// Load into an empty scene. Publish the layout together once every asset is ready.
export async function restorePreset(scene,preset,signal){
 const origin=scene.entryPose,motions=[],tables=[],objects=[],assets=new Map();
 const entryFor=(kind,id)=>{
  const entry=scene.items.find(item=>item.kind===kind&&item.id===id);
  if(!entry)throw new Error(`找不到资产 ${id}`);
  return entry;
 };
 try{
  const tableTask=preset.tables.length?scene.loadTableAsset(signal).then(asset=>{
   signal.throwIfAborted();
   for(const [index,matrix] of preset.tables.entries()){
    const sizeScale=preset.tableScales?.[index]??1;
    const id=++scene.tableSerial,fixedPose=multiply(origin,matrix),plane=tabletop(id,fixedPose,sizeScale);
    tables.push({id,kind:'table',entry:TABLE_ENTRY,asset,fixedPose,sizeScale,planeId:plane.id,props:[],reveal:scene.show});
   }
  }):Promise.resolve();

  const uniqueObjectIds=[...new Set(preset.objects.map(p=>p.asset))];
  const objectTasks=uniqueObjectIds.map(async id=>{
   const entry=entryFor('object',id);
   const loaded=await scene.load(entry,signal);
   signal.throwIfAborted();
   assets.set(id,loaded);
  });

  const motionTasks=preset.motions.map(async saved=>{
   const entry=entryFor('motion',saved.asset);
   scene.status=`正在加载 ${entry.name}`;
   const matrix=multiply(origin,saved.pose);
   const surface=surfaceFromPlane({id:'preset',spaceId:scene.spaceId,matrix,orientation:'horizontal'},origin.slice(12,15));
   const transform={anchor:{...surface.origin},surface,height:saved.height,yaw:saved.yaw+yawOf(origin)};
   const token=await scene.media.loadMotion(entry,signal,progress=>{
    if(!signal.aborted&&progress.detail)scene.status=`${entry.name} · ${progress.detail}`;
   });
   const motion={id:++scene.motionSerial,kind:'motion',entry,transform,token,onFloor:saved.onFloor};
   motions.push(motion);
   signal.throwIfAborted();
   return motion;
  });

  if(preset.tables.length)scene.status='正在加载展示桌';
  else if(uniqueObjectIds.length)scene.status=`正在加载 ${entryFor('object',uniqueObjectIds[0]).name}`;
  const [,,...loadedMotions]=await Promise.all([tableTask,Promise.all(objectTasks),...motionTasks]);
  signal.throwIfAborted();
  for(const table of tables)scene.room.update([tabletop(table.id,table.fixedPose,table.sizeScale)]);
  for(const saved of preset.objects){
   const prop=scene.physics.spawnAtPose(assets.get(saved.asset),multiply(origin,saved.pose),saved.size);
   objects.push(prop);
   prop.body.sleep();
   if(saved.table!==null)tables[saved.table].props.push(prop);
  }
  scene.tables=tables;
  scene.motions=loadedMotions;
  scene.portals=restorePortals(preset.portals,origin);
  scene.openingLayout=preset.opening?{pose:multiply(origin,preset.opening.pose),scale:preset.opening.scale}:null;
 }catch(error){
  for(const motion of motions)scene.media.releaseMotion(motion.token);
  if(!signal.aborted){
   for(const prop of objects)scene.physics.remove(prop);
   for(const table of tables)scene.room.remove(table.planeId);
  }
  throw error;
 }
}
