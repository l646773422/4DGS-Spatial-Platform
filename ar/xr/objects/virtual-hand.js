import {XR_HAND_JOINTS} from '../../spatial/hand-joints.js';
import {multiply} from '../../spatial/math.js';
import {program} from '../../spatial/webgl-scene.js';

const SIDES=['left','right'];
const VERTEX=`#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in uvec4 joints;
layout(location=3) in vec4 weights;
uniform mat4 viewProjection, bones[${XR_HAND_JOINTS.length}];
out vec3 worldPosition, worldNormal;
void main(){
 mat4 skin=weights.x*bones[joints.x]+weights.y*bones[joints.y]+weights.z*bones[joints.z]+weights.w*bones[joints.w];
 vec4 world=skin*vec4(position,1.);
 worldPosition=world.xyz;
 worldNormal=mat3(skin)*normal;
 gl_Position=viewProjection*world;
}`;
const FRAGMENT=`#version 300 es
precision mediump float;
in vec3 worldPosition, worldNormal;
uniform vec3 eye;
out vec4 color;
void main(){
 vec3 n=normalize(worldNormal), light=normalize(vec3(-.4,.85,.55));
 vec3 halfVector=normalize(light+normalize(eye-worldPosition));
 float diffuse=max(dot(n,light),0.);
 float shine=.12*pow(max(dot(n,halfVector),0.),24.);
 vec3 skin=vec3(.78,.52,.41)*(.66+.34*diffuse)+vec3(shine);
 color=vec4(skin,1.);
}`;

export async function loadHandProfile(side,signal){
 const response=await fetch(new URL(`../../vendor/hands/${side}.glb`,import.meta.url),{signal});
 if(!response.ok)throw new Error(`Virtual ${side} hand · HTTP ${response.status}`);
 const buffer=await response.arrayBuffer(),header=new DataView(buffer);
 if(buffer.byteLength<28||header.getUint32(0,true)!==0x46546c67||header.getUint32(4,true)!==2||
    header.getUint32(8,true)!==buffer.byteLength||header.getUint32(16,true)!==0x4e4f534a)throw new Error('Invalid hand GLB');
 const jsonLength=header.getUint32(12,true),binHeader=20+jsonLength;
 if(binHeader+8>buffer.byteLength||header.getUint32(binHeader+4,true)!==0x004e4942)throw new Error('Hand GLB is missing its mesh buffer');
 const doc=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,20,jsonLength)));
 const bytes=new Uint8Array(buffer,binHeader+8,header.getUint32(binHeader,true));
 // The bundled generic-hand profile has one mesh and flat, world-space joints.
 const {attributes,indices}=doc.meshes[0].primitives[0],skin=doc.skins[0];
 const read=(id,type,componentType,elementBytes)=>{
  const a=doc.accessors[id],v=doc.bufferViews[a.bufferView],offset=(v.byteOffset??0)+(a.byteOffset??0),length=a.count*elementBytes;
  if(a.type!==type||a.componentType!==componentType||v.buffer!==0||v.byteStride||offset+length>bytes.length)throw new Error('Invalid hand mesh attribute');
  return {offset,length,count:a.count};
 };
 const layout=[
  read(attributes.POSITION,'VEC3',5126,12),read(attributes.NORMAL,'VEC3',5126,12),
  read(attributes.JOINTS_0,'VEC4',5121,4),read(attributes.WEIGHTS_0,'VEC4',5126,16)
 ];
 const index=read(indices,'SCALAR',5123,2),bind=read(skin.inverseBindMatrices,'MAT4',5126,64);
 const jointOrder=skin.joints.map(id=>XR_HAND_JOINTS.indexOf(doc.nodes[id].name));
 if(jointOrder.length!==XR_HAND_JOINTS.length||jointOrder.includes(-1)||new Set(jointOrder).size!==jointOrder.length||
    bind.count!==jointOrder.length||layout.some(item=>item.count!==layout[0].count))throw new Error('Invalid hand skeleton');
 const inverseBindings=jointOrder.map((_,i)=>new Float32Array(buffer,bytes.byteOffset+bind.offset+64*i,16));
 return {bytes,layout,index,jointOrder,inverseBindings};
}

