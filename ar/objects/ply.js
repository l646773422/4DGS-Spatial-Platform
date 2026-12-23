const SH_DC=.28209479177387814;

function pruneStaticModel(model){
  const {count,shCoeffs:coeffs,position:pos,rotation:rot,size:sz,color:col,sh}=model;
  if(count<=16)return model;
  const xs=[],ys=[],zs=[];
  const stride=Math.max(1,Math.ceil(count/8192));
  for(let i=0;i<count;i+=stride){
    const p4=i*4;
    if(pos[p4+3]<.15)continue;
    xs.push(pos[p4]);ys.push(pos[p4+1]);zs.push(pos[p4+2]);
  }
  if(xs.length<16)return model;
  xs.sort((a,b)=>a-b);ys.sort((a,b)=>a-b);zs.sort((a,b)=>a-b);
  const q=(arr,pct)=>arr[Math.floor((arr.length-1)*pct)];
  const span=Math.max(q(xs,.995)-q(xs,.005),q(ys,.995)-q(ys,.005),q(zs,.995)-q(zs,.005));
  if(!(span>1e-4))return model;
  const floaterLimit=span*.14,hardLimit=span*.30;
  const keep=new Uint8Array(count);
  let kept=0;
  for(let i=0,p4=0;i<count;i++,p4+=4){
    const alpha=pos[p4+3];
    if(!(alpha>=.012))continue;
    const ms=Math.max(sz[p4],sz[p4+1],sz[p4+2]);
    if(ms>hardLimit||(ms>floaterLimit&&alpha<.35))continue;
    keep[i]=1;kept++;
  }
  if(kept===count||kept===0)return model;
  const out={count:kept,shCoeffs:coeffs,antialiased:model.antialiased,
    position:new Float32Array(kept*4),rotation:new Float32Array(kept*4),
    size:new Float32Array(kept*4),color:new Float32Array(kept*4),
    sh:coeffs?new Float32Array(kept*48):new Float32Array(0)};
  for(let i=0,o=0;i<count;i++){
    if(!keep[i])continue;
    const s4=i*4,d4=o*4;
    out.position[d4]=pos[s4];out.position[d4+1]=pos[s4+1];out.position[d4+2]=pos[s4+2];out.position[d4+3]=pos[s4+3];
    out.rotation[d4]=rot[s4];out.rotation[d4+1]=rot[s4+1];out.rotation[d4+2]=rot[s4+2];out.rotation[d4+3]=rot[s4+3];
    out.size[d4]=sz[s4];out.size[d4+1]=sz[s4+1];out.size[d4+2]=sz[s4+2];out.size[d4+3]=sz[s4+3];
    out.color[d4]=col[s4];out.color[d4+1]=col[s4+1];out.color[d4+2]=col[s4+2];out.color[d4+3]=col[s4+3];
    if(coeffs)out.sh.set(sh.subarray(i*48,i*48+48),o*48);
    o++;
  }
  return out;
}

