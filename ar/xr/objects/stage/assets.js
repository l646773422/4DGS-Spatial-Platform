import * as T from '../../../vendor/three/build/three.module.min.js';
import {GLTFLoader} from '../../../vendor/three/examples/jsm/loaders/GLTFLoader.js';
import {RGBELoader} from '../../../vendor/three/examples/jsm/loaders/RGBELoader.js';
import {MeshoptDecoder} from '../../../vendor/three/examples/jsm/libs/meshopt_decoder.module.js';
import {checkPendingError,resetSharedState} from '../../../spatial/gl-state.js';
import {offline} from '../../offline/api.js';

const catalogURL=new URL('../../../content/stages/catalog.json',import.meta.url);
const transcoderURL=new URL('../../../vendor/three/examples/jsm/libs/basis/',import.meta.url);

async function request(url,signal){
 const response=await fetch(url,{signal,mode:'same-origin',redirect:'error'});
 if(!response.ok)throw new Error('Stage resource HTTP '+response.status+': '+url.pathname);
 return response;
}

async function selection(id,signal,premiere=false){
 if(typeof id!=='string'||!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id))throw new Error('Invalid stage id');
 const catalog=await (await request(catalogURL,signal)).json();
 if(catalog.schemaVersion!==1||!Array.isArray(catalog.items)||!Array.isArray(catalog.files))
  throw new Error('Invalid stage catalog');
 const matches=catalog.items.filter(entry=>entry.id===id);
 if(matches.length!==1)throw new Error('Missing or duplicate stage: '+id);
 const entry=matches[0],files=new Map();
 for(const file of catalog.files){
  const path=file.path;
  if(typeof path!=='string'||path.split('/').some(part=>!part||part.startsWith('.'))||
     /[%:\\?#\x00-\x1f]/.test(path)||files.has(path)||!Number.isSafeInteger(file.bytes)||
     file.bytes<=0||!/^[0-9a-f]{64}$/.test(file.sha256))throw new Error('Invalid stage file: '+path);
  files.set(path,file);
 }
 const {resources}=entry;
 if(!Array.isArray(resources)||resources.some(name=>!files.has(name)||!files.has(files.get(name).license)))
  throw new Error('Invalid stage resources: '+id);
 if(id==='snow-sunrise-16k'||id==='panorama-meadow'){
  if(!entry.premiere?.cubemap)throw Error('Invalid cubemap environment');
  return {entry,files,cubemap:entry.premiere.cubemap};
 }
 if(id==='splat-stage'){
  const name=entry.premiere?.splat;
  if(name!=='splat-stage/premiere/scene.4dv'||!resources.includes(name))
   throw Error('Missing Static 3DGS stage scene');
  return {entry,files,splat:files.get(name)};
 }
 if(id==='neon-arena'){
  const name=id+'/manifest.json';
  if(entry.procedural!==name||entry.premiere?.procedural!==name||!resources.includes(name))
   throw Error('Missing Neon Arena descriptor');
  return {entry,files,procedural:files.get(name)};
 }
 const {model,environment}=premiere&&entry.premiere?entry.premiere:entry;
 if(!resources.includes(model)||!resources.includes(environment)||!model?.endsWith('.glb')||!environment?.endsWith('.hdr'))
  throw new Error('Invalid stage resources: '+id);
 return {entry,files,model:files.get(model),environment:files.get(environment)};
}

async function verified(file,signal){
 // A URL constructor trims leading spaces, so encode each verified segment first.
 const url=new URL(file.path.split('/').map(encodeURIComponent).join('/'),catalogURL);
 const bytes=await (await request(url,signal)).arrayBuffer();
 signal.throwIfAborted();
 if(bytes.byteLength!==file.bytes)throw new Error('Stage length mismatch: '+file.path);
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 signal.throwIfAborted();
 const hash=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
 if(file.sha256!==hash)throw new Error('Stage SHA-256 mismatch: '+file.path);
 return bytes;
}

// GLTFLoader creates blob URLs for bufferView images. Reject external URIs
// before dispatching any decoder so an unsigned file cannot enter via the GLB.
function header(buffer){
 const view=new DataView(buffer);
 const word=offset=>view.getUint32(offset,true);
 if(buffer.byteLength<20||word(0)!==0x46546c67||word(4)!==2||word(8)!==buffer.byteLength||
    word(16)!==0x4e4f534a||word(12)>buffer.byteLength-20)throw new Error('Invalid stage GLB');
 const json=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,20,word(12))));
 for(const item of [...(json.buffers??[]),...(json.images??[])]){
  if(item.uri!==undefined&&!/^data:/i.test(item.uri))throw new Error('Stage GLB must be self-contained');
 }
 return json;
}

