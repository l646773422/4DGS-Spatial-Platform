import {readCachedBytes,writeCachedBytes} from '../../asset-cache.js';

export const VR_OPEN_MS=1450;
export const VR_CLOSE_MS=1200;
export const VR_ASSET_LEAD_MS=550;
export const VR_EXIT_RETREAT_AT=.45;

export const CUBE_FACES=['px','nx','py','ny','pz','nz'];

export function cubemapFaceSizes(env,maximum){
 const ua=globalThis.navigator?.userAgent||'',mem=globalThis.navigator?.deviceMemory;
 const constrained=/Android|Mobile|PICO|Quest|Oculus|VR/i.test(ua)||(Number.isFinite(mem)&&mem<=6);
 const primarySize=Math.min(env.resources?.faces?.px?.size||4096,maximum,constrained?2048:4096);
 return {primarySize,fallbackSize:primarySize>2048?2048:primarySize>1024?1024:0};
}

export const LEGACY_ENV_ALIASES={
 'starry-lake':'milky-ridge',
 'golden-lake':'sunset-lake',
 'grand-stage':'snow-sunrise',
 'yangshuo':'snow-sunrise',
};

export const VR_TRANSITIONS=[
 {id:'rift',label:'维度波前'},
 {id:'portal',label:'巨型传送门'},
];

export const MR_ENVIRONMENT={
 id:'mr',
 name:'现实房间 · MR',
 short:'纯 MR',
 kind:'mr',
 ground:'none',
 audio:'none',
 yawOffset:0,
 tripodHeight:1.55,
 exposure:1,
 riftColors:{deep:[.05,.14,.42],mid:[.16,.72,1.18],hot:[.95,.96,1.32]},
 groundTint:[.04,.06,.1],
 groundReflectivity:.5,
};

export const ASTRAL_ENVIRONMENT={
 id:'astral-void',
 name:'星海虚空 · 极光',
 short:'星海虚空',
 kind:'procedural',
 ground:'obsidian-ring',
 audio:'starlight',
 yawOffset:0,
 tripodHeight:1.55,
 exposure:1,
 riftColors:{deep:[.05,.14,.42],mid:[.16,.76,1.15],hot:[.95,.92,1.30]},
 groundTint:[.04,.06,.11],
 groundReflectivity:.72,
};

export const BUILTIN_ENVIRONMENTS=[MR_ENVIRONMENT,ASTRAL_ENVIRONMENT];

const CATALOG_URL=new URL('../../content/environments/catalog.json',import.meta.url);
const DEFAULT_RIFT={deep:[.05,.14,.42],mid:[.16,.72,1.18],hot:[.95,.96,1.32]};
const VALID_IMAGE_PATH=/^[a-z0-9_./-]+\.(jpg|jpeg|png|webp)$/i;
const VALID_SHA256=/^[a-f0-9]{64}$/;
const clamp01=v=>Math.max(0,Math.min(1,v));
const vec3=(v,fallback)=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite)?v:fallback;
const digestHex=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');

function mimeForPath(path){
 const lower=String(path||'').toLowerCase();
 if(lower.endsWith('.png'))return 'image/png';
 if(lower.endsWith('.webp'))return 'image/webp';
 return 'image/jpeg';
}

export function resolveEnvironmentId(id){
 return typeof id==='string'?(LEGACY_ENV_ALIASES[id]??id):'';
}

export function vrTransitionFor(id){
 return VR_TRANSITIONS.find(item=>item.id===id)??VR_TRANSITIONS[0];
}

export function environmentFor(catalog,id){
 const list=Array.isArray(catalog)&&catalog.length?catalog:BUILTIN_ENVIRONMENTS;
 const resolved=resolveEnvironmentId(id);
 return list.find(item=>item.id===resolved)??MR_ENVIRONMENT;
}

export function normalizeEnvironmentConfig(config,catalog=BUILTIN_ENVIRONMENTS){
 const list=Array.isArray(catalog)&&catalog.length?catalog:BUILTIN_ENVIRONMENTS;
 const resolved=resolveEnvironmentId(config?.id);
 const id=resolved&&list.some(item=>item.id===resolved)?resolved:'mr';
 const transition=vrTransitionFor(config?.transition).id;
 const yaw=Number.isFinite(config?.yaw)?config.yaw:0;
 const grounded=typeof config?.grounded==='boolean'?config.grounded:true;
 return {id,transition,yaw,grounded};
}

function validateImageResource(res){
 return !!res&&typeof res.path==='string'&&VALID_IMAGE_PATH.test(res.path)&&VALID_SHA256.test(res.sha256);
}

