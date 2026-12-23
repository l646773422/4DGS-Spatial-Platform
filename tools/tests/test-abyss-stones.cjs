// By default, measure the released Meshopt GLB. During modelling --preview
// measures only the temporary monolith-check export from abyss_monoliths.py.
const {run}=require('../stages/studio-test.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const preview=process.argv.includes('--preview');
run(preview?'abyss-stones/preview':'abyss-stones',async({page,root,origin,file,save,check})=>{
 if(preview){
  const glb=path.resolve(root,'dist/stage-build/monolith-check/house.glb');
  assert.ok(fs.existsSync(glb),'First run Blender -b --python tools/stages/abyss_monoliths.py -- --preview --no-render');
  await page.route('**/monolith-check.glb',route=>route.fulfill({path:glb,contentType:'model/gltf-binary'}));
 }
 await page.goto(origin+'/ar/content/catalog.json');
 const info=await page.evaluate(async preview=>{
  const T=await import('/ar/vendor/three/build/three.module.min.js');
  const {createAbyssStones}=await import('/ar/xr/objects/stage/abyss-stones.js');
  const renderer=new T.WebGLRenderer({antialias:true,alpha:true,preserveDrawingBuffer:true});
  renderer.setSize(1600,900);
  const scene=new T.Scene(),back=new T.Group();
  scene.add(back);renderer.setClearColor(0x103341,1);
  const gl=renderer.getContext();
  const camera=new T.PerspectiveCamera(39,16/9,.03,63);
  let model,dispose;
  const releases=new Set();
  if(preview){
   const {GLTFLoader}=await import('/ar/vendor/three/examples/jsm/loaders/GLTFLoader.js');
   model=(await new GLTFLoader().loadAsync('/monolith-check.glb')).scene;
   model.traverse(o=>{if(o.isMesh){releases.add(o.geometry);releases.add(o.material);}});
  }else{
   const {loadSetAssets}=await import('/ar/xr/objects/stage/assets.js');
   const assets=await loadSetAssets('abyssal-aurora',renderer);
   model=assets.scene;dispose=assets.dispose;
   scene.environment=assets.environment;scene.environmentIntensity=.38;
  }
  back.add(model);
  const meshes=[];
  model.traverse(m=>{
   if(!m.isMesh)return;
   if(!/^(Monolith|Rune)[A-D]$/.test(m.name)){m.visible=false;return;}
   meshes.push(m);
   // This view isolates the carved geometry; production passes also have
   // stage grading, an animated aurora, and the blueprint program.
   if(m.name.startsWith('Rune')){
    m.material=new T.MeshBasicMaterial({vertexColors:true,color:new T.Color(.79,.79,.79)});
    releases.add(m.material);
   }
  });
  scene.add(new T.HemisphereLight(0xaadbee,0x556676,.88));
  for(const [x,y,z,shade,power] of [[-9,5,3,0xdce7ff,1.55],[8,3,-12,0x67ffc4,3.11],[1,1,5,0xffdbb3,.67]]){
   const light=new T.DirectionalLight(shade,power);
   light.position.set(x,y,z);scene.add(light);
  }
  scene.updateMatrixWorld(true);
  const shapes=meshes.map(m=>{
   const position=m.geometry.getAttribute('position');
   const p=new T.Vector3(),box=new T.Box3(),angles=[];
   for(let i=0;i<position.count;i++){
    p.fromBufferAttribute(position,i).applyMatrix4(m.matrixWorld);
    angles.push(Math.atan2(p.x,-p.z));box.expandByPoint(p);
   }
   angles.sort((a,b)=>a-b);
   const chunks=[];
   for(const a of angles){
    const end=chunks.at(-1);
    if(!end||a-end[1]>.23)chunks.push([a,a]);
    else end[1]=a;
   }
   return {name:m.name,finish:m.userData.finish,zone:m.userData.zone,chunks,
    clear:Math.min(...angles.map(Math.abs)),lo:box.min.y,hi:box.max.y,
    triangles:(m.geometry.index?.count??position.count)/3};
  });
  const uniforms={clock:{value:0}};
  const locations=(parent,children)=>{
   parent.updateWorldMatrix(true,true);
   const inverse=parent.matrixWorld.clone().invert();
   return children.map(m=>{
    const p=m.geometry?.attributes.position;
    const point=p?new T.Vector3().fromBufferAttribute(p,0):new T.Vector3(.17,.04,-.53);
    return point.applyMatrix4(m.matrixWorld).applyMatrix4(inverse);
   });
  };
  const transforms=(parent,children,controller)=>{
   function sample(time,still=false){
    uniforms.clock.value=time;
    controller.update({reveal:1},{intro:{reducedMotion:still}},'opaque');
    return locations(parent,children);
   }
   const start=sample(0,true),stop=sample(9,true),timed=sample(3.9),next=sample(11),repeat=sample(3.9);
   return children.map(({name},i)=>{
    const p=timed[i].clone().sub(start[i]);
    return {name,y:p.y,travel:timed[i].distanceTo(next[i]),lateral:Math.hypot(p.x,p.z),
     frozen:start[i].distanceTo(stop[i]),replay:repeat[i].distanceTo(timed[i])};
   });
  };
  // Different non-uniform parent scales, nonzero decoded origins and a
  // translated, rotated stage exercise the non-commuting transform order.
  const fixture=new T.Group(),children=[];
  fixture.rotation.y=.73;fixture.position.set(.55,1.33,-3.72);
  for(const {name} of meshes){
   const parent=new T.Group(),piece=new T.Group(),stone=name.startsWith('Monolith');
   parent.scale.set(stone?.02:5.1,stone?2.88:.033,.71);
   parent.rotation.set(.143,-.393,.035);
   parent.position.set(.33,1.17,.016);
   piece.name=name;piece.position.set(-.523,.19,.872);piece.scale.setScalar(.0124);
   fixture.add(parent);parent.add(piece);children.push(piece);
  }
  const synthetic=transforms(fixture,children,createAbyssStones(fixture,uniforms,children));
  const original=locations(back,meshes);
  const stones=createAbyssStones(back,uniforms,meshes);
  const registered=locations(back,meshes).map((p,i)=>p.distanceTo(original[i]));
  const motion=transforms(back,meshes,stones);
  function frame({eye=[0,1.6,4.4],target=[0,1.12,0],fov=39,time=3.9,still=false}){
   camera.position.fromArray(eye);camera.fov=fov;camera.lookAt(...target);camera.updateProjectionMatrix();
   uniforms.clock.value=time;
   stones.update({reveal:1},{intro:{reducedMotion:still}},'opaque');
   renderer.render(scene,camera);
   const {calls,triangles}=renderer.info.render;
   const data=new Uint8Array(1600*900*4);
   gl.readPixels(0,0,1600,900,gl.RGBA,gl.UNSIGNED_BYTE,data);
   let solid=0,rift=0,emerald=0;
   for(let i=0;i<data.length;i+=4){
    if(data[i]===16&&data[i+1]===51&&data[i+2]===65)continue;
    solid++;
    const x=(i/4)%1600;
    if(x>672&&x<928)rift++;
    if(data[i+1]>96&&data[i+1]>data[i]*1.72&&data[i+1]>data[i+2])emerald++;
   }
   return {calls,triangles,solid,rift,emerald,error:gl.getError(),image:renderer.domElement.toDataURL().split(',')[1]};
  }
  function release(){
   for(const o of releases)o.dispose();
   dispose?.();
   const memory={...renderer.info.memory};
   renderer.dispose();return memory;
  }
  window.abyss={frame,release};
  return {shapes,registered,motion,synthetic};
 },preview);
 const shots={};
 async function shot(name,args={}){
  const {image,...data}=await page.evaluate(args=>window.abyss.frame(args),args);
  fs.writeFileSync(file(name+'.png'),Buffer.from(image,'base64'));
  await check();shots[name]=data;
 }
 await shot('front');
 await shot('inscription',{eye:[2.41,1.74,-5.76],target:[4.21,1.29,-9.84],fov:48});
 await shot('side',{eye:[.71,1.3,-.3],target:[9.34,1.55,-2.56],fov:59});
 await shot('crown',{eye:[-1,6.81,-3.29],target:[-5.11,4.5,-10.95],fov:57});
 await shot('underside',{eye:[-1,-3.7,1.5],target:[.9,1.61,9.05],fov:67});
 const after=await page.evaluate(()=>window.abyss.release());
 save('checks',{preview,...info,shots,after});
 assert.equal(info.shapes.length,8);
 for(const shape of info.shapes){
  assert.equal(shape.finish,shape.name.startsWith('Monolith')?'Basalt':'Glow');
  assert.equal(shape.zone,/[AC]$/.test(shape.name)?4:5);
  assert.equal(shape.chunks.length,4,JSON.stringify(shape));
  assert.ok(shape.clear>.20,JSON.stringify(shape));
 }
 assert.ok(info.registered.every(v=>v<1e-6));
 for(const sample of [info.motion,info.synthetic]){
  const offsets=new Set();
  for(const row of sample){
   assert.ok(row.travel>.005&&Math.abs(row.y)<=.2391&&row.lateral<1e-6);
   assert.ok(row.frozen<1e-6&&row.replay<1e-6);
   const pair=sample.find(o=>o.name!==row.name&&o.name.endsWith(row.name.slice(-1)));
   assert.ok(Math.abs(pair.y-row.y)<1e-6);
   offsets.add(row.y.toFixed(4));
  }
  assert.equal(offsets.size,4);
 }
 assert.ok(shots.front.solid>44000&&shots.front.rift===0);
 assert.ok(shots.inscription.emerald>100);
 const total=info.shapes.reduce((n,m)=>n+m.triangles,0);
 assert.ok(total>=14000&&total<=16000);
 for(const image of Object.values(shots))assert.ok(image.calls<=8&&image.triangles<=total&&image.error===0);
 assert.equal(after.geometries,0);
 console.log(JSON.stringify({preview,total,front:shots.front,after}));
}).catch(e=>{console.error(e);process.exitCode=1;});

