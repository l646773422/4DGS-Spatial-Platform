const assert=require('node:assert/strict');
const {run}=require('../stages/studio-test.cjs');

run('nova-atmosphere',async({page,origin,pixels,save})=>{
 await page.route('**/atmosphere.html',route=>route.fulfill({contentType:'text/html',body:'<canvas id="output" width="960" height="540"></canvas>'}));
 await page.goto(origin+'/atmosphere.html');
 const report=await page.evaluate(async()=>{
  const T=await import('/ar/vendor/three/build/three.module.min.js');
  const {buildAtmosphere}=await import('/ar/xr/objects/stage/nova-atmosphere.js');
  const {pointCaps,punchPass}=await import('/ar/xr/objects/stage/lens.js');
  const canvas=document.querySelector('canvas');
  const renderer=new T.WebGLRenderer({canvas,alpha:true,preserveDrawingBuffer:true});
  renderer.autoClear=false;
  const gl=renderer.getContext();
  const A=new T.Scene(),C=new T.Scene(),back=new T.Group(),front=new T.Group();
  A.add(back);C.add(front);
  const uniforms={
   gain:{value:1},viewport:{value:new T.Vector4(0,0,960,540)},radius:{value:0},
   inverseProjection:{value:new T.Matrix4()},center:{value:new T.Vector3(0,0,-1.15)},
   axis:{value:new T.Vector3(0,0,1)}
  };
  const atmosphere=buildAtmosphere({A,C,back,front,uniforms});
  const punch=punchPass(uniforms);
  const camera=new T.PerspectiveCamera(56,16/9,.04,60);
  const lamps=A.getObjectByName('Prism shafts'),stars=A.getObjectByName('Far stars and air motes');
  const sky=A.getObjectByName('Sidereal veil');
  function draw({reveal=1,quality='high',gain=1,mode='opaque',beat=.5,time=2.2,eye=0,single,angle=56,cut=0,pose}={}){
   camera.position.set(eye,1.6,4.2);
   camera.lookAt(eye,angle===34?.87:2.31,0);
   if(pose){camera.position.copy(pose[0]);camera.lookAt(pose[1]);}
   camera.fov=angle;
   camera.updateProjectionMatrix();
   uniforms.gain.value=gain;
   uniforms.radius.value=cut;
   uniforms.inverseProjection.value.copy(camera.projectionMatrixInverse);
   atmosphere.update({reveal,quality},{clock:{time,bass:beat,mid:beat,high:beat,onset:beat}},mode);
   for(const mesh of [lamps,stars,sky])mesh.visible=!single||single===mesh;
   renderer.clear(true,true,true);renderer.render(A,camera);
   if(cut)renderer.render(punch,camera);
  }
  window.atmosPhoto=({angle,time})=>draw({angle,time});
  function rgba(options){
   draw(options);
   const array=new Uint8Array(960*540*4);
   gl.readPixels(0,0,960,540,gl.RGBA,gl.UNSIGNED_BYTE,array);
   return array;
  }
  const sum=data=>data.reduce((s,b,i)=>s+(i%4===3?0:b),0);
  const changed=(a,b)=>a.reduce((n,p,i)=>n+(Math.abs(p-b[i])>=4?1:0),0);
  const full=rgba();
  const stats={calls:renderer.info.render.calls,triangles:renderer.info.render.triangles,
   stars:renderer.info.render.points,lamps:lamps.count,passC:front.children.length,
   depthWrites:back.children[0].children.filter(m=>m.material.depthWrite).length,
   solidAlpha:full.every((v,i)=>i%4!==3||v===255),rgb:sum(full)};
  stats.caps={desktop:stars.material.uniforms.pointCaps.value.toArray(),xr:pointCaps(gl).value.toArray(),
   range:Array.from(gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)),
   small:pointCaps({getParameter:()=>[1,8]}).value.toArray()};
  stats.repeat=changed(full,rgba());
  stats.stereo=changed(rgba({eye:-.032}),rgba({eye:.032}));
  stats.additive=sum(rgba({mode:'additive',gain:.12}));
  stats.mr=rgba({reveal:0}).some(Boolean);
  const cut=rgba({cut:.17});
  stats.lens=Array.from(cut.slice((270*960+480)*4,(270*960+480)*4+4));
  const calm=rgba({beat:0,single:lamps}),hot=rgba({beat:1,single:lamps});
  stats.beams={calm:sum(calm),hot:sum(hot),changed:changed(hot,calm),
   alpha:hot.some((v,i)=>i%4===3&&v!==0),pixels:hot.reduce((n,b,i)=>n+(i%4===2&&b>=7?1:0),0)};
  const position=new T.Vector3(),matrix=new T.Matrix4();
  stats.sources=[];
  for(let i=0;i<lamps.count;i++){
   lamps.getMatrixAt(i,matrix);
   stats.sources.push(position.setFromMatrixPosition(matrix).toArray());
  }
  let peak=2;
  for(let i=2;i<hot.length;i+=4)if(hot[i]>hot[peak])peak=i;
  const focal=270/Math.tan(56*Math.PI/360),index=(peak-2)/4;
  uniforms.center.value.set((index%960+.5-480)*1.15/focal,(Math.floor(index/960)+.5-270)*1.15/focal,-1.15);
  stats.beams.punch=[hot[peak],rgba({single:lamps,beat:1,cut:.08})[peak]];
  const emitter=position.clone(),base=new T.Vector3(0,1,0).applyMatrix4(matrix);
  const inside=emitter.clone().lerp(base,.5);
  stats.beams.axial=rgba({single:lamps,pose:[inside,base]})[(270*960+480)*4+2];
  stats.beams.outside=sum(rgba({single:lamps,pose:[new T.Vector3(0,-2,0),new T.Vector3(0,-3,0)]}));
  const blocker=new T.Mesh(new T.PlaneGeometry(24,24),new T.MeshBasicMaterial({color:0}));
  blocker.position.z=3.5;A.add(blocker);
  stats.beams.behindOpaque=sum(rgba({single:lamps}));
  A.remove(blocker);blocker.geometry.dispose();blocker.material.dispose();
  const light=rgba({quality:'lite'});
  stats.lite={lamps:lamps.count,stars:renderer.info.render.points,rgb:sum(light)};
  const rt=new T.WebGLRenderTarget(960,540,{type:T.HalfFloatType});
  renderer.setRenderTarget(rt);
  draw();
  const data=new Uint16Array(960*540*4);
  renderer.readRenderTargetPixels(rt,0,0,960,540,data);
  stats.hdr={invalid:data.filter(h=>(h&0x7c00)===0x7c00).length,
   lit:data.filter((h,i)=>i%4===2&&h>0x1800).length};
  renderer.setRenderTarget(null);rt.dispose();
  stats.glError=gl.getError();
  return stats;
 });
 save('metrics',report);
 for(const [label,angle] of [['wide',56],['front',34]]){
  await page.evaluate(angle=>atmosPhoto({angle,time:2.2}),angle);
  await pixels(label);
 }
 console.log(JSON.stringify(report));
 assert.equal(report.calls,3);
 assert.equal(report.lamps,4);
 assert.equal(report.passC,0);
 assert.equal(report.depthWrites,0);
 assert.equal(report.solidAlpha,true);
 assert.equal(report.repeat,0);
 assert.ok(report.stereo>1000);
 assert.ok(report.additive<report.rgb*.5);
 assert.equal(report.mr,false);
 assert.deepEqual(report.lens,[0,0,0,0]);
 assert.ok(report.beams.hot>report.beams.calm*1.2&&report.beams.changed>4000);
 assert.equal(report.beams.alpha,false);
 assert.ok(report.beams.punch[0]>80&&report.beams.punch[1]===0);
 assert.ok(report.beams.axial>60);
 assert.equal(report.beams.outside,0);
 assert.equal(report.beams.behindOpaque,0);
 assert.ok(report.beams.pixels>3000&&report.beams.pixels<960*540*.25);
 assert.equal(report.lite.lamps,2);
 assert.ok(report.lite.stars<report.stars);
 assert.equal(report.hdr.invalid,0);
 assert.ok(report.hdr.lit>960*540*.9);
 assert.equal(report.glError,0);
 assert.deepEqual(report.caps.desktop,[23,58]);
 assert.deepEqual(report.caps.small,[8,8]);
 const [min,max]=report.caps.range;
 assert.deepEqual(report.caps.xr,[16,24].map(size=>Math.min(max,Math.max(min,size))));
 for(const [i,[x,y,z]] of report.sources.entries()){
  const a=([2,9,0,11][i]+.5)*Math.PI/6;
  assert.ok(Math.abs(x-6.15*Math.sin(a))<1e-5&&Math.abs(y-6.85)<1e-5&&Math.abs(z+6.15*Math.cos(a))<1e-5);
 }
 console.log('PASS Nova atmosphere');
}).catch(e=>{console.error(e);process.exitCode=1;});
