import {gaussianVertex,gaussianFragment,viewSpaceLens} from '../../../gaussian-renderer.js';
import {parseChunkHeader} from '../../../sequence-format.js';
import {resetUnpackState,checkPendingError,gpuError} from '../../../spatial/gl-state.js';

const TEX_WIDTH=1024;
const CHUNK4DV_FLOATS=20;
const CHUNK4DV_ROW_CHUNKS=256;
const COS_SORT_ANGLE=Math.cos(1.5*Math.PI/180);
const SORT_MOVE_METERS=0.03;
const ZERO3=new Float32Array([0,0,0]);
const ZERO4=new Float32Array([0,0,0,0]);
const NEUTRAL=new Float32Array([1,1,1]);

const CHUNK4DV_UNIFORMS=[
 'u4dvPacked','u4dvChunks','u4dvSh',
 'uPremiere','uHasGrade','uMirrorPlane','uMirrorScale',
 'uActorExposure','uActorFill','uRimBoost','uStageTint','uTouchCount','uTouch',
 'uModelView','uProjection','uEye','uSize','uTime','uNearClamp','uMinAlpha','uCutoff','uPruneScore',
 'uSHCoeffs','uSHStride','uAntialiased','uOpacity',
 'uRevealProgress','uRevealHeight','uRevealUp','uRevealPivot',
 'uAshProgress','uAshHeight','uAshOrigin','uAshWind','uAshUp',
 'uFxMode','uFxProgress','uFxHeight','uFxPivot','uFxUp','uFxRight','uFxFront','uFxParticleFraction','uFxClock','uFxPull','uFxOrigin',
 'uStageLight','uStageClock','uStagePulse','uStageKey','uStageCenter','uStageRimL','uStageRimR',
 'uLensMode','uLensCenter','uLensNormal','uLensRadius','uLensClock',
 'uSpreadProgress','uSpreadCenter','uSpreadUp','uSpreadRadius','uSpreadRipple','uSpreadPointPx',
];

function multiply4(out,a,b){
 for(let c=0;c<4;c++){
  const b0=b[c*4],b1=b[c*4+1],b2=b[c*4+2],b3=b[c*4+3];
  out[c*4]=a[0]*b0+a[4]*b1+a[8]*b2+a[12]*b3;
  out[c*4+1]=a[1]*b0+a[5]*b1+a[9]*b2+a[13]*b3;
  out[c*4+2]=a[2]*b0+a[6]*b1+a[10]*b2+a[14]*b3;
  out[c*4+3]=a[3]*b0+a[7]*b1+a[11]*b2+a[15]*b3;
 }
 return out;
}

function parse4dvBuffer(buffer){
 const {count,chunkCount,flags,shCoeffs,shDim,chunksBytes,packedBytes,rawShBytes}=parseChunkHeader(buffer);
 const chunkRows=Math.max(1,Math.ceil(chunkCount/CHUNK4DV_ROW_CHUNKS));
 const chunks=new Float32Array(chunkRows*CHUNK4DV_ROW_CHUNKS*CHUNK4DV_FLOATS);
 let off=32;
 chunks.set(new Float32Array(buffer,off,chunkCount*CHUNK4DV_FLOATS));
 off+=chunksBytes;

 const rows=Math.max(1,Math.ceil(count/TEX_WIDTH));
 const packed=new Uint32Array(rows*TEX_WIDTH*4);
 packed.set(new Uint32Array(buffer,off,count*4));
 off+=packedBytes;

 const hasSh=shCoeffs>0;
 const shStride=hasSh?Math.ceil(shDim/4):1;
 const shRows=hasSh?Math.max(1,Math.ceil((count*shStride)/TEX_WIDTH)):1;
 const shData=hasSh?new Uint8Array(shRows*TEX_WIDTH*4):new Uint8Array(4);
 if(hasSh){
  const rawSh=new Uint8Array(buffer,off,rawShBytes);
  const dstRowBytes=shStride*4;
  for(let i=0;i<count;i++){
   const s=i*shDim,d=i*dstRowBytes;
   for(let k=0;k<shDim;k++)shData[d+k]=rawSh[s+k];
  }
 }

 let visibleIds=new Uint32Array(count);
 let sortPositions=new Float32Array(count*3);
 let visibleCount=0;
 const minAlpha=1/255,inv2047=1/2047,inv1023=1/1023,inv255=1/255;

 for(let i=0;i<count;i++){
  const p4=i*4;
  const alpha=(packed[p4+3]&255)*inv255;
  if(!(alpha>=minAlpha))continue;
  const c=(i>>>8)*CHUNK4DV_FLOATS;
  const pw=packed[p4];
  const x=chunks[c]+(chunks[c+3]-chunks[c])*((pw>>>21)*inv2047);
  const y=chunks[c+1]+(chunks[c+4]-chunks[c+1])*(((pw>>>11)&1023)*inv1023);
  const z=chunks[c+2]+(chunks[c+5]-chunks[c+2])*((pw&2047)*inv2047);
  if(!Number.isFinite(x+y+z))continue;
  visibleIds[visibleCount]=i;
  const p3=visibleCount*3;
  sortPositions[p3]=x;sortPositions[p3+1]=y;sortPositions[p3+2]=z;
  visibleCount++;
 }
 if(visibleCount<count){
  visibleIds=visibleIds.slice(0,visibleCount);
  sortPositions=sortPositions.slice(0,visibleCount*3);
 }
 return {
  count,visibleCount,rows,chunkCount,chunkRows,
  shCoeffs,shStride,shRows,antialiased:(flags&2)!==0,
  chunks,packed,shData,visibleIds,sortPositions,
 };
}

