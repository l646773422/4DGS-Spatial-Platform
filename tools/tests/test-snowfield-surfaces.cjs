'use strict';
const assert=require('node:assert/strict');
const {stageGeometry,triangles}=require('./stage-geometry.cjs');

async function test(){
 const T=await import('../../ar/vendor/three/build/three.module.min.js');
 const {drifts}=await import('../../ar/xr/objects/stage/snow-ice.js');
 const {reconstruction}=await import('../../ar/xr/objects/stage/reconstruction.js');
 const {scene}=await stageGeometry('snowfield-sunrise');
 const mesh=scene.getObjectByName('Drifts'),{geometry}=mesh;
 const {index,groups}=geometry;
 function faces(){
  const list=[];
  for(let i=0;i<index.count;i+=3)list.push(index.getX(i)+','+index.getX(i+1)+','+index.getX(i+2));
  return list.sort();
 }
 const original=faces(),base=new T.ShaderMaterial({uniforms:{clock:{value:0}}});
 const materials=drifts.partition(mesh,base);
 assert.equal(materials[0],base);
 assert.equal(materials[1].uniforms,base.uniforms);
 assert.equal(materials[1].defines.PURE_DRIFT,1);
 assert.equal(base.defines.PURE_DRIFT,undefined);
 assert.deepEqual(faces(),original,'Preserve every oriented triangle exactly once');
 assert.equal(groups.length,2);
 const [bank,dry]=groups;
 assert.deepEqual(bank,{start:0,count:dry.start,materialIndex:0});
 assert.deepEqual(dry,{start:bank.count,count:index.count-bank.count,materialIndex:1});
 assert.ok(dry.count>.75*index.count&&bank.count>0&&bank.count%3===0);
 triangles(mesh,(a,b,c,i)=>{
  if(i<dry.start)return;
  // A whole triangle must lie beyond the widest possible channel.
  const verts=[a,b,c];
  assert.ok(verts.every(p=>p.z>=-2.3)||[-1,1].some(sign=>verts.every(p=>
   sign*(p.x-.174*p.z)-.23>=2.54-.152*p.z)),'Possible ice in dry triangle '+i/3);
 });
 mesh.material=materials;
 const wave=reconstruction(mesh,{value:new T.Matrix4()},[.38,0,0],0,0xffce90);
 wave(.5);
 assert.equal(mesh.material.defines.PURE_DRIFT,undefined);
 assert.equal(mesh.material.uniforms,base.uniforms);
 wave(1);
 assert.equal(mesh.material,materials);
 assert.equal(mesh.visible,true);
 wave(0);
 assert.equal(mesh.material,materials);
 assert.equal(mesh.visible,false);
 console.log('PASS snowfield surfaces',original.length,'triangles,',dry.count/3,'dry,',bank.count/3,'mixed');
}
test().catch(e=>{console.error(e);process.exitCode=1;});
