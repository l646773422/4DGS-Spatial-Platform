const {run}=require('../stages/studio-test.cjs');
const fs=require('node:fs'),assert=require('node:assert/strict');

run('pavilion-lamps',async({page,origin,file,save,check})=>{
 await page.goto(origin+'/ar/content/catalog.json');
 const layout=await page.evaluate(async withSky=>{
  const T=await import('/ar/vendor/three/build/three.module.min.js');
  const {createPavilionLamps,PAVILION_LAMPS,lampLevel}=await import('/ar/xr/objects/stage/pavilion-lamps.js');
  const renderer=new T.WebGLRenderer({antialias:true,alpha:true,preserveDrawingBuffer:true});
  renderer.setClearColor(0x040b16,1);renderer.setSize(1600,900);
  const scene=new T.Scene(),stage=new T.Group(),back=new T.Group();
  scene.add(stage);stage.add(back);
  const camera=new T.PerspectiveCamera(39,16/9,.04,60);
  const uniforms={clock:{value:0},gain:{value:1},stageInverse:{value:new T.Matrix4()},
   viewport:{value:new T.Vector4(0,0,1600,900)},music:{value:new T.Vector4(.15,.2,.09,0)}};
  const lamps=createPavilionLamps(back,uniforms);
  let sky;
  if(withSky){
   const {createPavilionSky}=await import('/ar/xr/objects/stage/pavilion-sky.js');
   sky=createPavilionSky(stage,uniforms);
  }
  const gl=renderer.getContext();
  function render({reveal=1,quality='high',time=3.61,eye=[0,1.55,4.2],target=[0,1.25,0],lamp=null,
   angle=0,elevation=0,fov=49,save=false,background=false,yaw=0,gain=1,hdr=false,beat=.15}={}){
   uniforms.clock.value=time;
   uniforms.gain.value=gain;uniforms.music.value.set(beat,.2,.09,0);
   if(lamp!==null){
    const [x,y,z]=PAVILION_LAMPS[lamp];
    eye=[x+1.22*Math.sin(angle),y+elevation,z+1.22*Math.cos(angle)];
    target=[x,y-.069,z];
   }
   const state={reveal,quality},frame={clock:{time},intro:{}};
   stage.rotation.y=yaw;stage.updateMatrixWorld();
   uniforms.stageInverse.value.copy(stage.matrixWorld).invert();
   camera.position.fromArray(eye);camera.lookAt(...target);camera.fov=fov;camera.updateProjectionMatrix();
   sky?.update({...state,reveal:background?reveal:0},frame);
   lamps.update(state,frame,'opaque');
   let rt;
   if(hdr){
    rt=new T.WebGLRenderTarget(600,338,{type:T.HalfFloatType,colorSpace:T.LinearSRGBColorSpace});
    renderer.setRenderTarget(rt);
   }
   renderer.render(scene,camera);
   const {calls,triangles}=renderer.info.render;
   let peak=0,colored=0,red=0,blue=0,white=0,mid=0;
   if(rt){
    const data=new Uint16Array(600*338*4);
    renderer.readRenderTargetPixels(rt,0,0,600,338,data);
    for(let i=0;i<data.length;i+=4)peak=Math.max(peak,T.DataUtils.fromHalfFloat(data[i]));
    renderer.setRenderTarget(null);rt.dispose();
   }else{
    const data=new Uint8Array(1600*900*4);
    gl.readPixels(0,0,1600,900,gl.RGBA,gl.UNSIGNED_BYTE,data);
    for(let i=0;i<data.length;i+=4){
     const r=data[i],g=data[i+1],b=data[i+2];
     if(r>64){
      colored++;red+=r;blue+=b;
      if(g>238&&b>238)white++;
      const x=i/4%1600;
      if(x>660&&x<940)mid++;
     }
     peak=Math.max(peak,r);
    }
   }
   const centers=back.getObjectByName('Silk shades').material.uniforms.wick.value;
   const aligned=centers.every((p,i)=>{
    const [x,y,z]=PAVILION_LAMPS[i];
    return Math.abs(Math.hypot(p.x-x,p.y-y-.267,p.z-z)-.267)<1e-6;
   });
   // Across the audience area, a raised hand
   // must have clearance from lamps that are closer than the dancer.
   const person=new T.Vector3(0,.97,0).applyMatrix4(stage.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
   let margin=Infinity;
   for(const lamp of centers){
    const c=lamp.clone().applyMatrix4(stage.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
    if(c.z<0&&c.z>person.z){
     const gap=Math.abs(c.x/c.z-person.x/person.z)-.227/(-c.z)-.59/(-person.z);
     margin=Math.min(margin,gap);
    }
   }
   const petals=back.getObjectByName('Gold petals').geometry.instanceCount;
   return {calls,triangles,petals,aligned,margin,glError:gl.getError(),colored,red,blue,white,mid,peak,memory:{...renderer.info.memory},
    image:save?renderer.domElement.toDataURL().split(',')[1]:null};
  }
  window.rig={renderer,scene,stage,back,render,gl};
  return PAVILION_LAMPS.map(([x,y,z],i)=>({
   x,y,z,r:Math.hypot(x,z),low:y-.508*.76,high:y+.267,
   ignition:[0,.23,.51,.81,1].map(v=>lampLevel(i,{theatreCues:[1,v,0,0]}))
  }));
 },process.argv.includes('--sky'));
 assert.equal(layout.length,18);
 for(const [i,{ignition}] of layout.entries()){
  assert.equal(ignition[0],0);assert.equal(ignition.at(-1),1);
  if(i)assert.ok(ignition.every((v,j)=>v<=layout[i-1].ignition[j]));
 }
 assert.ok(layout[0].ignition[1]>0&&layout.at(-1).ignition[2]===0);
 assert.ok(layout.every(l=>l.r>2.65&&l.low>-.38));
 const stats={layout};
 async function view(name,args={},save=true){
  const {image,...r}=await page.evaluate(args=>window.rig.render(args),{...args,save});
  if(image)fs.writeFileSync(file(name+'.png'),Buffer.from(image,'base64'));
  await check();
  assert.equal(r.glError,0);
  stats[name]=r;
  return r;
 }
 const front=await view('front');
 const close=await view('close',{lamp:0,fov:39});
 await view('low',{lamp:5,angle:.81,elevation:-.46});
 await view('roof',{lamp:7,angle:-.55,elevation:.71});
 await view('side',{eye:[4.22,1.44,.08]});
 await view('reverse',{eye:[3.6,1.5,-3.4],target:[0,1.1,0],fov:65});
 await view('fifth',{eye:[-3.56,2.78,-3.38],target:[0,.53,0],fov:46});
 const house=[front];
 for(const [i,eye] of [[1.35,1.55,4.2],[-1.35,1.55,4.2],[0,.85,2.85],[0,2.2,5.55]].entries()){
  house.push(await view('edge-'+i,{eye}));
 }
 const lite=await view('lite',{quality:'lite'});
 const fade=await view('fade',{reveal:.39});
 const hidden=await view('hidden',{reveal:0},false);
 const hdr=await page.evaluate(()=>!!window.rig.gl.getExtension('EXT_color_buffer_float'))?
  await view('hdr',{lamp:0,hdr:true},false):null;
 if(process.argv.includes('--sky'))await view('sky',{background:true});
 const changes=await page.evaluate(()=>{
  const {renderer,scene,render,gl}=window.rig;
  const pixels=opts=>{
   render(opts);const p=new Uint8Array(1600*900*4);
   gl.readPixels(0,0,1600,900,gl.RGBA,gl.UNSIGNED_BYTE,p);return p;
  };
  const original=pixels({});
  const diff=opts=>{
   const p=pixels(opts);let changed=0;
   for(let i=0;i<p.length;i+=4)if(Math.abs(p[i]-original[i])>5)changed++;
   return changed;
  };
  const change={animated:diff({time:10.25}),beat:diff({beat:.86}),yaw:diff({yaw:1.04}),
   left:diff({eye:[-.032,1.6,4.2]}),right:diff({eye:[.032,1.6,4.2]}),replay:diff({})};
  const textures=new Set();
  scene.traverse(o=>{
   if(o.isMesh){
    for(const u of Object.values(o.material.uniforms))if(u.value?.isTexture)textures.add(u.value);
    o.geometry.dispose();o.material.dispose();
   }
  });
  for(const t of textures)t.dispose();
  change.release={...renderer.info.memory};
  renderer.dispose();return change;
 });
 save('checks',{...stats,changes});
 assert.ok(front.calls<=5&&front.calls>=3&&front.triangles<=8000,JSON.stringify(front));
 assert.equal(front.memory.textures,0);
 for(const shot of house)assert.ok(shot.margin>0,JSON.stringify(shot));
 assert.ok(front.mid===0&&front.colored>550&&front.red>front.blue*1.8);
 assert.ok(close.colored>60000&&close.white<close.colored*.001&&close.aligned);
 assert.ok(lite.petals<front.petals&&lite.triangles<front.triangles);
 assert.ok(fade.red<front.red&&fade.red>0);
 assert.equal(hidden.calls,0);
 if(hdr)assert.ok(hdr.peak>.9&&Number.isFinite(hdr.peak));
 assert.ok(changes.animated>3000&&changes.beat===0&&changes.yaw>3000);
 assert.ok(changes.left>500&&changes.right>500&&changes.replay<25);
 assert.deepEqual(changes.release,{geometries:0,textures:0});
 console.log(JSON.stringify({draws:front.calls,triangles:front.triangles,lite:lite.triangles,white:close.white,hdr:hdr?.peak,changes}));
}).catch(e=>{console.error(e);process.exitCode=1;});

