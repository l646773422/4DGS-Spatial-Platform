const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs');
const {spawn}=require('node:child_process');
const root=path.resolve(__dirname, '../..');
const mode=process.argv.includes('--path=direct')?'direct':'float';
const out=path.resolve(root,process.env.STAGE_PILL_OUT||'test-results/stage-upgrade/pill');

async function controls(){
 const {StagePill,PILL_BUTTONS,PILL_METRES,PILL_WIDTH}=await import('../../ar/xr/objects/stage/pill.js');
 const {translated}=await import('../../ar/spatial/math.js');
 const pill=new StagePill(),viewerMatrix=translated(0,1.6,0);
 let time=0;
 const frame=(inputs=[],props={},changes={},dt=20)=>{
  time+=dt;
  return pill.update({time,viewerMatrix,spaceId:'floor',inputs,...changes},{enabled:true,...props});
 };
 const nothing={action:null,consumed:null,view:null};
 assert.deepEqual(frame([],{enabled:false}),nothing);
 assert.deepEqual(frame([],{}, {roomWait:'pending'}),nothing);
 frame();
 const {view}=frame([],{}, {},200);
 assert.ok(Object.isFrozen(view)&&Object.isFrozen(view.matrix));
 const m=view.matrix;
 assert.ok(m[13]<1.19&&m[14]<-.85);
 assert.deepEqual(frame([],{}, {viewerMatrix:translated(.1,1.58,.05)}).view.matrix,m);
 function ray(id){
  const x=(PILL_BUTTONS.find(b=>b.id===id).x-PILL_WIDTH/2)*PILL_METRES;
  return {origin:[0,1.6,0],direction:[x,m[13]-1.6,m[14]]};
 }
 const controller=(id,pressed=false)=>({id:'wand',kind:'controller',ray:ray(id),pressed});
 const hand=(id,gap=.06)=>{
  const joints=Array(21).fill(null);
  joints[4]=[.16,1.4,-.42];joints[8]=[.16+gap,1.4,-.42];
  return {kind:'hand',handedness:'right',id:'right',ray:ray(id),joints};
 };
 for(const {id} of PILL_BUTTONS){
  frame([],{}, {},290);
  const hover=frame([controller(id)]);
  assert.equal(hover.view.focus,id);
  assert.equal(hover.consumed,null);
  const press=frame([controller(id,true)]);
  assert.deepEqual([press.action,press.consumed],[id,'wand']);
  assert.equal(frame([controller(id,true)]).action,null);
  assert.equal(frame([controller('menu',true)]).action,null);
  assert.equal(frame([controller('menu')]).consumed,'wand');
  assert.equal(frame([controller('menu')]).consumed,null);
 }
 frame([],{}, {},290);
 assert.equal(frame([controller('bullet',true)]).action,null,'held when entering');
 frame([controller('bullet')]);
 assert.equal(frame([{...controller('bullet'),buttons:[{value:.8}]}]).action,'bullet');
 frame();
 frame([],{}, {},290);
 frame([controller('reality')],{opaque:true});
 assert.equal(frame([controller('reality',true)],{opaque:true}).action,null);
 assert.equal(frame([hand('snap',.015)]).action,null,'initial pinch cannot press');
 frame([hand('snap')]);
 assert.equal(frame([hand('snap',.03)]).action,null);
 const pinch=frame([hand('snap',.015)]);
 assert.deepEqual([pinch.action,pinch.consumed],['snap','right']);
 const drift=frame([{...hand('replay',.018),ray:null}]);
 assert.deepEqual([drift.action,drift.consumed],[null,'right']);
 frame([hand('snap')]);
 frame([hand('replay')]);
 assert.deepEqual(frame([hand('replay',.015)],{blocked:true}),nothing);
 assert.deepEqual(frame([],{}, {visibility:'visible-blurred'}),nothing);
 frame();
 frame([],{}, {},200);
 assert.equal(frame([hand('replay',.015)]).action,null);
 assert.equal(frame([controller('play')],{}, {spaceId:'room'}).action,null);
 assert.equal(frame([controller('play',true)],{}, {spaceId:'room'}).action,null);
 pill.reset();
 for(let i=0;i<50;i++)frame([],{}, {},100);
 assert.deepEqual(frame(),nothing);

 const recall={id:'wand',kind:'controller',buttons:[{pressed:false},{pressed:true}]};
 const recentered=frame([recall],{reducedMotion:true},{viewerMatrix:translated(.16,1.6,0)});
 assert.ok(Math.abs(recentered.view.matrix[12]-.16)<1e-5);
 assert.equal(recentered.action,null);
 assert.equal(recentered.consumed,null);
 for(let i=0;i<40;i++)frame([],{}, {},100);

 const joints=Array(21).fill(null);
 joints[0]=[-.18,1.29,-.45];
 for(let i=0;i<4;i++)for(let j=0;j<4;j++)joints[5+4*i+j]=[-.18+(i-1.5)*.022,1.37+j*.027,-.45];
 const left={kind:'hand',handedness:'left',id:'left',joints,ray:ray('snap')};
 assert.deepEqual(frame([left]),nothing);
 frame([left],{}, {},200);
 const wake=frame([left],{}, {},170);
 assert.ok(wake.view&&wake.consumed===null);
 const poke=hand('menu');
 poke.joints[8]=[-.18,1.34,-.43];
 assert.equal(frame([left,poke]).view.focus,null,'The palm menu owns a nearby fingertip');
 const h=hand('play');
 const j=ray('play').direction;
 h.joints[4]=[j[0]*.5-.03,1.6+j[1]*.5,j[2]*.5];
 h.joints[8]=[j[0]*.5+.03,1.6+j[1]*.5,j[2]*.5];
 delete h.ray;
 assert.equal(frame([h]).view.focus,'play');
 h.joints[4][0]+=.023;h.joints[8][0]-=.023;
 assert.equal(frame([h]).action,'play','hand-only pinch without native aim ray');
 pill.reset();
 assert.equal(frame([],{reducedMotion:true}).view.opacity,1);
 assert.equal(frame([controller('play')],{reducedMotion:true}).view.focus,'play');
 assert.equal(frame([controller('play',true)],{reducedMotion:true},{},400).action,null,'tracking gaps reset presses');
 console.log('stage pill input ownership, eight actions, recovery and palm wake PASS');
}