function validateCatalogItem(item,schemaVersion=2){
 if(!item||typeof item.id!=='string'||!/^[a-z0-9_-]+$/.test(item.id)||item.id==='mr'||item.id==='astral-void')return null;
 if(typeof item.name!=='string'||!item.name)return null;

 let kind=null;
 let resources=null;
 if(schemaVersion===2||item.kind==='cubemap'||item.resources?.faces){
  const facesIn=item.resources?.faces;
  if(!facesIn||typeof facesIn!=='object')return null;
  const faces={};
  for(const face of CUBE_FACES){
   const f=facesIn[face];
   if(!validateImageResource(f))return null;
   faces[face]={
    path:f.path,
    sha256:f.sha256,
    bytes:Number.isFinite(f.bytes)&&f.bytes>0?f.bytes:undefined,
    size:Number.isFinite(f.size)&&f.size>0?f.size:4096,
   };
  }
  kind='cubemap';
  resources={faces};
 }else if(schemaVersion===1){
  const pano=item.resources?.panorama;
  if(!validateImageResource(pano))return null;
  kind='panorama';
  resources={panorama:pano};
 }else{
  return null;
 }

 return {
  id:item.id,
  name:item.name,
  short:typeof item.short==='string'&&item.short?item.short:item.name,
  kind,
  ground:typeof item.ground==='string'&&item.ground?item.ground:'grounded',
  audio:typeof item.audio==='string'&&item.audio?item.audio:'starlight',
  yawOffset:Number.isFinite(item.yawOffset)?item.yawOffset:0,
  tripodHeight:Number.isFinite(item.tripodHeight)&&item.tripodHeight>=.2?item.tripodHeight:1.55,
  exposure:Number.isFinite(item.exposure)&&item.exposure>0?item.exposure:1,
  riftColors:{
   deep:vec3(item.riftColors?.deep,DEFAULT_RIFT.deep),
   mid:vec3(item.riftColors?.mid,DEFAULT_RIFT.mid),
   hot:vec3(item.riftColors?.hot,DEFAULT_RIFT.hot),
  },
  groundTint:vec3(item.groundTint,[.06,.08,.12]),
  groundReflectivity:Number.isFinite(item.groundReflectivity)?clamp01(item.groundReflectivity):.7,
  resources,
  source:item.source??null,
 };
}

export async function loadEnvironmentCatalog(signal){
 try{
  const response=await fetch(CATALOG_URL,{signal});
  if(!response.ok)return [...BUILTIN_ENVIRONMENTS];
  const doc=await response.json();
  if((doc?.schemaVersion!==2&&doc?.schemaVersion!==1)||!Array.isArray(doc.items))return [...BUILTIN_ENVIRONMENTS];
  const valid=doc.items.map(item=>validateCatalogItem(item,doc.schemaVersion)).filter(Boolean);
  return [MR_ENVIRONMENT,...valid,ASTRAL_ENVIRONMENT];
 }catch(error){
  if(signal?.aborted)throw error;
  return [...BUILTIN_ENVIRONMENTS];
 }
}

async function fetchVerifiedResource(resource,label,signal){
 const url=new URL(resource.path,CATALOG_URL);
 url.searchParams.set('v',resource.sha256);
 const cached=await readCachedBytes(url.href);
 signal?.throwIfAborted();
 if(cached&&cached.byteLength>0)return cached;
 const response=await fetch(url,{signal,cache:'force-cache'});
 if(!response.ok)throw new Error(`${label} 加载失败 · HTTP ${response.status}`);
 const bytes=await response.arrayBuffer();
 signal?.throwIfAborted();
 if(globalThis.crypto?.subtle&&await digestHex(bytes)!==resource.sha256){
  throw new Error(`${label} 文件校验不符`);
 }
 signal?.throwIfAborted();
 writeCachedBytes(url.href,bytes,mimeForPath(resource.path));
 return bytes;
}

export async function loadCubemapFaceBytes(env,face,signal){
 if(!env||env.kind!=='cubemap'||!CUBE_FACES.includes(face))return null;
 const res=env.resources?.faces?.[face];
 if(!res)throw new Error(`VR 场景 ${env.name} 缺少立方体贴图面 ${face}`);
 return fetchVerifiedResource(res,`${env.name} (${face})`,signal);
}

export async function loadEnvironmentBytes(env,signal){
 if(!env||env.kind!=='panorama')return null;
 const pano=env.resources?.panorama;
 if(!pano)throw new Error(`VR 场景 ${env.name} 缺少全景图资源`);
 return fetchVerifiedResource(pano,env.name,signal);
}

