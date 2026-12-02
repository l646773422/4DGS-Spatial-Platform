const SH_DC=.28209479177387814;

export function readPly(buffer){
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
  const position=fieldsAt(['x','y','z']),rotation=fieldsAt(['rot_0','rot_1','rot_2','rot_3']);
  const size=fieldsAt(['scale_0','scale_1','scale_2']),color=fieldsAt(['f_dc_0','f_dc_1','f_dc_2']);
  const opacity=fieldsAt(['opacity'])[0],rest=props.filter(name=>name.startsWith('f_rest_')).length;
  if(![0,9,24,45].includes(rest))throw new Error('PLY 球谐阶数不受支持');
  const sh=fieldsAt(Array.from({length:rest},(_,i)=>`f_rest_${i}`));
  const coeffs=rest/3;
  const model={count,shCoeffs:coeffs,position:new Float32Array(count*4),rotation:new Float32Array(count*4),
    size:new Float32Array(count*4),color:new Float32Array(count*4),sh:new Float32Array(count*48)};
  for(let i=0;i<count;i++){
    const row=start+i*stride,read=offset=>data.getFloat32(row+offset,true);
    const alpha=1/(1+Math.exp(-read(opacity)));
    const q=rotation.map(read),length=Math.hypot(...q);
    const p=position.map(read),s=size.map(offset=>Math.exp(read(offset))),rgb=color.map(offset=>.5+SH_DC*read(offset));
    const coefficients=sh.map(read);
    if(!length||![...p,...s,...rgb,...q,...coefficients,alpha].every(Number.isFinite))throw new Error(`PLY 第 ${i+1} 个高斯含无效数据`);
    model.position.set([...p,alpha],i*4);
    model.rotation.set(q.map(v=>v/length),i*4);
    model.size.set([...s,0],i*4);
    model.color.set([...rgb,0],i*4);
    for(let k=0;k<coeffs;k++)for(let channel=0;channel<3;channel++)model.sh[i*48+k*3+channel]=coefficients[channel*coeffs+k];
  }
  return model;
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