async function renderPlate(){
 const T=await import('/ar/vendor/three/build/three.module.min.js');
 const {StagePill}=await import('/ar/xr/objects/stage/pill.js');
 const {createPillRenderer}=await import('/ar/xr/objects/stage/pill-renderer.js');
 const renderer=new T.WebGLRenderer({antialias:true,alpha:true,preserveDrawingBuffer:true});
 renderer.setSize(1480,356);
 const gl=renderer.getContext(),scene=new T.Scene(),camera=new T.PerspectiveCamera(10.8,1480/356,.05,10);
 const panel=createPillRenderer(scene),pill=new StagePill();
 const viewerMatrix=new T.Matrix4().makeTranslation(0,1.6,0).elements;
 const {view}=pill.update({time:0,viewerMatrix,spaceId:'floor'},{enabled:true,reducedMotion:true,inVR:true});
 const m=view.matrix,center=new T.Vector3().fromArray(m,12);
 const captures=[];
 for(const [name,x,settings] of [
  ['glass',0,{}],['hover',0,{inVR:false,playing:false,bullet:true,focus:'snap',pointer:[452,-7],palmMode:true}],
  ['oblique',.37,{opaque:true}]
 ]){
  renderer.setClearColor(name==='hover'?0x8c765a:0x1c2839,1);
  camera.position.set(x,1.6,0);camera.lookAt(center);
  panel.update({...view,...settings},'alpha-blend');
  renderer.render(scene,camera);
  const {calls,triangles}=renderer.info.render;
  captures.push({name,png:renderer.domElement.toDataURL().split(',')[1],calls,triangles,glError:gl.getError()});
 }
 panel.update(null,'opaque');
 renderer.render(scene,camera);
 const hiddenCalls=renderer.info.render.calls;
 const {geometry,material}=scene.getObjectByName('Stage controls');
 const atlas=material.uniforms.atlas.value;
 const pixels=atlas.image.width*atlas.image.height;
 atlas.dispose();material.dispose();geometry.dispose();
 const memory={...renderer.info.memory};
 renderer.dispose();
 return {captures,hiddenCalls,memory,pixels};
}