function compileProgram(gl,vertexSource,fragmentSource,uniformNames){
 const program=gl.createProgram();
 for(const [type,src] of [[gl.VERTEX_SHADER,vertexSource],[gl.FRAGMENT_SHADER,fragmentSource]]){
  const shader=gl.createShader(type);
  gl.shaderSource(shader,src);
  gl.compileShader(shader);
  if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS)){
   const log=gl.getShaderInfoLog(shader);
   gl.deleteShader(shader);gl.deleteProgram(program);
   throw new Error(`StaticSplatRenderer shader compile failed: ${log}`);
  }
  gl.attachShader(program,shader);
  gl.deleteShader(shader);
 }
 gl.linkProgram(program);
 if(!gl.getProgramParameter(program,gl.LINK_STATUS)){
  const log=gl.getProgramInfoLog(program);
  gl.deleteProgram(program);
  throw new Error(`StaticSplatRenderer program link failed: ${log}`);
 }
 const uniforms=Object.create(null);
 for(const name of uniformNames)uniforms[name]=gl.getUniformLocation(program,name);
 return {program,uniforms};
}

// Self-contained WebGL2 static 3DGS stage renderer using the 4DV1 chunk format.
// Compiles once at load time and performs thresholded 4096-bucket radix sorting.
export class StaticSplatRenderer{
 constructor(gl,buffer){
  this.gl=gl;
  this.disposed=false;
  this.textureBytes=0;
  this.bufferBytes=0;
  this.lastSortMs=0;
  this.lastDrawMs=0;
  this.sortCount=0;
  this.hasSorted=false;
  this.lastSortEye=new Float32Array(3);
  this.lastSortBack=new Float32Array([0,0,1]);
  this.modelView=new Float32Array(16);
  this.eyeLocal=new Float32Array(3);
  this.camBack=new Float32Array(3);
  this.nearClamp=0.35;
  this.cutoff=1/255;

  const parsed=parse4dvBuffer(buffer);
  this.count=parsed.count;
  this.visibleCount=parsed.visibleCount;
  this.shCoeffs=parsed.shCoeffs;
  this.shStride=parsed.shStride;
  this.antialiased=parsed.antialiased;
  this.visibleIds=parsed.visibleIds;
  this.sortPositions=parsed.sortPositions;

  // Preallocate sort scratch buffers once — zero per-frame allocations.
  const n=this.visibleCount;
  this.depths=new Float32Array(n);
  this.buckets=new Uint16Array(n);
  this.hist=new Uint32Array(4096);
  this.order=new Uint32Array(n);

  this.packedTex=null;
  this.chunksTex=null;
  this.shTex=null;
  this.orderBuffer=null;
  this.vao=null;
  this.program=null;
  this.uniforms=null;

  try{
   this._initGpu(parsed);
  }catch(error){
   this.dispose();
   throw error;
  }
 }

