import {STAGES,deriveBlueprint,isShowId,validateShowBlueprint} from './show-blueprint.js';
import {apiURL,offline} from './offline/api.js';

// Keep provenance outside the editable / serializable blueprint. A copy,
// an import or a changed object must not inherit a library read's identity.
const originals=new WeakMap();
function fromLibrary(items,id,result,dynamic){
 const row=items.find(item=>item.id===id),{show,etag}=result;
 // An override can be saved between listing the library and fetching the
 // show. Only the static catalogue has no ETags on either side.
 if(row?.builtin===true&&row.overridden===false&&row.stageId===id&&show.id===id&&
  row.etag===etag&&(dynamic?!!etag:etag===null)){
  originals.set(show,{row,etag,source:JSON.stringify(show)});
 }
 return result;
}

export function isOriginalShow(library,show){
 const record=originals.get(show);
 if(!record||!library?.items?.includes(record.row))return false;
 const {row,etag,source}=record;
 return row.builtin===true&&row.overridden===false&&row.id===show.id&&row.stageId===show.stage.id&&
  row.etag===etag&&JSON.stringify(show)===source;
}

async function read(url,options){
 const response=await fetch(url,{mode:'same-origin',redirect:'error',cache:'no-store',...options});
 if(!response.ok)throw Error('读取剧目失败 · HTTP '+response.status);
 return {show:await response.json(),etag:response.headers.get('ETag')};
}

export async function builtInShow(id,{signal}={}){
 if(!Object.hasOwn(STAGES,id))throw Error('未知舞台');
 const url=new URL('../content/stages/'+id+'/show.json',import.meta.url);
 return deriveBlueprint((await read(url,{signal})).show);
}

export async function readLibrary(token,signal){
 const headers=token?{Authorization:'Bearer '+token}:{};
 const {show:data}=await read(apiURL('shows'),{headers,signal});
 const {items,defaultShowId}=data;
 items.sort((a,b)=>Number(b.id===defaultShowId)-Number(a.id===defaultShowId));
 return {...data,dynamic:true,async get(id,signal){
  if(!isShowId(id))throw Error('无效的剧目编号');
  const result=await read(apiURL('shows/'+id),{signal});
  const {errors}=validateShowBlueprint(result.show);
  if(errors.length)throw Error('蓝图错误 '+errors[0].pointer+' '+errors[0].message);
  return fromLibrary(items,id,result,true);
 }};
}

export async function openLibrary(token,signal){
 const catalog=new URL('../content/catalog.json',import.meta.url);
 const response=await fetch(catalog,{method:'HEAD',cache:'no-cache',signal});
 if(response.headers.get('X-Show-Store')==='1'){
  const lib=await readLibrary(token,signal);
  lib.directorEnabled=response.headers.get('X-Director-Hub')==='1';
  lib.reportEnabled=!offline&&response.headers.get('X-Report-Endpoint')==='1';
  const revision=response.headers.get('X-Server-Revision');
  if(/^[a-f0-9]{40,64}$/.test(revision))lib.serverRevision=revision;
  return lib;
 }
 if(offline)throw Error('离线服务不可用，请从桌面图标重开剧场');
 const builtins=await Promise.all(Object.keys(STAGES).map(id=>builtInShow(id,{signal})));
 const items=builtins.map(({id,title,subtitle,description})=>({id,title,subtitle,description,
  stageId:id,revision:0,builtin:true,overridden:false,etag:null}));
 return {items,defaultShowId:items[0].id,writeEnabled:false,dynamic:false,async get(id){
  const show=builtins.find(row=>row.id===id);
  if(!show)throw Error('静态站点只提供内置剧目');
  return fromLibrary(items,id,{show:structuredClone(show),etag:null},false);
 }};
}
