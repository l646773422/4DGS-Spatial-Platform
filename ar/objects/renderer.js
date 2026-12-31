import {resetUnpackState,checkPendingError} from '../spatial/gl-state.js';
import {gaussianVertex,gaussianFragment,viewSpaceLens,viewSpaceSpread,spreadPointPixels} from '../gaussian-renderer.js';
import {createSortSimdAsync} from '../generated/sort-simd.js';
import {multiply} from '../spatial/math.js';
import {poseMatrix} from './physics.js';
import {handBones} from './hand-skeleton.js';

const WIDTH=1024,POSE_WIDTH=8,MAX_INSTANCES=32,BUCKETS=4096,ORDER_RING_SIZE=3;
const HAS_F16=typeof Float16Array!=='undefined';
const channels=[['position','uPosOpa',4,false],['rotation','uQuat',4,false],['size','uScaleSigma',4,false],['color','uColorCenter',4,false],['sh','uFloatSH',48,true]];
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

function mul4Into(a,b,out){
  for(let col=0;col<4;col++){
    const c=col*4,b0=b[c],b1=b[c+1],b2=b[c+2],b3=b[c+3];
    out[c  ]=a[0]*b0+a[4]*b1+a[8 ]*b2+a[12]*b3;
    out[c+1]=a[1]*b0+a[5]*b1+a[9 ]*b2+a[13]*b3;
    out[c+2]=a[2]*b0+a[6]*b1+a[10]*b2+a[14]*b3;
    out[c+3]=a[3]*b0+a[7]*b1+a[11]*b2+a[15]*b3;
  }
  return out;
}

function modelMatrixInto(instance,local,out){
  const {sourceRight:r,sourceUp:u,sourceFront:f,pivot:p}=instance.asset,s=gaussianScale(instance);
  // The calibration vectors are rows of the source-to-object transform.
  for(let j=0;j<3;j++){
    local[4*j]=s*r[j];local[4*j+1]=s*u[j];local[4*j+2]=s*f[j];local[4*j+3]=0;
  }
  local[12]=-s*(r[0]*p[0]+r[1]*p[1]+r[2]*p[2]);
  local[13]=-s*(u[0]*p[0]+u[1]*p[1]+u[2]*p[2]);
  local[14]=-s*(f[0]*p[0]+f[1]*p[1]+f[2]*p[2]);
  local[15]=1;
  return mul4Into(instance.fixedPose??poseMatrix(instance.body),local,out);
}

function projectDepths(position,count,rows,off,depths,index,range){
  const m2=rows[off+2],m6=rows[off+6],m10=rows[off+10],m14=rows[off+14];
  let min=range[0],max=range[1];
  for(let i=0,p=0;i<count;i++,p+=4){
    const z=m2*position[p]+m6*position[p+1]+m10*position[p+2]+m14;
    depths[index+i]=z;
    if(z<min)min=z;
    if(z>max)max=z;
  }
  range[0]=min;range[1]=max;
}

function countDepthBins(depths,count,min,invSpan,bins,offsets){
  offsets.fill(0);
  for(let i=0;i<count;i++){
    const t=(depths[i]-min)*invSpan;
    const bin=t>=0?(t<BUCKETS-1?t|0:BUCKETS-1):0;
    bins[i]=bin;offsets[bin]++;
  }
  for(let i=0,next=0;i<BUCKETS;i++){
    const size=offsets[i];offsets[i]=next;next+=size;
  }
}

function scatterOrder(bins,index,count,offsets,sorted,start,pose){
  for(let i=0;i<count;i++){
    const j=offsets[bins[index+i]]++<<1;
    sorted[j]=start+i;sorted[j+1]=pose;
  }
}

