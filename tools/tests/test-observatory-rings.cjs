// Compare the standalone Blender export (--preview) and the actual Meshopt
// release (default), including nested, nonuniform dequantization transforms.
const {run}=require('../stages/studio-test.cjs');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const preview=process.argv.includes('--preview');
run(preview?'observatory-rings/preview':'observatory-rings',async({page,root,origin,file,save,check})=>{
 if(preview){
  const glb=path.resolve(root,'dist/stage-build/observatory-rings-check/house.glb');
  assert.ok(fs.existsSync(glb),'Run Blender -b --python tools/stages/observatory_rings.py -- --preview --no-render');
  await page.route('**/rings.glb',route=>route.fulfill({path:glb,contentType:'model/gltf-binary'}));
 }
 await page.goto(origin+'/ar/content/catalog.json');
 const result=await page.evaluate(async preview=>{
  const T=await import('/ar/vendor/three/build/three.module.min.js');
  const {createObservatoryRings,ORBITS}=await import('/ar/xr/objects/stage/observatory-rings.js');
  const renderer=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true,alpha:true});
  renderer.setSize(1600,900);renderer.setClearColor(0x070c19,1);
  const gl=renderer.getContext(),camera=new T.PerspectiveCamera(45,16/9,.04,60);
  const scene=new T.Scene(),back=new T.Group();
  scene.add(back);
  const release=new Set(),meshes=[];
  let dispose,model;
  if(preview){
   const {GLTFLoader}=await import('/ar/vendor/three/examples/jsm/loaders/GLTFLoader.js');
   model=(await new GLTFLoader().loadAsync('/rings.glb')).scene;
   model.traverse(o=>{if(o.isMesh){release.add(o.geometry);release.add(o.material);}});
  }else{
   const {loadSetAssets}=await import('/ar/xr/objects/stage/assets.js');
   const assets=await loadSetAssets('cyber-observatory',renderer);
   model=assets.scene;dispose=assets.dispose;
   scene.environment=assets.environment;scene.environmentIntensity=.52;
  }
  back.add(model);
  model.traverse(o=>{
   if(!o.isMesh)return;
   if(!/^(Meridian|Dial|Carriage)[ABC]$/.test(o.name)){o.visible=false;return;}
   meshes.push(o);
   if(o.name.startsWith('Dial')){
    o.material=new T.MeshBasicMaterial({vertexColors:true,color:new T.Color(.78,.78,.78)});
    release.add(o.material);
   }
  });
  scene.add(new T.HemisphereLight(0xbfd8f4,0x8892ae,1.32));
  for(const [x,y,z,color,power] of [[-9,4,3,0xbed8ff,2.05],[8,4,-12,0xfecf8f,3.52],[1,1,6,0xffe1bd,1.22]]){
   const light=new T.DirectionalLight(color,power);light.position.set(x,y,z);scene.add(light);
  }
  scene.updateMatrixWorld(true);
  const center=new T.Vector3(0,1.12,0);
  const orbits=ORBITS.map(([r,sx,sz,speed])=>{
   const n=new T.Vector3(-sx,1,-sz).normalize(),u=new T.Vector3(1,sx,0).normalize();
   return {n,u,w:u.clone().cross(n),r,speed};
  });
  const orbit=m=>orbits['ABC'.indexOf(m.name.slice(-1))];
  const shapes=meshes.map(m=>{
   const attr=m.geometry.attributes.position,{n,r}=orbit(m);
   let plane=0,min=Infinity,max=0,minR=Infinity;
   const p=new T.Vector3();
   for(let i=0;i<attr.count;i++){
    p.fromBufferAttribute(attr,i).applyMatrix4(m.matrixWorld).sub(center);
    const q=Math.abs(p.dot(n));
    const radius=Math.sqrt(Math.max(0,p.lengthSq()-q*q));
    min=Math.min(min,radius);max=Math.max(max,radius);
    minR=Math.min(minR,p.length());plane=Math.max(plane,q);
   }
   return {name:m.name,zone:m.userData.zone,finish:m.userData.finish,
    r,min,max,plane,minR,triangles:(m.geometry.index?.count??attr.count)/3};
  });
  // Check actual decoded geometry, not just the intended dimensions.
  // At a polygon midpoint the outer shoulder can recede relative to a
  // concentric flange. Subtract this loss before checking engagement.
  const joints=['A','C'].map(slot=>{
   const mesh=meshes.find(m=>m.name==='Meridian'+slot);
   const {r,n,u,w}=orbit(mesh);
   const direction=slot==='A'?1:-1,scale=slot==='A'?1:1.13;
   function unwrap(m){
    const a=m.geometry.attributes.position;
    return Array.from({length:a.count},(_,i)=>{
     const p=new T.Vector3().fromBufferAttribute(a,i).applyMatrix4(m.matrixWorld).sub(center);
     return {d:Math.hypot(p.dot(u),p.dot(w))-r,h:direction*p.dot(n),t:Math.atan2(p.dot(u),-p.dot(w))};
    });
   }
   const rim=unwrap(mesh);
   function edge(d,h){
    const row=rim.filter(p=>Math.hypot(p.d-d*scale,p.h-h*scale)<.0038);
    const theta=row.map(p=>p.t).sort((a,b)=>a-b);
    const interval=Math.max(...theta.map((v,i)=>(theta[i+1]??theta[0]+Math.PI*2)-v));
    const lo=Math.min(...row.map(p=>p.d));
    return {count:row.length,interval,inner:(r+lo)*Math.cos(interval/2)-r,
     outer:Math.max(...row.map(p=>p.d)),high:Math.max(...row.map(p=>p.h)),low:Math.min(...row.map(p=>p.h))};
   }
   const shoulder=edge(.072,.215),lip=edge(.048,.197),race=edge(.304,.269);
   const feet=unwrap(meshes.find(m=>m.name==='Carriage'+slot)).filter(p=>p.h<.216&&p.d<.24);
   return {slot,shoulder,lip,race,feet:feet.length,
    radial:shoulder.inner-lip.outer,axial:shoulder.low-lip.high,
    footContact:race.inner-Math.max(...feet.map(p=>p.d)),
    shoe:race.low-Math.max(...feet.map(p=>p.h))};
  });
  const uniforms={clock:{value:0}};
  function inspect(group,children){
   const pose=()=>{
    group.updateWorldMatrix(true,true);
    const inverse=group.matrixWorld.clone().invert();
    return children.map(o=>new T.Matrix4().multiplyMatrices(inverse,o.matrixWorld));
   };
   const before=pose();
   const control=createObservatoryRings(group,uniforms,children);
   function at(t,reducedMotion=false){
    uniforms.clock.value=t;
    control.update({reveal:1},{intro:{reducedMotion}},'opaque');
    return pose().map((transform,i)=>transform.multiply(before[i].clone().invert()));
   }
   const rest=at(0),first=at(7.41),stop=at(22,true),later=at(-1.49),same=at(7.41);
   const dwell=at(.36),stroke=at(1.6);
   const axisTest=children.map((mesh,i)=>{
    const {n,u,speed}=orbit(mesh);
    const error=(a,b)=>Math.max(...a.elements.map((x,k)=>Math.abs(x-b.elements[k])));
    const identity=new T.Matrix4();
    const measure=m=>{
     const v=u.clone().transformDirection(m);
     return Math.atan2(n.dot(u.clone().cross(v)),v.dot(u));
    };
    return {name:mesh.name,speed,angle:measure(first[i]),negative:measure(later[i]),
     dwell:measure(dwell[i])-.36*speed,stroke:measure(stroke[i])-1.6*speed,
     original:error(identity,rest[i]),frozen:error(identity,stop[i]),replay:error(first[i],same[i]),
     center:center.clone().applyMatrix4(first[i]).distanceTo(center),
     axis:n.clone().transformDirection(first[i]).distanceTo(n)};
   });
   return {control,axisTest};
  }
  const fixture=new T.Group();
  fixture.position.set(.47,1.61,-.93);fixture.rotation.y=.741;
  const parts=meshes.map(({name},i)=>{
   const parent=new T.Group(),part=new T.Group();
   parent.position.set(.75,-.74,3.25);parent.rotation.set(.2,-.1,.32);
   parent.scale.set(.046*(i+1),1/(i+1),3.55);
   part.name=name;part.position.set(-4.2,.34,.5);part.scale.setScalar(.019);
   fixture.add(parent);parent.add(part);return part;
  });
  const nested=inspect(fixture,parts).axisTest;
  const {control,axisTest}=inspect(back,meshes);
  function frame({eye=[0,1.35,4.35],target=[0,1.32,0],fov=45,time=0,close=null}){
   uniforms.clock.value=time;control.update({reveal:1},{intro:{}},'opaque');
   if(close){
    const {r,n,w,u}=orbits[close.i],a=close.a;
    const inward=w.clone().multiplyScalar(Math.cos(a)).addScaledVector(u,-Math.sin(a));
    const joint=center.clone().addScaledVector(inward,-r);
    const offset=close.i===2?-.79:.79;
    eye=joint.clone().addScaledVector(inward,2.53).addScaledVector(n,offset).addScaledVector(u,.41).toArray();
    target=joint.clone().addScaledVector(n,offset*.34).toArray();
   }
   camera.position.fromArray(eye);camera.lookAt(...target);
   camera.fov=fov;camera.updateProjectionMatrix();renderer.render(scene,camera);
   const {calls,triangles}=renderer.info.render;
   const pixels=new Uint8Array(1600*900*4);
   gl.readPixels(0,0,1600,900,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
   let solid=0,orange=0,blue=0,centerPixels=0;
   for(let i=0;i<pixels.length;i+=4){
    const r=pixels[i],g=pixels[i+1],b=pixels[i+2];
    if(r===7&&g===12&&b===25)continue;
    solid++;
    if(r>119&&r>1.3*g&&r>1.8*b)orange++;
    if(b>156&&b>1.42*r)blue++;
    const x=(i>>2)%1600,y=Math.floor(i/6400);
    if(x>=685&&x<=915&&y>=251&&y<=629)centerPixels++;
   }
   const ray=new T.Raycaster();
   const sightline=([x,y,z])=>{
    const aim=new T.Vector3(x,y,z).sub(camera.position);
    ray.far=aim.length();ray.set(camera.position,aim.normalize());
    return ray.intersectObjects(meshes,false).map(hit=>hit.object.name);
   };
   const sightlines=[[0,1.32,0],[-9,5,-24],[9,6.1,-20],[9,-6.6,-20]].map(sightline);
   return {calls,triangles,solid,orange,blue,centerPixels,sightlines,error:gl.getError(),
    image:renderer.domElement.toDataURL().split(',')[1]};
  }
  function cleanup(){
   for(const o of release)o.dispose();
   dispose?.();
   const after={...renderer.info.memory};renderer.dispose();return after;
  }
  window.rings={frame,cleanup};
  return {preview,shapes,nested,axisTest,joints};
 },preview);
 const frames={};
 async function shot(name,opts={}){
  const {image,...stats}=await page.evaluate(opts=>window.rings.frame(opts),opts);
  fs.writeFileSync(file(name+'.png'),Buffer.from(image,'base64'));
  await check();frames[name]=stats;
 }
 await shot('front');
 await shot('advance',{time:14.5});
 await shot('wheel',{close:{i:0,a:0}});
 await shot('carriage',{close:{i:0,a:.23}});
 await shot('vernier',{close:{i:2,a:1.67}});
 await shot('side',{eye:[2.04,2.4,.6],target:[8,1.35,-.3],fov:62});
 await shot('outside',{eye:[-9.67,10.83,16.2],target:[0,1.12,0],fov:68});
 const after=await page.evaluate(()=>window.rings.cleanup());
 save('checks',{...result,frames,after});
 const triangles=result.shapes.reduce((n,s)=>n+s.triangles,0);
 assert.equal(result.shapes.length,8);
 assert.ok(triangles>=21000&&triangles<=24000);
 for(const s of result.shapes){
  assert.equal(s.zone,3+'ABC'.indexOf(s.name.slice(-1)));
  assert.equal(s.finish,s.name.startsWith('Carriage')?'Copper':s.name.startsWith('Dial')?'Glow':'Titanium');
  assert.ok(s.min>s.r-.46&&s.max<s.r+.45&&s.minR>6.44,JSON.stringify(s));
  assert.ok(s.plane<(s.finish==='Copper'?1.17:.4),JSON.stringify(s));
 }
 for(const joint of result.joints){
  const {shoulder,lip,race,radial,axial,feet,footContact,shoe}=joint;
  assert.ok(shoulder.count>=100&&lip.count>=72&&race.count>=72&&feet>=8,JSON.stringify(joint));
  assert.ok(radial>.01&&axial>.01&&footContact>.065&&shoe>.029,JSON.stringify(joint));
 }
 for(const batch of [result.nested,result.axisTest])for(const v of batch){
  assert.ok(Math.max(v.axis,v.center,v.frozen,v.original,v.replay)<1e-5,JSON.stringify(v));
  assert.ok(Math.abs(v.dwell)<1e-5);
  if(v.name.startsWith('Carriage')){
   assert.ok(Math.abs(v.angle-7.41*v.speed)>.13&&Math.abs(v.stroke)>.033);
  }
  else assert.ok(Math.abs(v.angle-7.41*v.speed)<1e-5&&Math.abs(v.negative+1.49*v.speed)<1e-5);
 }
 for(const image of Object.values(frames))assert.ok(image.calls<=8&&image.triangles<=triangles&&image.error===0);
 for(const image of [frames.front,frames.advance]){
  assert.ok(image.solid>20000&&image.centerPixels===0,JSON.stringify(image));
  assert.deepEqual(image.sightlines,[[],[],[],[]]);
 }
 assert.ok(frames.wheel.blue>20&&frames.wheel.orange>25);
 assert.equal(after.geometries,0);assert.equal(after.textures,0);
 console.log(JSON.stringify({preview,triangles,front:frames.front,after}));
}).catch(e=>{console.error(e);process.exitCode=1;});
