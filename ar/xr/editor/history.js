import {validateShowBlueprint} from '../show-blueprint.js';

const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const isRecord=v=>v&&typeof v==='object'&&!Array.isArray(v);
const groups=show=>[show.cast,show.tables,show.props,show.widgets??[],show.effects,show.timeline.acts,
 show.actionCues??[],show.curves?.particleDensity??[],show.curves?.lightIntensity??[]];
const entries=show=>new Map(groups(show).flat().map(item=>[item.id,item]));

function immutable(value){
 if(value&&typeof value==='object'&&!Object.isFrozen(value)){
  for(const child of Object.values(value))immutable(child);
  Object.freeze(value);
 }
 return value;
}

export function validated(value,catalog){
 const result=validateShowBlueprint(value,catalog);
 if(!result.ok){
  const {pointer,message}=result.errors[0];
  throw Error((pointer||'/')+' · '+message);
 }
 return value;
}

export class History{
 constructor(show,{catalog,fresh=false}={}){
  this.catalog=catalog;
  this.value=immutable(validated(structuredClone(show),catalog));
  this.base=fresh?null:this.value;
  this.past=[];this.future=[];
 }
 get dirty(){return !equal(this.value,this.base);}
 get canUndo(){return this.past.length>0;}
 get canRedo(){return this.future.length>0;}
 end(){this.key=null;}
 edit(change,key=null){
  const before=this.value,draft=structuredClone(before);
  change(draft);
  if(equal(before,draft))return false;
  if(draft.schemaVersion===1&&(before.timeline.continuous!==draft.timeline.continuous||['opening','entryMode','actionCues','curves','widgets']
   .some(k=>!equal(draft[k],before[k]))||['introTrack','transitionCue','mainTrack'].some(k=>!equal(draft.audio[k],before.audio[k]))))
   draft.schemaVersion=2;
  const next=entries(draft);
  for(const [id,old] of entries(before)){
   const item=next.get(id);
   if(equal(item,old))continue;
   if(old.locked&&(!item||item.locked))throw Error('此项已锁定，请先解锁');
   if(item)item.by='human';
  }
  validated(draft,this.catalog);
  if(!key||this.key!==key){
   this.past.push(before);
   if(this.past.length>120)this.past.shift();
  }
  this.key=key;
  this.future.length=0;
  this.value=immutable(draft);
  return true;
 }
 restore(from,to){
  this.end();
  if(!from.length)return false;
  to.push(this.value);
  this.value=immutable({...from.pop(),revision:this.value.revision});
  return true;
 }
 undo(){return this.restore(this.past,this.future);}
 redo(){return this.restore(this.future,this.past);}
 saved(saved,submitted=this.value){
  this.end();
  this.base=immutable(structuredClone(saved));
  this.value=submitted===this.value?this.base:immutable({...this.value,revision:saved.revision});
 }
 rebase(remote,combined){
  this.end();
  const next=validated(combined,this.catalog);
  this.base=immutable(structuredClone(remote));
  this.value=immutable(next);
  this.past=[this.base];this.future=[];
 }
}

// A conflict never chooses a winner. The editor can offer a copy or a reload.
// Arrays of named items are joined by id so an insertion cannot shift a lock.
export function mergeShow(base,local,remote){
 const conflicts=[];
 function resolve(old,a,b,path){
  if(equal(a,old)||equal(a,b))return b;
  if(equal(b,old))return a;
  if([a,b,old].every(isRecord)&&!old.locked&&!a.locked&&!b.locked){
   const out={};
   for(const k of new Set([...Object.keys(b),...Object.keys(a)])){
    const next=resolve(old[k],a[k],b[k],path+'/'+k.replaceAll('~','~0').replaceAll('/','~1'));
    if(next!==undefined)Object.defineProperty(out,k,{value:next,enumerable:true});
   }
   return out;
  }
  if([a,b,old].every(Array.isArray)&&[...a,...b,...old].every(v=>isRecord(v)&&typeof v.id==='string')){
   const maps=[old,a,b].map(rows=>new Map(rows.map(row=>[row.id,row])));
   const ids=new Set([...maps[2].keys(),...maps[1].keys()]);
   return Array.from(ids,id=>resolve(...maps.map(map=>map.get(id)),path+'/'+id)).filter(Boolean);
  }
  conflicts.push(path||'/');
  return a;
 }
 const show=structuredClone(resolve(base,local,remote,''));
 if(!conflicts.length){
  const {errors}=validateShowBlueprint(show);
  for(const issue of errors)conflicts.push(issue.pointer);
 }
 return {show,conflicts};
}
