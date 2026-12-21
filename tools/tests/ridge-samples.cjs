'use strict';
const assert=require('node:assert/strict');
const {stageGeometry,triangles}=require('./stage-geometry.cjs');

// Run the same GLSL against true half-float textures. Transform feedback
// retains float precision and tests every barycentre without pixel quantisation.
function ridgeGPU({glsl,profile,heights,points,samples}){
 const gl=document.createElement('canvas').getContext('webgl2');
 const program=gl.createProgram();
 function shader(type,code){
  const part=gl.createShader(type);
  gl.shaderSource(part,'#version 300 es\nprecision highp float;\n'+code);
  gl.compileShader(part);
  if(!gl.getShaderParameter(part,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(part));
  gl.attachShader(program,part);
  gl.deleteShader(part);
 }
 shader(gl.VERTEX_SHADER,'#define RIDGE_LUT\n'+glsl+`
  layout(location=0) in vec3 xyz;
  uniform highp sampler2D skyline;
  uniform vec3 key;
  out vec2 measured;
  void main(){
   measured=vec2(sunVisibleAt(skyline,xyz,key),ridgeVisibility(skyline,xyz,key));
   gl_Position=vec4(0.,0.,0.,1.);
  }`);
 shader(gl.FRAGMENT_SHADER,'out vec4 c;void main(){c=vec4(0.);}');
 gl.transformFeedbackVaryings(program,['measured'],gl.INTERLEAVED_ATTRIBS);
 gl.linkProgram(program);
 if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
 gl.useProgram(program);
 const textures=[];
 function upload(unit,name,internal,rows,format,data){
  const tex=gl.createTexture();textures.push(tex);
  gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,tex);
  gl.texImage2D(gl.TEXTURE_2D,0,internal,2048,rows,0,format,gl.HALF_FLOAT,new Uint16Array(data));
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,unit?gl.CLAMP_TO_EDGE:gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  gl.uniform1i(gl.getUniformLocation(program,name),unit);
 }
 upload(0,'skyline',gl.R16F,4,gl.RED,profile);
 upload(1,'ridgeMap',gl.RGBA16F,1,gl.RGBA,heights);
 const src=gl.createBuffer(),dst=gl.createBuffer(),n=points.length/3;
 gl.bindBuffer(gl.ARRAY_BUFFER,src);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(points),gl.STATIC_DRAW);
 gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,3,gl.FLOAT,false,0,0);
 const result=new Float32Array(n*2);
 gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER,dst);
 gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER,result.byteLength,gl.STREAM_READ);
 gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER,0,dst);
 gl.enable(gl.RASTERIZER_DISCARD);
 const stats={max:0,at:null,partial:0,fallback:0,backwards:0};
 const previous=new Float32Array(n);
 for(const {sun,ridge} of samples){
  gl.uniform3fv(gl.getUniformLocation(program,'key'),sun);
  gl.uniform4fv(gl.getUniformLocation(program,'ridgeSun'),ridge);
  gl.beginTransformFeedback(gl.POINTS);
  gl.drawArrays(gl.POINTS,0,n);
  gl.endTransformFeedback();
  gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER,0,result);
  for(let i=0;i<n;i++){
   const a=result[i*2],b=result[i*2+1],err=Math.abs(a-b);
   if(!Number.isFinite(err))throw Error('invalid visibility');
   if(!ridge[3]||i>=n-2)stats.fallback=Math.max(stats.fallback,err);
   else{
    if(err>stats.max){stats.max=err;stats.at=[...points.slice(3*i,3*i+3),ridge[2],a,b];}
    if(a>.001&&a<.999)stats.partial++;
    if(b+.00001<previous[i])stats.backwards++;
    previous[i]=b;
   }
  }
 }
 gl.disable(gl.RASTERIZER_DISCARD);
 gl.deleteBuffer(src);gl.deleteBuffer(dst);gl.deleteProgram(program);
 for(const tex of textures)gl.deleteTexture(tex);
 if(gl.getError())throw Error('WebGL ridge readback failed');
 return stats;
}