export class ObjectRenderer {
  constructor(gl,bench=null){
    this.bench=bench;
    this.gl=gl;this.halfFloat=HAS_F16&&bench?.shHalf!==false;this.antialiasedOverride=bench?.mip??null;this.nearClampRatio=bench?.nearClamp===true?0.35:0;this.assets=new Map();this.capacity=0;this.total=WIDTH;this.drawnFrames=0;
    this.atlasBytes=0;this.poseBufferBytes=0;this.peakGpuBytes=0;this.atlasRebuilds=0;this.lastAddAllMs=0;this.lastAddAllGetErrorMs=0;
    this.lastDrawStats={drawn:false,points:0,instanceCount:0,uniqueAssetCount:0,handCount:0,reusedSort:false,reuseFailReason:'none',sortMs:0,orderUploadMs:0,poseUploadMs:0,submitMs:0,depthRange:0,degenerateDepth:false};
    this.orderCapacity=0;this.lastSortCount=-1;this.lastSortHandCount=-1;this.lastSortInstances=[];this.lastSortDepthRows=new Float32Array(0);
    this.posesTexRows=0;this.posesData=new Float32Array(0);this.startsData=new Uint32Array(0);
    this.localMatScratch=new Float32Array(16);this.modelMatScratch=new Float32Array(16);this.mvScratch=new Float32Array(16);
    this.lastHandCount=0;this.lastHandJointLen=-1;this.lastHandJoints=new Float64Array(0);this.lastHandMask=new Uint8Array(0);this.lastHandColor=new Float64Array(3);
    this.handPositions=new Float32Array(WIDTH*4);this.handSizes=new Float32Array(WIDTH*4);this.handColors=new Float32Array(WIDTH*4);
    this.buckets=new Uint32Array(BUCKETS);this.depthRange=new Float64Array(2);
    this.wasmSort=null;this.wasmAssetPtrs=new Map();this.wasmMeta=new Uint32Array((MAX_INSTANCES+1)*8);this.wasmMetaF=new Float32Array(this.wasmMeta.buffer);
    this.disposed=false;
    createSortSimdAsync().then(s=>{if(!this.disposed&&s)this.wasmSort=s;}).catch(()=>{});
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
    this.uniforms=Object.fromEntries([...channels.map(([,name])=>name),'uObjectPoses','uObjectGrade','uProjection','uSize','uNearClamp','uSHStride','uAntialiased','uOpacity','uRevealProgress','uLensMode','uLensCenter','uLensNormal','uLensRadius','uLensClock','uSpreadProgress','uSpreadCenter','uSpreadUp','uSpreadRadius','uSpreadRipple','uSpreadPointPx','uFusionMode','uFusionOutputSdr','uWhiteBalance','uFusionExposure']
      .map(name=>[name,gl.getUniformLocation(this.program,name)]));
    this.atlas=[];this.poses=gl.createTexture();
    this.orderRing=Array.from({length:ORDER_RING_SIZE},()=>{
      const vao=gl.createVertexArray(),buffer=gl.createBuffer();
      gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
      for(let i=0;i<2;i++){
        gl.enableVertexAttribArray(i);gl.vertexAttribIPointer(i,1,gl.UNSIGNED_INT,8,i*4);gl.vertexAttribDivisor(i,1);
      }
      return {vao,buffer,capacity:0,first:0};
    });
    gl.bindVertexArray(null);
    this.orderRingIdx=0;
    this.vao=this.orderRing[0].vao;this.order=this.orderRing[0].buffer;
  }

