// Isolate the physical folio from the surrounding vault and post processing.
// The numbers below are deterministic card fixtures, never a benchmark.
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname, '../..');
const out=path.resolve(root,process.env.STAGE_BOOK_OUT||'test-results/stage-upgrade/intro-book');

async function run(){
 fs.mkdirSync(out,{recursive:true});
 const server=spawn(process.env.PYTHON||'python',['-u','tools/stages/serve-probe.py','--port','0'],{
  cwd:root,windowsHide:true,stdio:['ignore','pipe','ignore']
 });
 let browser;
 try{
  const port=await new Promise((resolve,reject)=>{
   server.stdout.once('data',d=>resolve(Number(d.toString().trim())));
   server.once('error',reject);server.once('exit',code=>reject(Error('probe server exited '+code)));
  });
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE});
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error'||/GL_INVALID|WebGL:/.test(m.text()))errors.push(m.text().slice(0,4000));});
  await page.goto('http://127.0.0.1:'+port+'/ar/content/catalog.json');
  const {hits,gate,line,liteGate}=await page.evaluate(async()=>{
   const T=await import('/ar/vendor/three/build/three.module.min.js');
   const {createBook,bookHit,BOOK_CARD}=await import('/ar/xr/objects/stage/intro-book.js');
   const {Opening,loadIntro,sampleIntro}=await import('/ar/xr/objects/stage/opening.js');
   const {ShowClock}=await import('/ar/xr/objects/stage/show-clock.js');
   const {prepareFont}=await import('/ar/xr/objects/stage/intro-type.js');
   const config=await loadIntro();
   const opening=new Opening(new ShowClock());
   opening.start(config,{preset:'holo-totem',mode:'interactive'});
   const liteGate=opening.gate;
   opening.start(config,{preset:'wormhole-full',mode:'interactive'});
   const {line,gate}=opening;
   await prepareFont(undefined,config);
   const [x,y,z]=BOOK_CARD.center;
   const scene=new T.Scene(),camera=new T.PerspectiveCamera(39,16/9,.05,30);
   const renderer=new T.WebGLRenderer({preserveDrawingBuffer:true,antialias:true,alpha:true});
   renderer.setSize(1440,810);
   renderer.setClearColor(0x080c20,1);
   const book=createBook(scene);
   const info={stage:'星穹棱镜竞技场',chapter:'序章',actor:'ID01',count:22576,fps:59.9};
   const card=scene.getObjectByName('Holographic folio');
   const gl=renderer.getContext();
   function render({time=gate,turnAt,eye=[0,1.55,4.2],overrides={},preset='wormhole-full',save=false}){
    const sample=sampleIntro(config,preset,time,turnAt);
    const waiting=time===(preset==='holo-totem'?liteGate:gate);
    const state={...sample,info,gain:1,quality:'high',waiting,...overrides};
    book.update(state);
    camera.position.fromArray(eye);camera.lookAt(0,1.117,0);
    renderer.render(scene,camera);
    const {calls,triangles}=renderer.info.render;
    const {points,fps,marks,reveal}=card.material.uniforms;
    return {
     image:save?renderer.domElement.toDataURL().split(',')[1]:null,
     time,card:sample.card,calls,triangles,memory:{...renderer.info.memory},error:gl.getError(),
     position:card.position.toArray(),atlasVersion:marks.value.version,
     telemetry:!!(points||fps),reveal:reveal.value,turn:sample.turn,prisms:scene.getObjectByName('Prismatic fragments').count
    };
   }
   window.test={book,scene,camera,renderer,gl,T,config,info,render,gate,line};
   const vector=new T.Vector3(x,y,z);
   const hits=[bookHit(BOOK_CARD.center),bookHit(vector),bookHit(new Float32Array(BOOK_CARD.center)),
    bookHit(null,{origin:[0,1.55,4.2],direction:[x,y-1.55,z-4.2]}),
    bookHit(null,{origin:new T.Vector3(x,y,2),direction:new T.Vector3(0,0,-1)}),
    bookHit([0,0,0]),bookHit([x,y,z+.13]),bookHit([x+.73,y+.44,z]),
    bookHit(null,{origin:[x,y,1],direction:[0,0,1]}),
    bookHit(null,{origin:[x,y,1],direction:[1,0,0]}),bookHit([NaN,y,z]),bookHit()];
   return {hits,gate,line,liteGate};
  });
  assert.deepEqual(hits,[true,true,true,true,true,false,false,false,false,false,false,false]);
  const data={};
  async function shot(name,opts={}){
   const {image,...stats}=await page.evaluate(opts=>window.test.render({...opts,save:true}),opts);
   fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(image,'base64'));
   data[name]=stats;
   assert.deepEqual(errors,[]);
   assert.equal(stats.error,0);
   return stats;
  }
  const closed=await shot('closed',{time:line.book+.39});
  const opening=await shot('opening',{time:(line.book+line.card)/2});
  assert.ok(closed.calls>0&&opening.calls>0&&opening.card===0);
  const open=await shot('open');
  assert.equal(open.card,1);
  await shot('oblique',{eye:[-2.56,2.99,3.92]});
  await shot('three-quarter',{time:gate+.25,turnAt:gate,eye:[1.34,2.05,3.42]});
  const turning=await shot('turn',{time:gate+.32,turnAt:gate});
  const turned=await shot('turned',{time:gate+.86,turnAt:gate});
  assert.ok(turning.turn>0&&turning.turn<1&&turned.turn===1);
  const lite=await shot('lite',{time:liteGate,preset:'holo-totem',overrides:{quality:'lite',gain:.86}});
  const frozen=await shot('still',{overrides:{reducedMotion:true}});
  assert.ok(open.calls>=8&&open.calls<=14&&open.triangles<18000);
  assert.equal(open.memory.textures,4);
  assert.ok(lite.triangles<open.triangles&&frozen.triangles<lite.triangles);
  assert.deepEqual(open.position,[.54,1.59,.14]);
  assert.equal(open.telemetry,false);assert.equal(open.reveal,0);assert.equal(open.prisms,16);
  const strip=await page.evaluate(()=>{
   const {render,renderer,gate,line}=window.test;
   const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
   canvas.width=1600;canvas.height=1125;
   const approach=Array.from({length:9},(_,i)=>line.book+(line.card-line.book)*(i+1)/10);
   const stamps=[...approach,line.card,line.card+.17,gate,gate+.14,gate+.25,gate+.35,
    gate+.47,gate+.61,gate+.83,line.title-.21,line.title+.03];
   stamps.forEach((time,i)=>{
    render({time,turnAt:time>gate?gate:undefined});
    const x=(i%4)*400,y=Math.floor(i/4)*225;
    ctx.drawImage(renderer.domElement,x,y,400,225);
    ctx.fillStyle='#94aaca';ctx.font='12px monospace';
    ctx.fillText(time.toFixed(2)+' s',x+8,y+17);
   });
   return canvas.toDataURL().split(',')[1];
  });
  fs.writeFileSync(path.join(out,'timeline.png'),Buffer.from(strip,'base64'));
  const checks=await page.evaluate(()=>{
   const {book,scene,renderer,camera,T,gl,info,config,render,line}=window.test;
   const shot=opts=>{
    render(opts);
    const pixels=new Uint8Array(gl.drawingBufferWidth*gl.drawingBufferHeight*4);
    gl.readPixels(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    return pixels;
   };
   const diff=(a,b)=>{
    let count=0,max=0,sum=0;
    for(let i=0;i<a.length;i+=4){
     const d=Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]));
     if(d>0)count++;
     if(d>max)max=d;
     sum+=d;
    }
    return {count,max,sum};
   };
   const early=render({overrides:{card:.65}});
   const less=render({overrides:{config:{...config,particles:.37}}});
   const none=render({overrides:{config:{...config,particles:0}}});
   const still=shot({overrides:{reducedMotion:true}});
   const paused=diff(still,shot({overrides:{reducedMotion:true,time:line.impact}}));
   const inView=shot({});
   const stereo=diff(shot({eye:[-.032,1.55,4.2]}),shot({eye:[.032,1.55,4.2]}));
   const counters=diff(inView,shot({overrides:{info:{...info,actor:'PRIVATE',count:456,fps:75}}}));
   const left=render({overrides:{info:{...info,count:1370043,fps:63.1}}});
   const empty=render({overrides:{info:{...info,count:null,fps:NaN}}});
   const tinted=diff(inView,shot({overrides:{config:{...config,colors:['#ff0000','#ccddff','#fafafb']}}}));
   const replay=diff(inView,shot({}));
   let hdr=null;
   if(gl.getExtension('EXT_color_buffer_float')){
    const target=new T.WebGLRenderTarget(256,144,{type:T.HalfFloatType,colorSpace:T.LinearSRGBColorSpace});
    renderer.setRenderTarget(target);renderer.render(scene,camera);
    const pixels=new Uint16Array(256*144*4);
    renderer.readRenderTargetPixels(target,0,0,256,144,pixels);
    let peak=0;
    for(let i=0;i<pixels.length;i++)if(i%4!==3)peak=Math.max(peak,T.DataUtils.fromHalfFloat(pixels[i]));
    hdr={peak,error:gl.getError()};
    renderer.setRenderTarget(null);target.dispose();
   }
   const hidden=render({time:line.impact});
   book.dispose();book.dispose();
   const after={children:scene.children.length,...renderer.info.memory,error:gl.getError()};
   renderer.dispose();
   return {paused,stereo,counters,left,empty,tinted,replay,hdr,hidden:hidden.calls,after,
    initialHit:early.position,particleCounts:[less.triangles,none.triangles]};
  });
  assert.deepEqual(errors,[]);
  // MSAA can differ by single code values at a few subpixel edges.
  for(const d of [checks.paused,checks.replay])assert.ok(d.sum<500&&d.count<200,JSON.stringify(d));
  assert.ok(checks.stereo.count>10000&&checks.tinted.count>10000);
  assert.deepEqual(checks.initialHit,open.position);
  const [less,none]=checks.particleCounts;
  assert.ok(less<open.triangles&&none<less);
  assert.equal(checks.left.atlasVersion,open.atlasVersion);
  assert.equal(checks.empty.atlasVersion,open.atlasVersion);
  assert.ok(checks.counters.sum<500&&checks.counters.count<200);
  assert.equal(checks.hidden,0);
  assert.deepEqual(checks.after,{children:0,textures:0,geometries:0,error:0});
  if(checks.hdr)assert.ok(checks.hdr.error===0&&checks.hdr.peak>1&&Number.isFinite(checks.hdr.peak));
  fs.writeFileSync(path.join(out,'checks.json'),JSON.stringify({hits,data,checks},null,2));
  console.log(JSON.stringify({calls:open.calls,triangles:open.triangles,lite:lite.triangles,after:checks.after,hdr:checks.hdr,out}));
 }finally{
  await browser?.close();
  server.kill();
 }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
