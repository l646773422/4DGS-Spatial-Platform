import {readPly,readObj} from './ply.js';
import {readCachedBytes,writeCachedBytes} from '../asset-cache.js';

const catalogUrl=new URL('../content/objects/catalog.json',import.meta.url);
const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
const vector=(value,length)=>Array.isArray(value)&&value.length===length&&value.every(Number.isFinite);

export async function loadCatalog(signal){
  const response=await fetch(catalogUrl,{signal});
  if(!response.ok)throw new Error(`catalog.json · HTTP ${response.status}`);
  const catalog=await response.json();
  if(catalog.schemaVersion!==1||!Array.isArray(catalog.items)||!catalog.items.length)throw new Error('静态物品清单格式无效');
  const ids=new Set();
  for(const item of catalog.items){
    if(!/^[a-z0-9_-]+$/.test(item.id)||ids.has(item.id)||typeof item.name!=='string'||!item.name||
      ![item.size,item.scale].every(v=>Number.isFinite(v)&&v>0)||!['sourceRight','sourceUp','sourceFront','pivot'].every(key=>vector(item[key],3)))throw new Error('静态物品校准无效');
    for(const key of ['ply','obj','physics','collider']){
      const file=item.resources?.[key];
      if(!/^[a-z0-9_-]+\/[a-z0-9_.-]+\.(ply|obj|json)$/i.test(file?.path)||!/^[a-f0-9]{64}$/.test(file?.sha256))throw new Error(`${item.name} 的 ${key} 路径或摘要无效`);
    }
    ids.add(item.id);
  }
  return catalog.items;
}

async function readResource({path,sha256},parse,signal){
  try{
    const url=new URL(path,catalogUrl);url.searchParams.set('v',sha256);
    const cached=await readCachedBytes(url.href);
    signal?.throwIfAborted();
    if(cached&&cached.byteLength>0)return parse(cached);
    const response=await fetch(url,{signal,cache:'force-cache'});
    if(!response.ok)throw new Error(`HTTP ${response.status}`);
    const bytes=await response.arrayBuffer();
    if(await digest(bytes)!==sha256)throw new Error('SHA-256 摘要不符');
    signal?.throwIfAborted();
    writeCachedBytes(url.href,bytes);
    return parse(bytes);
  }catch(error){if(signal?.aborted)throw signal.reason;throw new Error(`${path} · ${error.message}`);}
}

export function loadGaussianPly(resource,signal){return readResource(resource,readPly,signal);}

export async function loadObject(item,signal){
  const read=(name,parse)=>readResource(item.resources[name],parse,signal);
  const [gaussians,collider]=await Promise.all([
    loadGaussianPly(item.resources.ply,signal),
    read('collider',bytes=>{
      const c=JSON.parse(new TextDecoder().decode(bytes));
      if(!Number.isFinite(c.mass)||c.mass<=0||!vector(c.com,3)||!vector(c.inertia,3)||c.inertia.some(v=>v<=0)||
        !vector(c.inertiaFrame,4)||!Array.isArray(c.hulls)||!c.hulls.length||!c.hulls.every(h=>h.length>=12&&h.length%3===0&&vector(h,h.length)))throw new Error('碰撞体格式无效');
      return c;
    }),
    read('obj',bytes=>{readObj(new TextDecoder().decode(bytes));})
  ]);
  return {...item,gaussians,collider};
}

export function demoObject(kind){
  const ball=kind==='ball',cup=kind==='cup',r=ball?.035:.038,mass=.085,halfHeight=cup?.047:r;
  const points=[],corners=[],hulls=[];
  for(const x of [-r,r])for(const y of [-r,r])for(const z of [-r,r])corners.push(x,y,z);
  if(cup){
    const inner=r-.006,base=-halfHeight+.007,at=(radius,y,a)=>[radius*Math.cos(a),y,radius*Math.sin(a)];
    for(let i=0;i<56;i++){
      const a=i*2*Math.PI/56;
      for(let j=0;j<=20;j++)points.push(at(r,-halfHeight+2*halfHeight*j/20,a),at(inner,base+(halfHeight-base)*j/20,a));
      points.push(at((r+inner)/2,halfHeight,a));
      for(let j=0;j<8;j++)points.push(at(r*j/8,-halfHeight,a),at(inner*j/8,base,a));
    }
    const bottom=[];
    for(let i=0;i<16;i++){
      const a=i*Math.PI/8,b=(i+1)*Math.PI/8,wall=[];
      for(const y of [-halfHeight,base])bottom.push(...at(r,y,a));
      for(const y of [base,halfHeight])for(const radius of [inner,r])for(const angle of [a,b])wall.push(...at(radius,y,angle));
      hulls.push(wall);
    }
    hulls.push(bottom);
  }else if(ball){
    for(let i=0;i<720;i++){
      const y=1-2*(i+.5)/720,a=i*Math.PI*(3-Math.sqrt(5)),s=Math.sqrt(1-y*y);
      points.push([r*s*Math.cos(a),r*y,r*s*Math.sin(a)]);
    }
  }else for(let axis=0;axis<3;axis++)for(const side of [-1,1]){
    for(let i=0;i<=12;i++)for(let j=0;j<=12;j++){
      const p=[0,0,0];p[axis]=r*side;p[(axis+1)%3]=r*(i/6-1);p[(axis+2)%3]=r*(j/6-1);points.push(p);
    }
  }
  const count=points.length,data=fn=>Float32Array.from(points.flatMap(fn));
  const radius=cup?.0027:ball?.0033:.0038;
  const cupColor=([x,y,z])=>{
    if(y>halfHeight-.001)return [.61,.65,1,0];
    return Math.hypot(x,z)<r-.003?[.16,.16,.40,0]:[.34,.29+.20*y/halfHeight,.98,0];
  };
  const gaussians={count,shCoeffs:0,position:data(p=>[...p,.91]),rotation:data(()=>[1,0,0,0]),
    size:data(()=>[radius,radius,radius,0]),
    color:data(p=>cup?cupColor(p):ball?[.99,.43+.15*p[1]/r,.13,0]:[.112,.65+.16*p[1]/r,.84,0]),sh:new Float32Array(count*48)};
  const com=cup?[0,-.009,0]:[0,0,0],inertia=(cup?[.8,.85,.8]:[1,1,1].map(()=>ball?.4:2/3)).map(v=>v*mass*r*r);
  return {id:kind,name:cup?'测试杯':ball?'对照球':'方块',size:halfHeight*2,scale:1,pivot:[0,0,0],sourceRight:[1,0,0],sourceUp:[0,1,0],sourceFront:[0,0,1],
    gaussians,primitive:ball?{radius:r}:null,collider:{hulls:cup?hulls:[corners],mass,com,inertia,inertiaFrame:[0,0,0,1]}};
}