module.exports=async function checkRidge(page){
 const T=await import('../../ar/vendor/three/build/three.module.min.js');
 const {sunriseAltitude,ridgeHeights,updateRidgeSun,naturalLightGLSL,direction,sunVisibleAt,RIDGE_DATUM}=await import('../../ar/xr/objects/stage/natural-light.js');
 const {scene,animations}=await stageGeometry('snowfield-sunrise');
 const raw=Buffer.from(scene.userData.rings,'base64'),profile=new Uint16Array(raw.buffer,raw.byteOffset,8192);
 const floats=Float32Array.from(profile,T.DataUtils.fromHalfFloat),heights=ridgeHeights(floats,T.DataUtils);
 assert.equal(heights.byteLength,16384);
 const table=Float32Array.from(heights,T.DataUtils.fromHalfFloat),points=[];
 for(let i=0;i<table.length;i+=4)table[i+1]+=table[i+3];
 const collect=mesh=>triangles(mesh,(a,b,c)=>points.push(...a.add(b).add(c).divideScalar(3).toArray()));
 scene.traverse(o=>{if(o.isMesh)collect(o);});
 assert.equal(points.length/3,40868);
 const mixer=new T.AnimationMixer(scene);
 mixer.clipAction(animations[0]).play();
 for(const t of [1,5,9,14,19,25,30,35]){
  mixer.setTime(t);scene.updateMatrixWorld(true);
  collect(scene.getObjectByName('IceChimes'));collect(scene.getObjectByName('ChimePrisms'));
 }
 for(let i=0;i<176;i++)for(const r of [2.2999,2.3001]){
  const a=Math.PI*i/88;
  points.push(r*Math.cos(a),0,r*Math.sin(a));
 }
 const [dx,,dz]=direction(-10,0);
 for(const s of [-22,22,-22.1,22.1])points.push(-dz*s,.03,dx*s);
 const sample=(age,az=-10,available=true)=>{
  const sun=direction(az,sunriseAltitude(age)),ridge=new T.Vector4();
  updateRidgeSun(ridge,sun,available);
  return {sun,ridge:ridge.toArray()};
 };
 const samples=Array.from({length:401},(_,i)=>sample(i*.025-6));
 samples.push(sample(1,-12),sample(1,-10,false));
 assert.ok(samples.slice(0,-2).every(v=>v.ridge[3]===1));
 assert.ok(samples.slice(-2).every(v=>v.ridge[3]===0));
 let cpuMax=0;
 for(const t of [-2,-1,-.5,-.25,0,.25,.5,1,1.5,2,2.5,3,4]){
  const {sun,ridge}=sample(t);
  for(let j=0;j<points.length-6;j+=3){
   const x=points[j],y=points[j+1],z=points[j+2];
   const b=x*dx+z*dz,s=-x*dz+z*dx;
   const u=T.MathUtils.clamp((s+22)*2047/44,0,2047),i=Math.min(2046,Math.floor(u));
   let visible=1;
   for(let k=0;k<3;k++){
    const h=T.MathUtils.lerp(table[i*4+k],table[i*4+4+k],u-i)+RIDGE_DATUM[k];
    const angle=Math.atan2(h-y,Math.sqrt([2116,8100,32400][k]-s*s)-b);
    visible*=T.MathUtils.smoothstep(ridge[2]-angle,-.00466,.00466);
   }
   cpuMax=Math.max(cpuMax,Math.abs(visible-sunVisibleAt(floats,[x,y,z],sun)));
  }
 }
 const gpu=await page.evaluate(ridgeGPU,{glsl:naturalLightGLSL,profile:[...profile],heights:[...heights],points,samples});
 console.log('Ridge samples',points.length/3,'x',samples.length,'CPU',cpuMax,'GPU',gpu);
 assert.ok(cpuMax<=.009&&gpu.max<=.009);
 assert.equal(gpu.fallback,0);assert.equal(gpu.backwards,0);
 assert.ok(gpu.partial>1000);
};