// Additional regression through tracked WebXR input, independent of pill taps.
// Never set scene state from the test. The editor panel selects palm mode.
async function installGestures(){
 const {XR_HAND_JOINTS}=await import('/ar/spatial/hand-joints.js');
 const names=XR_HAND_JOINTS.filter(n=>!n.endsWith('-finger-metacarpal'));
 const {inverseRigid,multiply}=await import('/ar/spatial/math.js');
 const f=fakeXR;
 // The shared mock normally exposes translations only. The palm sample also
 // supplies complete joint orientations so both existing skinned hands draw.
 const request=f.session.requestAnimationFrame.bind(f.session);
 f.session.requestAnimationFrame=callback=>request((time,frame)=>{
  const pose=frame.getJointPose.bind(frame);
  frame.getJointPose=(space,ref)=>space?.matrix?{transform:space}:pose(space,ref);
  callback(time,frame);
 });
 let left=null;
 function hand(side,joints){
  const map=joints?Object.fromEntries(joints.flatMap((v,i)=>v?[[v.matrix?XR_HAND_JOINTS[i]:names[i],v]]:[])):null;
  if(side==='right'){f.setHand(map);return;}
  if(joints){
   if(!left){
    left={handedness:'left',targetRayMode:'tracked-pointer',targetRaySpace:{kind:'ray'}};
    f.session.inputSources.push(left);
   }
   left.hand=new Map(Object.entries(map));
  }else if(left){
   f.session.inputSources.splice(f.session.inputSources.indexOf(left),1);
   left=null;
  }
 }
 f.rest=()=>{hand('left',null);hand('right',null);};
 f.palms=()=>{
  for(const side of ['left','right']){
   const mesh=xrAssets.host.renderer.virtualHands.meshes.get(side);
   const bind=mesh.inverseBindings.map(inverseRigid);
   const wrist=bind[mesh.jointOrder.indexOf(0)],sign=side==='left'?1:-1;
   const basis=[0,sign,0,0, 0,0,1,0, sign,0,0,0,
    -sign*(.046+wrist[14]),1.31-sign*wrist[12],-.49-wrist[13],1];
   const joints=[];
   mesh.jointOrder.forEach((id,i)=>{joints[id]={matrix:multiply(basis,bind[i])};});
   hand(side,joints);
  }
 };
 f.ring=()=>{
  for(const side of ['left','right']){
   const sign=side==='left'?-1:1,joints=Array(21).fill(null);
   joints[0]=[sign*.107,1.47,-.41];
   joints[4]=[sign*.012,1.43,-.45];
   joints[5]=[sign*.09,1.52,-.45];
   joints[8]=[sign*.012,1.61,-.45];
   joints[9]=[sign*.08,1.53,-.45];
   hand(side,joints);
  }
 };
 f.cup=t=>{
  // A cupped right hand at 45 degrees. Move and turn the wrist while
  // preserving all bone lengths and the flexion of each joint.
  const c=Math.cos(.4*t),s=Math.sin(.4*t);
  const pos=(x,y,z)=>{
   const q=-s*x+c*z;
   return [.14-.16*t+c*x+s*z,1.38+.15*t+(y+q)*Math.SQRT1_2,-.42-.10*t+(q-y)*Math.SQRT1_2];
  };
  const joints=[pos(0,0,0),pos(.024,.022,.008),pos(.045,.042,.018),pos(.060,.064,.030),pos(.072,.085,.042)];
  const lengths=[[38,25,20],[42,28,21],[38,26,20],[31,21,18]];
  for(let i=0;i<4;i++){
   const x=[.032,.010,-.012,-.034][i];
   let y=[.088,.092,.086,.076][i],z=0;
   joints.push(pos(x,y,z));
   for(let j=0;j<3;j++){
    const a=[.234,1.014,1.599][j],l=.001*lengths[i][j];
    y+=l*Math.cos(a);z+=l*Math.sin(a);
    joints.push(pos(x,y,z));
   }
  }
  hand('right',joints);
 };
 f.snapGesture=closed=>{
  const joints=Array(21).fill(null);
  joints[0]=[-.21,1.38,-.55];joints[4]=[-.215,1.497,-.511];
  joints[8]=[-.174,1.523,-.53];joints[9]=[-.2,1.46,-.55];
  joints[12]=closed?[-.196,1.494,-.512]:[-.204,1.438,-.532];
  hand('left',joints);
 };
}