export function readPly(buffer,alignedFastPath=true,pruneFloaters=false){
  const data=new DataView(buffer);
  const scan=new TextDecoder().decode(buffer.slice(0,8192));
  const end=/end_header\r?\n/.exec(scan);
  if(!end||!scan.startsWith('ply')||!scan.includes('format binary_little_endian 1.0'))throw new Error('只支持小端二进制高斯 PLY');
  const header=scan.slice(0,end.index),vertex=/^element vertex (\d+)\r?$/m.exec(header);
  if(!vertex)throw new Error('PLY 缺少顶点');
  const fields=header.slice(vertex.index+vertex[0].length).split(/\n(?=element )/)[0].match(/property [^\n]+/g)||[];
  const props=fields.map(line=>/^property (?:float|float32) (\w+)\s*$/.exec(line)?.[1]);
  const start=end.index+end[0].length,count=Number(vertex[1]),stride=props.length*4;
  if(!count||props.includes(undefined)||new Set(props).size!==props.length||start+stride*count>buffer.byteLength)throw new Error('PLY 顶点格式或数据长度不正确');
  const offsets=new Map(props.map((name,i)=>[name,i*4]));
  const fieldsAt=names=>names.map(name=>{
    if(!offsets.has(name))throw new Error(`PLY 缺少 ${name}`);
    return offsets.get(name);
  });
  const [ox,oy,oz]=fieldsAt(['x','y','z']),[or0,or1,or2,or3]=fieldsAt(['rot_0','rot_1','rot_2','rot_3']);
  const [os0,os1,os2]=fieldsAt(['scale_0','scale_1','scale_2']),[oc0,oc1,oc2]=fieldsAt(['f_dc_0','f_dc_1','f_dc_2']);
  const oopa=fieldsAt(['opacity'])[0],rest=props.filter(name=>name.startsWith('f_rest_')).length;
  if(![0,9,24,45].includes(rest))throw new Error('PLY 球谐阶数不受支持');
  const shOffsets=Int32Array.from(fieldsAt(Array.from({length:rest},(_,i)=>`f_rest_${i}`)));
  const coeffs=rest/3;
  const antialiased=/^comment\s+antialias(?:ed)?(?:\s+(?:1|true))?\s*$/im.test(header);
  const model={count,shCoeffs:coeffs,antialiased,position:new Float32Array(count*4),rotation:new Float32Array(count*4),
    size:new Float32Array(count*4),color:new Float32Array(count*4),sh:coeffs?new Float32Array(count*48):new Float32Array(0)};
  const pos=model.position,rot=model.rotation,sz=model.size,col=model.color,shOut=model.sh;
  if(alignedFastPath&&start%4===0){
    const floats=new Float32Array(buffer,start,count*props.length),numProps=props.length;
    const fx=ox>>2,fy=oy>>2,fz=oz>>2,fr0=or0>>2,fr1=or1>>2,fr2=or2>>2,fr3=or3>>2;
    const fs0=os0>>2,fs1=os1>>2,fs2=os2>>2,fc0=oc0>>2,fc1=oc1>>2,fc2=oc2>>2,fopa=oopa>>2;
    const fsh=Int32Array.from(shOffsets,v=>v>>2);
    for(let i=0,row=0,p4=0,shBase=0;i<count;i++,row+=numProps,p4+=4,shBase+=48){
      const x=floats[row+fx],y=floats[row+fy],z=floats[row+fz];
      const q0=floats[row+fr0],q1=floats[row+fr1],q2=floats[row+fr2],q3=floats[row+fr3];
      const sx=Math.exp(floats[row+fs0]),sy=Math.exp(floats[row+fs1]),szv=Math.exp(floats[row+fs2]);
      const r=.5+SH_DC*floats[row+fc0],g=.5+SH_DC*floats[row+fc1],b=.5+SH_DC*floats[row+fc2];
      const alpha=1/(1+Math.exp(-floats[row+fopa]));
      const length=Math.hypot(q0,q1,q2,q3);
      if(!length||!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(z)||
        !Number.isFinite(sx)||!Number.isFinite(sy)||!Number.isFinite(szv)||
        !Number.isFinite(r)||!Number.isFinite(g)||!Number.isFinite(b)||
        !Number.isFinite(q0)||!Number.isFinite(q1)||!Number.isFinite(q2)||!Number.isFinite(q3)||!Number.isFinite(alpha)){
        throw new Error(`PLY 第 ${i+1} 个高斯含无效数据`);
      }
      const invLen=1/length;
      pos[p4]=x;pos[p4+1]=y;pos[p4+2]=z;pos[p4+3]=alpha;
      rot[p4]=q0*invLen;rot[p4+1]=q1*invLen;rot[p4+2]=q2*invLen;rot[p4+3]=q3*invLen;
      sz[p4]=sx;sz[p4+1]=sy;sz[p4+2]=szv;sz[p4+3]=0;
      col[p4]=r;col[p4+1]=g;col[p4+2]=b;col[p4+3]=0;
      for(let k=0;k<coeffs;k++){
        const v0=floats[row+fsh[k]],v1=floats[row+fsh[coeffs+k]],v2=floats[row+fsh[coeffs*2+k]];
        if(!Number.isFinite(v0)||!Number.isFinite(v1)||!Number.isFinite(v2))throw new Error(`PLY 第 ${i+1} 个高斯含无效数据`);
        const dst=shBase+k*3;
        shOut[dst]=v0;shOut[dst+1]=v1;shOut[dst+2]=v2;
      }
    }
    return pruneFloaters?pruneStaticModel(model):model;
  }
  for(let i=0;i<count;i++){
    const row=start+i*stride,p4=i*4;
    const x=data.getFloat32(row+ox,true),y=data.getFloat32(row+oy,true),z=data.getFloat32(row+oz,true);
    const q0=data.getFloat32(row+or0,true),q1=data.getFloat32(row+or1,true),q2=data.getFloat32(row+or2,true),q3=data.getFloat32(row+or3,true);
    const sx=Math.exp(data.getFloat32(row+os0,true)),sy=Math.exp(data.getFloat32(row+os1,true)),szv=Math.exp(data.getFloat32(row+os2,true));
    const r=.5+SH_DC*data.getFloat32(row+oc0,true),g=.5+SH_DC*data.getFloat32(row+oc1,true),b=.5+SH_DC*data.getFloat32(row+oc2,true);
    const alpha=1/(1+Math.exp(-data.getFloat32(row+oopa,true)));
    const length=Math.hypot(q0,q1,q2,q3);
    if(!length||!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(z)||
      !Number.isFinite(sx)||!Number.isFinite(sy)||!Number.isFinite(szv)||
      !Number.isFinite(r)||!Number.isFinite(g)||!Number.isFinite(b)||
      !Number.isFinite(q0)||!Number.isFinite(q1)||!Number.isFinite(q2)||!Number.isFinite(q3)||!Number.isFinite(alpha)){
      throw new Error(`PLY 第 ${i+1} 个高斯含无效数据`);
    }
    const invLen=1/length;
    pos[p4]=x;pos[p4+1]=y;pos[p4+2]=z;pos[p4+3]=alpha;
    rot[p4]=q0*invLen;rot[p4+1]=q1*invLen;rot[p4+2]=q2*invLen;rot[p4+3]=q3*invLen;
    sz[p4]=sx;sz[p4+1]=sy;sz[p4+2]=szv;sz[p4+3]=0;
    col[p4]=r;col[p4+1]=g;col[p4+2]=b;col[p4+3]=0;
    const shBase=i*48;
    for(let k=0;k<coeffs;k++){
      const v0=data.getFloat32(row+shOffsets[k],true);
      const v1=data.getFloat32(row+shOffsets[coeffs+k],true);
      const v2=data.getFloat32(row+shOffsets[coeffs*2+k],true);
      if(!Number.isFinite(v0)||!Number.isFinite(v1)||!Number.isFinite(v2))throw new Error(`PLY 第 ${i+1} 个高斯含无效数据`);
      const dst=shBase+k*3;
      shOut[dst]=v0;shOut[dst+1]=v1;shOut[dst+2]=v2;
    }
  }
  return pruneFloaters?pruneStaticModel(model):model;
}

export function readObj(source){
  const vertices=[],triangles=[];
  for(const line of source.split(/\r?\n/)){
    const [kind,...fields]=line.trim().split(/\s+/);
    if(kind==='v'){
      const p=fields.slice(0,3).map(Number);
      if(p.length!==3||!p.every(Number.isFinite))throw new Error('OBJ 顶点无效');
      vertices.push(...p);
    }
    if(kind==='f'){
      const corners=fields.map(field=>parseInt(field.split('/')[0],10));
      if(corners.length!==3||corners.some(i=>!Number.isInteger(i)||i<1||i>vertices.length/3))throw new Error('OBJ 三角面索引无效');
      triangles.push(...corners.map(i=>i-1));
    }
  }
  if(!vertices.length||!triangles.length)throw new Error('OBJ 缺少网格');
  return {vertices:new Float32Array(vertices),triangles:new Uint32Array(triangles)};
}