 _allocTexture(width,height,internalFormat,bytesPerTexel){
  const gl=this.gl;
  const tex=gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D,tex);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  gl.texStorage2D(gl.TEXTURE_2D,1,internalFormat,width,height);
  this.textureBytes+=width*height*bytesPerTexel;
  return tex;
 }

 _initGpu(parsed){
  const gl=this.gl;
  checkPendingError(gl);
  gl.activeTexture(gl.TEXTURE0);
  resetUnpackState(gl);

  // Compile CHUNK_4DV program ONCE at load time (zero runtime compiles).
  const vertexSource=gaussianVertex.replace(/^#version 300 es\r?\n/,'#version 300 es\n#define CHUNK_4DV\n');
  const compiled=compileProgram(gl,vertexSource,gaussianFragment,CHUNK4DV_UNIFORMS);
  this.program=compiled.program;
  this.uniforms=compiled.uniforms;

  // Upload u4dvPacked (RGBA32UI), u4dvChunks (RGBA32F), and optional u4dvSh (RGBA8UI).
  this.packedTex=this._allocTexture(TEX_WIDTH,parsed.rows,gl.RGBA32UI,16);
  gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,TEX_WIDTH,parsed.rows,gl.RGBA_INTEGER,gl.UNSIGNED_INT,parsed.packed);

  this.chunksTex=this._allocTexture(CHUNK4DV_ROW_CHUNKS*5,parsed.chunkRows,gl.RGBA32F,16);
  gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,CHUNK4DV_ROW_CHUNKS*5,parsed.chunkRows,gl.RGBA,gl.FLOAT,parsed.chunks);

  if(parsed.shCoeffs>0){
   this.shTex=this._allocTexture(TEX_WIDTH,parsed.shRows,gl.RGBA8UI,4);
   gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,TEX_WIDTH,parsed.shRows,gl.RGBA_INTEGER,gl.UNSIGNED_BYTE,parsed.shData);
  }else{
   this.shTex=this._allocTexture(1,1,gl.RGBA8UI,4);
   gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,1,1,gl.RGBA_INTEGER,gl.UNSIGNED_BYTE,parsed.shData);
  }
  gl.bindTexture(gl.TEXTURE_2D,null);

  // Create instanced aId VAO + dynamic sort index buffer.
  this.vao=gl.createVertexArray();
  this.orderBuffer=gl.createBuffer();
  this.bufferBytes=Math.max(4,this.visibleCount*4);
  gl.bindVertexArray(this.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER,this.orderBuffer);
  gl.bufferData(gl.ARRAY_BUFFER,this.bufferBytes,gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribIPointer(0,1,gl.UNSIGNED_INT,4,0);
  gl.vertexAttribDivisor(0,1);
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ARRAY_BUFFER,null);

  // Initial sort along default viewer direction (+Z -> looking toward -Z).
  this._sortAndUpload(0,0,1);
  this.hasSorted=false; // Force re-evaluation on the first real camera pose.

  const err=gl.getError();
  if(err!==gl.NO_ERROR){
   throw gpuError(`StaticSplatRenderer GPU upload failed (${err})`,err,'static-splat-upload');
  }
 }

 _sortAndUpload(bx,by,bz){
  const n=this.visibleCount;
  if(n<=0)return;
  const t0=performance.now();
  const nbx=-bx,nby=-by,nbz=-bz;
  const pos=this.sortPositions,ids=this.visibleIds;
  const depths=this.depths,buckets=this.buckets,hist=this.hist,order=this.order;

  let minD=Infinity,maxD=-Infinity;
  for(let j=0,p3=0;j<n;j++,p3+=3){
   const d=nbx*pos[p3]+nby*pos[p3+1]+nbz*pos[p3+2];
   depths[j]=d;
   if(d<minD)minD=d;
   if(d>maxD)maxD=d;
  }
  const range=maxD-minD;
  if(!(range>1e-6)){
   order.set(ids);
  }else{
   const scale=4095/range;
   hist.fill(0);
   for(let j=0;j<n;j++){
    let b=((depths[j]-minD)*scale)|0;
    if(b<0)b=0;else if(b>4095)b=4095;
    buckets[j]=b;
    hist[b]++;
   }
   let sum=0;
   for(let b=4095;b>=0;b--){
    const c=hist[b];
    hist[b]=sum;
    sum+=c;
   }
   for(let j=0;j<n;j++){
    order[hist[buckets[j]]++]=ids[j];
   }
  }

  const gl=this.gl;
  gl.bindBuffer(gl.ARRAY_BUFFER,this.orderBuffer);
  gl.bufferSubData(gl.ARRAY_BUFFER,0,order);
  gl.bindBuffer(gl.ARRAY_BUFFER,null);
  this.lastSortMs=performance.now()-t0;
  this.sortCount++;
 }

 draw(gl,projection,viewMatrix,stageModelMatrix,viewport,fb,{opacity=1,reveal=1,lens=null,eye='mono',depthTest=true}={}){
  if(this.disposed||this.visibleCount<=0)return;
  const alpha=Math.max(0,Math.min(1,opacity*reveal));
  if(alpha<1/255)return;
  const t0=performance.now();

  const mv=multiply4(this.modelView,viewMatrix,stageModelMatrix);
  // Extract stage-local camera back axis (+Z_view in stage-local space) & eye position.
  let bx=mv[2],by=mv[6],bz=mv[10];
  const bLen=Math.hypot(bx,by,bz)||1;
  bx/=bLen;by/=bLen;bz/=bLen;
  const ex=-(mv[0]*mv[12]+mv[1]*mv[13]+mv[2]*mv[14]);
  const ey=-(mv[4]*mv[12]+mv[5]*mv[13]+mv[6]*mv[14]);
  const ez=-(mv[8]*mv[12]+mv[9]*mv[13]+mv[10]*mv[14]);
  this.eyeLocal[0]=ex;this.eyeLocal[1]=ey;this.eyeLocal[2]=ez;

  const cosAngle=bx*this.lastSortBack[0]+by*this.lastSortBack[1]+bz*this.lastSortBack[2];
  const moveDist=Math.hypot(ex-this.lastSortEye[0],ey-this.lastSortEye[1],ez-this.lastSortEye[2]);
  // In stereo VR, right eye is 6.4cm from left eye with identical view direction;
  // planar dot(-back, pos) order is translation-invariant, so skip redundant right-eye sorts.
  const needSort=!this.hasSorted||cosAngle<COS_SORT_ANGLE||(eye!=='right'&&moveDist>SORT_MOVE_METERS);
  if(needSort){
   this._sortAndUpload(bx,by,bz);
   this.lastSortBack[0]=bx;this.lastSortBack[1]=by;this.lastSortBack[2]=bz;
   this.lastSortEye[0]=ex;this.lastSortEye[1]=ey;this.lastSortEye[2]=ez;
   this.hasSorted=true;
  }

  const v=viewport??{x:0,y:0,width:gl.drawingBufferWidth,height:gl.drawingBufferHeight};
  gl.bindFramebuffer(gl.FRAMEBUFFER,fb??null);
  gl.viewport(v.x,v.y,v.width,v.height);
  gl.enable(gl.SCISSOR_TEST);
  gl.scissor(v.x,v.y,v.width,v.height);
  if(depthTest){gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LESS);}
  else gl.disable(gl.DEPTH_TEST);
  gl.depthMask(false);
  gl.disable(gl.CULL_FACE);
  gl.disable(gl.RASTERIZER_DISCARD);
  gl.colorMask(true,true,true,true);
  gl.enable(gl.BLEND);
  gl.blendEquation(gl.FUNC_ADD);
  gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);

  const u=this.uniforms;
  gl.useProgram(this.program);
  gl.activeTexture(gl.TEXTURE0);gl.bindSampler(0,null);gl.bindTexture(gl.TEXTURE_2D,this.packedTex);gl.uniform1i(u.u4dvPacked,0);
  gl.activeTexture(gl.TEXTURE1);gl.bindSampler(1,null);gl.bindTexture(gl.TEXTURE_2D,this.chunksTex);gl.uniform1i(u.u4dvChunks,1);
  gl.activeTexture(gl.TEXTURE2);gl.bindSampler(2,null);gl.bindTexture(gl.TEXTURE_2D,this.shTex);gl.uniform1i(u.u4dvSh,2);

  gl.uniformMatrix4fv(u.uModelView,false,mv);
  gl.uniformMatrix4fv(u.uProjection,false,projection);
  gl.uniform3fv(u.uEye,this.eyeLocal);
  gl.uniform2f(u.uSize,v.width,v.height);
  gl.uniform1f(u.uTime,0);
  gl.uniform1i(u.uSHCoeffs,this.shCoeffs);
  gl.uniform1i(u.uSHStride,this.shStride);
  gl.uniform1i(u.uAntialiased,this.antialiased?1:0);
  gl.uniform1f(u.uNearClamp,this.nearClamp);
  gl.uniform1f(u.uMinAlpha,0);
  gl.uniform1f(u.uCutoff,this.cutoff);
  gl.uniform4fv(u.uPruneScore,ZERO4);
  gl.uniform1f(u.uOpacity,alpha);

  // Explicitly reset dormant actor-only uniforms.
  gl.uniform4fv(u.uMirrorPlane,ZERO4);
  gl.uniform1f(u.uMirrorScale,0);
  gl.uniform1f(u.uRevealProgress,1);
  gl.uniform1f(u.uRevealHeight,1);
  gl.uniform3fv(u.uRevealUp,ZERO3);
  gl.uniform3fv(u.uRevealPivot,ZERO3);
  gl.uniform1f(u.uAshProgress,0);
  gl.uniform1f(u.uAshHeight,1);
  gl.uniform3fv(u.uAshOrigin,ZERO3);
  gl.uniform3fv(u.uAshWind,ZERO3);
  gl.uniform3fv(u.uAshUp,ZERO3);
  gl.uniform1i(u.uFxMode,0);
  gl.uniform1f(u.uFxProgress,0);
  gl.uniform1f(u.uFxHeight,1);
  gl.uniform3fv(u.uFxPivot,ZERO3);
  gl.uniform3fv(u.uFxUp,ZERO3);
  gl.uniform3fv(u.uFxRight,ZERO3);
  gl.uniform3fv(u.uFxFront,ZERO3);
  gl.uniform1f(u.uFxClock,0);
  gl.uniform1f(u.uFxPull,0);
  gl.uniform3fv(u.uFxOrigin,ZERO3);
  gl.uniform1f(u.uFxParticleFraction,0);
  gl.uniform1f(u.uSpreadProgress,1);
  gl.uniform3fv(u.uSpreadCenter,ZERO3);
  gl.uniform3fv(u.uSpreadUp,ZERO3);
  gl.uniform1f(u.uSpreadRadius,0);
  gl.uniform1f(u.uSpreadRipple,0);
  gl.uniform1f(u.uSpreadPointPx,0);
  gl.uniform1f(u.uStageLight,0);
  gl.uniform1i(u.uHasGrade,0);
  gl.uniform1i(u.uPremiere,0);
  gl.uniform1f(u.uActorExposure,1);
  gl.uniform1f(u.uActorFill,0);
  gl.uniform1f(u.uRimBoost,1);
  gl.uniform3fv(u.uStageTint,NEUTRAL);
  gl.uniform1i(u.uTouchCount,0);
  gl.uniform4fv(u.uTouch,ZERO4);
  gl.uniform1f(u.uStageClock,0);
  gl.uniform1f(u.uStagePulse,0);
  gl.uniform2f(u.uStageCenter,0,0);
  gl.uniform4fv(u.uStageKey,ZERO4);
  gl.uniform3fv(u.uStageRimL,ZERO3);
  gl.uniform3fv(u.uStageRimR,ZERO3);

  const viewLens=viewSpaceLens(viewMatrix,lens);
  gl.uniform1i(u.uLensMode,viewLens?.mode??0);
  gl.uniform3fv(u.uLensCenter,viewLens?.center??ZERO3);
  gl.uniform3fv(u.uLensNormal,viewLens?.normal??ZERO3);
  gl.uniform1f(u.uLensRadius,viewLens?.radius??0);
  gl.uniform1f(u.uLensClock,viewLens?.clock??0);

  gl.bindVertexArray(this.vao);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,this.visibleCount);
  gl.bindVertexArray(null);
  gl.activeTexture(gl.TEXTURE0);
  gl.depthMask(true);
  this.lastDrawMs=performance.now()-t0;
 }

 dispose(){
  if(this.disposed)return;
  this.disposed=true;
  const gl=this.gl;
  if(gl&&!gl.isContextLost()){
   if(this.packedTex)gl.deleteTexture(this.packedTex);
   if(this.chunksTex)gl.deleteTexture(this.chunksTex);
   if(this.shTex)gl.deleteTexture(this.shTex);
   if(this.orderBuffer)gl.deleteBuffer(this.orderBuffer);
   if(this.vao)gl.deleteVertexArray(this.vao);
   if(this.program)gl.deleteProgram(this.program);
  }
  this.packedTex=this.chunksTex=this.shTex=null;
  this.orderBuffer=this.vao=this.program=this.uniforms=null;
  this.visibleIds=this.sortPositions=this.depths=this.buckets=this.hist=this.order=null;
 }
}