function resources(gltf){
 const owned=new Set(),textures=new Set(),images=new Set();
 for(const scene of gltf.scenes)scene.traverse(object=>{
  if(object.isInstancedMesh)owned.add(object);
  if(object.geometry)owned.add(object.geometry);
  for(const material of Array.isArray(object.material)?object.material:[object.material]){
   if(!material||owned.has(material))continue;
   owned.add(material);
   for(const property of Object.values(material)){
    if(!property?.isTexture)continue;
    owned.add(property);
    textures.add(property);
    if(property.image?.close)images.add(property.image);
   }
  }
 });
 return {textures,owns:object=>owned.has(object),dispose(){
  for(const resource of owned)resource.dispose();
  for(const image of images)image.close();
 }};
}

// WorkerPool.dispose() terminates workers without rejecting their pending
// promises. An abort must settle the caller even if the parser never returns.
function cancellable(job,signal,late){
 return new Promise((resolve,reject)=>{
  const abort=()=>reject(signal.reason);
  signal.addEventListener('abort',abort,{once:true});
  if(signal.aborted)abort();
  job.then(result=>{
   signal.removeEventListener('abort',abort);
   if(signal.aborted)late?.(result);
   else resolve(result);
  },error=>{
   signal.removeEventListener('abort',abort);
   reject(error);
  });
 });
}

async function decode(buffer,renderer,signal){
 const json=header(buffer);
 const manager=new T.LoadingManager();
 const urls=new Set();
 let failed=false,closed=false,ktx;
 manager.onError=()=>{failed=true;};
 manager.setURLModifier(url=>{
  if(url.startsWith('blob:')){
   if(closed)URL.revokeObjectURL(url);
   else urls.add(url);
  }else if(!url.startsWith('data:'))throw new Error('Unlisted stage dependency');
  signal.throwIfAborted();
  return url;
 });
 const loader=new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder);
 try{
  if(json.extensionsUsed?.includes('KHR_texture_basisu')){
   const {KTX2Loader}=await import('../../../vendor/three/examples/jsm/loaders/KTX2Loader.js');
   available(renderer,signal);
   ktx=new KTX2Loader().detectSupport(renderer).setWorkerLimit(1).setTranscoderPath(transcoderURL.href);
   await cancellable(ktx.init(),signal);
   signal.throwIfAborted();
   if(offline){
    // The packaged worker has its own CSP for the Basis Emscripten bindings.
    URL.revokeObjectURL(ktx.workerSourceURL);
    ktx.workerSourceURL=new URL('../../offline/basis-worker.js',import.meta.url).href;
   }
   // The WASM and wrapper are local vendor files. Subsequent texture loads
   // use the same embedded-only policy as PNG/JPEG images.
   ktx.manager=manager;
   loader.setKTX2Loader(ktx);
  }
  const gltf=await cancellable(loader.parseAsync(buffer,''),signal,late=>resources(late).dispose());
  const model=resources(gltf);
  if(failed||!gltf.scene){
   model.dispose();
   throw new Error('Stage model or embedded image failed to decode');
  }
  return {...model,scene:gltf.scene,animations:gltf.animations};
 }finally{
  closed=true;
  for(const url of urls)URL.revokeObjectURL(url);
  if(ktx){
   // In r170 init() allocates its object URL asynchronously. Dispose after
   // that allocation even if cancellation beats the transcoder download.
   const release=()=>{
    ktx.workerPool.setWorkerCreator(()=>{throw new DOMException('Stale stage','AbortError');});
    ktx.dispose();
   };
   if(ktx.workerSourceURL)release();
   else ktx.transcoderPending.then(release,release);
  }
 }
}

function available(renderer,signal){
 signal.throwIfAborted();
 if(renderer.getRenderTarget())throw new Error('Stage loading requires an idle renderer');
 const gl=renderer.getContext();
 if(gl.isContextLost())throw new DOMException('Stage context lost','AbortError');
 return gl;
}