function uploadMesh(gl,profile){
 const vao=gl.createVertexArray(),vertices=gl.createBuffer(),indices=gl.createBuffer();
 gl.bindVertexArray(vao);
 gl.bindBuffer(gl.ARRAY_BUFFER,vertices);gl.bufferData(gl.ARRAY_BUFFER,profile.bytes,gl.STATIC_DRAW);
 for(const [location,{offset}] of profile.layout.entries()){
  gl.enableVertexAttribArray(location);
  if(location===2)gl.vertexAttribIPointer(location,4,gl.UNSIGNED_BYTE,0,offset);
  else gl.vertexAttribPointer(location,location===3?4:3,gl.FLOAT,false,0,offset);
 }
 const {offset,length,count}=profile.index;
 gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,indices);gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,profile.bytes.subarray(offset,offset+length),gl.STATIC_DRAW);
 gl.bindVertexArray(null);
 return {vao,vertices,indices,count,jointOrder:profile.jointOrder,inverseBindings:profile.inverseBindings,
  palette:new Float32Array(XR_HAND_JOINTS.length*16)};
}

export class XRVirtualHands{
 constructor(gl){
  this.gl=gl;this.controller=new AbortController();this.meshes=new Map();this.active=[];this.status='idle';
 }

 async load(){
  const signal=this.controller.signal,gl=this.gl;
  const profiles=await Promise.all(SIDES.map(side=>loadHandProfile(side,signal)));
  signal.throwIfAborted();
  this.program=program(gl,VERTEX,FRAGMENT);
  this.viewProjection=gl.getUniformLocation(this.program,'viewProjection');
  this.bones=gl.getUniformLocation(this.program,'bones[0]');
  this.eye=gl.getUniformLocation(this.program,'eye');
  for(const [i,side] of SIDES.entries())this.meshes.set(side,uploadMesh(gl,profiles[i]));
 }

 prepare(enabled,inputs){
  this.active.length=0;
  if(!enabled){
   if(this.status==='error')this.status='idle';
   return;
  }
  if(this.status==='idle'){
   this.status='loading';
   this.loading=this.load().then(()=>{this.status='ready';},()=>{
    if(!this.controller.signal.aborted)this.status='error';
   });
  }
  if(this.status!=='ready')return;
  for(const {kind,handedness,jointMatrices} of inputs){
   const mesh=this.meshes.get(handedness);
   if(kind!=='hand'||!mesh||jointMatrices?.length!==XR_HAND_JOINTS.length||!jointMatrices.every(Boolean))continue;
   for(const [i,joint] of mesh.jointOrder.entries()){
    mesh.palette.set(multiply(jointMatrices[joint],mesh.inverseBindings[i]),16*i);
   }
   this.active.push(mesh);
  }
 }

 draw(view){
  if(!this.active.length)return false;
  const gl=this.gl;
  gl.depthMask(true);gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LESS);gl.disable(gl.BLEND);gl.disable(gl.CULL_FACE);
  gl.useProgram(this.program);gl.uniformMatrix4fv(this.viewProjection,false,multiply(view.projection,view.viewMatrix));
  gl.uniform3fv(this.eye,view.matrix.slice(12,15));
  for(const mesh of this.active){
   gl.bindVertexArray(mesh.vao);gl.uniformMatrix4fv(this.bones,false,mesh.palette);
   gl.drawElements(gl.TRIANGLES,mesh.count,gl.UNSIGNED_SHORT,0);
  }
  gl.bindVertexArray(null);gl.enable(gl.BLEND);
  return true;
 }

 dispose(){
  this.controller.abort();
  const gl=this.gl;
  for(const mesh of this.meshes.values()){
   gl.deleteVertexArray(mesh.vao);gl.deleteBuffer(mesh.vertices);gl.deleteBuffer(mesh.indices);
  }
  this.meshes.clear();
  if(this.program)gl.deleteProgram(this.program);
 }
}
