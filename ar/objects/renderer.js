import {gaussianVertex,gaussianFragment,viewSpaceLens,viewSpaceSpread,spreadPointPixels} from '../gaussian-renderer.js';
import {multiply} from '../spatial/math.js';
import {poseMatrix} from './physics.js';
import {handBones} from './hand-skeleton.js';

const WIDTH=1024,POSE_WIDTH=8,MAX_INSTANCES=32,BUCKETS=4096;
const channels=[['position','uPosOpa',4],['rotation','uQuat',4],['size','uScaleSigma',4],['color','uColorCenter',4],['sh','uFloatSH',48]];
const gaussianScale=item=>item.asset.scale*(item.sizeScale??1);

function revealAxis({sourceUp:[x,y,z],gaussians:{position,count}}){
  let bottom=Infinity,top=-Infinity;
  for(let i=0;i<count*4;i+=4){
    const height=position[i]*x+position[i+1]*y+position[i+2]*z;
    bottom=Math.min(bottom,height);top=Math.max(top,height);
  }
  const height=Math.max(top-bottom,1e-6);
  return [x/height,y/height,z/height,-bottom/height];
}

function modelMatrix(instance){
  const {sourceRight,sourceUp,sourceFront,pivot}=instance.asset,s=gaussianScale(instance);
  const offset=[sourceRight,sourceUp,sourceFront].map(axis=>-s*axis.reduce((sum,v,k)=>sum+v*pivot[k],0));
  const local=new Float32Array([
    s*sourceRight[0],s*sourceUp[0],s*sourceFront[0],0,s*sourceRight[1],s*sourceUp[1],s*sourceFront[1],0,
    s*sourceRight[2],s*sourceUp[2],s*sourceFront[2],0,...offset,1
  ]);
  return multiply(instance.fixedPose??poseMatrix(instance.body),local);
}

