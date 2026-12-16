import {resetUnpackState} from '../../spatial/gl-state.js';
import {XR_HAND_JOINTS} from '../../spatial/hand-joints.js';
import {multiply} from '../../spatial/math.js';
import {program} from '../../spatial/webgl-scene.js';

const SIDES=['left','right'];
export const HAND_SKINS=[
 {id:'titanium',label:'深空钛灰'},
 {id:'frosted',label:'冰晶磨砂'},
];
export const DEFAULT_HAND_SKIN='titanium';
const ghost={id:'ghost',label:'幽灵轮廓'};
export function handSkinFor(id){
 if(id===ghost.id)return ghost;
 return HAND_SKINS.find(skin=>skin.id===id)??HAND_SKINS[0];
}

const DEFAULT_LIGHTING={
 keyDir:[-.38,.82,.56],
 keyColor:[1.02,.96,.90],
 skyColor:[.50,.54,.60],
 groundColor:[.28,.25,.22],
};
const ENV_LIGHTING={
 'snow-sunrise':{keyDir:[-.45,.72,.52],keyColor:[1.12,.99,.84],skyColor:[.54,.63,.76],groundColor:[.38,.41,.47]},
 'sunset-lake':{keyDir:[-.52,.58,.62],keyColor:[1.12,.90,.70],skyColor:[.48,.47,.62],groundColor:[.32,.26,.23]},
 'astral-void':{keyDir:[-.35,.85,.45],keyColor:[.88,.94,1.08],skyColor:[.38,.46,.68],groundColor:[.19,.21,.32]},
 'alps-peak':{keyDir:[-.40,.84,.50],keyColor:[1.08,1.02,.95],skyColor:[.55,.62,.74],groundColor:[.30,.31,.29]},
 'snow-valley':{keyDir:[-.38,.80,.52],keyColor:[1.08,1.03,.98],skyColor:[.54,.61,.72],groundColor:[.36,.39,.44]},
 'alpine-meadow':{keyDir:[-.42,.82,.48],keyColor:[1.08,1.02,.92],skyColor:[.54,.61,.70],groundColor:[.26,.31,.23]},
 'bamboo-grove':{keyDir:[-.36,.84,.48],keyColor:[1.02,1.00,.90],skyColor:[.48,.56,.50],groundColor:[.24,.28,.21]},
 'milky-ridge':{keyDir:[-.40,.84,.48],keyColor:[1.06,1.02,.98],skyColor:[.52,.60,.70],groundColor:[.32,.34,.38]},
};

const VERTEX=`#version 300 es
precision highp float;
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in uvec4 joints;
layout(location=3) in vec4 weights;
uniform mat4 viewProjection, bones[${XR_HAND_JOINTS.length}];
out vec3 worldPosition, worldNormal;
out float vWristFade, vTipGlow;
out vec2 palm;
invariant gl_Position;
void main(){
 mat4 skin=weights.x*bones[joints.x]+weights.y*bones[joints.y]+weights.z*bones[joints.z]+weights.w*bones[joints.w];
 vec4 world=skin*vec4(position,1.);
 worldPosition=world.xyz;
 worldNormal=mat3(skin)*normal;
 palm=position.yz-vec2(.009,.009);
 vWristFade=1.-smoothstep(.0565,.0788,position.y);
 float tipWeight=0.;
 for(int i=0;i<4;i++){
  uint j=joints[i];
  if(j==3u||j==4u||j==8u||j==9u||j==13u||j==14u||j==18u||j==19u||j==23u||j==24u){
   float boost=(j==3u||j==4u||j==8u||j==9u||j==13u||j==14u)?1.15:.75;
   tipWeight+=weights[i]*boost;
  }
 }
 vTipGlow=smoothstep(.28,.92,tipWeight);
 gl_Position=viewProjection*world;
}`;

const DEPTH_FRAGMENT=`#version 300 es
precision mediump float;
in float vWristFade;
out vec4 color;
void main(){
 if(vWristFade<.08)discard;
 color=vec4(0.);
}`;

