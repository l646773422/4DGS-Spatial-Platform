'use strict';
const assert=require('node:assert/strict');
const {stageGeometry,triangles}=require('./stage-geometry.cjs');

(async()=>{
 const T=await import('../../ar/vendor/three/build/three.module.min.js');
 const {lampCandidates,smokeAt,frescoZones}=await import('../../ar/xr/objects/stage/grotto-detail.js');
 const {paintedSilk}=await import('../../ar/xr/objects/stage/painted-silk.js');
 const {scene,animations}=await stageGeometry('dunhuang-grotto');
 const lamps=scene.userData.lamps,wick=lamps.map(v=>new T.Vector3(...v));
 const nodes=new Map(),errors=[],point=new T.Vector3(),triangle=new T.Triangle();
 const root=new T.Group();root.add(scene);
 root.position.set(-1.29,.31,4.5);root.rotation.y=.48;root.updateMatrixWorld(true);
 const inverse=root.matrixWorld.clone().invert();
 scene.traverse(o=>{if(o.isMesh)nodes.set(o,lampCandidates(o,inverse,lamps));});
 assert.equal(nodes.size,17);
 assert.equal([...nodes.values()].reduce((n,v)=>n+12-v.indices.length,0),72);
 const mixer=new T.AnimationMixer(scene);
 mixer.clipAction(animations[0]).play();
 root.position.setScalar(0);root.rotation.y=0;
 const local=new T.Vector3();
 let checks=0,maximum=0;
 for(const t of [0,7,25,45,77,89]){
  mixer.setTime(t);root.updateMatrixWorld(true);
  for(const [mesh,{indices,box,smoke}] of nodes){
   if(t&&mesh.parent.name!=='Bearing')continue;
   const table=smoke&&frescoZones(lamps,indices);
   if(smoke)assert.equal(smoke.length,2280);
   const index=mesh.geometry.index;
   triangles(mesh,(a,b,c,k)=>{
    triangle.set(a,b,c);
    for(const v of [a,b,c])assert.ok(box.distanceToPoint(v)<1e-6);
    for(const [i,lamp] of wick.entries()){
     if(triangle.closestPointToPoint(lamp,point).distanceToSquared(lamp)<=10.32)
      assert.ok(indices.includes(i),mesh.name+' omitted lamp '+i);
     checks++;
    }
    if(!smoke)return;
    const center=triangle.getMidpoint(local);
    const values=[0,1,2].map(j=>smoke[index?index.getX(k+j):k+j]);
    errors.push(Math.abs(smokeAt(center,lamps)-(values[0]+values[1]+values[2])/3));
    for(const p of [a,b,c,center]){
     const slab=Math.max(0,Math.min(7,Math.floor(p.z/1.5)+4));
     const start=(2*slab+Number(p.x>=0))*12;
     const list=Array.from(table.subarray(start,start+12)).filter(i=>i>=0);
     maximum=Math.max(maximum,list.length);
     const lit=i=>wick[i].distanceToSquared(p)<=10.32;
     assert.deepEqual(list.filter(lit),indices.filter(lit),'zone changed contributions or order');
    }
   });
  }
 }
 assert.ok(maximum>4);
 const all=lamps.map((_,i)=>i),zones=frescoZones(lamps,all);
 for(const x of [-1e-6,0,1e-6])for(let z=-7.5;z<=7.5;z+=1.5)for(const dz of [-.0001,0,.0001]){
  const start=12*(2*T.MathUtils.clamp(Math.floor((z+dz)/1.5)+4,0,7)+Number(x>=0));
  const subset=zones.subarray(start,start+12);
  for(const [i,lamp] of wick.entries())if(Math.hypot(x-lamp.x,z+dz-lamp.z)**2<=10.32)assert.ok(subset.includes(i));
 }
 errors.sort((a,b)=>a-b);
 const p95=errors[Math.floor(errors.length*.95)],max=errors.at(-1);
 assert.equal(errors.length,3976);
 assert.ok(p95<.016&&max<.04);
 const abort=new AbortController();
 const cancel=paintedSilk(abort.signal);
 setTimeout(()=>abort.abort(),1);
 await assert.rejects(cancel,{name:'AbortError'});
 const build=()=>paintedSilk(new AbortController().signal);
 const tile=await build(),again=await build();
 assert.equal(tile.colorSpace,T.NoColorSpace);
 assert.equal(tile.minFilter,T.LinearMipmapLinearFilter);
 assert.equal(tile.wrapT,T.RepeatWrapping);assert.equal(tile.wrapS,T.RepeatWrapping);
 assert.equal(tile.generateMipmaps,false);assert.equal(tile.mipmaps.length,10);
 assert.equal(tile.mipmaps.reduce((n,m)=>n+m.data.byteLength,0),1398100);
 assert.deepEqual(tile.mipmaps,again.mipmaps);
 const data=tile.image.data;
 let delta=0;
 for(let y=0;y<512;y++)for(let x=0;x<512;x++){
  const i=4*(y*512+x),j=4*((y^256)*512+(x^256));
  for(let c=0;c<3;c++){
   assert.equal(data[i+c],data[j+c]);
   if(!x)delta=Math.max(delta,Math.abs(data[i+c]-data[i+511*4+c]));
   if(!y)delta=Math.max(delta,Math.abs(data[i+c]-data[i+511*512*4+c]));
  }
 }
 assert.ok(delta<5,'seam '+delta);
 tile.dispose();again.dispose();
 console.log(JSON.stringify({nodes:nodes.size,checks,maximum,smoke:{p95,max},seam:delta}));
})().catch(e=>{console.error(e);process.exitCode=1;});
