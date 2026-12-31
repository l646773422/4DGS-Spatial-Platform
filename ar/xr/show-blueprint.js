import {isNaturalReveal,presentationLine,mainTrack,trackSlots,usesTransition,MAIN_CUES} from './show-timing.js';
import {CURVES,compileCurves,curveValue,actionsAt,tideAt,alignmentAt,actionSource,matchesSource} from './show-motion.js';
import {schema,defaults} from './show-blueprint-data.js';
import {assertCueSheet,programmeLine} from './premiere/cue-sheet.js';
import {localToWorld} from './objects/stage/stage-root.js';

export {assertCueSheet};
export {actorWorldTransform} from './objects/stage/stage-root.js';
export const STAGES=defaults.stages;
export function stageCover(id){
 const path=id==='snow-sunrise-16k'?'../content/environments/snow-sunrise/nz.jpg':'./review/'+id+'.jpg';
 return new URL(path,import.meta.url).href;
}
export const OBJECT_SPLATS=defaults.objectSplats;
export const LIMITS=defaults.budget;
export const WIDGET_TRIANGLES=defaults.widgetTriangles;
export const CUES=MAIN_CUES;
export const EFFECT_TYPES=schema.$defs.effect.properties.type.enum;
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const token=key=>String(key).replaceAll('~','~0').replaceAll('/','~1');
const validId=new RegExp(schema.$defs.showId.pattern);
export const isShowId=id=>typeof id==='string'&&validId.test(id);
const anchorPattern=new RegExp(schema.$defs.time.oneOf[1].pattern);

export function deriveBlueprint({stage:id,programme,shortForm,audio,widgets=[],opening,interactions}){
 const {title,acts,tint,gold,motif='default'}=programme;
 const {subtitle,description}=STAGES[id];
 const {firstDownbeatSec,...timeline}=shortForm;
 const boundaries=[0,'petal','release','end'];
 const base=structuredClone(defaults);
 const entryMode=programme.entryMode??'statue-awaken',dawn=entryMode==='first-light';
 if(dawn){
  Object.assign(base,base.firstLight);
  if(opening)base.opening=structuredClone(opening);
  for(const effect of base.effects)effect.enabled=false;
 }
 for(const fx of base.effects)if(fx.motif)fx.motif=motif;
 if(id==='coastal-retreat'&&base.cast?.[0]){
  base.cast[0].position=[-0.18,-0.008,-1.50];
 }
 return {schemaVersion:2,id,revision:0,title,subtitle,description,notes:'',
  entryMode,...(dawn?{opening:base.opening}:{}),actionCues:base.actionCues,curves:base.curves,
  meta:{baseStageId:id,author:'ai',tags:[]},
  stage:{id,mode:'vr',transition:'blueprint',reducedMotion:false},
  atmosphere:{tint:[...tint],gold:[...gold],lightIntensity:1,desktopOnly:{bloom:true,exposureBias:0}},
  timeline:{...timeline,acts:acts.map((name,i)=>({id:'act-'+(i+1),name,start:boundaries[i],end:boundaries[i+1]}))},
  cast:base.cast,tables:[],props:[],widgets:structuredClone(widgets),effects:base.effects,
  audio:{source:{kind:'stage',stageId:id},volume:audio.gain,offsetSec:0,fit:dawn?'loop':'trim',stingersEnabled:true},
  interactions:{...base.interactions,...interactions}};
}

export function resolveAnchor(value,timeline){
 let t=value;
 if(typeof value==='string'){
  const match=anchorPattern.exec(value);
  if(!match)throw Error('Invalid time anchor '+value);
  const [,key,offset]=match;
  const base=key==='start'?0:key==='end'?timeline.duration:timeline[key+'AtSec'];
  t=base+Number(offset??0);
 }
 if(!Number.isFinite(t))throw Error('Invalid time anchor');
 return clamp(t,0,timeline.duration);
}