// Never retain an XRFrame or external framebuffer, even across an upload
// boundary. Window rAF can stop during an immersive session.
export async function upload(renderer,signal,work){
 let timer;
 try{
  await cancellable(new Promise(resolve=>{timer=setTimeout(resolve,14);}),signal);
 }finally{clearTimeout(timer);}
 const gl=available(renderer,signal);
 checkPendingError(gl);
 const reset=()=>{
  renderer.resetState();
  resetSharedState(gl);
  gl.drawBuffers([gl.BACK]);
 };
 reset();
 try{
  work();
  const error=gl.getError();
  if(error!==gl.NO_ERROR)throw new Error('Stage upload WebGL error: '+error);
 }finally{
  if(!gl.isContextLost())reset();
 }
}

// Some mobile drivers advertise float support but reject RGBA16F colour
// attachments. Probe only inside the idle, reset upload boundary.
function halfFloatTarget(gl){
 if(!gl.getExtension('EXT_color_buffer_float')&&!gl.getExtension('EXT_color_buffer_half_float'))return false;
 const texture=gl.createTexture(),fb=gl.createFramebuffer();
 try{
  if(!texture||!fb)throw new Error('Stage attachment probe allocation failed');
  gl.bindTexture(gl.TEXTURE_2D,texture);
  gl.texStorage2D(gl.TEXTURE_2D,1,gl.RGBA16F,1,1);
  gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);
  return gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE;
 }finally{
  gl.bindFramebuffer(gl.FRAMEBUFFER,null);
  gl.bindTexture(gl.TEXTURE_2D,null);
  gl.deleteFramebuffer(fb);
  gl.deleteTexture(texture);
 }
}

function probeSource({width,height,data,type},{desktop=false,pmremWidth}={}){
 const requested=Number(new URLSearchParams(globalThis.location?.search).get('pmremWidth')??pmremWidth);
 const limit=requested>=64&&Number.isInteger(Math.log2(requested))?requested:desktop?width:1024;
 const {fromHalfFloat:read,toHalfFloat:write}=T.DataUtils;
 while(width>limit&&width>=128&&height%2===0){
  // RGBELoader produces opaque half floats. Average linear RGB in place, keeping alpha at 1.
  const row=width*4;
  let out=0;
  for(let y=0;y<height;y+=2){
   for(let x=0;x<row;x+=8){
    const a=y*row+x,b=a+row;
    for(let c=0;c<3;c++)data[out+c]=write(.25*(read(data[a+c])+read(data[a+4+c])+read(data[b+c])+read(data[b+4+c])));
    out+=4;
   }
  }
  width/=2;height/=2;
 }
 return new T.DataTexture(data.subarray(0,width*height*4),width,height,T.RGBAFormat,type);
}

function prefilter(renderer,hdr,options){
 // Decode even on the fallback path. Corruption must never look like an
 // unsupported attachment, and must not silently strip lighting on good GPUs.
 const image=new RGBELoader().parse(hdr),hdrBytes=image.data.byteLength;
 if(image.width!==2*image.height||image.width<64)throw new Error('Stage environment requires a 2:1 equirectangular HDR');
 if(!halfFloatTarget(renderer.getContext())){
  return {target:null,hdrBytes,uploadedHdrBytes:0,pmremBytes:0,peakPmremBytes:0,environmentFallback:'half-float-unsupported'};
 }
 const source=probeSource(image,options),uploadedHdrBytes=source.image.data.byteLength;
 source.colorSpace=T.LinearSRGBColorSpace;
 source.mapping=T.EquirectangularReflectionMapping;
 source.magFilter=source.minFilter=T.LinearFilter;
 source.generateMipmaps=false;
 source.flipY=true;
 source.needsUpdate=true;
 const generator=new T.PMREMGenerator(renderer);
 try{
  const target=generator.fromEquirectangular(source);
  // The target is packed cubeUV RGBA16F without a mip chain. The generator
  // uses a same-size ping-pong target while the source is still resident.
  const pmremBytes=target.width*target.height*8;
  return {target,pmremWidth:source.image.width,hdrBytes,uploadedHdrBytes,pmremBytes,peakPmremBytes:pmremBytes*2+uploadedHdrBytes};
 }finally{
  source.dispose();
  generator.dispose();
 }
}

