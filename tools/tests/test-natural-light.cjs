'use strict';
require('./triptych-tools.cjs');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE);
const assert=require('node:assert/strict');

(async()=>{
 const {direction,skyViewLUT,skySlice,sunriseAltitude,cloudGap,windowLight,sunVisibleAt,naturalLightGLSL}=
  await import('../../ar/xr/objects/stage/natural-light.js');
 const {windGLSL,wave}=await import('../../ar/xr/objects/stage/wind-field.js');
 const {shadowCamera}=await import('../../ar/xr/objects/stage/sun-shadow.js');
 const {AdaptiveQuality}=await import('../../ar/xr/objects/stage/quality.js');
 const {snowAir}=await import('../../ar/xr/objects/stage/snow-air.js');
 const {Group}=await import('../../ar/vendor/three/build/three.module.min.js');
 const {modelMatrix,multiply}=await import('../../ar/gl-renderer.js');
 const {point}=await import('../../ar/spatial/math.js');
 const {entryLighting,arrivalOpacity}=await import('../../ar/xr/premiere/entrance.js');
 const {sampleCue,shortForm}=await import('../../ar/xr/premiere/transport.js');
 const line={...shortForm,entryMode:'first-light',continuous:true};
 const at=(time,opening)=>entryLighting({grade:{exposure:1}},line,{time},opening,{predawn:.06});
 const standby=at(0,{standby:true});
 assert.equal(standby.prologue,false);
 const long={...line,introDuration:18,awakenAtSec:18};
 const after=age=>entryLighting({grade:{exposure:1}},long,{time:18+age},null,{predawn:.14,silhouette:.17});
 assert.equal(after(-.81).built,0);
 assert.equal(after(0).prologue,true);
 assert.equal(after(0).theatreCues[0],0);
 assert.ok(after(0).daylight<.25&&after(0).grade.exposure>=.4&&after(0).grade.rimBoost>1);
 assert.ok(after(1).theatreCues[0]>.3&&after(1).theatreCues[0]<.6);
 assert.equal(after(2).theatreCues[0],1);
 assert.ok(after(3).theatreCues[2]<.4);
 assert.deepEqual(after(6.2).theatreCues,[1,1,1,1]);
 assert.equal(standby.light,.06);assert.equal(standby.built,1);
 assert.deepEqual(standby.theatreCues,[0,0,0,0]);
 assert.ok(at(5).theatreCues[3]>.75);
 assert.equal(at(6).grade.exposure,1);
 assert.equal(at(6).theatreCues[0],1);
 assert.equal(arrivalOpacity(line,0,{standby:true}),0);
 assert.equal(arrivalOpacity(line,.01),1);
 assert.equal(sampleCue(line,5.9).actorFx,null);
 assert.equal(sampleCue(line,600).actorClipTime,4);
 assert.ok(Math.abs(at(600).light-1)<1e-6);
 assert.deepEqual(at(10).theatreCues,at(600).theatreCues);
 assert.equal(sunriseAltitude(0),1);
 assert.ok(Math.abs(sunriseAltitude(60)-4.1)<1e-6);
 assert.deepEqual(skySlice(-8),[0,0]);assert.deepEqual(skySlice(9),[4,1]);
 const data=skyViewLUT();
 assert.equal(data.length,128*384*4);assert.ok(data.every(v=>Number.isFinite(v)&&v>=0));
 const zenith=Array.from({length:6},(_,i)=>data[((i+1)*64-1)*512+1]);
 assert.ok(zenith.every((v,i)=>!i||v>zenith[i-1]));
 const q=new AdaptiveQuality('');
 const layers={front:new Group(),back:new Group(),uniforms:{theatreCues:{value:{x:1}}}};
 const updateSnow=snowAir(layers);
 // A large actor gives up its shadow at trim, before the light shafts or particles.
 for(let i=0;i<5;i++){
  q.level=i;
  const small=q.updateOptics({enabled:true,actorPoints:100000});
  const large=q.updateOptics({enabled:true,actorPoints:100001});
  assert.equal(small.sunShadow,i<3);
  assert.equal(large.sunShadow,i===0);
  assert.equal(small.detailPbr,[1,.5,0,0,0][i]);
  assert.equal(small.normalMaps,false);
  assert.equal(q.updateOptics({enabled:true,desktop:true,actorPoints:250000}).sunShadow,i<3);
  const adaptive=q.tick({time:i*14});
  updateSnow({adaptive,effects:adaptive.effects});
  for(const [side,group] of [['front',layers.front],['back',layers.back]]){
   const snow=group.getObjectByName('Spindrift · '+side),beam=group.getObjectByName('Sun shaft · '+side);
   assert.equal(beam.visible,i<3);
   assert.equal(snow.visible,i<3);
   if(i<3)assert.equal(snow.geometry.instanceCount,i<2?240:120);
  }
 }
 q.level=0;
 updateSnow({adaptive:q.tick({time:100})});
 assert.equal(layers.front.getObjectByName('Spindrift · front').geometry.instanceCount,240);
 const profile=new Uint8Array(256*4);
 for(let k=0;k<256;k++)profile[256+k]=Math.min(245,Math.round(64+Math.abs(k-120)*8));
 const normalized=Float32Array.from(profile,v=>v/255);
 const tests=Array.from({length:64},(_,i)=>{
  const p=[i*.125-4,(i%4)*.035,.8*Math.sin(i)],s=direction(-10,-.3+.02*i);
  const cloud=direction(-35,28),window=direction(172,32);
  return {p,s,cloud,window,expected:[sunVisibleAt(normalized,p,s),cloudGap(p,cloud,.97,.3),
   windowLight(p,window),wave(p[0],p[2],1.23)*.5+.5]};
 });
 const root=modelMatrix({x:1,y:2,z:-1},1,.8),sun=direction(-10,4.1);
 const {view,projection,local}=shadowCamera(root,sun,[.2,-.1,.625]);
 const clip=multiply(projection,multiply(view,root));
 for(const p of tests.map(t=>t.p)){
  const a=point(local,p),b=point(clip,p.map((v,j)=>v+sun[j]*3));
  assert.ok(Math.hypot(a[0]-b[0],a[1]-b[1])<1e-5);
 }
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE});
 try{
  const page=await browser.newPage();
  const gpu=await page.evaluate(({code,profile,tests})=>{
   const canvas=document.createElement('canvas');canvas.width=tests.length;canvas.height=1;
   const gl=canvas.getContext('webgl2',{antialias:false,premultipliedAlpha:false});
   const prog=gl.createProgram();
   function attach(kind,src){
    const shader=gl.createShader(kind);
    gl.shaderSource(shader,'#version 300 es\nprecision highp float;\n'+src);
    gl.compileShader(shader);
    if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader));
    gl.attachShader(prog,shader);
   }
   attach(gl.VERTEX_SHADER,'void main(){gl_Position=vec4(0.,0.,0.,1.);gl_PointSize=1.;}');
   attach(gl.FRAGMENT_SHADER,code+
    'uniform highp sampler2D tex;uniform vec3 p,s,cloud,win;out vec4 outColor;void main(){'+
    'outColor=vec4(sunVisibleAt(tex,p,s),cloudGap(p,cloud,.97,.3),windowLight(p,win),.5+.5*wave(p.xz,1.23));}');
   gl.linkProgram(prog);if(!gl.getProgramParameter(prog,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(prog));
   gl.useProgram(prog);gl.disable(gl.DITHER);
   gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
   gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,256,4,0,gl.RED,gl.UNSIGNED_BYTE,new Uint8Array(profile));
   gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
   for(const [i,{p,s,cloud,window}] of tests.entries()){
    gl.viewport(i,0,1,1);
    for(const [k,v] of Object.entries({p,s,cloud,win:window}))gl.uniform3fv(gl.getUniformLocation(prog,k),v);
    gl.drawArrays(gl.POINTS,0,1);
   }
   const out=new Uint8Array(4*tests.length);
   gl.readPixels(0,0,tests.length,1,gl.RGBA,gl.UNSIGNED_BYTE,out);
   if(gl.getError())throw Error('WebGL readback failed');
   return [...out];
  },{code:naturalLightGLSL+windGLSL,profile:[...profile],tests});
  const expected=tests.flatMap(t=>t.expected);
  for(let c=0;c<4;c++){
   const samples=tests.map(t=>t.expected[c]);
   assert.ok(Math.max(...samples)-Math.min(...samples)>.2,'unexercised channel '+c);
  }
  const error=Math.max(...gpu.map((x,i)=>Math.abs(x/255-expected[i])));
  const worst=gpu.findIndex((x,i)=>Math.abs(x/255-expected[i])===error);
  assert.ok(error<.01,'JS/GLSL disagreement '+error+' on channel '+worst%4+' sample '+Math.floor(worst/4));
  await require('./ridge-samples.cjs')(page);
  console.log('PASS · six sky slices, continuous first light, shadow registration, 256 GPU samples. Max error',error);
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