// Only the vocabulary used in show-blueprint.schema.json is needed on offline devices.
function check(value,rule,pointer,errors){
 const fail=message=>errors.push({pointer,message});
 if(rule===false)return fail('field not allowed');
 if(rule.$ref)return check(value,schema.$defs[rule.$ref.split('/').pop()],pointer,errors);
 const kind=Array.isArray(value)?'array':value===null?'null':typeof value;
 if(rule.type&&kind!==rule.type&&!(rule.type==='integer'&&Number.isSafeInteger(value)))return fail('expected '+rule.type);
 if(Object.hasOwn(rule,'const')&&value!==rule.const)fail('expected '+rule.const);
 if(rule.enum&&!rule.enum.includes(value))fail('expected one of '+rule.enum.join(', '));
 if(kind==='number'&&(!Number.isFinite(value)||value<rule.minimum||value>rule.maximum||value<=rule.exclusiveMinimum))
  fail('number outside allowed range');
 if(kind==='string'&&([...value].length<rule.minLength||[...value].length>rule.maxLength||
    rule.pattern&&!new RegExp(rule.pattern).test(value)))fail('invalid text or identifier');
 if(kind==='array'&&rule.items){
  if(value.length<rule.minItems||value.length>rule.maxItems)fail('invalid number of entries');
  value.forEach((entry,i)=>check(entry,rule.items,pointer+'/'+i,errors));
 }
 if(kind==='object'&&rule.properties){
  for(const key of rule.required??[])if(!Object.hasOwn(value,key))errors.push({pointer:pointer+'/'+key,message:'required'});
  for(const [key,v] of Object.entries(value)){
   const path=pointer+'/'+token(key);
   if(Object.hasOwn(rule.properties,key))check(v,rule.properties[key],path,errors);
   else if(rule.additionalProperties===false&&!key.startsWith('x-'))errors.push({pointer:path,message:'unknown field'});
  }
 }
 if(rule.oneOf){
  const matches=rule.oneOf.filter(option=>{
   const local=[];
   check(value,option,pointer,local);
   return !local.length;
  });
  if(matches.length!==1)fail('expected one valid alternative');
 }
}

function findMeta(entries,id){
 const rows=entries?.items??entries;
 return Array.isArray(rows)?rows.find(row=>row.id===id):rows instanceof Map?rows.get(id):rows?.[id];
}

export function showBudget(show,catalog={}){
 const {props,tables,effects,audio}=show;
 const counts=props.map(p=>{
  const item=findMeta(catalog.objects,p.assetId);
  return item?.splats??item?.points??item?.gaussians?.count??OBJECT_SPLATS[p.assetId];
 });
 for(const table of tables)counts.push(OBJECT_SPLATS['display-table']);
 const propSplats=counts.reduce((total,n)=>total+(n??0),0);
 const maxSinglePropSplats=Math.max(0,...counts.filter(Number.isFinite));
 const overlayDraws=effects.filter(f=>f.enabled&&['ambient-dust','floor-sigil'].includes(f.type)).length;
 const widgetDraws=new Set(show.widgets?.map(w=>w.type)).size;
 const widgetTriangles=(show.widgets??[]).reduce((sum,w)=>sum+WIDGET_TRIANGLES[w.type],0);
 const source=mainTrack(audio);
 const pcm=findMeta(catalog.audio,source.mediaId);
 const extent=audio.fit==='loop'||!pcm?show.timeline.duration:Math.max(0,pcm.bytes/192000-audio.offsetSec);
 const windows=Math.min(show.timeline.duration,extent,2*LIMITS.windowSeconds);
 let audioPcmBytes=source.kind==='local-media'?Math.round(windows*48000)*8:
  source.kind==='stage'?Math.round((catalog.stageDurations?.[source.stageId]??28)*48000*8):0;
 const line=presentationLine(show);
 if(usesTransition(line,audio))audioPcmBytes=(source.kind==='stage'?audioPcmBytes:0)+Math.round((line.continuous?16:Math.min(16,line.duration))*48000)*8;
 const reasons=[];
 if(widgetDraws>LIMITS.widgetDraws||widgetTriangles>LIMITS.widgetTriangles)reasons.push('舞美组件超过 8 次绘制或 15,000 面');
 if(counts.some(n=>!Number.isSafeInteger(n)||n<=0))reasons.push('缺少道具点数');
 if(propSplats>LIMITS.props)reasons.push('道具总点数超过 60,000');
 if(maxSinglePropSplats>LIMITS.maxProp)reasons.push('单件道具超过 20,000 点');
 if(overlayDraws>LIMITS.overlay)reasons.push('每眼叠加绘制超过 2 次');
 for(const [,track] of trackSlots(audio)){
  if(track.kind!=='local-media')continue;
  const meta=findMeta(catalog.audio,track.mediaId);
  if(!meta||meta.bytes>180*48000*4)reasons.push('音轨缺失或超过 180 秒');
 }
 if(audioPcmBytes>18*1024*1024)reasons.push('音频窗口超出主曲预算');
 const picoVerdict=reasons.length?'block':propSplats>LIMITS.props*.75?'warn':'pass';
 if(picoVerdict==='warn')reasons.push('道具点数接近 60,000');
 return {propSplats,maxSinglePropSplats,overlayDraws,widgetDraws,widgetTriangles,audioPcmBytes,picoVerdict,reasons};
}