// After a successful hand-off the stage owns disposal. A stale load cleans
// up everything it allocated before rejecting, including partially uploaded maps.
export async function loadSetAssets(id,renderer,signal=new AbortController().signal,premiere=false,options){
 available(renderer,signal);
 const trace=premiere?globalThis.premiere?.trace:null;
 trace?.step('asset-catalogue');
 const {entry,model,environment,procedural,cubemap,splat}=await selection(id,signal,premiere);
 if(cubemap)return {entry,cubemap,scene:new T.Group(),owns:()=>false,dispose(){},ledger:{downloadBytes:0}};
 if(splat){
  trace?.step('model-download',{bytes:splat.bytes});
  const splatBuffer=await verified(splat,signal);
  signal.throwIfAborted();
  trace?.step('assets-ready');
  return {entry,splatBuffer,scene:new T.Group(),owns:()=>false,dispose(){},ledger:{downloadBytes:splat.bytes}};
 }
 if(procedural){
  const descriptor=JSON.parse(new TextDecoder().decode(await verified(procedural,signal)));
  if(descriptor.schemaVersion!==1||descriptor.stage!==id||descriptor.renderer!=='neon-arena-v1'||
     descriptor.wall?.panels!==36||descriptor.rig?.heads!==16||descriptor.deck?.radii?.length!==3)
   throw Error('Invalid Neon Arena descriptor');
  trace?.step('assets-ready');
  // The set inventory owns all generated geometry, materials and textures.
  return {entry,descriptor,scene:new T.Group(),owns:()=>false,dispose(){},ledger:{downloadBytes:procedural.bytes}};
 }
 trace?.step('model-download',{bytes:model.bytes+environment.bytes});
 let [glb,hdr]=await Promise.all([verified(model,signal),verified(environment,signal)]);
 signal.throwIfAborted();
 let pmrem,mesh,disposed=false;
 function dispose(){
  if(disposed)return;
  disposed=true;
  mesh?.dispose();
  pmrem?.target?.dispose();
 }
 try{
  trace?.step('model-decode');
  mesh=await decode(glb,renderer,signal);
  glb=null;
  trace?.step('textures-upload');
  for(const texture of mesh.textures){
   await upload(renderer,signal,()=>renderer.initTexture(texture));
  }
  trace?.step('environment-filter');
  await upload(renderer,signal,()=>{pmrem=prefilter(renderer,hdr,options);hdr=null;});
  signal.throwIfAborted();
  trace?.step('assets-ready');
  return {
   entry,scene:mesh.scene,animations:mesh.animations,environment:pmrem.target?.texture??null,owns:mesh.owns,dispose,
   ledger:{decodedHdrBytes:pmrem.hdrBytes,uploadedHdrBytes:pmrem.uploadedHdrBytes,
    pmremWidth:pmrem.pmremWidth??0,pmremBytes:pmrem.pmremBytes,peakPmremBytes:pmrem.peakPmremBytes,
    environmentFallback:pmrem.environmentFallback??null,downloadBytes:model.bytes+environment.bytes}
  };
 }catch(error){
  dispose();
  throw error;
 }
}

export async function readStageProgramme(id,signal){
 const {entry,files}=await selection(id,signal);
 if(!entry.show)return null;
 if(entry.show!==id+'/show.json'||!entry.resources.includes(entry.show))throw Error('Unregistered score');
 const show=JSON.parse(new TextDecoder().decode(await verified(files.get(entry.show),signal)));
 const bank=show.audio?.sourceStageId??id;
 if(bank!==id&&!((id==='neon-arena'||id==='art-gallery'||id==='beachfront-cinema'||id==='minimalist-black')&&bank==='prism-nova')&&
    !((id==='snow-sunrise-16k'||id==='heidu-mountain')&&bank==='snowfield-sunrise')&&
    !((id==='panorama-meadow'||id==='cycles-alpine'||id==='splat-stage'||id==='cinema-dome'||id==='bistro-plaza'||id==='royal-palace-3d'||id==='mirrored-hall-3d'||id==='sponza-courtyard'||id==='xiata-valley'||id==='yangshuo-karst'||id==='xiata-ancient-path'||id==='coastal-retreat'||id==='madagascar-island'||id==='seychelles-beach')&&bank==='steppe-horizon'))
  throw Error('Unregistered stage audio bank');
 const base=new URL(bank+'/audio/',catalogURL),audioFiles=new Map();
 for(const path of entry.resources){
  if(path.startsWith(bank+'/audio/'))audioFiles.set(new URL(path,catalogURL).href,files.get(path));
 }
 return {show,files:audioFiles,base};
}