async function verifySpatial(page,stage,capture){
 const data={stage,mode,provider:'Desktop mock WebXRSessionHost, ID01 FTC'};
 const read=()=>page.evaluate(()=>{
  const h=xrAssets.host,r=h.renderer,s=r.renderScene;
  const m=s.motions[0]?.transform;
  return {root:s.stageRoot.center,anchor:m?.anchor,height:m?.height,yaw:m?.yaw,display:s.display.phase,hands:r.virtualHands.active.length,
   palm:s.state.performance.palm,scan:s.motions[0]?.scanProgress,vr:s.stageState.target,
   lens:s.lens?.mode,actorLens:r.motionFrames[0]?.animation?.lens?.mode,
   telekinesis:s.state.telekinesis,impact:s.snapImpact?.kind,pulse:s.stageState.pulse,errors:h.state.current.errors};
 });
 const advance=async(n=2)=>{
  const start=await page.evaluate(()=>xrAssets.host.state.current.frames);
  await page.waitForFunction(target=>xrAssets.host.state.current.frames>=target,start+n,{timeout:5000});
 };
 const hit=async id=>{
  await page.evaluate(async id=>{
   const {buttons,WIDTH,HEIGHT}=await import('/ar/xr/objects/panel.js');
   const {point}=await import('/ar/spatial/math.js');
   const b=buttons(xrAssets.report().scene).find(b=>b.id===id&&b.enabled);
   if(!b)throw Error('Missing spatial cue '+id);
   const panel=xrAssets.host.renderer.renderScene.panel;
   fakeXR.aimAt(point(panel,[(b.x+b.w/2-.5)*WIDTH,(.5-b.y-b.h/2)*HEIGHT,0]));
   fakeXR.pinch(.06);
  },id);
  await page.waitForFunction(id=>xrAssets.host.renderer.renderScene.hover===id,id,{timeout:5000});
  await page.evaluate(()=>fakeXR.pinch(.012));
  await advance();
 };
 const alphaHoles=()=>page.evaluate(()=>{
  const h=xrAssets.host,{gl,layer}=h;
  const previous=gl.getParameter(gl.FRAMEBUFFER_BINDING);
  gl.bindFramebuffer(gl.FRAMEBUFFER,layer.framebuffer);
  const result=h.state.current.views.map(({viewport:v})=>{
   const rgba=new Uint8Array(v.width*v.height*4);
   gl.readPixels(v.x,v.y,v.width,v.height,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
   let holes=0;
   for(let j=3;j<rgba.length;j+=4)if(rgba[j]===0)holes++;
   return holes;
  });
  gl.bindFramebuffer(gl.FRAMEBUFFER,previous);
  if(gl.getError())throw Error('Lens readback failed');
  return result;
 });
 try{
  await page.evaluate(installGestures);
  for(const id of ['effects','effects:performance','performance:palm','back','presentation'])await hit(id);
  await page.evaluate(()=>{fakeXR.rest();fakeXR.aimAt([0,2.6,-1.4]);});
  await advance();
  data.initial=await read();
  assert.equal(await page.evaluate(()=>xrAssets.report().scene.performance.size),'palm');
  const unchanged=sample=>{
   assert.deepEqual(sample.errors,[]);
   assert.deepEqual(sample.root,data.initial.root);
   assert.equal(sample.vr,1);
  };

  await page.waitForFunction(()=>xrAssets.host.renderer.virtualHands.meshes.size===2);
  await page.evaluate(()=>fakeXR.palms());
  await page.waitForFunction(()=>{
   const s=xrAssets.host.renderer.renderScene;
   return s.state.performance.palm&&s.motions[0].scanProgress===1;
  },null,{timeout:6000});
  data.palm=await read();
  unchanged(data.palm);
  assert.equal(data.palm.height,.15);
  assert.equal(data.palm.hands,2);
  assert.ok(Math.abs(data.palm.anchor.x)<.005&&data.palm.anchor.y>1.32);
  await capture('palms');
  await page.evaluate(()=>fakeXR.rest());
  await page.waitForFunction(()=>{
   const s=xrAssets.host.renderer.renderScene;
   return !s.state.performance.palm&&s.motions[0].transform.height>.8&&s.motions[0].scanProgress==null;
  },null,{timeout:6000});
  data.returned=await read();
  unchanged(data.returned);
  assert.deepEqual(data.returned.anchor,data.initial.anchor);
  console.log('tracked palms and anchored stage PASS');

  data.closed=await alphaHoles();
  await page.evaluate(()=>fakeXR.ring());
  await page.waitForFunction(()=>xrAssets.host.renderer.renderScene.lens?.opacity>.95,null,{timeout:6000});
  data.lens=await read();unchanged(data.lens);
  assert.equal(data.lens.lens,1);assert.equal(data.lens.actorLens,1);
  data.open=await alphaHoles();
  assert.ok(data.open.every((n,i)=>n>data.closed[i]+1000));
  await capture('lens');
  await page.evaluate(()=>fakeXR.rest());
  await page.waitForFunction(()=>!xrAssets.host.renderer.renderScene.lens);
  data.afterLens=await alphaHoles();
  assert.deepEqual(data.afterLens,data.closed);
  console.log('two-hand X-Ray with transparent pixels in each eye PASS',data.open);

  await page.evaluate(()=>fakeXR.cup(0));
  await page.waitForFunction(()=>xrAssets.host.renderer.renderScene.state.telekinesis==='locked',null,{timeout:6000});
  await page.evaluate(()=>{
   let step=0;
   fakeXR.beforeFrame=now=>{
    fakeXR.cup(++step/25);
    if(step===25)delete fakeXR.beforeFrame;
    return now;
   };
  });
  await page.waitForFunction(()=>!fakeXR.beforeFrame,null,{timeout:6000});
  await advance();
  data.moved=await read();unchanged(data.moved);
  assert.equal(data.moved.telekinesis,'locked');
  assert.equal(data.moved.anchor.y,data.initial.anchor.y);
  assert.ok(data.moved.anchor.x<data.initial.anchor.x-.2&&data.moved.anchor.z<data.initial.anchor.z-.1);
  assert.ok(data.moved.yaw>data.initial.yaw+.4);
  await capture('telekinesis');
  await page.evaluate(()=>fakeXR.rest());
  await page.waitForFunction(()=>xrAssets.host.renderer.renderScene.state.telekinesis==='idle',null,{timeout:5000});
  console.log('tracked remote move and rotation PASS',data.moved.anchor,data.moved.yaw);

  for(const [kind,target] of [['exit','hidden'],['summon','visible']]){
   await page.evaluate(()=>fakeXR.snapGesture(true));
   await page.waitForFunction(()=>xrAssets.host.renderer.renderScene.snapFeedback?.phase==='ready',null,{timeout:6000});
   await page.evaluate(()=>fakeXR.snapGesture(false));
   await page.waitForFunction(expected=>xrAssets.host.renderer.renderScene.snapImpact?.kind===expected,kind,{timeout:3000});
   data[kind]=await read();unchanged(data[kind]);
   assert.ok(data[kind].pulse>0);
   await capture('snap-'+kind);
   await page.evaluate(()=>fakeXR.rest());
   await page.waitForFunction(target=>xrAssets.host.renderer.renderScene.display.phase===target,target,{timeout:12000});
  }
  data.final=await read();unchanged(data.final);
  assert.equal(data.final.display,'visible');
  console.log('left-hand snap charge, exit and summon PASS');
 }catch(error){
  data.error=String(error);data.last=await read().catch(()=>null);
  console.error('Spatial input failure',data.last);
  throw error;
 }finally{
  fs.writeFileSync(path.join(out,stage+'-spatial.json'),JSON.stringify(data,null,2));
 }
}

async function xrControls(browser,origin){
 const {mockXR}=require('./test-xr-check-ui.cjs');
 const page=await browser.newPage({viewport:{width:1280,height:1000}});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error'||m.text().includes('GL_INVALID'))errors.push(m.text().slice(0,800));});
 await page.addInitScript(mockXR);
 const stage=process.argv.find(a=>a.startsWith('--stage='))?.slice(8)??'studio';
 await page.goto(origin+'/ar/xr/?stage='+encodeURIComponent(stage)+'&showcase=1&preview=1&path='+mode+'&content=id01&tier=lite');
 await page.waitForFunction(()=>window.xrAssets&&!document.querySelector('#start-ar').disabled);
 // The classic launcher now starts stage-free. Use the same real preview
 // placement as the switch and soak tests before probing the stage pill.
 await page.evaluate(require('./test-stage-switch.cjs').attachShowcase,{stageId:stage,mode});
 await page.evaluate(()=>fakeXR.aimAt([0,1.156,-.896]));
 await page.click('#start-ar');
 await page.waitForFunction(()=>{
  const h=xrAssets.host;
  return h.state.current.errors.length||h.renderer?.renderScene?.pill?.opacity>.9&&h.renderer.motions.values().next().value?.metrics.drawnFrames>=4;
 },null,{timeout:60000});
 assert.deepEqual(await page.evaluate(()=>xrAssets.host.state.current.errors),[]);
 async function press(button,pinch=false){
  await page.evaluate(async({button,pinch})=>{
   const {PILL_BUTTONS,PILL_WIDTH,PILL_METRES}=await import('/ar/xr/objects/stage/pill.js');
   const m=xrAssets.host.renderer.renderScene.pill.matrix;
   const dx=(PILL_BUTTONS.find(b=>b.id===button).x-PILL_WIDTH/2)*PILL_METRES;
   fakeXR.aimAt([0,1,2].map(i=>m[12+i]+m[i]*dx));
   fakeXR.pinch=gap=>fakeXR.setHand({wrist:[.14,1.2,-.38],'thumb-tip':[.14,1.28,-.39],'index-finger-tip':[.14+gap,1.28,-.39]});
   if(pinch)fakeXR.pinch(.055);
  },{button,pinch});
  await page.waitForFunction(id=>xrAssets.host.renderer.renderScene.pill?.focus===id,button);
  // Respect the UI cooldown. Send the trigger through the XR session itself.
  await page.waitForTimeout(310);
  const at=await page.evaluate(pinch=>{
   if(pinch)fakeXR.pinch(.013);else fakeXR.session.press();
   return xrAssets.host.state.current.frames;
  },pinch);
  await page.waitForFunction(first=>xrAssets.host.state.current.frames>=first+3,at);
  await page.evaluate(pinch=>{if(pinch)fakeXR.pinch(.055);else fakeXR.session.release();},pinch);
  await page.waitForFunction(first=>xrAssets.host.state.current.frames>=first+5,at);
  if(pinch)await page.evaluate(()=>fakeXR.setHand(null));
 }
 const record=()=>page.evaluate(()=>{
  const h=xrAssets.host,s=h.renderer.renderScene;
  return {frames:h.state.current.frames,float:h.renderer.diagnosticsSnapshot().motions[0]?.float,time:s.clock.time,beat:s.clock.beat,actor:h.renderer.motions.values().next().value?.playbackPosition,playing:s.pill?.playing,bullet:s.pill?.bullet,pulse:s.stageState.pulse,snap:s.snapImpact?.kind,phase:s.display.phase,
   id:s.stageState.id,vr:s.stageState.target,reveal:s.stageState.reveal,present:s.state.presentation,
   meshes:h.renderer.stage.box.C.children.filter(m=>m.name==='Stage controls'&&m.visible).length,
   errors:h.state.current.errors,eyes:h.state.current.eyes};
 });
 async function capture(suffix){
  const png=await page.evaluate(()=>{
   const {gl,layer}=xrAssets.host,w=layer.framebufferWidth,h=layer.framebufferHeight;
   const src=gl.getParameter(gl.FRAMEBUFFER_BINDING),bytes=new Uint8Array(w*h*4);
   gl.bindFramebuffer(gl.FRAMEBUFFER,layer.framebuffer);
   gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
   gl.bindFramebuffer(gl.FRAMEBUFFER,src);
   if(gl.getError())throw Error('XR layer pixel readback failed');
   const canvas=document.createElement('canvas');
   canvas.width=w;canvas.height=h;
   const ctx=canvas.getContext('2d'),shot=ctx.createImageData(w,h);
   for(let y=0;y<h;y++)shot.data.set(bytes.subarray(4*y*w,4*(y+1)*w),4*(h-y-1)*w);
   ctx.putImageData(shot,0,0);
   return canvas.toDataURL().split(',')[1];
  });
  fs.writeFileSync(path.join(out,stage+'-'+suffix+'.png'),Buffer.from(png,'base64'));
 }
 const initial=await record();
 assert.deepEqual(initial.eyes,['left','right']);
 assert.equal(initial.float,mode==='float');
 assert.deepEqual([initial.id,initial.playing,initial.meshes,initial.vr],[stage,true,1,1]);
 await capture('controller');
 await press('play');
 const paused=await record();
 assert.equal(paused.playing,false);
 await press('reality');
 await page.waitForFunction(()=>xrAssets.host.renderer.renderScene.stageState.reveal===0);
 const mr=await record();
 assert.deepEqual([mr.vr,mr.time,mr.meshes],[0,paused.time,1],'switch remains active while paused');
 await capture('mr');
 await press('reality',true);
 await page.waitForFunction(()=>xrAssets.host.renderer.renderScene.stageState.reveal===1);
 await press('play',true);
 await page.waitForFunction(t=>xrAssets.host.renderer.renderScene.clock.time>t+.1,paused.time);
 await press('bullet');
 const frozen=await record();
 assert.equal(frozen.bullet,true);
 await page.waitForTimeout(300);
 const held=await record();
 assert.equal(held.time,frozen.time);
 assert.ok(held.frames>frozen.frames,'display keeps refreshing while the show is frozen');
 assert.ok(Number.isFinite(held.actor)&&Number.isFinite(held.beat));
 assert.deepEqual([held.actor,held.beat],[frozen.actor,frozen.beat]);
 if(process.argv.includes('--spatial'))await capture('frozen');
 if(process.argv.includes('--venues')){
  await press('palm');
  await page.waitForFunction(()=>xrAssets.host.renderer.renderScene.pill?.palmMode===true);
  await press('palm',true);
  await page.waitForFunction(()=>xrAssets.host.renderer.renderScene.pill?.palmMode===false);
  const venues=require('../../ar/content/stages/catalog.json').items.map(i=>i.id);
  assert.ok(venues.includes(stage));
  const results=[];
  await page.evaluate(()=>{window.originalActor=xrAssets.host.renderer.motions.values().next().value;});
  for(let i=1;i<=venues.length;i++){
   const next=venues[(venues.indexOf(stage)+i)%venues.length];
   await page.evaluate(()=>{window.previousHost=xrAssets.host.renderer.stage;});
   await press('venue',i%2===0);
   await page.waitForFunction(id=>{
    const {host,scene}=xrAssets,r=host.renderer;
    return !scene.venueChange&&r.stage?.id===id&&r.renderScene.stageState.reveal===1&&r.renderScene.pill?.opacity>.8;
   },next,{timeout:45000});
   const state=await record();
   const resources=await page.evaluate(()=>{
    const r=xrAssets.host.renderer;
    return {disposed:previousHost.disposed,sameActor:r.motions.values().next().value===originalActor,
     stage:r.diagnosticsSnapshot().stage,errors:xrAssets.host.state.current.errors};
   });
   assert.deepEqual([state.id,state.time,state.bullet,resources.disposed,resources.sameActor,resources.errors],
    [next,frozen.time,true,true,true,[]]);
   results.push({state,resources});
   await capture('to-'+next);
  }
  fs.writeFileSync(path.join(out,stage+'-rotation.json'),JSON.stringify(results,null,2));
  console.log('PASS palm selection, four cold swaps while frozen, identical actor and disposed hosts');
 }
 await press('bullet',true);
 assert.equal((await record()).bullet,false);
 if(process.argv.includes('--venues')){
  // Hold the next network load while the real XR callback loop keeps
  // preparing FTC frames. A released external clock used to drift here.
  await page.evaluate(()=>{
   const fetch=window.fetch;
   let release;
   const hold=new Promise(resolve=>{release=resolve;});
   window.delayed={requested:false,release(){window.fetch=fetch;release();}};
   window.fetch=async (url,init)=>{
    if(/\.glb(?:\?.*)?$/i.test(String(url))){delayed.requested=true;await hold;}
    return fetch.call(window,url,init);
   };
  });
  let gap;
  try{
   await press('venue');
   await page.waitForFunction(()=>delayed.requested&&xrAssets.host.renderer.stagePending);
   gap=await page.evaluate(async()=>{
    const h=xrAssets.host,r=h.renderer,a=r.motions.values().next().value;
    const before=h.state.current.frames,rows=[];
    while(h.state.current.frames<before+20){
     await new Promise(requestAnimationFrame);
     rows.push([h.state.current.frames,r.renderScene.actorTime,a.externalClock,a.playbackPosition,r.stagePending]);
    }
    return rows;
   });
  }finally{await page.evaluate(()=>delayed.release());}
  assert.ok(gap.length>0&&gap.at(-1)[0]-gap[0][0]>=16,JSON.stringify(gap));
  for(const [,time,external,actual,pending] of gap)
   assert.deepEqual([time,external,actual,pending],[gap[0][1],gap[0][1],gap[0][1],true]);
  await page.waitForFunction(()=>!xrAssets.scene.venueChange,null,{timeout:45000});
  const returned=await page.evaluate(async stage=>{
   const {scene,host}=xrAssets;
   await scene.changeVenue(stage);
   const resident=host.renderer.stage;
   await scene.changeVenue(stage);
   return {same:resident===host.renderer.stage,stage:resident.id};
  },stage);
  assert.deepEqual(returned,{same:true,stage});
  // The state transition finishes after the current input snapshot. Wait
  // for the first interactive frame before resolving button coordinates.
  await page.waitForFunction(()=>xrAssets.host.renderer.renderScene.pill?.opacity>.8);
  fs.writeFileSync(path.join(out,stage+'-clock-gap.json'),JSON.stringify(gap));
  console.log('PASS delayed GLB load keeps playing FTC locked to the scene, resident selection reuses its host');
 }
 await press('snap');
 const burst=await record();
 assert.equal(burst.snap,'summon');
 assert.ok(burst.pulse>0);
 await press('replay');
 const replay=await record();
 assert.ok(replay.time<burst.time&&replay.phase!=='visible','replay restarts the timeline and the entrance');
 await page.waitForFunction(()=>xrAssets.host.renderer.renderScene.pill?.opacity>.9);
 await press('menu');
 const menu=await record();
 assert.equal(menu.meshes,0);
 assert.deepEqual(menu.errors,[]);
 fs.writeFileSync(path.join(out,stage+'-controls.json'),JSON.stringify({
  stage,mode,provider:'Desktop mock WebXRSessionHost, ID01 FTC',initial,paused,mr,frozen,held,burst,replay,menu
 },null,2));
 if(process.argv.includes('--spatial'))await verifySpatial(page,stage,capture);
 await page.click('#stop');
 await page.waitForFunction(()=>xrAssets.host.phase==='idle');
 assert.deepEqual(errors,[]);
 await page.close();
 console.log('mock XR controls, pause, MR while frozen, resume, bullet time, snap, replay and menu PASS');
}

async function browserTests(){
 const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
 fs.mkdirSync(out,{recursive:true});
 const server=spawn(process.env.PYTHON||'python',['-u','tools/stages/serve-probe.py','--port','0'],
  {cwd:root,windowsHide:true,stdio:['ignore','pipe','ignore']});
 let browser;
 try{
  const port=await new Promise((resolve,reject)=>{
   server.stdout.once('data',d=>resolve(Number(d.toString().trim())));
   server.once('error',reject);server.once('exit',code=>reject(Error('probe server exited '+code)));
  });
  const origin='http://127.0.0.1:'+port;
  browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||'C:/Program Files/Google/Chrome/Application/chrome.exe'});
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error'||m.text().includes('GL_INVALID'))errors.push(m.text().slice(0,800));});
  await page.goto(origin+'/ar/content/catalog.json');
  const {captures,hiddenCalls,memory,pixels}=await page.evaluate(renderPlate);
  for(const {name,png,calls,triangles,glError} of captures){
   fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(png,'base64'));
   assert.equal(calls,1);
   assert.equal(glError,0);
   assert.ok(triangles>100&&triangles<600);
  }
  assert.deepEqual(errors,[]);
  assert.equal(hiddenCalls,0);
  assert.deepEqual(memory,{geometries:0,textures:0});
  assert.ok(pixels*4*4/3<1024*1024);
  console.log('stage pill glass rendering PASS',captures[0].triangles,'triangles, 1 draw,',pixels*4*4/3,'texture bytes incl. mip estimate');
  if(process.argv.includes('--xr')||process.argv.includes('--spatial'))await xrControls(browser,origin);
 }finally{await browser?.close();server.kill();}
}
controls().then(()=>(process.argv.includes('--browser')||process.argv.includes('--xr')||process.argv.includes('--spatial'))?browserTests():null).catch(e=>{console.error(e);process.exitCode=1;});