export function imageSlots({opening}){
 if(!opening)return [];
 return [['/opening/logo',opening.logo],['/opening/artist/portrait',opening.artist?.portrait],
  ['/opening/artist/signature',opening.artist?.signature],
  ...(opening.pages??[]).map((page,i)=>['/opening/pages/'+i+'/image',page.image])].filter(([,id])=>id);
}

export function validateShowBlueprint(raw,catalog={}){
 const errors=[],warnings=[];
 const error=(pointer,message)=>errors.push({pointer,message});
 check(raw,schema,'',errors);
 if(errors.length)return {ok:false,errors,budget:null};
 const {timeline,props,tables,cast,effects,audio}=raw;
 let previous=0;
 for(const key of [...CUES.map(c=>c+'AtSec'),'duration']){
  if(timeline[key]-previous<.2-1e-9)error('/timeline/'+key,'cue must follow the previous one by at least 0.2 s');
  previous=timeline[key];
 }
 const ids=new Set(),types=new Set();
 for(const [category,items] of Object.entries({cast,tables,props,widgets:raw.widgets??[],effects,'timeline/acts':timeline.acts})){
  items.forEach((item,index)=>{
   const path='/'+category+'/'+index;
   if(ids.has(item.id))error(path+'/id','duplicate id');
   ids.add(item.id);
   if(category==='cast')return;
   try{
    const a=resolveAnchor(item.appear??item.start,timeline);
    const b=resolveAnchor(item.dissolve??item.end,timeline);
    if(b<=a)error(path,'end must be later than start');
   }catch{error(path,'invalid anchor');}
   if(category==='props'){
    if(item.tableId&&!tables.some(t=>t.id===item.tableId))error(path+'/tableId','missing table');
    if(catalog.objects&&!findMeta(catalog.objects,item.assetId))error(path+'/assetId','unknown prop');
   }
   if(category==='effects'){
    if(types.has(item.type))error(path+'/type','duplicate effect');
    types.add(item.type);
   }
  });
 }
 for(const name of CURVES){
  const instants=[];
  for(const [index,key] of (raw.curves?.[name]??[]).entries()){
   const path='/curves/'+name+'/'+index;
   if(ids.has(key.id))error(path+'/id','duplicate id');
   ids.add(key.id);
   try{
    const time=resolveAnchor(key.at,timeline);
    if(instants.some(t=>Math.abs(time-t)<1e-6))error(path+'/at','duplicate keyframe time');
    instants.push(time);
   }catch{error(path+'/at','invalid anchor');}
  }
 }
 const actor=cast[0].source;
 const asset=actor.kind==='catalog'?findMeta(catalog.actors,actor.assetId):findMeta(catalog.sequences,actor.mediaId);
 for(const [index,cue] of (raw.actionCues??[]).entries()){
  const path='/actionCues/'+index;
  if(ids.has(cue.id))error(path+'/id','duplicate id');
  ids.add(cue.id);
  if(!matchesSource(cue,actionSource(actor),asset?.sha256))
   warnings.push({pointer:path,message:'主演素材或版本已变更，重新校对后启用动作标记'});
 }
 if(actor.kind==='catalog'&&catalog.actors&&!findMeta(catalog.actors,actor.assetId))error('/cast/0/source/assetId','unknown actor');
 if(actor.kind==='local-media'&&catalog.sequences&&!findMeta(catalog.sequences,actor.mediaId))error('/cast/0/source/mediaId','missing sequence');
 for(const [slot,track] of trackSlots(audio)){
  if(track.kind==='local-media'&&catalog.audio&&!findMeta(catalog.audio,track.mediaId))error('/audio/'+slot+'/mediaId','missing audio');
 }
 if(catalog.images)for(const [pointer,id] of imageSlots(raw)){
  if(!findMeta(catalog.images,id))error(pointer,'missing image');
 }
 const budget=showBudget(raw,catalog);
 if(budget.widgetTriangles>LIMITS.widgetTriangles||budget.widgetDraws>LIMITS.widgetDraws)error('/widgets','舞美组件超过 8 次绘制或 15,000 面');
 if(budget.propSplats>LIMITS.desktop)error('/props','desktop budget exceeds 300,000 splats');
 if(new TextEncoder().encode(JSON.stringify(raw)).length>262144)error('','blueprint exceeds 256 KiB');
 if(!errors.length)assertCueSheet(programmeLine(presentationLine(raw)));
 return {ok:!errors.length,errors,budget,warnings};
}