  upload(texture,width,height,data,halfFloat=false){
    const gl=this.gl;
    resetUnpackState(gl);
    gl.bindTexture(gl.TEXTURE_2D,texture);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    if(halfFloat){
      const view=new Uint16Array(data.buffer,data.byteOffset,data.length);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA16F,width,height,0,gl.RGBA,gl.HALF_FLOAT,view);
    }else{
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,width,height,0,gl.RGBA,gl.FLOAT,data);
    }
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
    globalThis.__xrRecorder?.mark?.('obj-atlas-begin',{adding:pending.map(a=>a.id),totalSplats:total,hasSH,halfFloat:this.halfFloat},true);
    gl.activeTexture(gl.TEXTURE0);
    const addStart=performance.now();
    checkPendingError(gl);
    let nextAtlasBytes=0;
    try{
      for(const [field,,stride,allowHalf] of channels){
        if(field==='sh'&&!hasSH){
          const texture=gl.createTexture();if(!texture)throw new Error('无法分配高斯纹理');
          atlas.push(texture);this.upload(texture,1,1,new Float32Array(4),false);nextAtlasBytes+=16;
          continue;
        }
        const useHalf=this.halfFloat&&allowHalf;
        const height=Math.ceil(total*stride/(4*WIDTH));
        const data=useHalf?new Float16Array(WIDTH*height*4):new Float32Array(WIDTH*height*4);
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
        atlas.push(texture);this.upload(texture,WIDTH,height,data,useHalf);nextAtlasBytes+=WIDTH*height*(useHalf?8:16);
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
    resetUnpackState(gl);
    for(const [index,data] of [[0,this.handPositions],[2,this.handSizes],[3,this.handColors]]){
      gl.bindTexture(gl.TEXTURE_2D,this.atlas[index]);
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,count,1,gl.RGBA,gl.FLOAT,data);
    }
    return count;
  }

  syncHand(hand){
    if(!hand){
      const changed=this.lastHandCount!==0;
      this.lastHandCount=0;this.lastHandJointLen=-1;
      return {count:0,changed};
    }
    const {joints,color}=hand,len=joints?.length??0;
    let same=len===this.lastHandJointLen&&
      this.lastHandColor[0]===color[0]&&this.lastHandColor[1]===color[1]&&this.lastHandColor[2]===color[2];
    if(same){
      const mask=this.lastHandMask,cache=this.lastHandJoints;
      for(let i=0;i<len;i++){
        const j=joints[i];
        if(!j){if(mask[i]!==0){same=false;break;}}
        else{
          const b=i*3;
          if(mask[i]!==1||cache[b]!==j[0]||cache[b+1]!==j[1]||cache[b+2]!==j[2]){same=false;break;}
        }
      }
    }
    if(same)return {count:this.lastHandCount,changed:false};
    if(this.lastHandMask.length<len){
      this.lastHandMask=new Uint8Array(len);
      this.lastHandJoints=new Float64Array(len*3);
    }
    this.lastHandJointLen=len;
    this.lastHandColor[0]=color[0];this.lastHandColor[1]=color[1];this.lastHandColor[2]=color[2];
    for(let i=0;i<len;i++){
      const j=joints[i];
      if(!j){this.lastHandMask[i]=0;}
      else{
        this.lastHandMask[i]=1;
        const b=i*3;
        this.lastHandJoints[b]=j[0];this.lastHandJoints[b+1]=j[1];this.lastHandJoints[b+2]=j[2];
      }
    }
    const count=this.uploadHand(hand);
    this.lastHandCount=count;
    return {count,changed:true};
  }

  draw(projection,view,instances,hand=null,target=null,revealProgress=1,lens=null,spread=null,layer=null){
    const ds=this.lastDrawStats;
    ds.drawn=false;ds.points=0;ds.instanceCount=instances?.length??0;ds.uniqueAssetCount=this.assets.size;ds.handCount=0;
    ds.reusedSort=false;ds.reuseFailReason='none';ds.sortMs=0;ds.orderUploadMs=0;ds.poseUploadMs=0;ds.submitMs=0;ds.depthRange=0;ds.degenerateDepth=false;
    if(!instances.length&&(!hand||!this.atlas.length))return;
    const drawStart=performance.now();
    const gl=this.gl,u=this.uniforms;
    const handSync=hand&&this.bench?.handCache===false?{count:this.uploadHand(hand),changed:true}:this.syncHand(hand);
    const handCount=handSync.count,handChanged=handSync.changed;
    ds.handCount=handCount;
    let count=handCount;
    for(let k=0;k<instances.length;k++)count+=instances[k].asset.gaussians.count;
    if(count>this.capacity){
      this.capacity=count;this.depths=new Float32Array(count);this.sorted=new Uint32Array(count*2);this.bins=new Uint16Array(count);
      if(this.bench?.scatter===false)this.entries=new Uint32Array(count*2);
    }
    const poseCount=instances.length+(handCount>0?1:0);
    const posesFloats=poseCount*POSE_WIDTH*4;
    if(this.bench?.poseBuffers===false){
      this.posesData=new Float32Array(posesFloats);this.startsData=new Uint32Array(poseCount);
      this.localMatScratch=new Float32Array(16);this.modelMatScratch=new Float32Array(16);this.mvScratch=new Float32Array(16);
    }
    if(this.posesData.length<posesFloats)this.posesData=new Float32Array(posesFloats);
    if(this.startsData.length<poseCount)this.startsData=new Uint32Array(poseCount);
    const poses=this.posesData,starts=this.startsData;
    const viewer=layer?.viewer;
    if(viewer&&(!this.viewerRows||this.viewerRows.length<posesFloats))this.viewerRows=new Float32Array(posesFloats);
    const rows=viewer?this.viewerRows:poses;
    poses.fill(0,0,posesFloats);
    for(let k=0;k<poseCount;k++){
      const item=k<instances.length?instances[k]:null;
      const model=item?modelMatrixInto(item,this.localMatScratch,this.modelMatScratch):null;
      const modelView=item?mul4Into(view,model,this.mvScratch):view;
      const entry=item&&this.assets.get(item.asset);
      const offset=k*POSE_WIDTH*4;
      if(viewer){
        for(let j=0;j<16;j+=4){
          rows[offset+j+2]=model?viewer[2]*model[j]+viewer[6]*model[j+1]+viewer[10]*model[j+2]+viewer[14]*model[j+3]:viewer[j+2];
        }
      }
      starts[k]=entry?.start??0;
      const size=item?gaussianScale(item):1,invS2=-1/(size*size);
      const m12=modelView[12],m13=modelView[13],m14=modelView[14];
      poses.set(modelView,offset);
      poses[offset+16]=(modelView[0]*m12+modelView[1]*m13+modelView[2]*m14)*invS2;
      poses[offset+17]=(modelView[4]*m12+modelView[5]*m13+modelView[6]*m14)*invS2;
      poses[offset+18]=(modelView[8]*m12+modelView[9]*m13+modelView[10]*m14)*invS2;
      if(entry){
        // The sign controls reveal. The magnitude stores one plus the SH coefficient count.
        poses[offset+19]=(item.reveal===false?-1:1)*(1+(item.asset.gaussians.shCoeffs??15));
        if(item.reveal!==false)poses.set(entry.reveal,offset+20);
        else poses[offset+20]=item.opacity??1;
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
          poses[offset+24]=ux;poses[offset+25]=uy;poses[offset+26]=uz;poses[offset+27]=-(ux*vx+uy*vy+uz*vz);
          const col=clip.color;
          poses[offset+28]=col?col[0]:.25;poses[offset+29]=col?col[1]:.92;poses[offset+30]=col?col[2]:1.25;poses[offset+31]=clip.width??.022;
        }else{
          poses[offset+27]=1;
        }
      }
    }
    let reuseSort=!handChanged&&count>0&&count===this.lastSortCount&&handCount===this.lastSortHandCount&&instances.length===this.lastSortInstances.length;
    let reuseFailReason=reuseSort?'none':(handChanged?'hand':(this.lastSortCount<0?'cold':(count!==this.lastSortCount?'count-changed':'instance-count-changed')));
    if(reuseSort){
      const prev=this.lastSortDepthRows,checkTranslation=!!viewer||poseCount>1;
      for(let k=0;k<instances.length;k++){
        if(instances[k].asset!==this.lastSortInstances[k]){reuseSort=false;reuseFailReason='asset-changed';break;}
      }
      if(reuseSort){
        for(let k=0;k<poseCount;k++){
          const off=k*POSE_WIDTH*4,pk=k*4;
          if(Math.abs(rows[off+2]-prev[pk])>5e-4||
            Math.abs(rows[off+6]-prev[pk+1])>5e-4||
            Math.abs(rows[off+10]-prev[pk+2])>5e-4){reuseSort=false;reuseFailReason='direction-changed';break;}
          if(checkTranslation&&Math.abs(rows[off+14]-prev[pk+3])>5e-4){reuseSort=false;reuseFailReason='translation-changed';break;}
        }
      }
    }
    if(this.bench?.reuse===false){reuseSort=false;reuseFailReason='disabled';}
    ds.reusedSort=reuseSort;ds.reuseFailReason=reuseFailReason;
    if(!reuseSort){
      const sortStart=performance.now();
      const entries=this.entries;
      let uploadSlice=null;
      const useWasm=this.wasmSort&&!entries&&count>=64;
      if(useWasm){
        const meta=this.wasmMeta,metaF=this.wasmMetaF;
        let ok=true;
        for(let k=0;k<poseCount;k++){
          const base=k*8,off=k*POSE_WIDTH*4;
          const isHand=k>=instances.length;
          let posPtr=0,itemCount=handCount;
          if(!isHand){
            const asset=instances[k].asset;
            itemCount=asset.gaussians.count;
            posPtr=this.wasmAssetPtrs.get(asset)??0;
            if(!posPtr){
              posPtr=this.wasmSort.allocStaticPositions(asset.gaussians.position);
              if(!posPtr){ok=false;break;}
              this.wasmAssetPtrs.set(asset,posPtr);
            }
          }
          meta[base]=posPtr;meta[base+1]=itemCount;meta[base+2]=starts[k];meta[base+3]=k;
          metaF[base+4]=rows[off+2];metaF[base+5]=rows[off+6];metaF[base+6]=rows[off+10];metaF[base+7]=rows[off+14];
        }
        if(ok){
          const range=this.depthRange;
          uploadSlice=this.wasmSort.sortStaticPoses(meta,poseCount,count,this.buckets,range,handCount>0?this.handPositions:null,handCount);
          if(uploadSlice){
            const depthSpan=count>0?range[1]-range[0]:0;
            ds.depthRange=depthSpan;ds.degenerateDepth=count>0&&depthSpan<=1e-5;
            this.depthMin=range[0];this.invSpan=(BUCKETS-1)/Math.max(1e-5,depthSpan);
          }
        }
      }
      if(!uploadSlice){
        const depths=this.depths,bins=this.bins,sorted=this.sorted,offsets=this.buckets;
        const range=this.depthRange;
        range[0]=Infinity;range[1]=-Infinity;
        let index=0;
        for(let k=0;k<poseCount;k++){
          const points=k<instances.length?instances[k].asset.gaussians:null;
          const itemCount=points?points.count:handCount;
          projectDepths(points?points.position:this.handPositions,itemCount,rows,k*POSE_WIDTH*4,depths,index,range);
          if(entries){
            const start=starts[k];
            for(let i=0;i<itemCount;i++){const j=(index+i)*2;entries[j]=start+i;entries[j+1]=k;}
          }
          index+=itemCount;
        }
        const depthSpan=count>0?range[1]-range[0]:0;
        ds.depthRange=depthSpan;ds.degenerateDepth=count>0&&depthSpan<=1e-5;
        this.depthMin=range[0];this.invSpan=(BUCKETS-1)/Math.max(1e-5,depthSpan);
        countDepthBins(depths,count,this.depthMin,this.invSpan,bins,offsets);
        if(entries){
          for(let i=0;i<count;i++){
            const j=offsets[bins[i]]++<<1;
            sorted[j]=entries[i*2];sorted[j+1]=entries[i*2+1];
          }
        }else{
          index=0;
          for(let k=0;k<poseCount;k++){
            const itemCount=k<instances.length?instances[k].asset.gaussians.count:handCount;
            scatterOrder(bins,index,itemCount,offsets,sorted,starts[k],k);
            index+=itemCount;
          }
        }
        uploadSlice=sorted.subarray(0,count*2);
      }
      const orderStart=performance.now();
      ds.sortMs=orderStart-sortStart;
      if(layer){layer.sorts++;layer.sortMs+=ds.sortMs;}
      this.orderRingIdx=(this.orderRingIdx+1)%this.orderRing.length;
      const ringSlot=this.orderRing[this.orderRingIdx];
      this.vao=ringSlot.vao;this.order=ringSlot.buffer;
      const bytesNeeded=count*8;
      gl.bindBuffer(gl.ARRAY_BUFFER,ringSlot.buffer);
      if(bytesNeeded>ringSlot.capacity){
        gl.bufferData(gl.ARRAY_BUFFER,uploadSlice,gl.DYNAMIC_DRAW);
        this.orderCapacity+=bytesNeeded-ringSlot.capacity;
        ringSlot.capacity=bytesNeeded;
      }else{
        gl.bufferSubData(gl.ARRAY_BUFFER,0,uploadSlice);
      }
      ds.orderUploadMs=performance.now()-orderStart;
      this.lastSortCount=count;
      this.lastSortHandCount=handCount;
      this.lastSortInstances.length=instances.length;
      for(let k=0;k<instances.length;k++)this.lastSortInstances[k]=instances[k].asset;
      if(this.lastSortDepthRows.length<poseCount*4)this.lastSortDepthRows=new Float32Array(poseCount*4);
      for(let k=0;k<poseCount;k++){
        const off=k*POSE_WIDTH*4,pk=k*4;
        this.lastSortDepthRows[pk]=rows[off+2];
        this.lastSortDepthRows[pk+1]=rows[off+6];
        this.lastSortDepthRows[pk+2]=rows[off+10];
        this.lastSortDepthRows[pk+3]=rows[off+14];
      }
    }
    let first=0,length=count;
    if(viewer&&Number.isFinite(layer.depth)){
      // Bucket offsets now point just past each depth bin in the common order.
      const bin=Math.ceil((layer.depth-this.depthMin)*this.invSpan)-1;
      const split=bin<0?0:bin>=BUCKETS?count:this.buckets[bin];
      if(layer.behind)length=split;
      else{first=split;length=count-first;}
      if(!length)return;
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
    gl.activeTexture(gl.TEXTURE5);gl.bindSampler(5,null);
    resetUnpackState(gl);
    gl.bindTexture(gl.TEXTURE_2D,this.poses);
    if(this.bench?.poseUpload===false){
      this.upload(this.poses,POSE_WIDTH,poseCount,poses.subarray(0,posesFloats));
      this.poseBufferBytes=POSE_WIDTH*poseCount*16;
    }else if(poseCount>this.posesTexRows){
      this.posesTexRows=Math.max(poseCount,8);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,POSE_WIDTH,this.posesTexRows,0,gl.RGBA,gl.FLOAT,null);
      this.poseBufferBytes=POSE_WIDTH*this.posesTexRows*16;
    }
    if(this.bench?.poseUpload!==false)
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,POSE_WIDTH,poseCount,gl.RGBA,gl.FLOAT,poses.subarray(0,posesFloats));
    ds.poseUploadMs=performance.now()-poseStart;
    gl.uniform1i(u.uObjectPoses,5);gl.uniform1i(u.uSHStride,12);
    let anyAA=false;
    if(this.antialiasedOverride===null){for(let k=0;k<instances.length;k++)if(instances[k].asset.gaussians.antialiased){anyAA=true;break;}}
    gl.uniform1i(u.uAntialiased,(this.antialiasedOverride??anyAA)?1:0);
    gl.uniform1f(u.uNearClamp,this.nearClampRatio||0);
    gl.uniform1f(u.uOpacity,1);
    const grade=layer?.grade;
    gl.uniform4f(u.uObjectGrade,...(grade?.tint??[1,1,1]),grade?.exposure??1);
    const fusion=target?.fusion;
    if(u.uFusionMode!=null)gl.uniform1i(u.uFusionMode,fusion?.mode|0);
    if(u.uFusionOutputSdr!=null)gl.uniform1i(u.uFusionOutputSdr,fusion?.outputSdr?1:0);
    if(u.uWhiteBalance!=null)gl.uniform3fv(u.uWhiteBalance,fusion?.whiteBalance??[1,1,1]);
    if(u.uFusionExposure!=null)gl.uniform1f(u.uFusionExposure,fusion?.exposure??1);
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
    const ringSlot=this.orderRing[this.orderRingIdx];
    gl.bindVertexArray(ringSlot.vao);
    if(ringSlot.first!==first){
      gl.bindBuffer(gl.ARRAY_BUFFER,ringSlot.buffer);
      for(let i=0;i<2;i++)gl.vertexAttribIPointer(i,1,gl.UNSIGNED_INT,8,first*8+i*4);
      ringSlot.first=first;
    }
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,length);this.drawnFrames++;
    gl.bindVertexArray(null);gl.activeTexture(gl.TEXTURE0);gl.depthMask(true);gl.disable(gl.BLEND);gl.disable(gl.DEPTH_TEST);
    ds.drawn=true;ds.points=length;ds.submitMs=performance.now()-drawStart;
    const totalGpu=this.atlasBytes+this.poseBufferBytes+this.orderCapacity;
    if(totalGpu>this.peakGpuBytes)this.peakGpuBytes=totalGpu;
  }

  dispose(){
    this.disposed=true;
    this.wasmSort?.resetStatic?.();
    this.wasmAssetPtrs.clear();
    const gl=this.gl;
    for(const texture of [...this.atlas,this.poses])gl.deleteTexture(texture);
    for(const slot of this.orderRing){gl.deleteBuffer(slot.buffer);gl.deleteVertexArray(slot.vao);}
    gl.deleteProgram(this.program);
  }
}

export {MAX_INSTANCES};