export class ObjectRenderer {
  constructor(gl){
    this.gl=gl;this.assets=new Map();this.capacity=0;this.total=WIDTH;this.drawnFrames=0;
    this.atlasBytes=0;this.poseBufferBytes=0;this.peakGpuBytes=0;this.atlasRebuilds=0;this.lastAddAllMs=0;this.lastAddAllGetErrorMs=0;
    this.lastDrawStats={drawn:false,points:0,instanceCount:0,uniqueAssetCount:0,handCount:0,reusedSort:false,reuseFailReason:'none',sortMs:0,orderUploadMs:0,poseUploadMs:0,submitMs:0,depthRange:0,degenerateDepth:false};
    this.orderCapacity=0;this.lastSortCount=-1;this.lastSortInstances=[];this.lastSortDepthRows=new Float32Array(0);
    this.handPositions=new Float32Array(WIDTH*4);this.handSizes=new Float32Array(WIDTH*4);this.handColors=new Float32Array(WIDTH*4);
    this.buckets=new Uint32Array(BUCKETS);
    this.program=gl.createProgram();
    for(const [kind,source] of [[gl.VERTEX_SHADER,gaussianVertex.replace('#version 300 es','#version 300 es\n#define STATIC_INSTANCES')],[gl.FRAGMENT_SHADER,gaussianFragment]]){
      const shader=gl.createShader(kind);
      gl.shaderSource(shader,source);gl.compileShader(shader);
      if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS)){
        const error=gl.getShaderInfoLog(shader);gl.deleteShader(shader);gl.deleteProgram(this.program);throw new Error(error);
      }
      gl.attachShader(this.program,shader);gl.deleteShader(shader);
    }
    gl.linkProgram(this.program);
    if(!gl.getProgramParameter(this.program,gl.LINK_STATUS)){
      const error=gl.getProgramInfoLog(this.program);gl.deleteProgram(this.program);throw new Error(error);
    }
    this.uniforms=Object.fromEntries([...channels.map(([,name])=>name),'uObjectPoses','uProjection','uSize','uSHStride','uOpacity','uRevealProgress','uLensMode','uLensCenter','uLensNormal','uLensRadius','uLensClock','uSpreadProgress','uSpreadCenter','uSpreadUp','uSpreadRadius','uSpreadRipple','uSpreadPointPx']
      .map(name=>[name,gl.getUniformLocation(this.program,name)]));
    this.atlas=[];this.poses=gl.createTexture();
    this.vao=gl.createVertexArray();this.order=gl.createBuffer();
    gl.bindVertexArray(this.vao);gl.bindBuffer(gl.ARRAY_BUFFER,this.order);
    for(let i=0;i<2;i++){
      gl.enableVertexAttribArray(i);gl.vertexAttribIPointer(i,1,gl.UNSIGNED_INT,8,i*4);gl.vertexAttribDivisor(i,1);
    }
    gl.bindVertexArray(null);
  }

  upload(texture,width,height,data){
    const gl=this.gl;
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER,null);gl.pixelStorei(gl.UNPACK_ALIGNMENT,4);gl.pixelStorei(gl.UNPACK_ROW_LENGTH,0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS,0);gl.pixelStorei(gl.UNPACK_SKIP_PIXELS,0);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);
    gl.bindTexture(gl.TEXTURE_2D,texture);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,width,height,0,gl.RGBA,gl.FLOAT,data);
  }

  addAll(assets){
    const pending=[],seen=new Set();
    for(const asset of assets||[]){
      if(asset&&!this.assets.has(asset)&&!seen.has(asset)){seen.add(asset);pending.push(asset);}
    }
    if(!pending.length)return;
    const gl=this.gl,total=this.total+pending.reduce((sum,asset)=>sum+asset.gaussians.count,0),atlas=[];
    let hasSH=false;
    for(const entry of this.assets.keys())if(entry.gaussians.sh?.length){hasSH=true;break;}
    if(!hasSH)for(const asset of pending)if(asset.gaussians.sh?.length){hasSH=true;break;}
    globalThis.__xrRecorder?.mark?.('obj-atlas-begin',{adding:pending.map(a=>a.id),totalSplats:total,hasSH},true);
    gl.activeTexture(gl.TEXTURE0);
    const addStart=performance.now();
    while(gl.getError()!==gl.NO_ERROR){}
    let nextAtlasBytes=0;
    try{
      for(const [field,,stride] of channels){
        if(field==='sh'&&!hasSH){
          const texture=gl.createTexture();if(!texture)throw new Error('无法分配高斯纹理');
          atlas.push(texture);this.upload(texture,1,1,new Float32Array(4));nextAtlasBytes+=16;
          continue;
        }
        const height=Math.ceil(total*stride/(4*WIDTH)),data=new Float32Array(WIDTH*height*4);
        if(field==='rotation')for(let i=0;i<WIDTH;i++)data[i*4]=1;
        for(const [entry,{start}] of this.assets){
          const src=entry.gaussians[field];
          if(src?.length)data.set(src,start*stride);
        }
        let cursor=this.total;
        for(const asset of pending){
          const src=asset.gaussians[field];
          if(src?.length)data.set(src,cursor*stride);
          cursor+=asset.gaussians.count;
        }
        const texture=gl.createTexture();if(!texture)throw new Error('无法分配高斯纹理');
        atlas.push(texture);this.upload(texture,WIDTH,height,data);nextAtlasBytes+=WIDTH*height*16;
      }
      const errStart=performance.now();
      const error=gl.getError();
      this.lastAddAllGetErrorMs=performance.now()-errStart;
      if(error!==gl.NO_ERROR)throw new Error(`高斯纹理上传失败 (${error})`);
    }catch(error){
      for(const texture of atlas)gl.deleteTexture(texture);
      throw error;
    }
    const peakDuringRebuild=this.atlasBytes+nextAtlasBytes+this.poseBufferBytes+this.orderCapacity;
    if(peakDuringRebuild>this.peakGpuBytes)this.peakGpuBytes=peakDuringRebuild;
    for(const texture of this.atlas)gl.deleteTexture(texture);
    let cursor=this.total;
    for(const asset of pending){
      this.assets.set(asset,{start:cursor,reveal:revealAxis(asset)});
      cursor+=asset.gaussians.count;
    }
    this.total=total;this.atlas=atlas;this.atlasBytes=nextAtlasBytes;this.atlasRebuilds++;this.lastAddAllMs=performance.now()-addStart;this.lastSortCount=-1;
  }

  getMemoryLedger(){
    const total=this.atlasBytes+this.poseBufferBytes+this.orderCapacity;
    if(total>this.peakGpuBytes)this.peakGpuBytes=total;
    return {
      allocatedTextureBytes:this.atlasBytes+this.poseBufferBytes,
      allocatedBufferBytes:this.orderCapacity,
      totalAllocatedBytes:total,
      peakAllocatedBytes:this.peakGpuBytes,
      atlasRebuilds:this.atlasRebuilds,
      atlasPoints:this.total-WIDTH,
      uniqueAssetCount:this.assets.size,
    };
  }

  add(asset){this.addAll([asset]);}

  uploadHand({joints,color}){
    let count=0;
    const add=(p,r,rgb)=>{
      this.handPositions.set([p[0],p[1],p[2],.96],count*4);
      this.handSizes.set([r,r,r,0],count*4);this.handColors.set([rgb[0],rgb[1],rgb[2],0],count*4);count++;
    };
    for(const chain of handBones)for(let i=1;i<chain.length;i++){
      const a=joints[chain[i-1]],b=joints[chain[i]];
      if(!a||!b)continue;
      const delta=b.map((v,k)=>v-a[k]);
      const length=Math.hypot(...delta),parts=Math.min(32,Math.max(1,Math.ceil(length/.0028)));
      for(let j=0;j<parts;j++)add(a.map((v,k)=>v+delta[k]*(j+.5)/parts),.0019,color);
    }
    for(let i=0;i<joints.length;i++)if(joints[i])add(joints[i],i===8?.0042:.0027,i===8?[1,1,1]:color);
    const gl=this.gl;gl.activeTexture(gl.TEXTURE0);
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER,null);gl.pixelStorei(gl.UNPACK_ALIGNMENT,4);gl.pixelStorei(gl.UNPACK_ROW_LENGTH,0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS,0);gl.pixelStorei(gl.UNPACK_SKIP_PIXELS,0);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);
    for(const [index,data] of [[0,this.handPositions],[2,this.handSizes],[3,this.handColors]]){
      gl.bindTexture(gl.TEXTURE_2D,this.atlas[index]);
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,count,1,gl.RGBA,gl.FLOAT,data);
    }
    return count;
  }

  draw(projection,view,instances,hand=null,target=null,revealProgress=1,lens=null,spread=null){
    const ds=this.lastDrawStats;
    ds.drawn=false;ds.points=0;ds.instanceCount=instances?.length??0;ds.uniqueAssetCount=this.assets.size;ds.handCount=0;
    ds.reusedSort=false;ds.reuseFailReason='none';ds.sortMs=0;ds.orderUploadMs=0;ds.poseUploadMs=0;ds.submitMs=0;ds.depthRange=0;ds.degenerateDepth=false;
    if(!instances.length&&(!hand||!this.atlas.length))return;
    const drawStart=performance.now();
    const gl=this.gl,u=this.uniforms;
    const handCount=hand?this.uploadHand(hand):0;
    ds.handCount=handCount;
    const count=instances.reduce((sum,item)=>sum+item.asset.gaussians.count,handCount);
    if(count>this.capacity){
      this.capacity=count;this.depths=new Float32Array(count);this.entries=new Uint32Array(count*2);this.sorted=new Uint32Array(count*2);this.bins=new Uint16Array(count);
    }
    const poseCount=instances.length+Number(handCount>0),poses=new Float32Array(poseCount*POSE_WIDTH*4),starts=new Uint32Array(poseCount);
    for(let k=0;k<poseCount;k++){
      const item=instances[k],modelView=item?multiply(view,modelMatrix(item)):view,entry=item&&this.assets.get(item.asset);
      const offset=k*POSE_WIDTH*4;
      starts[k]=entry?.start??0;
      const size=item?gaussianScale(item):1,eye=[0,4,8].map(i=>-(modelView[i]*modelView[12]+modelView[i+1]*modelView[13]+modelView[i+2]*modelView[14])/(size*size));
      poses.set(modelView,offset);poses.set(eye,offset+16);
      if(entry){
        // The sign controls reveal. The magnitude stores one plus the SH coefficient count.
        poses[offset+19]=(item.reveal===false?-1:1)*(1+(item.asset.gaussians.shCoeffs??15));
        if(item.reveal!==false)poses.set(entry.reveal,offset+20);
        const clip=item.portalClip;
        if(clip){
          const [cx,cy,cz]=clip.center,[nx,ny,nz]=clip.normal;
          const vx=view[0]*cx+view[4]*cy+view[8]*cz+view[12];
          const vy=view[1]*cx+view[5]*cy+view[9]*cz+view[13];
          const vz=view[2]*cx+view[6]*cy+view[10]*cz+view[14];
          const vnx=view[0]*nx+view[4]*ny+view[8]*nz;
          const vny=view[1]*nx+view[5]*ny+view[9]*nz;
          const vnz=view[2]*nx+view[6]*ny+view[10]*nz;
          const len=Math.hypot(vnx,vny,vnz)||1;
          const ux=vnx/len,uy=vny/len,uz=vnz/len;
          poses.set([ux,uy,uz,-(ux*vx+uy*vy+uz*vz)],offset+24);
          poses.set([...(clip.color??[.25,.92,1.25]),clip.width??.022],offset+28);
        }else{
          poses[offset+27]=1;
        }
      }
    }
    let reuseSort=handCount===0&&count>0&&count===this.lastSortCount&&instances.length===this.lastSortInstances.length;
    let reuseFailReason=reuseSort?'none':(handCount>0?'hand':(this.lastSortCount<0?'cold':(count!==this.lastSortCount?'count-changed':'instance-count-changed')));
    if(reuseSort){
      const prev=this.lastSortDepthRows,checkTranslation=instances.length>1;
      for(let k=0;k<instances.length;k++){
        const off=k*POSE_WIDTH*4,pk=k*4;
        if(instances[k].asset!==this.lastSortInstances[k]){reuseSort=false;reuseFailReason='asset-changed';break;}
        if(Math.abs(poses[off+2]-prev[pk])>5e-4||
          Math.abs(poses[off+6]-prev[pk+1])>5e-4||
          Math.abs(poses[off+10]-prev[pk+2])>5e-4){reuseSort=false;reuseFailReason='direction-changed';break;}
        if(checkTranslation&&Math.abs(poses[off+14]-prev[pk+3])>5e-4){reuseSort=false;reuseFailReason='translation-changed';break;}
      }
    }
    ds.reusedSort=reuseSort;ds.reuseFailReason=reuseFailReason;
    if(!reuseSort){
      const sortStart=performance.now();
      const depths=this.depths,entries=this.entries,bins=this.bins,sorted=this.sorted,offsets=this.buckets;
      let index=0,min=Infinity,max=-Infinity;
      for(let k=0;k<poseCount;k++){
        const item=instances[k],start=starts[k],off=k*POSE_WIDTH*4;
        const m2=poses[off+2],m6=poses[off+6],m10=poses[off+10],m14=poses[off+14];
        const {position,count:itemCount}=item?.asset.gaussians??{position:this.handPositions,count:handCount};
        for(let i=0;i<itemCount;i++,index++){
          const p4=i*4;
          const z=m2*position[p4]+m6*position[p4+1]+m10*position[p4+2]+m14;
          depths[index]=z;
          if(z<min)min=z;
          if(z>max)max=z;
          entries[index*2]=start+i;entries[index*2+1]=k;
        }
      }
      const depthSpan=count>0?(max-min):0;
      ds.depthRange=depthSpan;ds.degenerateDepth=count>0&&depthSpan<=1e-5;
      offsets.fill(0);
      const invSpan=(BUCKETS-1)/Math.max(1e-5,max-min);
      for(let i=0;i<count;i++){
        const t=(depths[i]-min)*invSpan;
        const bin=t>=0?(t<BUCKETS-1?t|0:BUCKETS-1):0;
        bins[i]=bin;offsets[bin]++;
      }
      for(let i=0,next=0;i<BUCKETS;i++){const size=offsets[i];offsets[i]=next;next+=size;}
      for(let i=0;i<count;i++){
        const j=offsets[bins[i]]++*2;
        sorted[j]=entries[i*2];sorted[j+1]=entries[i*2+1];
      }
      const orderStart=performance.now();
      ds.sortMs=orderStart-sortStart;
      gl.bindBuffer(gl.ARRAY_BUFFER,this.order);
      if(count*8>this.orderCapacity){
        gl.bufferData(gl.ARRAY_BUFFER,sorted.subarray(0,count*2),gl.DYNAMIC_DRAW);
        this.orderCapacity=count*8;
      }else{
        gl.bufferSubData(gl.ARRAY_BUFFER,0,sorted.subarray(0,count*2));
      }
      ds.orderUploadMs=performance.now()-orderStart;
      if(handCount===0){
        this.lastSortCount=count;
        this.lastSortInstances=instances.map(item=>item.asset);
        if(this.lastSortDepthRows.length<instances.length*4)this.lastSortDepthRows=new Float32Array(instances.length*4);
        for(let k=0;k<instances.length;k++){
          const off=k*POSE_WIDTH*4,pk=k*4;
          this.lastSortDepthRows[pk]=poses[off+2];
          this.lastSortDepthRows[pk+1]=poses[off+6];
          this.lastSortDepthRows[pk+2]=poses[off+10];
          this.lastSortDepthRows[pk+3]=poses[off+14];
        }
      }else{
        this.lastSortCount=-1;
      }
    }
    const viewport=target?.viewport??{x:0,y:0,width:gl.drawingBufferWidth,height:gl.drawingBufferHeight};
    gl.bindFramebuffer(gl.FRAMEBUFFER,target?.framebuffer??null);gl.viewport(viewport.x,viewport.y,viewport.width,viewport.height);
    if(target){gl.enable(gl.SCISSOR_TEST);gl.scissor(viewport.x,viewport.y,viewport.width,viewport.height);}
    else gl.disable(gl.SCISSOR_TEST);
    if(target?.depthTest)gl.enable(gl.DEPTH_TEST);else gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);gl.disable(gl.CULL_FACE);gl.disable(gl.RASTERIZER_DISCARD);
    gl.colorMask(true,true,true,true);gl.enable(gl.BLEND);gl.blendEquation(gl.FUNC_ADD);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.program);
    for(let i=0;i<channels.length;i++){
      gl.activeTexture(gl.TEXTURE0+i);gl.bindSampler(i,null);gl.bindTexture(gl.TEXTURE_2D,this.atlas[i]);gl.uniform1i(u[channels[i][1]],i);
    }
    const poseStart=performance.now();
    gl.activeTexture(gl.TEXTURE5);gl.bindSampler(5,null);this.upload(this.poses,POSE_WIDTH,poseCount,poses);
    this.poseBufferBytes=POSE_WIDTH*poseCount*16;
    ds.poseUploadMs=performance.now()-poseStart;
    gl.uniform1i(u.uObjectPoses,5);gl.uniform1i(u.uSHStride,12);gl.uniform1f(u.uOpacity,1);
    const viewSpread=viewSpaceSpread(view,spread);
    gl.uniform1f(u.uRevealProgress,viewSpread?1:revealProgress);
    gl.uniform1f(u.uSpreadProgress,viewSpread?viewSpread.progress:1);
    if(viewSpread){
      gl.uniform3fv(u.uSpreadCenter,viewSpread.center);
      gl.uniform3fv(u.uSpreadUp,viewSpread.up);
      gl.uniform1f(u.uSpreadRadius,viewSpread.radius);
      gl.uniform1f(u.uSpreadRipple,viewSpread.ripple);
      gl.uniform1f(u.uSpreadPointPx,spreadPointPixels(viewport.height));
    }
    const viewLens=viewSpaceLens(view,lens);
    gl.uniform1i(u.uLensMode,viewLens?.mode??0);
    if(viewLens){
      gl.uniform3fv(u.uLensCenter,viewLens.center);
      gl.uniform3fv(u.uLensNormal,viewLens.normal);
      gl.uniform1f(u.uLensRadius,viewLens.radius);
      gl.uniform1f(u.uLensClock,viewLens.clock);
    }
    gl.uniform2f(u.uSize,viewport.width,viewport.height);gl.uniformMatrix4fv(u.uProjection,false,projection);
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,count);this.drawnFrames++;
    gl.bindVertexArray(null);gl.activeTexture(gl.TEXTURE0);gl.depthMask(true);gl.disable(gl.BLEND);gl.disable(gl.DEPTH_TEST);
    ds.drawn=true;ds.points=count;ds.submitMs=performance.now()-drawStart;
    const totalGpu=this.atlasBytes+this.poseBufferBytes+this.orderCapacity;
    if(totalGpu>this.peakGpuBytes)this.peakGpuBytes=totalGpu;
  }

  dispose(){
    const gl=this.gl;
    for(const texture of [...this.atlas,this.poses])gl.deleteTexture(texture);
    gl.deleteBuffer(this.order);gl.deleteVertexArray(this.vao);gl.deleteProgram(this.program);
  }
}

export {MAX_INSTANCES};