export function compileCueSheet(show){
 const {timeline}=show;
 const presentation=presentationLine(show);
 const time=v=>resolveAnchor(v,timeline)+presentation.mainOffsetSec;
 // In an endless performance there is no closing cue. Preserve explicitly timed exits.
 const persists=value=>!!timeline.continuous&&(value==='end'||value==='dissolve');
 const window=item=>({...item,start:time(item.start),end:time(item.end),persists:persists(item.end)});
 const placement=item=>({...item,appear:time(item.appear),dissolve:time(item.dissolve),persists:persists(item.dissolve)});
 const effects=Object.fromEntries(show.effects.map(f=>[f.type,{...window(f),motif:f.motif==='default'?undefined:f.motif}]));
 const core=effects['star-core'],emblem=effects['floating-emblem'];
 if(core&&(presentation.introDuration||presentation.entryMode!=='statue-awaken'))core.enabled=false;
 // Old blueprints still round-trip the retired emblem, including its metadata.
 if(emblem)emblem.enabled=false;
 if((presentation.introDuration||isNaturalReveal(presentation.entryMode))&&effects['twilight-sky'])effects['twilight-sky'].enabled=false;
 const cutoff=core?.enabled?core.end:0,statue=presentation.awakenAtSec-1.5;
 // A custom v1 window may close after the statue has formed. Keep its authored cutoff.
 const coreLandingSec=Math.min(cutoff+1.2,statue>cutoff?statue:presentation.duration);
 const line=assertCueSheet({...programmeLine(presentation),coreUntilSec:cutoff,coreLandingSec,
  twilightUntilSec:effects['twilight-sky']?.end??0,petalUntilSec:emblem?.end??presentation.freezeAtSec});
 const visible=f=>!!f?.enabled&&(f.intensity??1)>0;
 const interactions={allowTelekinesis:true,...show.interactions,allowIgnite:show.interactions.allowIgnite&&visible(core),
  allowPetalPick:false};
 return {line,effects,interactions,curves:compileCurves(show,time),sourceId:actionSource(show.cast[0].source),
  actionCues:show.actionCues??[],acts:timeline.acts.map(window),widgets:(show.widgets??[]).map(placement),tables:show.tables.map(placement),props:show.props.map(placement)};
}

function envelope(t,a,b,persists){
 return clamp(Math.min(t-a,persists?Infinity:b-t)/.35,0,1);
}

export function propPose(prop,tables){
 if(!prop.tableId)return {position:[...prop.position],yaw:prop.yaw};
 const table=tables.find(row=>row.id===prop.tableId);
 const {x,z,yaw}=prop.slot;
 return {position:localToWorld({center:table.position,yaw:table.yaw},[x,.75,z]),yaw:yaw+table.yaw};
}

function starFlight({line,effects,interactions},t,ignitedAt){
 const core=effects['star-core'];
 if(!core?.enabled||core.intensity===0||t<=core.start)return null;
 const manual=interactions.allowIgnite&&ignitedAt!=null&&ignitedAt>=core.start&&ignitedAt<=line.coreUntilSec;
 const launch=manual?ignitedAt:line.coreUntilSec;
 const landing=Math.min(launch+1.2,line.coreLandingSec),age=t-landing;
 if(age>=1.05)return null;
 return {launch,landing,age,strength:core.intensity??1,interactive:interactions.allowIgnite&&t<launch,
  progress:clamp((t-launch)/Math.max(.001,landing-launch),0,1),
  opacity:clamp((t-core.start)/.35,0,1)*(1-clamp(age/.16,0,1)),
  ripple:age<0?0:1-age/1.05};
}

