import * as T from '../../../vendor/three/build/three.module.min.js';

// One indexed part list per type. Duplicate scene instances only add a pose,
// colour, opacity and clock parameters to the shared instanced geometry.
export function widgetGeometry(type){
 const pos=[],normal=[],uv=[],style=[],index=[];
 function part(g,kind,x=0,y=0,z=0,phase=0){
  const base=pos.length/3;
  g.translate(x,y,z);
  pos.push(...g.attributes.position.array);normal.push(...g.attributes.normal.array);uv.push(...g.attributes.uv.array);
  for(let i=0;i<g.attributes.position.count;i++)style.push(kind,phase);
  if(g.index)for(const id of g.index.array)index.push(base+id);
  else for(let i=0;i<g.attributes.position.count;i++)index.push(base+i);
  g.dispose();
 }
 function box(w,h,d,x,y,z,k=0){part(new T.BoxGeometry(w,h,d),k,x,y,z);}
 function cord(a,b,width,k){
  const p=new T.Vector3(...a),q=new T.Vector3(...b),mid=p.clone().lerp(q,.5);
  const v=q.sub(p),length=v.length();
  const g=new T.CylinderGeometry(width,width,length,4,1,true);
  g.applyQuaternion(new T.Quaternion().setFromUnitVectors(new T.Vector3(0,1,0),v.normalize()));
  part(g,k,mid.x,mid.y,mid.z);
 }
 if(type==='scoreboard'){
  box(1.53,.716,.093,0,0,0);
  part(new T.PlaneGeometry(1.5,.69),3,0,0,.05);
 }else if(type==='halo-ring'){
  part(new T.PlaneGeometry(2.2,2.2),4);
 }else if(type==='basketball-hoop'){
  part(new T.PlaneGeometry(1.38,.86),7);
  for(const side of [-1,1]){
   box(.031,.9,.036,side*.697,0,0,2);
   box(1.41,.032,.036,0,side*.439,0,2);
  }
  box(.162,.12,.135,0,-.311,.067,1);
  part(new T.TorusGeometry(.236,.019,6,32).rotateX(Math.PI/2),2,0,-.321,.36);
  for(let i=0;i<10;i++){
   const a=i*.2*Math.PI;
   for(const d of [-1,1])cord([.236*Math.cos(a),-.321,.36+.236*Math.sin(a)],
    [.133*Math.cos(a+d*.51),-.66,.36+.133*Math.sin(a+d*.51)],.0055,1);
  }
 }else if(type==='balloon-cluster'){
  for(let i=0;i<5;i++){
   const a=i*Math.PI*.5,x=i?.29*Math.sin(a):0,z=i?.27*Math.cos(a):0;
   const y=i?1.18+.18*(i%2):1.67;
   part(new T.SphereGeometry(.217,10,7).scale(.92,1.21,.96),5,x,y,z,i);
   part(new T.ConeGeometry(.034,.066,5),5,x,y-.276,z,i);
   cord([.03*x,.04,.03*z],[x,y-.267,z],.0046,1);
  }
  part(new T.CylinderGeometry(.057,.133,.084,10),0,0,.043,0);
 }else if(type==='crystal-shards'){
  for(let i=0;i<7;i++){
   const height=i===0?1.37:.42+.48*(.5+.5*Math.cos(i*2.44));
   const a=i*Math.PI/3;
   const g=new T.OctahedronGeometry(1).scale(.18,height*.56,.16).rotateZ(i?.39:0).rotateY(a);
   part(g,6,i?-.37*Math.cos(a):0,height*.5,i?.37*Math.sin(a):0,i);
  }
 }else if(type==='top-light-rig'){
  box(2.16,.055,.09,0,.18,0);
  for(let i=0;i<4;i++){
   const x=(i-1.5)*.527;
   box(.036,.15,.036,x,.116,0,1);
   part(new T.CylinderGeometry(.118,.16,.27,14).rotateX(-.92),0,x,0,0);
   part(new T.CircleGeometry(.136,14).rotateX(.65),8,x,-.088,.112,i);
   part(new T.PlaneGeometry(.49,.49),9,x,-.116,.22,i);
  }
 }else throw Error('Unknown widget '+type);
 const geometry=new T.InstancedBufferGeometry();
 for(const [name,data,n] of [['position',pos,3],['normal',normal,3],['uv',uv,2],['style',style,2]])
  geometry.setAttribute(name,new T.Float32BufferAttribute(data,n));
 geometry.setIndex(index);
 return geometry;
}
