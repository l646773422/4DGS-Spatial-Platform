'use strict';
const assert=require('node:assert/strict');
const {stageGeometry,triangles}=require('./stage-geometry.cjs');

function lake(T,mesh,deck,reconstruction){
 const scan=mesh.geometry,plane=deck.steadyGeometry(mesh);
 assert.equal(scan.index.count,7920*3);
 assert.equal(plane.index.count,176*3);
 for(const key of Object.keys(scan.attributes))assert.equal(plane.attributes[key],scan.attributes[key]);
 const {position,uv,uv1}=plane.attributes;
 const read=i=>new T.Vector3().fromBufferAttribute(position,i).applyMatrix4(mesh.matrixWorld);
 const triangles=[];
 function boundary(geometry){
  const edges=new Set();
  for(let i=0;i<geometry.index.count;i+=3){
   const ids=[0,1,2].map(j=>geometry.index.getX(i+j));
   const tri=new T.Triangle(...ids.map(read));
   assert.ok(tri.getNormal(new T.Vector3()).y>.99999);
   if(geometry===plane)triangles.push({tri,ids});
   for(let k=0;k<3;k++){
    const a=ids[k],b=ids[(k+1)%3];
    if(!edges.delete(b+','+a))edges.add(a+','+b);
   }
  }
  return edges;
 }
 assert.deepEqual(boundary(plane),boundary(scan),'Identical oriented shoreline');
 const weights=new T.Vector3();
 let tileError=0,lightError=0;
 for(let i=0;i<position.count;i++){
  const p=read(i);
  const {ids}=triangles.find(({tri})=>{
   tri.getBarycoord(p,weights);
   return Math.min(weights.x,weights.y,weights.z)>-1e-7;
  });
  function delta(chart){
   const [a,b,c]=ids;
   const error=get=>Math.abs(get(i)-weights.x*get(a)-weights.y*get(b)-weights.z*get(c));
   return Math.max(error(chart.getX.bind(chart)),error(chart.getY.bind(chart)));
  }
  tileError=Math.max(tileError,delta(uv));
  lightError=Math.max(lightError,delta(uv1));
 }
 assert.ok(tileError<.0005&&lightError<.00004,'UV change '+tileError+' / '+lightError);
 mesh.material=new T.ShaderMaterial();
 const wave=reconstruction(mesh,{value:new T.Matrix4()},[.38,0,0],0,0xffce90,false,plane);
 assert.equal(mesh.geometry,plane);
 for(const t of [.5,1,.25,0]){wave(t);assert.equal(mesh.geometry,t===1||t===0?plane:scan);}
 console.log('PASS planar lake, UV changes',tileError,lightError);
}

function solarBounds(T,scene,fillCrest){
 const bytes=Buffer.from(scene.userData.rings,'base64');
 const profile=new Uint16Array(bytes.buffer,bytes.byteOffset,bytes.length/2);
 // Bound both interpolation footprints. Ridge LUT knots are 44/2047 m
 // apart. Each height in turn reads two adjacent skyline samples.
 for(const [i,r] of [46,90,180].entries()){
  const limit=Math.asin((7+44/2047)/r)+2*Math.PI/2048;
  let h=0;
  for(let j=0;j<2048;j++){
   const az=((j+.5)/2048-.5)*Math.PI*2;
   if(Math.abs(az+Math.PI/18)<limit)h=Math.max(h,T.DataUtils.fromHalfFloat(profile[2048*i+j]));
  }
  // 1 cm covers height requantisation. The closest possible hit is r-7.
  assert.ok(Math.atan2(h+.35+.01,r-7)+.00466<.067,'Clearance at '+r+'m');
 }
 const base=3*2048;
 assert.ok(profile.slice(base).every(h=>h===0),'Spare crest row');
 fillCrest(profile);
 let error=0;
 for(let k=0;k<2048*16;k++){
  const f=k/16,i=Math.floor(f),u=f-i;
  const a=((f+.5)/2048-.5)*Math.PI*2,x=2.49*Math.sin(a),z=-2.49*Math.cos(a);
  const groove=Math.abs(x-.1736*z+.23*Math.sin(2*z));
  const wedge=T.MathUtils.smoothstep(-z,2.25,3.05)*(1-T.MathUtils.smoothstep(groove,1.78-.11*z,2.75-.21*z));
  const height=(.048+.019*Math.sin(17*a)+.013*Math.cos(11*a))*(.76+.33*Math.sin(8*a))*(1-wedge);
  const sampled=(1-u)*T.DataUtils.fromHalfFloat(profile[base+i])+u*T.DataUtils.fromHalfFloat(profile[base+(i+1)%2048]);
  error=Math.max(error,Math.abs(height-sampled));
 }
 assert.ok(error<.00008,'Crest error in metres '+error);
 console.log('PASS sunrise clearance and crest, max height error (m)',error);
}

function air(T,snowAir){
 const wake=new T.Vector4();
 const layers={back:new T.Group(),front:new T.Group(),uniforms:{
  theatreCues:{value:new T.Vector4(1,1,1,1)},uFootWake:{value:wake}
 }};
 const update=snowAir(layers);
 for(const [solarAge,power] of [[2,0],[5,.005],[6.1,.8],[7.2,0],[9,.5],[2,0]]){
  wake.w=power;
  update({solarAge});
  for(const side of ['front','back']){
   const find=name=>layers[side].getObjectByName(name+' · '+side);
   assert.equal(find('Sun shaft'),undefined);
   assert.equal(find('Ice dust').visible,power>.005);
   assert.equal(find('Spindrift').geometry.instanceCount,64);
   assert.equal(find('Diamond dust'),undefined);
  }
 }
}

async function test(){
 const T=await import('../../ar/vendor/three/build/three.module.min.js');
 const {snowAir}=await import('../../ar/xr/objects/stage/snow-air.js');
 air(T,snowAir);
 const {drifts,deck}=await import('../../ar/xr/objects/stage/snow-ice.js');
 const {fillCrest}=await import('../../ar/xr/objects/stage/snow-bake.js');
 const {reconstruction}=await import('../../ar/xr/objects/stage/reconstruction.js');
 const {scene}=await stageGeometry('snowfield-sunrise');
 solarBounds(T,scene,fillCrest);
 lake(T,scene.getObjectByName('Deck'),deck,reconstruction);
 assert.equal(drifts.partition,undefined,'Drifts is now a single pure-snowfield shader without ice channel');
 console.log('PASS snowfield surfaces (pure snowfield drifts, clean ice deck, 64 spindrift, no sun shaft)');
}
test().catch(e=>{console.error(e);process.exitCode=1;});