export function evaluateBlueprintAtTime(show,compiled,time,options={}){
 const {pico=false,level=0,ignitedAt=null}=options;
 const t=clamp(time,0,compiled.line.continuous?Infinity:compiled.line.duration);
 const prologue=t<compiled.line.introDuration;
 const effects={},flight=prologue?null:starFlight(compiled,t,ignitedAt);
 for(const [type,f] of Object.entries(compiled.effects)){
  const opacity=prologue?0:type==='star-core'?(flight?.opacity??0):f.enabled&&!(type==='ambient-dust'&&level>=2)?envelope(t,f.start,f.end,f.persists):0;
  effects[type]={...f,progress:clamp((t-f.start)/(f.end-f.start),0,1),opacity,
   intensity:opacity*(f.intensity??1),color:f.color??show.atmosphere.gold};
 }
 const tables=(prologue?[]:compiled.tables).map(table=>({...table,opacity:envelope(t,table.appear,table.dissolve,table.persists)}));
 const props=(prologue?[]:compiled.props).map(prop=>{
  const pose=propPose(prop,tables),decor=prop.behavior==='decor';
  let opacity=envelope(t,prop.appear,prop.dissolve,prop.persists);
  if(prop.tableId)opacity=Math.min(opacity,tables.find(x=>x.id===prop.tableId).opacity);
  if(decor&&level>=3)opacity=0;
  if(decor&&prop.decorMotion&&!pico&&level<2){
   pose.position[1]+=Math.sin(t*2.2)*prop.decorMotion.floatAmp;
   pose.yaw+=t*prop.decorMotion.spinSpeed;
  }
  return {id:prop.id,...pose,opacity,scale:prop.scale};
 });
 const widgets=prologue?[]:compiled.widgets.map(w=>({...w,opacity:envelope(t,w.appear,w.dissolve,w.persists),
  remaining:Math.max(0,Math.ceil((w.countdown==null?compiled.line.duration:w.appear+w.countdown)-t))}));
 const swarm=effects['particle-swarm'];
 if(swarm&&compiled.curves.particleDensity.length)
  swarm.density=clamp((swarm.density??1)*curveValue(compiled.curves.particleDensity,t),0,2);
 const lightIntensity=curveValue(compiled.curves.lightIntensity,t);
 const actions=actionsAt(compiled,t,options);
 const star=compiled.effects['star-core'];
 const statueSweep=star?.enabled&&star.intensity!==0&&
  compiled.line.coreLandingSec<=compiled.line.awakenAtSec-1.5?
  clamp((t-compiled.line.awakenAtSec+1.5)/1.5,0,1):1;
 const tide=show.schemaVersion>=2&&show.stage.id==='abyssal-aurora'?tideAt(compiled.line,t):null;
 const alignment=show.stage.id==='cyber-observatory'?alignmentAt(compiled,t,options):null;
 return {time:t,flight,statueSweep,actions,tide,alignment,lightIntensity,effects,tables,props,widgets,act:compiled.acts.find(a=>t>=a.start&&(a.persists&&a.end===compiled.line.duration||t<a.end))};
}

export const FIELD_TIER=Object.freeze({
 'timeline.continuous':'audio','stage.id':'stage','opening.enabled':'stage','opening.startMode':'stage','opening.variant':'stage','audio.mainTrack':'audio','audio.introTrack':'audio','audio.transitionCue':'audio','cast.*.source':'actor','cast.*.x-filter-isolated-splats':'actor','audio.source':'audio','audio.offsetSec':'audio','audio.fit':'audio',
 tables:'props',props:'props','props.*.assetId':'props','props.*.behavior':'props',
 'interactions.allowPropGrab':'props','effects.*.motif':'spectacle'
});
const tiers=['hot','spectacle','props','audio','actor','stage'];
export function changedTiers(before,after){
 const changed=new Set();
 if(!before)return new Set(['stage']);
 if(before.entryMode!==after.entryMode)changed.add('stage');
 for(const [path,tier] of Object.entries(FIELD_TIER)){
  const [group,field,key]=path.split('.');
  const select=s=>{
   if(field==='*')return s[group].map(row=>[row.id,row[key]]);
   if(!field)return s[group].map(row=>row.id);
   return s[group]?.[field];
  };
  if(JSON.stringify(select(before))!==JSON.stringify(select(after)))changed.add(tier);
 }
 return changed;
}
export function classifyChange(before,after){
 const changes=changedTiers(before,after);
 return tiers.reduce((highest,tier)=>changes.has(tier)?tier:highest,'hot');
}