function updatePortalAnchor(state,{stageCenter,floorY,viewerMatrix}){
 const floor=Number.isFinite(floorY)?floorY:state.floorY??0;
 const stage=stageCenter?[...stageCenter]:[...(state.stageCenter??[0,floor,-1.4])];
 stage[1]=floor;
 state.floorY=floor;
 state.stageCenter=stage;
 let fx=0,fz=1;
 if(viewerMatrix){
  const dx=viewerMatrix[12]-stage[0],dz=viewerMatrix[14]-stage[2];
  const len=Math.hypot(dx,dz);
  if(len>.05){fx=dx/len;fz=dz/len;}
  else{
   const vLen=Math.hypot(viewerMatrix[8],viewerMatrix[10]);
   if(vLen>.05){fx=viewerMatrix[8]/vLen;fz=viewerMatrix[10]/vLen;}
  }
 }
 state.portalForward=[fx,0,fz];
 state.portalCenter=[stage[0]+fx*.15,floor+1.25,stage[2]+fz*.15];
}

export function createEnvironmentState({id='mr',transition='rift',yaw=0,grounded=true,preview=false}={}){
 return {
  id:resolveEnvironmentId(id)||'mr',
  transition:vrTransitionFor(transition).id,
  yaw:Number.isFinite(yaw)?yaw:0,
  grounded:typeof grounded==='boolean'?grounded:true,
  preview:!!preview,
  manualOverride:null,
  reveal:0,
  target:0,
  mode:'idle',
  origin:[0,1.2,-1.2],
  stageCenter:[0,0,-1.4],
  floorY:0,
  portalCenter:[0,1.25,-1.25],
  portalForward:[0,0,1],
 };
}

export function triggerEnvironmentOpen(state,{origin=null,stageCenter=null,floorY=0,viewerMatrix=null}={}){
 updatePortalAnchor(state,{stageCenter,floorY,viewerMatrix});
 state.origin=origin?[...origin]:[state.stageCenter[0],state.floorY+1.15,state.stageCenter[2]];
 state.target=1;
 state.mode='opening';
 return state;
}

export function triggerEnvironmentClose(state,{origin=null,stageCenter=null,floorY=0,viewerMatrix=null}={}){
 updatePortalAnchor(state,{stageCenter,floorY,viewerMatrix});
 state.origin=origin?[...origin]:[state.stageCenter[0],state.floorY+1.15,state.stageCenter[2]];
 state.target=0;
 state.mode='closing';
 return state;
}

export function advanceEnvironmentState(state,{virtual=false,show=false,display={phase:'hidden',progress:0},elapsed=0}={}){
 if(!state||state.id==='mr'){
  if(state){state.reveal=0;state.target=0;state.mode='idle';}
  return state;
 }
 if(virtual){
  state.reveal=1;state.target=1;state.mode='steady';
  return state;
 }
 const dt=Math.max(0,Number.isFinite(elapsed)?elapsed:0);
 if(!show||state.manualOverride){
  const wantOpen=state.manualOverride?state.manualOverride==='vr':(state.preview||state.mode==='opening');
  state.target=wantOpen?1:0;
  if(wantOpen){
   if(state.reveal<1){
    state.reveal=Math.min(1,state.reveal+dt/VR_OPEN_MS);
    if(state.reveal>=1){state.preview=true;state.mode='steady';}
    else state.mode='opening';
   }else state.mode='steady';
  }else if(state.reveal>0){
   state.reveal=Math.max(0,state.reveal-dt/VR_CLOSE_MS);
   state.mode=state.reveal>0?'closing':'idle';
  }else{
   state.mode='idle';
  }
  return state;
 }

 const phase=display?.phase??'hidden';
 if(phase==='revealing'||phase==='visible'||phase==='awakening'||phase==='statue'){
  state.target=1;
  if(state.reveal<1){
   state.reveal=Math.min(1,state.reveal+dt/VR_OPEN_MS);
   state.mode=state.reveal>=1?'steady':'opening';
  }else{
   state.mode='steady';
  }
 }else if(phase==='hiding'){
  if((display.progress??0)<=VR_EXIT_RETREAT_AT){
   state.target=0;
   if(state.reveal>0){
    state.reveal=Math.max(0,state.reveal-dt/VR_CLOSE_MS);
    state.mode=state.reveal>0?'closing':'idle';
   }else state.mode='idle';
  }
 }else{
  state.target=0;
  if(state.reveal>0){
   state.reveal=Math.max(0,state.reveal-dt/VR_CLOSE_MS);
   state.mode=state.reveal>0?'closing':'idle';
  }else state.mode='idle';
 }
 return state;
}
