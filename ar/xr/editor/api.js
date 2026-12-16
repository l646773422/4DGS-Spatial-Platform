import {openLibrary,readLibrary} from '../show-library.js';
import {loadCatalog} from '../../objects/assets.js';
import {loadContentCatalog} from '../../content.js';
import {isShowId} from '../show-blueprint.js';

function editorToken(){
 const params=new URLSearchParams(location.hash.slice(1));
 const value=params.get('token'),key='lumina.editor.token';
 if(value!==null){
  params.delete('token');
  history.replaceState(null,'',location.pathname+location.search+(params.size?'#'+params:''));
  try{
   if(/^[a-f0-9]{32}$/.test(value))sessionStorage.setItem(key,value);
   else sessionStorage.removeItem(key);
  }catch{}
  return /^[a-f0-9]{32}$/.test(value)?value:null;
 }
 try{return sessionStorage.getItem(key);}catch{return null;}
}

const endpoint=id=>{
 if(!isShowId(id))throw Error('无效的剧目编号');
 return '/api/shows/'+id;
};

export class ShowApi{
 #token=editorToken();
 #request=0;
 #mediaRequest=0;
 async open(){
  const [library,actors,objects]=await Promise.all([openLibrary(this.#token),loadContentCatalog(),loadCatalog()]);
  this.library=library;
  this.catalog={actors:actors.items.filter(a=>a.type==='4dgs'),objects,audio:[],images:[],sequences:[]};
  await this.media();
  return this;
 }
 get writable(){return !!this.#token&&!!this.library?.writeEnabled;}
 async refresh(){
  if(!this.library.dynamic)return this.library;
  const id=++this.#request;
  const library=await readLibrary(this.#token);
  if(id===this.#request)this.library=library;
  return this.library;
 }
 async media(){
  if(!this.library.dynamic)return;
  const id=++this.#mediaRequest;
  const response=await fetch('/api/local-media',{cache:'no-store',mode:'same-origin',redirect:'error'});
  if(!response.ok)throw Error('无法读取本机素材库');
  const {audio,sequences,images=[]}=await response.json();
  if(id===this.#mediaRequest)Object.assign(this.catalog,{audio,sequences,images});
 }
 async #write(path,method,body,headers={}){
  if(!this.writable)throw Error('只读会话，可导出 JSON。请使用控制台含令牌的编排台链接保存');
  const response=await fetch(path,{method,mode:'same-origin',redirect:'error',cache:'no-store',
   headers:{Authorization:'Bearer '+this.#token,...headers},body});
  const raw=await response.text();
  let data=null;
  if(raw){try{data=JSON.parse(raw);}catch{}}
  if(!response.ok){
   const reason=response.status===403?'编辑令牌失效，请使用服务启动时输出的新链接':
    response.status===412?'剧目在其他窗口或磁盘上已更改':data?.error;
   throw Object.assign(Error(reason||'HTTP '+response.status),{status:response.status});
  }
  if(data===null)throw Error('服务端返回了非 JSON 响应');
  return {data,etag:response.headers.get('ETag')};
 }
 save(show,etag){
  const condition=etag?{'If-Match':etag}:{'If-None-Match':'*'};
  return this.#write(endpoint(show.id),'PUT',JSON.stringify(show),{'Content-Type':'application/json',...condition});
 }
 restore(id,etag){return this.#write(endpoint(id),'DELETE',null,{'If-Match':etag});}
 setDefault(id,etag){
  return this.#write('/api/show-default','PUT',JSON.stringify({id}),{'Content-Type':'application/json','If-Match':etag});
 }
 uploadImage({data,meta}){
  return this.#write('/api/local-media/images','POST',data,
   {'Content-Type':'image/png','X-Image-Meta':encodeURIComponent(JSON.stringify(meta))});
 }
 upload({data,meta}){
  return this.#write('/api/local-media/audio','POST',data,
   {'Content-Type':'application/octet-stream','X-Track-Meta':encodeURIComponent(JSON.stringify(meta))});
 }
}
