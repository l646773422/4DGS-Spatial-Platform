'use strict';
const path=require('node:path');
const {readFileSync}=require('node:fs');
const stages=path.resolve(__dirname,'../../ar/content/stages');

// Decode the shipped positions, indices, hierarchy and animation using the
// runtime's loaders. Only omit material references from the in-memory JSON,
// so numeric tests don't need a GL context or a Basis transcoder.
async function stageGeometry(id){
 const {GLTFLoader}=await import('../../ar/vendor/three/examples/jsm/loaders/GLTFLoader.js');
 const {MeshoptDecoder}=await import('../../ar/vendor/three/examples/jsm/libs/meshopt_decoder.module.js');
 const entry=require(path.join(stages,'catalog.json')).items.find(s=>s.id===id);
 const bytes=readFileSync(path.join(stages,entry.premiere.model));
 const end=20+bytes.readUInt32LE(12);
 const json=JSON.parse(bytes.subarray(20,end));
 for(const mesh of json.meshes)for(const p of mesh.primitives)delete p.material;
 const buffer=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
 const chunk=new Uint8Array(buffer,20,end-20);
 chunk.fill(32);
 chunk.set(new TextEncoder().encode(JSON.stringify(json)));
 const result=await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(buffer,'');
 result.scene.updateMatrixWorld(true);
 return result;
}

function triangles(mesh,fn){
 const {attributes:{position},index}=mesh.geometry;
 const read=i=>mesh.position.clone().fromBufferAttribute(position,index?index.getX(i):i).applyMatrix4(mesh.matrixWorld);
 for(let i=0;i<(index??position).count;i+=3)fn(read(i),read(i+1),read(i+2),i);
}
module.exports={stageGeometry,triangles};
