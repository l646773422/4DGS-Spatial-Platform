'use strict';
const assert=require('node:assert/strict');
const {run}=require('./show-browser.cjs');

run('stage-noise',async({page,origin})=>{
 const T=await import('../../ar/vendor/three/build/three.module.min.js');
 const {noiseTile,streakTravel}=await import('../../ar/xr/objects/stage/noise-lut.js');
 const start=performance.now(),a=noiseTile(),coldMs=performance.now()-start,b=noiseTile();
 assert.notEqual(a,b);assert.notEqual(a.source,b.source);
 assert.equal(a.colorSpace,T.NoColorSpace);
 assert.equal(a.wrapS,T.RepeatWrapping);assert.equal(a.wrapT,T.RepeatWrapping);
 assert.equal(a.type,T.UnsignedByteType);assert.equal(a.format,T.RGBAFormat);
 assert.equal(a.minFilter,T.LinearMipmapLinearFilter);assert.equal(a.magFilter,T.LinearFilter);
 assert.equal(a.generateMipmaps,false);
 assert.equal(a.mipmaps.length,9);
 let bytes=0;
 for(const [i,m] of a.mipmaps.entries()){
  assert.equal(m.data,b.mipmaps[i].data);assert.notEqual(m,b.mipmaps[i]);
  assert.equal(m.width,256>>i);assert.equal(m.width,m.height);
  assert.equal(m.data.byteLength,4*m.width*m.width);
  bytes+=m.data.byteLength;
 }
 assert.equal(bytes,349524);
 const [r,g,blue,alpha]=a.mipmaps.at(-1).data;
 const mean=(r*256+g)/65535,folded=(blue*256+alpha)/65535;
 assert.ok(Math.abs(mean-.5)<.012&&folded>.14&&folded<.24);
 const event=[];
 for(const texture of [a,b])texture.addEventListener('dispose',()=>event.push(texture.id));
 a.dispose();assert.deepEqual(event,[a.id]);b.dispose();assert.deepEqual(event,[a.id,b.id]);
 const period=512/.73;
 for(const t of [-period-1,-.001,0,.001,period,600,1e6,1e9]){
  assert.ok(Math.abs(streakTravel(t))<512);
  for(const scale of [1,.5]){
   const distance=(streakTravel(t+period)-streakTravel(t))*scale/256;
   assert.ok(Math.abs(distance-Math.round(distance))<1e-8);
  }
 }
 await page.goto(origin+'/ar/content/catalog.json');
 const result=await page.evaluate(async()=>{
  const T=await import('/ar/vendor/three/build/three.module.min.js');
  const {noiseGLSL,noiseTile}=await import('/ar/xr/objects/stage/noise-lut.js');
  const renderer=new T.WebGLRenderer(),scene=new T.Scene(),camera=new T.Camera();
  const map=noiseTile(),rt=new T.WebGLRenderTarget(512,32);
  const material=new T.RawShaderMaterial({
   glslVersion:T.GLSL3,defines:{NOISE_LUT:1},uniforms:{noiseMap:{value:map}},
   vertexShader:'in vec3 position;void main(){gl_Position=vec4(position,1.);}',
   fragmentShader:'precision highp float;\n'+noiseGLSL+`
    out vec4 outColor;
    void main(){
     vec2 p=gl_FragCoord.xy-vec2(256.25,16.25);
     vec2 sample0=colourSample(p,vec2(.01,0.),vec2(0.,.01));
     vec2 far=colourSample(p,vec2(256.,0.),vec2(0.,256.));
     outColor=vec4(sample0,far);
    }`
  });
  const mesh=new T.Mesh(new T.PlaneGeometry(2,2),material);scene.add(mesh);
  renderer.setRenderTarget(rt);renderer.render(scene,camera);
  const data=new Uint8Array(512*32*4);renderer.readRenderTargetPixels(rt,0,0,512,32,data);
  const grid=map.image.data;
  const at=(x,y)=>{const i=4*((y&255)*256+(x&255));return (grid[i]*256+grid[i+1])/257;};
  let mismatch=0,error=0;
  for(let y=0;y<32;y++)for(let x=0;x<256;x++){
   const i=(y*512+x)*4;
   for(let c=0;c<4;c++)if(data[i+c]!==data[i+1024+c])mismatch++;
   const q=.15625,lo=y-16;
   const a=at(x,lo)*(1-q)+at(x+1,lo)*q,b=at(x,lo+1)*(1-q)+at(x+1,lo+1)*q;
   error=Math.max(error,Math.abs(data[i]-(a*(1-q)+b*q)));
  }
  renderer.setRenderTarget(null);
  mesh.geometry.dispose();material.dispose();rt.dispose();map.dispose();renderer.dispose();
  return {mismatch,error,far:[data[2],data[3]],glError:renderer.getContext().getError()};
 });
 assert.equal(result.glError,0);assert.equal(result.mismatch,0);
 assert.ok(result.error<=2,'cubic remap error '+result.error);
 assert.ok(Math.abs(result.far[0]-mean*255)<1&&Math.abs(result.far[1]-folded*255)<1);
 return {bytes,coldMs,mean,folded,...result};
});