const FRAGMENT=`#version 300 es
precision highp float;
in vec3 worldPosition, worldNormal;
in float vWristFade, vTipGlow;
in vec2 palm;
uniform vec3 eye, uKeyDir, uKeyColor, uSkyColor, uGroundColor;
uniform samplerCube uEnvCube;
uniform int uSkinMode;
uniform float uEnvReveal, uEnvYaw, uEnvExposure;
out vec4 color;

vec3 rotateYaw(vec3 dir){
 float cy=cos(uEnvYaw), sy=sin(uEnvYaw);
 return vec3(dir.x*cy-dir.z*sy, dir.y, dir.x*sy+dir.z*cy);
}

vec3 sampleReflection(vec3 reflDir){
 vec3 studioRefl=mix(uGroundColor,uSkyColor,clamp(reflDir.y*.5+.5,0.,1.))*1.15;
 if(uEnvReveal<=.001)return studioRefl;
 vec3 cubeRefl=texture(uEnvCube,normalize(rotateYaw(reflDir)),2.2).rgb*uEnvExposure;
 return mix(studioRefl,cubeRefl,clamp(uEnvReveal,0.,1.));
}

vec3 softHighlight(vec3 c){
 vec3 over=max(c-vec3(.90),vec3(0.));
 return min(c,vec3(.90))+over/(vec3(1.)+over*2.5);
}

void main(){
 if(vWristFade<=.004)discard;
 vec3 N=normalize(worldNormal);
 vec3 V=normalize(eye-worldPosition);
 float ndv=clamp(dot(N,V),0.,1.);
 if(uSkinMode==2){
  float edge=pow(1.-ndv,3.2);
  float d=abs(length(palm)-.0125);
  float ring=1.-smoothstep(.00048,.00048+max(.00035,fwidth(d)),d);
  float alpha=clamp(.047+.79*edge+.73*ring+.075*vTipGlow,0.,.93);
  color=vec4(mix(vec3(.68,.9,1.),vec3(1.),ring),alpha*vWristFade);
  return;
 }
 float fresnel=pow(1.-ndv,2.35);

 vec3 L1=normalize(uKeyDir);
 vec3 L2=normalize(vec3(-uKeyDir.x*.85+.18,.28,-uKeyDir.z*.85));
 vec3 H=normalize(L1+V);
 vec3 refl=sampleReflection(reflect(-V,N));
 float ndl1=dot(N,L1);
 float spec=pow(max(dot(N,H),0.),uSkinMode==1?46.:36.);
 vec3 keyTint=mix(vec3(1.),uKeyColor,.38);

 vec3 col;
 float alpha;
 if(uSkinMode==1){
  // Skin A: Frosted pearl crystal translucency with silver-ice Fresnel silhouette.
  float wrap1=clamp((ndl1+.36)/1.36,0.,1.);
  float wrap2=clamp((dot(N,L2)+.36)/1.36,0.,1.);
  vec3 coreShadow=vec3(.40,.50,.63)*mix(vec3(1.),uGroundColor*1.9,.22);
  vec3 coreLit=vec3(.84,.91,.98)*keyTint;
  vec3 core=mix(coreShadow,coreLit,wrap1*.78+wrap2*.22);
  core=mix(core,refl*.74+vec3(.14,.18,.24),.24);
  vec3 rimCol=mix(vec3(.88,.95,1.),uSkyColor+.45,.18)*1.12;
  vec3 tipCol=vec3(.52,.84,1.)*vTipGlow*(.14+.28*fresnel);
  col=mix(core,rimCol,fresnel*.82)+vec3(.34*spec)*keyTint+tipCol;
  alpha=clamp(.42+.54*fresnel+.16*spec,0.,.96)*vWristFade;
 }else{
  // Skin D (Default): Anodized space-gray titanium with crisp ice-blue rim glow.
  float diff=clamp((ndl1+.28)/1.28,0.,1.);
  float fill=max(dot(N,L2)*.5+.5,0.)*.18;
  vec3 baseDark=vec3(.12,.14,.19);
  vec3 baseLit=vec3(.32,.36,.43)*keyTint;
  vec3 base=mix(baseDark,baseLit,diff)+uSkyColor*(fill*.18);
  vec3 titaniumRefl=refl*.48+vec3(.15,.19,.25);
  col=mix(base,titaniumRefl,.14+.24*fresnel);
  col+=vec3(.30*spec)*keyTint;
  col+=vec3(.48,.82,1.)*fresnel*.76;
  col+=vec3(.44,.78,1.)*vTipGlow*(.06+.14*fresnel);
  alpha=vWristFade;
 }
 color=vec4(softHighlight(col),alpha);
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

function createFallbackCubemap(gl){
 resetUnpackState(gl);
 const tex=gl.createTexture();
 const targets=[
  gl.TEXTURE_CUBE_MAP_POSITIVE_X,gl.TEXTURE_CUBE_MAP_NEGATIVE_X,
  gl.TEXTURE_CUBE_MAP_POSITIVE_Y,gl.TEXTURE_CUBE_MAP_NEGATIVE_Y,
  gl.TEXTURE_CUBE_MAP_POSITIVE_Z,gl.TEXTURE_CUBE_MAP_NEGATIVE_Z,
 ];
 const px=new Uint8Array([176,190,210,255]);
 gl.bindTexture(gl.TEXTURE_CUBE_MAP,tex);
 for(const target of targets)gl.texImage2D(target,0,gl.RGBA8,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,px);
 gl.texParameteri(gl.TEXTURE_CUBE_MAP,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
 gl.texParameteri(gl.TEXTURE_CUBE_MAP,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
 gl.texParameteri(gl.TEXTURE_CUBE_MAP,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
 gl.texParameteri(gl.TEXTURE_CUBE_MAP,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
 gl.texParameteri(gl.TEXTURE_CUBE_MAP,gl.TEXTURE_WRAP_R,gl.CLAMP_TO_EDGE);
 gl.bindTexture(gl.TEXTURE_CUBE_MAP,null);
 return tex;
}

export class XRVirtualHands{
 constructor(gl){
  this.gl=gl;this.controller=new AbortController();this.meshes=new Map();this.active=[];this.status='idle';
  this.skin=DEFAULT_HAND_SKIN;
  this.envCube=null;this.fallbackCube=null;this.envReveal=0;this.envYaw=0;this.envExposure=1;
  this.eyePos=new Float32Array(3);
  this.keyDir=new Float32Array(DEFAULT_LIGHTING.keyDir);
  this.keyColor=new Float32Array(DEFAULT_LIGHTING.keyColor);
  this.skyColor=new Float32Array(DEFAULT_LIGHTING.skyColor);
  this.groundColor=new Float32Array(DEFAULT_LIGHTING.groundColor);
 }

 setSkin(id){
  this.skin=handSkinFor(id).id;
 }

 setEnvironment(env,envCube=null){
  const reveal=env&&env.id&&env.id!=='mr'?Math.max(0,Math.min(1,env.reveal??0)):0;
  const target=ENV_LIGHTING[env?.id]??DEFAULT_LIGHTING;
  for(let i=0;i<3;i++){
   this.keyDir[i]=DEFAULT_LIGHTING.keyDir[i]+(target.keyDir[i]-DEFAULT_LIGHTING.keyDir[i])*reveal;
   this.keyColor[i]=DEFAULT_LIGHTING.keyColor[i]+(target.keyColor[i]-DEFAULT_LIGHTING.keyColor[i])*reveal;
   this.skyColor[i]=DEFAULT_LIGHTING.skyColor[i]+(target.skyColor[i]-DEFAULT_LIGHTING.skyColor[i])*reveal;
   this.groundColor[i]=DEFAULT_LIGHTING.groundColor[i]+(target.groundColor[i]-DEFAULT_LIGHTING.groundColor[i])*reveal;
  }
  this.envCube=envCube??null;
  this.envReveal=envCube?reveal:0;
  this.envYaw=(env?.yaw??0)+(env?.yawOffset??0);
  this.envExposure=env?.exposure??1;
 }

 async load(){
  const signal=this.controller.signal,gl=this.gl;
  const profiles=await Promise.all(SIDES.map(side=>loadHandProfile(side,signal)));
  signal.throwIfAborted();
  this.fallbackCube=createFallbackCubemap(gl);
  this.depthProgram=program(gl,VERTEX,DEPTH_FRAGMENT);
  this.depthViewProjection=gl.getUniformLocation(this.depthProgram,'viewProjection');
  this.depthBones=gl.getUniformLocation(this.depthProgram,'bones[0]');
  this.program=program(gl,VERTEX,FRAGMENT);
  this.viewProjection=gl.getUniformLocation(this.program,'viewProjection');
  this.bones=gl.getUniformLocation(this.program,'bones[0]');
  this.eye=gl.getUniformLocation(this.program,'eye');
  this.uKeyDir=gl.getUniformLocation(this.program,'uKeyDir');
  this.uKeyColor=gl.getUniformLocation(this.program,'uKeyColor');
  this.uSkyColor=gl.getUniformLocation(this.program,'uSkyColor');
  this.uGroundColor=gl.getUniformLocation(this.program,'uGroundColor');
  this.uSkinMode=gl.getUniformLocation(this.program,'uSkinMode');
  this.uEnvReveal=gl.getUniformLocation(this.program,'uEnvReveal');
  this.uEnvYaw=gl.getUniformLocation(this.program,'uEnvYaw');
  this.uEnvExposure=gl.getUniformLocation(this.program,'uEnvExposure');
  gl.useProgram(this.program);
  gl.uniform1i(gl.getUniformLocation(this.program,'uEnvCube'),0);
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

 get transparent(){return this.skin==='ghost';}

 draw(view,overlay=false){
  if(!this.active.length||this.transparent!==overlay)return false;
  const gl=this.gl,vp=multiply(view.projection,view.viewMatrix);
  this.eyePos[0]=view.matrix[12];this.eyePos[1]=view.matrix[13];this.eyePos[2]=view.matrix[14];
  gl.enable(gl.DEPTH_TEST);gl.enable(gl.CULL_FACE);gl.cullFace(gl.BACK);

  // The ghost is composited after both Gaussian layers. Never reserve depth for it.
  if(!overlay){
   gl.colorMask(false,false,false,false);gl.depthMask(true);gl.depthFunc(gl.LESS);gl.disable(gl.BLEND);
   gl.useProgram(this.depthProgram);gl.uniformMatrix4fv(this.depthViewProjection,false,vp);
   for(const mesh of this.active){
    gl.bindVertexArray(mesh.vao);gl.uniformMatrix4fv(this.depthBones,false,mesh.palette);
    gl.drawElements(gl.TRIANGLES,mesh.count,gl.UNSIGNED_SHORT,0);
   }
  }
  gl.colorMask(true,true,true,true);gl.depthMask(false);gl.depthFunc(gl.LEQUAL);
  gl.enable(gl.BLEND);gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
  gl.useProgram(this.program);gl.uniformMatrix4fv(this.viewProjection,false,vp);
  gl.uniform3fv(this.eye,this.eyePos);
  gl.uniform3fv(this.uKeyDir,this.keyDir);gl.uniform3fv(this.uKeyColor,this.keyColor);
  gl.uniform3fv(this.uSkyColor,this.skyColor);gl.uniform3fv(this.uGroundColor,this.groundColor);
  gl.uniform1i(this.uSkinMode,overlay?2:this.skin==='frosted'?1:0);
  gl.uniform1f(this.uEnvReveal,this.envReveal);gl.uniform1f(this.uEnvYaw,this.envYaw);gl.uniform1f(this.uEnvExposure,this.envExposure);
  gl.activeTexture(gl.TEXTURE0);gl.bindSampler(0,null);gl.bindTexture(gl.TEXTURE_CUBE_MAP,this.envCube||this.fallbackCube);
  for(const mesh of this.active){
   gl.bindVertexArray(mesh.vao);gl.uniformMatrix4fv(this.bones,false,mesh.palette);
   gl.drawElements(gl.TRIANGLES,mesh.count,gl.UNSIGNED_SHORT,0);
  }

  gl.bindVertexArray(null);
  gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_CUBE_MAP,null);
  gl.depthMask(true);gl.depthFunc(gl.LESS);gl.disable(gl.CULL_FACE);
  gl.enable(gl.BLEND);gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
  return true;
 }

 dispose(){
  this.controller.abort();
  const gl=this.gl;
  for(const mesh of this.meshes.values()){
   gl.deleteVertexArray(mesh.vao);gl.deleteBuffer(mesh.vertices);gl.deleteBuffer(mesh.indices);
  }
  this.meshes.clear();
  if(this.fallbackCube)gl.deleteTexture(this.fallbackCube);
  this.fallbackCube=null;this.envCube=null;
  if(this.depthProgram)gl.deleteProgram(this.depthProgram);
  if(this.program)gl.deleteProgram(this.program);
 }
}
