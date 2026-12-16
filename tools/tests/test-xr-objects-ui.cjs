const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {mockXR}=require('./test-xr-check-ui.cjs');
const origin=process.env.TEST_ORIGIN||'http://localhost:18765';
const screenshots=path.join(__dirname, '../../test-results/xr-assets');

function driveHands(){
 const f=window.fakeXR;
 const fingerNames=['index','middle','ring','pinky'];
 const jointNames=['phalanx-proximal','phalanx-intermediate','phalanx-distal','tip'];
 const finger=(joints,name,points)=>jointNames.forEach((part,i)=>{joints[`${name}-finger-${part}`]=points[i];});
 f.hand=(p,closed)=>{
  const a=(x,y,z=0)=>[p[0]+x,p[1]+y,p[2]+z],gap=closed?.006:.030;
  const joints={'wrist':a(-.02,-.075,.01),'thumb-tip':a(-gap,0),'index-finger-tip':a(gap,0),
   'thumb-metacarpal':a(-.04,-.045),'thumb-phalanx-proximal':a(-.037,-.025),'thumb-phalanx-distal':a(-.026,-.012)};
  for(const [i,finger] of fingerNames.entries()){
   for(const [k,part] of jointNames.entries()){
    const name=`${finger}-finger-${part}`;joints[name]??=a(.007+i*.015,-.038+k*.013);
   }
  }
  f.setHand(joints);
 };
 f.grasp=(p,closed,missing=null)=>{
  const a=(x,y,z)=>[p[0]+x,p[1]+y,p[2]+z];
  const joints=missing==='wrist'?{}:{wrist:a(0,-.053,.046)};
  for(const [i,name] of fingerNames.entries()){
   const x=(i-1.5)*.022;
   const root=a(x,.033,.047);
   const points=closed?[root,a(x,.040,.021),a(x,.026,.006),a(x,.003,.014)]:
    [root,a(x,.059,.047),a(x,.077,.047),a(x,.092,.047)];
   finger(joints,name,points);
  }
  if(missing==='ring')delete joints['ring-finger-tip'];
  f.setHand(joints);
 };
 f.flick=(p,bent)=>{
  const a=(x,y,z=0)=>[p[0]+x,p[1]+y,p[2]+z];
  const joints={wrist:a(-.144,-.02,.028)};
  for(const [i,name] of fingerNames.entries()){
   const z=i*.019;
   const points=i===0&&bent?[a(-.083,0),a(-.064,-.010),a(-.074,-.021),a(-.092,-.013)]:
    [a(-.083,0,z),a(-.056,0,z),a(-.035,0,z),a(-.018,0,z)];
   finger(joints,name,points);
  }
  f.setHand(joints);
 };
 f.snap=(mode='snap',side='left')=>new Promise(resolve=>{
  const left=side==='left'?{handedness:'left',targetRayMode:'tracked-pointer',targetRaySpace:{kind:'ray'},hand:new Map()}:null;
  if(left)f.session.inputSources.push(left);
  const a=([x,y,z])=>[x-.20,y+1.45,z-.55];
  const recovering=mode==='charge-recover';
  const index=recovering?[-.032,.047,.039]:mode==='charge-gentle'?[-.043,.047,.039]:mode.endsWith('relaxed-index')?[-.034,.064,.048]:[.026,.073,.020];
  const sample=(middle,thumb=[-.015,.047,.039])=>({wrist:a([-.01,-.07,0]),
   'thumb-tip':a(thumb),'index-finger-tip':a(index),
   'middle-finger-phalanx-proximal':a([0,.01,0]),'middle-finger-tip':middle&&a(middle)});
  const start=mode==='charge-near'?[.013,.044,.038]:[.004,.044,.038],end=[-.004,-.012,.018];
  const contact=sample(start,recovering?[-.009,.047,.039]:undefined),release=sample(end),phases=[];
  const holdFrames=mode==='charge-early'?38:mode.startsWith('charge-')?74:mode==='single-contact'?1:2;
  const frames=Array(holdFrames).fill(contact);
  if(recovering){
   frames.splice(24,0,...Array(12).fill({}));
   frames.push(...Array(18).fill({}));
  }
  if(mode==='charge-gentle'){
   for(let i=1;i<=20;i++)frames.push(sample(start,[-.015-i*.002,.047,.039]));
  }else if(mode==='open')frames.push(sample(start,[-.052,.048,.055]));
  else if(mode==='slow'){
   for(let i=1;i<=30;i++)frames.push(sample(start.map((v,j)=>v+(end[j]-v)*i/30)));
  }else{
   if(mode==='interrupted')frames.push(sample(null));
   frames.push(release);
  }
  frames.push(frames.at(-1));
  let time;
  f.beforeFrame=now=>{
   const phase=window.xrAssets?.report().scene?.snapPhase;
   if(phase&&phases.at(-1)!==phase)phases.push(phase);
   time=time===undefined?now:time+20;
   const joints=frames.shift();
   if(left)left.hand=new Map(Object.entries(joints));
   else f.setHand(joints);
   if(!frames.length){
    if(left)f.session.inputSources.splice(f.session.inputSources.indexOf(left),1);
    delete f.beforeFrame;resolve(phases);
   }
   return time;
  };
 });
 f.menuPinch=(...poses)=>new Promise(resolve=>{
  const left={handedness:'left',targetRayMode:'tracked-pointer',targetRaySpace:{kind:'ray'},hand:new Map()};
  f.session.inputSources.push(left);
  const frames=poses.flatMap(([gap,count])=>Array(count).fill(gap));
  let time;
  f.beforeFrame=now=>{
   time=time===undefined?now:time+20;
   if(!frames.length){
    f.session.inputSources.splice(f.session.inputSources.indexOf(left),1);
    delete f.beforeFrame;resolve();
   }else{
    const gap=frames.shift();
    left.hand=new Map(gap===null?[]:[
     ['wrist',[-.37,1.25,-.35]],['thumb-tip',[-.37,1.32,-.36]],['index-finger-tip',[-.37+gap,1.32,-.36]],
    ]);
   }
   return time;
  };
 });
 // Exercise the active two-hand menu route. Keep the negative pinch/tracking-loss checks above.
 f.pokeMenu=()=>new Promise(resolve=>{
  // The anchored replay enters with a different yaw. Keep the palm facing the viewer.
  const c=Math.cos(f.viewerYaw),s=Math.sin(f.viewerYaw);
  const at=(dx,dy,dz=0)=>[f.viewerX+c*(dx-.15)+s*(dz-.42),1.52+dy,c*(dz-.42)-s*(dx-.15)];
  const joints={wrist:at(0,-.08),'thumb-tip':at(-.07,0)};
  fingerNames.forEach((name,i)=>finger(joints,name,[0,.03,.055,.078].map(d=>at((i-1.5)*.022,d))));
  const left={handedness:'left',targetRayMode:'tracked-pointer',targetRaySpace:{kind:'ray'},hand:new Map(Object.entries(joints))};
  const right=f.session.inputSources.find(s=>s.handedness==='right'),previous=right.hand;
  f.session.inputSources.push(left);
  let frame=0;
  f.beforeFrame=now=>{
   if(frame===0)f.setHand(null);
   if(frame===15)f.setHand({'index-finger-tip':at(0,-.03,.024)});
   if(frame===25){
    right.hand=previous;
    f.session.inputSources.splice(f.session.inputSources.indexOf(left),1);
    delete f.beforeFrame;resolve();
   }
   frame++;
   return now;
  };
 });
 f.palm=(side,position,up=true)=>{
  let joints=null;
  if(position){
   const mirror=(side==='left'?1:-1)*(up?1:-1);
   const at=(x,z)=>[position[0]+x*mirror,position[1],position[2]+z];
   joints={wrist:position,'thumb-tip':at(-.067,-.032)};
   for(const [i,name] of fingerNames.entries()){
    const x=(i-1.5)*.022;
    finger(joints,name,[at(x,-.052),at(x,-.075),at(x,-.091),at(x,-.108)]);
   }
  }
  if(side==='right'){f.setHand(joints);return;}
  if(f.palmSource){
   f.session.inputSources.splice(f.session.inputSources.indexOf(f.palmSource),1);
   f.palmSource=null;
  }
  if(joints){
   f.palmSource={handedness:side,targetRayMode:'tracked-pointer',targetRaySpace:{kind:'ray'},hand:new Map(Object.entries(joints))};
   f.session.inputSources.push(f.palmSource);
  }
 };
 f.addTable=()=>f.planes.push({planeSpace:{kind:'plane',matrix:[1,0,0,0,0,1,0,0,0,0,1,0,0,.78,-1.25,1]},
  polygon:[{x:-.8,y:0,z:-.45},{x:.8,y:0,z:-.45},{x:.8,y:0,z:.45},{x:-.8,y:0,z:.45}],orientation:'horizontal',lastChangedTime:2,semanticLabel:'table'});
}

(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']}),errors=[];
 const open=async(prefix,query='')=>{
  const page=await browser.newPage({viewport:{width:1000,height:840},ignoreHTTPSErrors:true});
  page.on('pageerror',e=>errors.push(e.message));await page.addInitScript(mockXR);await page.addInitScript(driveHands);
  await page.goto(`${origin}/${prefix}/xr/${query}`);await page.locator('#start-ar:enabled').waitFor();return page;
 };
 const drive=async(page,method,...args)=>{
  const frame=await page.evaluate(({method,args})=>{fakeXR[method](...args);return xrObjects.report().session.current.frames;},{method,args});
  await page.waitForFunction(frame=>xrObjects.report().session.current.frames>=frame+2,frame,{polling:25});
 };
 const pose=(page,p,closed)=>drive(page,'hand',p,closed);
 const aimButton=async(page,id,label)=>{
  await page.evaluate(async ({id,label})=>{
   const {buttons,WIDTH,HEIGHT}=await import('./objects/panel.js');
   const b=buttons(xrObjects.report().scene).find(b=>b.id===id);
   if(!b)throw new Error(`Missing spatial button ${id}`);
   if(!b.enabled||label&&!b.label.includes(label))throw new Error(`Unexpected spatial button ${b.label}`);
   fakeXR.aimAt([.43+(b.x+b.w/2-.5)*WIDTH,1.66+(.5-b.y-b.h/2)*HEIGHT,-1.22]);
  },{id,label});
 };
 const click=async(page,id,label)=>{
  await aimButton(page,id,label);
  await pose(page,[-.26,1.16,-.23],false);
  if(id==='exit')await page.evaluate(()=>fakeXR.hand([-.26,1.16,-.23],true));
  else await pose(page,[-.26,1.16,-.23],true);
 };
 const mode=async(page,id)=>{await click(page,'gestures');await click(page,id);await click(page,'back');};
 const shootHud=async(page,name)=>{
  await page.waitForTimeout(270);
  const data=await page.evaluate(()=>xrAssets.host.renderer.hudCanvas.toDataURL().split(',')[1]);
  fs.writeFileSync(path.join(screenshots,`${name}.png`),Buffer.from(data,'base64'));
 };
 try{
  fs.mkdirSync(screenshots,{recursive:true});
  if(process.argv.includes('--preset-only')){
   await checkPreset();
   assert.deepEqual(errors,[]);
   return;
  }
  if(process.argv.includes('--hand-only')){
   await checkHand();
   assert.deepEqual(errors,[]);
   return;
  }
  if(process.argv.includes('--table-only')){
   await checkTable();
   assert.deepEqual(errors,[]);
   return;
  }
  const tracePage=await open('ar','?snapTrace=1'),reports=[];
  assert.equal(await tracePage.locator('#snap-trace').isVisible(),true);
  await tracePage.route('**/ar/report',async route=>{
   const payload=route.request().postDataJSON();
   if(['xr-crash-log','xr-crash-survivor'].includes(payload.kind)){
    assert.doesNotMatch(JSON.stringify(payload),/"(?:samples|jointIndices|jointMatrices|joints)"\s*:/);
   }else reports.push(payload);
   await route.fulfill({status:201,json:{saved:true,id:'snap-trace-test.json'}});
  });
  await tracePage.click('#start-vr');
  await tracePage.waitForFunction(()=>xrAssets.report().scene?.planes>0);
  await tracePage.evaluate(()=>{
   const renderer=xrAssets.host.renderer,gl=renderer.gl,draw=renderer.drawRay;
   window.aimedPanel=new Map();
   renderer.drawRay=function(vp,frame,ray){
    if(ray.panelHit!=='button'||this.lastHover!=='add')return draw.call(this,vp,frame,ray);
    const [x,y,z]=ray.end,clip=row=>vp[row]*x+vp[row+4]*y+vp[row+8]*z+vp[row+12];
    const [vx,vy,width,height]=gl.getParameter(gl.VIEWPORT),w=clip(3);
    const px=Math.floor(vx+width*(.5+.5*clip(0)/w)),py=Math.floor(vy+height*(.5+.5*clip(1)/w));
    const pixel=()=>{
     const rgba=new Uint8Array(4);
     gl.readPixels(px,py,1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
     return Array.from(rgba);
    };
    const before=pixel();
    draw.call(this,vp,frame,ray);
    aimedPanel.set(vx,{before,after:pixel(),end:ray.end});
    if(aimedPanel.size===2)delete this.drawRay;
   };
  });
  await aimButton(tracePage,'add');
  await pose(tracePage,[-.26,1.16,-.23],false);
  await tracePage.waitForFunction(()=>aimedPanel.size===2);
  for(const {before,after,end} of await tracePage.evaluate(()=>Array.from(aimedPanel.values()))){
   assert.ok(Math.abs(end[2]+1.22)<.0001,'Ray terminates at the panel plane');
   assert.equal(before[3],255,'The button is already drawn');
   assert.ok(after[2]>225&&after[2]>before[2]+20,'The cursor is visible over the button in both eyes');
  }
  await tracePage.evaluate(()=>{
   const renderer=xrAssets.host.renderer,draw=renderer.snapCharge.draw.bind(renderer.snapCharge);
   window.snapVisuals=new Set();
   renderer.snapCharge.draw=(vp,viewer,feedback,time)=>{
    if(feedback)snapVisuals.add(feedback.phase);
    return draw(vp,viewer,feedback,time);
   };
  });
  assert.deepEqual(await tracePage.evaluate(()=>fakeXR.snap('charge-near')),[],'Fingers held close without contact show no charge effect');
  assert.deepEqual(await tracePage.evaluate(()=>fakeXR.snap('charge-early')),['charging']);
  assert.deepEqual(await tracePage.evaluate(()=>fakeXR.snap('charge-gentle')),['charging','ready','released']);
  assert.equal(await tracePage.evaluate(()=>xrAssets.report().scene.menu),'home','Gentle release close to the index finger does not pinch the pointed button');
  assert.deepEqual(await tracePage.evaluate(()=>[...snapVisuals]),['charging','ready','released']);
  await tracePage.evaluate(()=>{
   const renderer=xrAssets.host.renderer,render=renderer.render.bind(renderer),texture=renderer.drawTexture.bind(renderer);
   window.showOverlays={hidden:false,clean:false,hudWhileHidden:0};
   renderer.render=(frame,scene,fb)=>{
    showOverlays.hidden=scene.state.presentation;
    if(scene.state.presentation)showOverlays.clean=!scene.panel&&!scene.hover&&!scene.rays.length&&!scene.guides.length&&
     !scene.hits.length&&!scene.preview&&!scene.joints;
    return render(frame,scene,fb);
   };
   renderer.drawTexture=(image,...args)=>{
    if(showOverlays.hidden&&image===renderer.hudTexture)showOverlays.hudWhileHidden++;
    return texture(image,...args);
   };
  });
  await click(tracePage,'presentation','隐藏面板');
  assert.deepEqual(await tracePage.evaluate(()=>showOverlays),{hidden:true,clean:true,hudWhileHidden:0});
  await pose(tracePage,[-.26,1.16,-.23],false);
  await tracePage.evaluate(()=>fakeXR.aimAt([.43,1.728,-1.22]));
  await pose(tracePage,[-.26,1.16,-.23],true);
  assert.equal(await tracePage.evaluate(()=>xrAssets.report().scene.menu),'home','Hidden panel positions cannot open menus');
  await tracePage.evaluate(()=>fakeXR.menuPinch([.060,3],[.012,20],[null,3],[.012,48]));
  assert.equal(await tracePage.evaluate(()=>xrAssets.report().scene.presentation),true,'Brief pinches and tracking loss cannot toggle presentation');
  await tracePage.evaluate(()=>fakeXR.pokeMenu());
  assert.equal(await tracePage.evaluate(()=>xrAssets.report().scene.presentation),false,'Holding a palm menu poke restores the UI once');
  assert.equal(await tracePage.evaluate(()=>showOverlays.hudWhileHidden),0);
  assert.equal(await tracePage.evaluate(()=>xrAssets.host.gl.getError()),0);
  await tracePage.click('#stop');
  await tracePage.locator('#save-trace:enabled').waitFor();
  assert.equal(reports.length,0,'Hand samples are sent only on explicit save');
  await tracePage.click('#save-trace');
  await tracePage.waitForFunction(()=>document.getElementById('trace-status').textContent.includes('已保存到电脑'));
  const [snapTraceReport]=reports;
  assert.equal(snapTraceReport.type,'xr-snap-trace');
  assert.equal(snapTraceReport.kind,'snap');
  assert.equal(snapTraceReport.mode,'charge');
  assert.equal(snapTraceReport.handedness,'left');
  assert.ok(snapTraceReport.samples.some(([,joints,detected])=>detected&&joints.slice(0,3).every(v=>v===0)));
  assert.deepEqual(snapTraceReport.jointIndices,[0,4,8,9,11,12]);
  await tracePage.close();

  const page=await open('ar','?snap=quick'),requests=[];page.on('request',r=>requests.push(r.url()));
  assert.equal(await page.locator('#snap-trace').isHidden(),true);
  await page.evaluate(()=>fakeXR.addTable());await page.click('#start-ar');
  await page.waitForFunction(()=>xrObjects.report().scene?.planes===2);
  assert.deepEqual(await page.evaluate(()=>fakeXR.requests[0].required),['local-floor','hand-tracking']);
  assert.equal(await page.evaluate(()=>xrObjects.report().scene.pending),null);
  await page.evaluate(()=>{fakeXR.aimAt([-.2,.78,-1.23]);fakeXR.session.select();});
  assert.equal(await page.evaluate(()=>xrObjects.report().scene.objects.length),0,'Controllers cannot operate the scene');
  assert.equal(await page.evaluate(()=>xrAssets.report().scene.bones),false,'Debug bones start hidden');
  await page.evaluate(()=>{
   const objects=xrAssets.host.renderer.objects,draw=objects.draw.bind(objects);
   window.debugHandDrawn=false;objects.draw=(p,v,items,hand,target,progress)=>{debugHandDrawn=!!hand;return draw(p,v,items,hand,target,progress);};
   fakeXR.session.inputSources[0].handedness='left';
  });
  await aimButton(page,'add');await pose(page,[-.26,1.16,-.23],false);await pose(page,[-.26,1.16,-.23],true);
  assert.equal(await page.evaluate(()=>xrAssets.report().scene.menu),'home','Left-hand pinch cannot open the asset library');
  assert.equal(await page.evaluate(()=>xrAssets.report().scene.hands),0);
  await page.evaluate(()=>{fakeXR.session.inputSources[0].handedness='right';});
  await pose(page,[-.26,1.16,-.23],false);
  assert.equal(await page.evaluate(()=>debugHandDrawn),false,'Tracking the right hand does not make debug bones visible');
  await click(page,'gestures','手部调试');await click(page,'bones','显示右手骨架');
  assert.equal(await page.evaluate(()=>debugHandDrawn),true,'Debug switch renders the right hand');
  await page.evaluate(()=>{fakeXR.session.inputSources[0].handedness='left';});
  await pose(page,[-.26,1.16,-.23],false);
  assert.equal(await page.evaluate(()=>debugHandDrawn),false,'Left hand remains hidden with debug active');
  await page.evaluate(()=>{fakeXR.session.inputSources[0].handedness='right';});
  await click(page,'bones','隐藏右手骨架');await click(page,'back');
  await page.evaluate(()=>{
   window.draws=[];const gl=xrObjects.host.gl,original=gl.drawArraysInstanced.bind(gl);
   gl.drawArraysInstanced=(...args)=>{
    if(draws.length<20)draws.push({count:args[3],target:gl.getParameter(gl.FRAMEBUFFER_BINDING)===fakeXR.layer.framebuffer,viewport:Array.from(gl.getParameter(gl.VIEWPORT))});
    original(...args);
   };
  });
  await click(page,'add');
  const objectIds=['cup','ball','box','yes_hand','jake','kunkun','shiba','squirtle','human_100k'].map(id=>`object:${id}`);
  assert.deepEqual(await page.evaluate(()=>xrObjects.report().scene.options.map(item=>item.id)),[...objectIds.slice(0,3),'console:dimension-console',...objectIds.slice(3),'table:display-table']);
  await click(page,'asset:object:ball');await page.waitForFunction(()=>xrObjects.report().scene.pending==='对照球');
  await click(page,'cancel');assert.equal(await page.evaluate(()=>xrAssets.report().scene.pending),null);
  await click(page,'add');
  await page.evaluate(()=>fakeXR.aimAt([-.2,.78,-1.23]));
  await pose(page,[-.26,1.16,-.23],false);await pose(page,[-.26,1.16,-.23],true);
  assert.equal(await page.evaluate(()=>xrObjects.report().scene.objects.length),0,'The picker blocks placement behind it');
  await click(page,'asset:object:cup');await page.waitForFunction(()=>xrObjects.report().scene.pending==='测试杯');
  await page.evaluate(()=>fakeXR.aimAt([-.5,2,-1]));
  await pose(page,[-.26,1.16,-.23],false);await pose(page,[-.26,1.16,-.23],true);
  assert.match(await page.evaluate(()=>xrObjects.report().scene.hint),/出现圆环/);
  await page.evaluate(()=>fakeXR.aimAt([-.2,.78,-1.23]));
  await page.waitForFunction(()=>xrObjects.report().scene.aimedSurface==='桌面');
  assert.equal(await page.evaluate(()=>xrObjects.report().scene.objects.length),0,'A pinch made before aiming does not place');
  assert.match(await page.evaluate(()=>xrObjects.report().scene.hint),/瞄准圆环/);
  await pose(page,[-.26,1.16,-.23],false);await pose(page,[-.26,1.16,-.23],true);
  await page.waitForFunction(()=>xrObjects.report().scene.objects[0]?.name==='测试杯');
  assert.match(await page.evaluate(()=>xrObjects.report().scene.hint),/已放置 测试杯/);
  await page.evaluate(()=>fakeXR.snap('single-contact'));
  await page.waitForFunction(()=>xrAssets.report().scene.display.phase==='visible');
  const first=await page.evaluate(()=>xrObjects.report().scene.objects[0]);
  assert.ok(first.position.y>.80&&first.position.y<.85);
  await click(page,'floor','地面高度');await click(page,'raise-floor','抬高 1 cm');
  assert.ok(await page.evaluate(()=>Math.abs(xrAssets.report().scene.floors[0].y-.01)<.0001));
  assert.ok(await page.evaluate(y=>Math.abs(xrAssets.report().scene.objects[0].position.y-y)<.004,first.position.y),'Floor offset leaves the table and its cup at their tracked height');
  await click(page,'reset-floor','恢复默认');await click(page,'back');
  await page.evaluate(()=>{fakeXR.unlocatedPlanes=true;});
  await page.waitForFunction(()=>xrObjects.host.state.current.locatedPlanes===0);
  assert.equal(await page.evaluate(()=>xrObjects.report().scene.planes),2,'Room colliders survive when planes leave the field of view');
  await page.evaluate(()=>{fakeXR.unlocatedPlanes=false;});
  const trace=await page.evaluate(()=>draws);
  assert.ok(trace.some(d=>d.target&&d.viewport[2]===500)&&trace.some(d=>d.target&&d.viewport[0]===500&&d.viewport[2]===524));
  await click(page,'bigger');
  assert.ok((await page.evaluate(()=>xrObjects.report().scene.objects[0].size))>first.size*1.4);
  await page.evaluate(()=>fakeXR.aimAt([-1,1,-1]));
  const target=()=>page.evaluate(()=>{const p=xrObjects.report().scene.objects[0].position;return [p.x,p.y,p.z+.038];});
  const close=await target(),viewer=[0,1.6,0],far=close.map((value,i)=>value*.75+viewer[i]*.25);
  await page.evaluate(()=>{fakeXR.session.inputSources[0].handedness='left';});
  await pose(page,close,false);await pose(page,close,true);
  assert.equal(await page.evaluate(()=>xrAssets.report().scene.held),null,'Left hand cannot grab an object at contact distance');
  await page.evaluate(()=>{fakeXR.session.inputSources[0].handedness='right';});
  await pose(page,far,false);await pose(page,far,true);
  assert.equal(await page.evaluate(()=>xrObjects.report().scene.held),null,'A distant pinch on the same sight line cannot grab in contact mode');
  await pose(page,close,false);await pose(page,close,true);
  await page.waitForFunction(()=>xrObjects.report().scene.held==='touch');
  await page.evaluate(()=>fakeXR.setHand(null));await page.waitForFunction(()=>xrObjects.report().scene.held===null);
  await pose(page,close,true);assert.equal(await page.evaluate(()=>xrObjects.report().scene.held),null,'Tracking recovery requires opening first');
  await mode(page,'ray');
  await page.evaluate(()=>{const p=xrObjects.report().scene.objects[0].position;fakeXR.aimAt(Object.values(p));});
  await pose(page,[-.26,1.16,-.23],false);await pose(page,[-.26,1.16,-.23],true);
  await page.waitForFunction(()=>xrObjects.report().scene.held==='ray');
  await pose(page,[-.26,1.16,-.23],false);

  await click(page,'add');await click(page,'asset:object:yes_hand');await page.waitForFunction(()=>xrObjects.report().scene.pending==='yes_hand');
  await page.evaluate(()=>fakeXR.aimAt([.2,.78,-1.18]));
  await pose(page,[-.26,1.16,-.23],false);await pose(page,[-.26,1.16,-.23],true);
  await page.waitForFunction(()=>xrAssets.report().scene.objects[1]?.name==='yes_hand');
  await mode(page,'attach');
  await page.evaluate(()=>fakeXR.aimAt([-.8,1,-1]));
  await pose(page,[-.15,1.14,-.70],false);await pose(page,[-.15,1.14,-.70],true);
  await page.waitForFunction(()=>xrObjects.report().scene.held==='attach'&&xrObjects.report().scene.objects.length===2);
  // Sample the same throw at 50 Hz. Teleporting the hand between two Playwright
  // calls can fling the prop beyond the finite floor when the software GPU is fast.
  await page.evaluate(()=>new Promise(resolve=>{
   let frame=0,time;
   fakeXR.beforeFrame=now=>{
    time=time===undefined?now:time+20;
    const t=frame/10;
    fakeXR.hand([-.15+.22*t,1.14+.06*t,-.70-.06*t],frame<10);
    if(frame++===10){delete fakeXR.beforeFrame;resolve();}
    return time;
   };
  }));
  await page.waitForFunction(()=>{
   const scene=xrObjects.report().scene,o=scene.objects[1];return !scene.held&&o.position.x>.12&&Math.hypot(...Object.values(o.velocity))>.25;
  });
  await page.waitForFunction(()=>{
   const o=xrObjects.report().scene.objects[1];return o&&o.position.y>=0&&o.position.y<.91&&Math.hypot(...Object.values(o.velocity))<.12;
  },undefined,{timeout:9000});
  assert.equal(await page.evaluate(()=>xrObjects.host.gl.getError()),0);
  assert.ok(requests.some(url=>url.includes('yes_hand.ply')));
  assert.ok(requests.every(url=>!url.includes('.ftc')&&!url.includes('/vendor/xr/')&&!url.includes('hand_landmarker')));
  await page.evaluate(()=>fakeXR.session.ref.dispatchEvent(new Event('reset')));
  await page.waitForFunction(()=>xrObjects.report().scene.objects.length===0);
  await click(page,'exit');await page.waitForFunction(()=>xrObjects.host.phase==='idle');
  assert.equal(await page.evaluate(()=>xrObjects.host.renderer),null);await page.close();

  const fallback=await open('ar');await fallback.evaluate(()=>{fakeXR.noPlaneApi=true;});
  await fallback.click('#start-ar');await fallback.waitForFunction(()=>xrAssets.report().scene?.planes===1);
  await click(fallback,'add');await click(fallback,'asset:object:cup');
  await fallback.waitForFunction(()=>xrAssets.report().scene.pending==='测试杯');
  await fallback.evaluate(()=>fakeXR.aimAt([0,0,-1.4]));
  await fallback.waitForFunction(()=>xrAssets.report().scene.aimedSurface==='参考地面');
  await pose(fallback,[-.26,1.16,-.23],false);await pose(fallback,[-.26,1.16,-.23],true);
  await fallback.waitForFunction(()=>xrAssets.report().scene.objects[0]?.position.y<.08);
  const referenceY=await fallback.evaluate(()=>xrAssets.report().scene.objects[0].position.y);
  await click(fallback,'floor','地面高度');await click(fallback,'raise-floor','抬高 1 cm');await click(fallback,'raise-floor');
  assert.equal(await fallback.evaluate(()=>xrAssets.report().scene.floorOffsetCm),2);
  await fallback.waitForFunction(y=>Math.abs(xrAssets.report().scene.objects[0].position.y-y-.02)<.004,referenceY);
  await click(fallback,'reset-floor','恢复默认');
  await fallback.waitForFunction(y=>xrAssets.report().scene.floorOffsetCm===0&&Math.abs(xrAssets.report().scene.objects[0].position.y-y)<.004,referenceY);
  await fallback.close();

  const vr=await open('4dgs');await vr.evaluate(()=>{fakeXR.planes=[];});await vr.click('#start-vr');
  await vr.waitForFunction(()=>xrObjects.report().scene?.planes===2);
  assert.equal(await vr.evaluate(()=>fakeXR.requests[0].mode),'immersive-vr');
  await click(vr,'add');await click(vr,'asset:object:cup');await vr.waitForFunction(()=>xrObjects.report().scene.pending==='测试杯');
  await vr.evaluate(()=>fakeXR.aimAt([0,.75,-1.34]));
  await pose(vr,[-.26,1.16,-.23],false);await pose(vr,[-.26,1.16,-.23],true);
  assert.ok(await vr.evaluate(()=>xrObjects.report().scene.objects[0]?.position.y>.75));
  await click(vr,'preview-entrance','预览入场');
  await vr.waitForFunction(()=>xrAssets.report().scene.display.phase==='visible');
  const position=(page,i)=>page.evaluate(i=>Object.values(xrObjects.report().scene.objects[i].position),i);
  await vr.evaluate(()=>fakeXR.aimAt([-1,1,-1]));
  const cup=await position(vr,0),head=[0,1.6,0],distant=cup.map((v,i)=>head[i]+.75*(v-head[i]));
  await drive(vr,'grasp',distant,false);await drive(vr,'grasp',distant,true);
  assert.equal(await vr.evaluate(()=>xrObjects.report().scene.held),null,'A closed hand in front of the cup cannot grasp it');
  await vr.waitForTimeout(140);await drive(vr,'grasp',cup,true);
  assert.equal(await vr.evaluate(()=>xrObjects.report().scene.held),null,'Moving an already closed hand into the object cannot grasp');
  await drive(vr,'grasp',cup,false);await drive(vr,'grasp',cup,true);
  await vr.waitForFunction(()=>xrObjects.report().scene.held==='grasp');
  const lifted=[cup[0],cup[1]+.19,cup[2]];
  await drive(vr,'grasp',lifted,true);
  await vr.waitForFunction(y=>xrObjects.report().scene.objects[0].position.y>y,cup[1]+.13);
  await vr.waitForTimeout(170);await drive(vr,'grasp',lifted,false);
  assert.equal(await vr.evaluate(()=>xrObjects.report().scene.held),null,'Opening the hand releases the grip');
  await vr.waitForFunction(y=>xrObjects.report().scene.objects[0].position.y<y,cup[1]+.035);
  const settledCup=await position(vr,0);
  await drive(vr,'grasp',settledCup,false);await drive(vr,'grasp',settledCup,true);
  await vr.waitForFunction(()=>xrObjects.report().scene.held==='grasp');
  await drive(vr,'grasp',[settledCup[0],settledCup[1]+.06,settledCup[2]],true);
  // Hold stationary before tracking loss. Fast mid-swing losses intentionally carry
  // momentum and are covered separately by test-xr-show-v2.
  await vr.waitForTimeout(350);
  await drive(vr,'grasp',settledCup,true,'wrist');
  assert.equal(await vr.evaluate(()=>xrObjects.report().scene.held),null,'Losing the palm cancels a grip');
  assert.ok(await vr.evaluate(()=>xrObjects.report().scene.objects[0].velocity.y<=.05),'Tracking loss cannot launch the cup');
  await drive(vr,'grasp',settledCup,true);
  assert.equal(await vr.evaluate(()=>xrObjects.report().scene.held),null,'A closed hand cannot re-grasp on tracking recovery');
  await vr.waitForFunction(y=>{const o=xrObjects.report().scene.objects[0];return o.position.y<y&&Math.abs(o.velocity.y)<.08;},cup[1]+.035);
  const nextGrip=await position(vr,0);
  await drive(vr,'grasp',nextGrip,false);await drive(vr,'grasp',nextGrip,true);
  await vr.waitForFunction(()=>xrObjects.report().scene.held==='grasp');
  await drive(vr,'grasp',[nextGrip[0],nextGrip[1]+.05,nextGrip[2]],true);
  await vr.waitForTimeout(350);
  await drive(vr,'grasp',[nextGrip[0],nextGrip[1]+.10,nextGrip[2]],false,'ring');
  assert.equal(await vr.evaluate(()=>xrObjects.report().scene.held),null,'A lost finger cancels a grip');
  assert.ok(await vr.evaluate(()=>xrObjects.report().scene.objects[0].velocity.y<=.05),'Losing a finger does not turn hand opening into a throw');

  await click(vr,'add');await click(vr,'asset:object:ball');await vr.waitForFunction(()=>xrObjects.report().scene.pending==='对照球');
  await vr.evaluate(()=>fakeXR.aimAt([-.30,.75,-1.24]));
  await pose(vr,[-.26,1.16,-.23],false);await pose(vr,[-.26,1.16,-.23],true);
  await vr.waitForFunction(()=>xrObjects.report().scene.objects.length===2);
  const ball=await position(vr,1);
  await mode(vr,'ray');
  const nearbyCup=await position(vr,0);
  await aimButton(vr,'gestures');
  await drive(vr,'grasp',nearbyCup,false);await drive(vr,'grasp',nearbyCup,true);
  assert.equal(await vr.evaluate(()=>xrAssets.report().scene.held),'grasp','A near grip works in ray mode while the pointer crosses the panel');
  await drive(vr,'grasp',nearbyCup,false);
  assert.equal(await vr.evaluate(()=>xrAssets.report().scene.held),null);
  await vr.evaluate(()=>fakeXR.setHand(null));await vr.waitForFunction(()=>xrAssets.report().scene.hands===0);
  await drive(vr,'flick',ball,true);
  await drive(vr,'flick',[ball[0]+.12,ball[1],ball[2]],true);
  assert.equal(await vr.evaluate(()=>xrObjects.report().scene.flicks),0,'Sweeping with a bent index finger does not flick');
  await drive(vr,'flick',ball,true);await drive(vr,'flick',ball,false);
  await vr.waitForFunction(()=>xrObjects.report().scene.flicks===1);
  assert.ok(await vr.evaluate(()=>xrObjects.report().scene.objects[1].velocity.x>.25),'A fingertip strike moves the ball');
  assert.equal(await vr.evaluate(()=>xrAssets.report().scene.hint),'弹击命中','Flick works in ray mode and confirms contact');
  await drive(vr,'flick',ball,false);
  assert.equal(await vr.evaluate(()=>xrObjects.report().scene.flicks),1,'An extended finger cannot repeat the impulse');
  await vr.close();

  const mixed=await open('ar'),mixedRequests=[];mixed.on('request',r=>mixedRequests.push(r.url()));
  await mixed.setViewportSize({width:430,height:840});
  await mixed.screenshot({path:path.join(screenshots,'01-entry.png'),fullPage:true});
  await mixed.locator('#modelQuality').selectOption('low');
  await mixed.locator('#quality').selectOption('0.5');
  await mixed.evaluate(()=>{fakeXR.noPlaneApi=true;fakeXR.scaleFramebuffer=true;});
  await mixed.getByRole('button',{name:'进入透视场景'}).click();
  await mixed.waitForFunction(()=>xrAssets.report().scene?.planes===1);
  assert.deepEqual(await mixed.evaluate(()=>[fakeXR.layer.framebufferWidth,fakeXR.layer.framebufferHeight]),[512,256]);
  assert.equal(await mixed.locator('#modelQuality').isDisabled(),true);
  assert.equal(await mixed.locator('#quality').isDisabled(),true);
  assert.equal(await mixed.locator('#entrance-effect option').count(),8);
  assert.equal(await mixed.locator('#entrance-effect option[value="spread"]').count(),1);
  assert.equal(await mixed.locator('#exit-effect option').count(),4);
  await mixed.evaluate(()=>{
   const objects=xrAssets.host.renderer.objects,draw=objects.draw.bind(objects);
   window.propDraws={count:0,progress:null};
   objects.draw=(p,v,items,hand,target,progress)=>{
    if(items.length){propDraws.count++;propDraws.progress=progress;}
    return draw(p,v,items,hand,target,progress);
   };
  });
  await pose(mixed,[-.26,1.16,-.23],false);await shootHud(mixed,'02-first-view');
  await click(mixed,'add','放置数字资产');await click(mixed,'animations','播放动画');
  await shootHud(mixed,'03-choose-animation');
  assert.ok(mixedRequests.every(url=>!url.includes('model.ftc')),'Browsing the library must not download animations');
  await click(mixed,'asset:motion:id01','ID01');
  await mixed.waitForFunction(()=>xrAssets.report().scene.pending?.includes('ID01'),null,{timeout:90000});
  await mixed.evaluate(()=>{
   const actor=xrAssets.host.renderer.motions.values().next().value,draw=actor.drawView.bind(actor);
   // Sample both eyes every sixth frame so software rendering leaves time for hand input.
   let views=0;
   actor.drawView=(...args)=>{if(views++%12<2)draw(...args);};
  });
  await mixed.evaluate(()=>fakeXR.aimAt([-1.1,0,-2.3]));
  await pose(mixed,[-.26,1.16,-.23],false);await pose(mixed,[-.26,1.16,-.23],true);
  assert.equal(await mixed.evaluate(()=>xrAssets.report().scene.motions.length),0,'An animation waits for a detected plane in passthrough');
  await shootHud(mixed,'04-no-plane');
  await mixed.evaluate(()=>{fakeXR.noPlaneApi=false;});
  await mixed.waitForFunction(()=>xrAssets.report().scene.aimedSurface==='地面');
  await shootHud(mixed,'05-place-animation');
  assert.equal(await mixed.evaluate(async()=>{
   const {panelCovers}=await import('./objects/panel.js');
   const canvas=xrAssets.host.renderer.hudCanvas,clear=canvas.getContext('2d').getImageData(512,620,1,1).data[3]===0;
   return clear&&!panelCovers(xrAssets.report().scene,.775);
  }),true,'The lower placement view is transparent and does not intercept the ray');
  await pose(mixed,[-.26,1.16,-.23],false);await pose(mixed,[-.26,1.16,-.23],true);
  const motion=()=>mixed.evaluate(()=>xrAssets.report().scene.motions[0]);
  await mixed.waitForFunction(()=>xrAssets.report().scene.motions.length===1);
  const placed=await motion();
  assert.equal(placed.modelQuality,'low','The animation loaded at the chosen model quality');
  assert.equal(placed.phase,'hidden');
  assert.equal(placed.time,0);
  assert.equal(placed.draws,0,'The placed animation stays hidden until a snap');
  await shootHud(mixed,'06-animation-controls');
  await click(mixed,'add','放置数字资产');await click(mixed,'objects','可互动的物品');
  await shootHud(mixed,'07-choose-object');
  await click(mixed,'asset:object:cup','测试杯');await mixed.waitForFunction(()=>xrAssets.report().scene.pending==='测试杯');
  await mixed.evaluate(()=>fakeXR.aimAt([.06,0,-1.12]));
  await mixed.waitForFunction(()=>xrAssets.report().scene.aimedSurface==='地面');
  await pose(mixed,[-.26,1.16,-.23],false);await pose(mixed,[-.26,1.16,-.23],true);
  await mixed.waitForFunction(()=>xrAssets.report().scene.objects.length===1);
  assert.equal(await mixed.evaluate(()=>xrAssets.report().scene.selectedId),'object:1');
  assert.equal(await mixed.evaluate(()=>propDraws.count),0,'Placed static assets are also hidden');
  await click(mixed,'scene','场景资产');
  await mixed.evaluate(()=>fakeXR.pokeMenu());
  assert.equal(await mixed.evaluate(()=>xrAssets.report().scene.presentation),true,'Palm menu also hides the panel while browsing assets');
  for(const mode of ['open','slow','interrupted']){
   await mixed.evaluate(mode=>fakeXR.snap(mode),mode);
   assert.equal((await motion()).phase,'hidden',`${mode} must leave the animation hidden`);
  }
  assert.deepEqual(await mixed.evaluate(()=>fakeXR.snap('charge-full','right')),[]);
  assert.equal((await motion()).phase,'hidden','A right-hand snap cannot reveal the scene');
  assert.deepEqual(await mixed.evaluate(()=>fakeXR.snap('charge-full')),['charging','ready','released']);
  await mixed.waitForFunction(()=>{const [m]=xrAssets.report().scene.motions;return m.phase==='revealing'&&m.revealProgress>.25&&m.draws>0;});
  const revealing=await motion();
  assert.equal(revealing.time,0,'The reveal uses a frozen animation frame');
  assert.equal(revealing.playing,false);
  assert.equal(await mixed.evaluate(()=>{
   const {display,motions,menu,presentation}=xrAssets.report().scene;
   return presentation&&menu==='scene'&&display.progress===propDraws.progress&&display.progress===motions[0].revealProgress;
  }),true,'Global snap works with the menu hidden and both asset types share the same reveal progress');
  await mixed.evaluate(()=>fakeXR.pokeMenu());
  assert.equal(await mixed.evaluate(()=>xrAssets.report().scene.presentation),false,'Restoring the menu preserves the asset list');
  await click(mixed,'back','返回');
  await mixed.waitForFunction(()=>{const [motion]=xrAssets.report().scene.motions;return motion.playing&&motion.time>0;});
  assert.equal((await motion()).revealProgress,1,'Playback starts after the reveal completes');
  await mixed.evaluate(()=>fakeXR.snap('charge-gentle'));
  const snapPaused=await motion();
  assert.equal(snapPaused.phase,'hiding','A second snap starts the exit');
  assert.equal(snapPaused.playing,false,'The animation freezes as soon as the exit starts');
  const ashStart=await mixed.evaluate(()=>{
   const {ash,sampledGeometry}=xrAssets.host.renderer.motionFrames[0].animation;
   return {origin:ash.origin,samples:sampledGeometry.length};
  });
  assert.ok(ashStart.origin.every(Number.isFinite)&&ashStart.samples>0,'The ash origin comes from the loaded actor geometry');
  await mixed.waitForFunction(()=>{const [m]=xrAssets.report().scene.motions;return m.phase==='hiding'&&m.revealProgress<.65;});
  assert.equal((await motion()).time,snapPaused.time);
  assert.deepEqual(await mixed.evaluate(()=>xrAssets.host.renderer.motionFrames[0].animation.ash.origin),ashStart.origin,'The ash origin stays fixed for the frozen pose');
  assert.equal(await mixed.evaluate(()=>xrAssets.report().scene.display.progress===propDraws.progress),true,'Static assets exit on the same clock');
  await mixed.waitForFunction(()=>xrAssets.report().scene.motions[0].phase==='hidden');
  const hidden=await motion();
  const hiddenProps=await mixed.evaluate(()=>propDraws.count);
  assert.equal(hidden.revealProgress,0);
  await mixed.waitForTimeout(180);
  assert.equal((await motion()).draws,hidden.draws,'Hidden animations do not draw');
  assert.equal(await mixed.evaluate(()=>propDraws.count),hiddenProps,'Hidden static assets do not draw');
  await mixed.evaluate(()=>fakeXR.snap('charge-full'));
  const snapResumed=await motion();
  assert.equal(snapResumed.phase,'revealing','A third snap reveals the same pose again');
  assert.equal(snapResumed.time,snapPaused.time);
  await mixed.waitForFunction(time=>{
   const [m]=xrAssets.report().scene.motions;return m.playing&&m.time!==time;
  },snapPaused.time);
  const anchor=await mixed.evaluate(()=>xrAssets.report().scene.motions[0].position);
  await click(mixed,'floor','地面高度');await click(mixed,'raise-floor','抬高 1 cm');
  assert.ok(await mixed.evaluate(y=>Math.abs(xrAssets.report().scene.motions[0].position.y-y-.01)<.0001,anchor.y));
  await click(mixed,'reset-floor','恢复默认');await click(mixed,'back');
  await click(mixed,'effects','特效设置');
  await click(mixed,'effect:spread','稀疏点云补全');
  assert.equal(await mixed.evaluate(()=>xrAssets.report().scene.effects.entrance),'spread');
  await click(mixed,'effect:scan','全息扫描打印');
  await click(mixed,'effects:exit','退场效果');
  await click(mixed,'effect:fireflies','萤火升空');
  assert.deepEqual(await mixed.evaluate(()=>xrAssets.report().scene.effects),{entrance:'scan',exit:'fireflies'});
  await click(mixed,'preview-exit','预览退场');
  await mixed.waitForFunction(()=>xrAssets.report().scene.display.transition?.id==='fireflies');
  const stopped=await mixed.evaluate(()=>xrAssets.report().scene.motions[0].time);
  await mixed.waitForTimeout(180);assert.equal(await mixed.evaluate(()=>xrAssets.report().scene.motions[0].time),stopped);
  await click(mixed,'back','返回');
  await click(mixed,'scene','场景资产');await click(mixed,'focus:motion:1','ID01');
  await click(mixed,'move','重新摆放');await click(mixed,'cancel','取消放置');
  assert.deepEqual(await mixed.evaluate(()=>xrAssets.report().scene.motions[0].position),anchor);
  await click(mixed,'preview-entrance','预览入场');
  await mixed.waitForFunction(()=>xrAssets.report().scene.display.transition?.id==='scan');
  await mixed.waitForFunction(()=>xrAssets.report().scene.motions[0].phase==='playing');
  assert.equal(await mixed.evaluate(()=>localStorage.getItem('4dgs-xr-exit-effect')),'fireflies');
  assert.equal(await mixed.evaluate(()=>xrAssets.report().scene.motions.length),1);
  assert.equal(await mixed.evaluate(()=>xrAssets.host.gl.getError()),0);
  await shootHud(mixed,'08-object-controls');
  const mixedCup=await position(mixed,0),animationDraws=await mixed.evaluate(()=>xrAssets.report().scene.motions[0].draws);
  await mixed.evaluate(()=>fakeXR.aimAt([-1,1,-1]));
  await drive(mixed,'grasp',mixedCup,false);await drive(mixed,'grasp',mixedCup,true);
  await mixed.waitForFunction(()=>xrAssets.report().scene.held==='grasp');
  await drive(mixed,'grasp',[mixedCup[0],mixedCup[1]+.15,mixedCup[2]],true);
  await mixed.waitForFunction(y=>xrAssets.report().scene.objects[0].position.y>y,mixedCup[1]+.09);
  await mixed.waitForFunction(before=>{
   const {held,motions}=xrAssets.report().scene;
   return held==='grasp'&&motions[0].draws>before;
  },animationDraws);
  await drive(mixed,'grasp',[mixedCup[0],mixedCup[1]+.15,mixedCup[2]],false);
  await click(mixed,'scene','场景资产');await shootHud(mixed,'09-scene-list');
  await click(mixed,'focus:motion:1','ID01');await click(mixed,'remove','移除');await click(mixed,'back','保留');
  assert.equal(await mixed.evaluate(()=>xrAssets.report().scene.motions.length),1);
  await click(mixed,'remove','移除');await click(mixed,'confirm-remove','移除');
  assert.equal(await mixed.evaluate(()=>xrAssets.host.renderer.motions.size),0,'Removing the animation releases its renderer');
  assert.equal(await mixed.evaluate(()=>xrAssets.report().scene.objects.length),1,'Removing animation does not remove the object');
  await mixed.close();
  await checkPreset();
  await checkTable();
  await checkHand();
  assert.deepEqual(errors,[]);
  console.log('PASS: global 3DGS/4DGS reveal, FTC pause and resume, hand interaction, and explicit save of headset joint samples');
 }catch(error){
  const pages=browser.contexts().flatMap(ctx=>ctx.pages());
  for(const page of pages)console.error(await page.evaluate(()=>({scene:xrObjects.report().scene,errors:xrObjects.report().session.current?.errors})).catch(()=>null));
  throw error;
 }finally{await browser.close();}

 async function checkPreset(){
  const page=await open('ar');
  assert.ok(await page.locator('#start-show').isDisabled());
  await page.selectOption('#entrance-effect','scan');
  await page.selectOption('#modelQuality','low');
  const enter=async id=>{
   await page.evaluate(()=>{fakeXR.scaleFramebuffer=true;});
   await page.selectOption('#quality','0.5');
   await page.click(id);
   await page.waitForFunction(()=>xrAssets.report().scene?.planes>0);
   await page.evaluate(()=>{
    // Sample both eyes in each phase without queuing every FTC draw on the software GPU.
    const renderer=xrAssets.host.renderer,render=renderer.renderContent,count=new Map();
    const renderFrame=renderer.render;
    renderer.render=function(frame,scene,target){
     fakeXR.opening=scene.state.opening?{matrix:[...scene.panel],size:scene.panelSize}:null;
     if(scene.state.opening&&scene.panelOpacity<.95)fakeXR.openingFaded=true;
     fakeXR.openingPreview=scene.openingPreview?{matrix:[...scene.openingPreview.pose],scale:scene.openingPreview.scale}:null;
     fakeXR.panel=scene.panel&&[...scene.panel];fakeXR.rays=scene.rays;fakeXR.playbackRate=scene.playbackRate;
     fakeXR.performer=scene.motions[0]?.transform;
     const result=renderFrame.call(this,frame,scene,target);
     if(fakeXR.palmFrames&&fakeXR.performer){
      const {anchor,height}=fakeXR.performer;
      fakeXR.palmFrames.push({anchor,height,fx:this.motionFrames[0]?.animation.fx});
     }
     return result;
    };
    renderer.renderContent=function(view,frame,scene,target){
     const phase=scene.display.phase,n=count.get(phase)??0;
     if(!scene.motions.length||n<4){
      if(scene.motions.length)count.set(phase,n+1);
      render.call(this,view,frame,scene,target);
     }
    };
   });
  };
  const place=async(kind,id,position)=>{
   await click(page,'add');await click(page,kind==='motion'?'animations':'objects');
   await click(page,`asset:${kind}:${id}`);
   await page.waitForFunction(()=>xrAssets.report().scene.pending,null,{timeout:90000});
   await page.evaluate(p=>fakeXR.aimAt(p),position);
   await pose(page,[-.26,1.16,-.23],false);await pose(page,[-.26,1.16,-.23],true);
   assert.equal(await page.evaluate(()=>xrAssets.report().scene.pending),null);
  };
  await enter('#start-room');
  assert.equal(await page.evaluate(()=>fakeXR.requests.at(-1).mode),'immersive-ar');
  await place('motion','id01',[-.72,0,-2]);
  const beforeTune=await page.evaluate(()=>xrAssets.report().scene.motions[0]);
  await click(page,'tune');await click(page,'coarse');await click(page,'size-up');await click(page,'turn-right');await click(page,'back');
  await place('object','shiba',[-.25,0,-1.35]);
  await click(page,'tune');await click(page,'fine');await click(page,'size-up');await click(page,'turn-left');await click(page,'back');
  await click(page,'opening','开场牌');
  await page.waitForFunction(()=>!!fakeXR.openingPreview);
  const automatic=await page.evaluate(()=>fakeXR.openingPreview);
  await click(page,'opening:place','重新摆放');
  const floorTarget=[-.15,0,-2.16];
  await page.evaluate(target=>fakeXR.aimAt(target),floorTarget);
  await pose(page,[-.26,1.16,-.23],false);
  assert.ok(await page.evaluate(x=>Math.abs(fakeXR.openingPreview.matrix[12]-x)<.001,floorTarget[0]),'Aiming moves the plaque preview in the room');
  await pose(page,[-.26,1.16,-.23],true);
  await click(page,'opening:up');await click(page,'opening:right');await click(page,'opening:bigger');
  const configured=await page.evaluate(()=>fakeXR.openingPreview);
  assert.equal(configured.scale,1.1);
  assert.ok(Math.abs(configured.matrix[13]-automatic.matrix[13]-.1)<.0001);
  await shootHud(page,'opening-editor');
  await click(page,'save-preset');
  const savedOpening=await page.evaluate(()=>JSON.parse(localStorage.getItem('4dgs-xr-anchored-room')).opening);
  assert.deepEqual(savedOpening,{pose:configured.matrix,scale:configured.scale});
  const saved=await page.evaluate(()=>xrAssets.report().scene);
  assert.equal(saved.presetStatus,'场景已保存');
  assert.equal(saved.anchored,true);
  assert.ok(Math.abs(saved.motions[0].height-beforeTune.height*1.1)<1e-5);
  assert.ok(Math.abs(saved.motions[0].yaw-beforeTune.yaw-Math.PI/12)<1e-5);
  assert.deepEqual(saved.floors.map(p=>p.id).filter(id=>id==='reference-floor'),[]);
  assert.equal(saved.displayPhase,'visible');
  await click(page,'back');
  const sessions=await page.evaluate(()=>fakeXR.sessions.length);
  await click(page,'save-show');
  await page.waitForFunction(()=>xrAssets.report().scene.menu==='show',null,{timeout:90000});
  assert.equal(await page.evaluate(()=>xrAssets.report().scene.displayPhase),'hidden');
  assert.equal(await page.evaluate(()=>fakeXR.sessions.length),sessions,'Enter the show without leaving the current XR session');
  const firstOpening=await page.evaluate(()=>fakeXR.opening);
  assert.equal(firstOpening.size[0],1.96*savedOpening.scale,'The show uses the edited plaque size');
  assert.equal(firstOpening.matrix[12],savedOpening.pose[12],'The show uses the edited plaque position');
  const hiddenProp=await page.evaluate(()=>{const {x,y,z}=xrAssets.report().scene.objects[0].position;return [x,y,z-1.5];});
  await pose(page,hiddenProp,false);await pose(page,hiddenProp,true);
  assert.equal(await page.evaluate(()=>xrAssets.report().scene.held),null,'A waiting audience cannot grab unrevealed props');
  await page.click('#stop');await page.reload();
  await page.locator('#start-show:enabled').waitFor();
  await page.selectOption('#modelQuality','low');
  await page.selectOption('#entrance-effect','portal');
  await page.evaluate(()=>{fakeXR.viewerX=1;fakeXR.viewerYaw=Math.PI/2;fakeXR.localOrigin=[-.5,0,3];fakeXR.delay=500;fakeXR.anchorLost=true;});
  let releaseLoad;
  const holdLoad=new Promise(resolve=>{releaseLoad=resolve;});
  await page.route(/\/content\/id01\/model\.ftc(?:\?|$)/,async route=>{await holdLoad;await route.continue();});
  try{
   const entering=enter('#start-show');
   await page.locator('#launch-plaque').waitFor({state:'visible'});
   assert.ok(await page.locator('#launch-plaque').evaluate(canvas=>canvas.getContext('2d').getImageData(512,320,1,1).data[3]>200));
   await page.waitForFunction(()=>xrAssets.report().scene?.roomWait&&xrAssets.report().scene.opening);
   await page.evaluate(()=>{fakeXR.anchorLost=false;});
   await entering;
   await page.waitForFunction(()=>xrAssets.report().scene?.menu==='preset-load'&&fakeXR.opening);
   assert.equal(await page.evaluate(()=>fakeXR.opening.matrix[12]),savedOpening.pose[12],'The plaque occupies its saved position before model loading completes');
   await page.evaluate(()=>{
    const renderer=xrAssets.host.renderer,ctx=renderer.hudCanvas.getContext('2d'),fill=ctx.fillText;
    window.loadingPlaqueText=new Set();
    ctx.fillText=function(text,...args){window.loadingPlaqueText.add(text);return fill.call(this,text,...args);};
    renderer.lastHud=null;
   });
   await shootHud(page,'show-loading-plaque');
   assert.deepEqual(await page.evaluate(()=>[...loadingPlaqueText].sort()),['等待好戏开幕','等等演员就位','退出'].sort());
  }finally{releaseLoad();}
  await page.waitForFunction(()=>xrAssets.report().scene.menu==='show',null,{timeout:90000});
  const read=()=>page.evaluate(()=>xrAssets.report().scene);
  const waiting=await read(),actor=waiting.motions[0],prop=waiting.objects[0];
  assert.deepEqual(await page.evaluate(()=>xrAssets.host.state.current.viewerPosition),[1,1.6,1.5],
   'After the local-floor origin changes, the current viewer is still measured from the saved floor anchor');
  assert.ok(waiting.show&&waiting.displayPhase==='hidden');
  assert.equal(actor.draws,0);assert.equal(actor.time,0);
  assert.equal(prop.size,saved.objects[0].size);
  assert.equal(actor.height,saved.motions[0].height);
  assert.equal(actor.yaw,saved.motions[0].yaw);
  const reopened=await page.evaluate(()=>fakeXR.opening.matrix);
  assert.deepEqual(reopened.slice(0,13),firstOpening.matrix.slice(0,13));
  assert.equal(reopened[14],firstOpening.matrix[14]);
  assert.ok(Math.abs(reopened[13]-firstOpening.matrix[13])<=.05,'Changing the viewer pose leaves the plaque over the saved stage');
  assert.ok(reopened[13]>actor.position.y+actor.height,'The plaque floats above the actor');
  const savedProp=await page.evaluate(()=>JSON.parse(localStorage.getItem('4dgs-xr-anchored-room')).objects[0].pose.slice(12,15));
  for(const [before,after] of [[Object.values(saved.motions[0].position),actor],[savedProp,prop]]){
   const [x,y,z]=before,p=after.position;
   assert.ok(Math.hypot(p.x-x,p.y-y,p.z-z)<.002,'Changing entry position and yaw preserves the last saved layout in the room');
  }
  await page.waitForFunction(()=>xrAssets.report().scene.guide?.phase==='gold'&&xrAssets.host.renderer.demoFeedback?.phase==='ready');
  assert.equal(await page.evaluate(()=>{
   const hands=xrAssets.host.renderer.virtualHands;
   return hands.active.length===1&&hands.active[0]===hands.meshes.get('left');
  }),true,'The curtain demonstrates the left-hand snap');
  await shootHud(page,'show-curtain');
  await page.waitForFunction(()=>xrAssets.report().scene.guide?.phase==='release');
  assert.equal((await read()).displayPhase,'hidden','The demonstration cannot start the show');
  await page.evaluate(()=>{fakeXR.anchorLost=true;});
  await page.waitForFunction(()=>!!xrAssets.report().scene.roomWait);
  await page.evaluate(()=>fakeXR.snap('charge-gentle'));
  assert.equal((await read()).displayPhase,'hidden','A snap during tracking loss cannot start playback');
  await page.evaluate(()=>{fakeXR.anchorLost=false;});
  await page.waitForFunction(()=>!xrAssets.report().scene.roomWait);
  await page.evaluate(()=>fakeXR.snap('charge-early'));
  assert.equal((await read()).motions[0].draws,0);
  assert.deepEqual(await page.evaluate(()=>fakeXR.snap('charge-recover')),['charging','ready','released'],
   'The charge resumes after occlusion and releases once the finger gap can be seen again');
  const entrance=await read();
  assert.ok(entrance.presentation&&entrance.displayPhase==='revealing');
  assert.equal(entrance.guide,null);
  assert.equal(entrance.display.transition.id,'scan');
  assert.equal(entrance.motions[0].time,0);
  await page.waitForFunction(()=>xrAssets.report().scene.motions[0].time>0);
  assert.ok((await read()).motions[0].draws>0);
  assert.equal((await read()).displayPhase,'visible');
  assert.deepEqual(await page.evaluate(()=>[fakeXR.openingFaded,fakeXR.opening]),[true,null],'The plaque lifts and fades during the entrance');
  await page.evaluate(({x,y,z})=>fakeXR.aimAt([x,y,z-1.5]),prop.position);
  await pose(page,[-.26,1.16,-.23],false);
  assert.deepEqual(await page.evaluate(()=>fakeXR.rays),[],'The audience sees no guide rays while the menu is hidden');
  await page.evaluate(()=>fakeXR.pokeMenu());
  await page.waitForFunction(()=>!xrAssets.report().scene.presentation);
  const cue=async id=>{
   await page.evaluate(async id=>{
    const {buttons,WIDTH,HEIGHT}=await import('./objects/panel.js');
    const {point}=await import('../spatial/math.js');
    const button=buttons(xrAssets.report().scene).find(button=>button.id===id&&button.enabled);
    if(!button)throw new Error(`Missing enabled show cue: ${id}`);
    const target=point(fakeXR.panel,[(button.x+button.w/2-.5)*WIDTH,(.5-button.y-button.h/2)*HEIGHT,0]);
    fakeXR.aimAt([target[0],target[1],target[2]-1.5]);
   },id);
   await pose(page,[-.26,1.16,-.23],false);
   assert.equal(await page.evaluate(()=>fakeXR.rays[0]?.panelHit),'button','The open show menu shows its aim ray');
   await pose(page,[-.26,1.16,-.23],true);
  };
  const clock=()=>page.evaluate(()=>xrAssets.host.renderer.motions.values().next().value.playbackPosition);
  await cue('performance:slow');
  assert.equal((await read()).performance.time,'slow');
  assert.equal(await page.evaluate(()=>fakeXR.playbackRate),.35);
  await cue('performance:freeze');
  const frozen=await clock();
  await page.waitForTimeout(140);
  assert.equal(await clock(),frozen,'Bullet time holds the sampled 4DGS frame');
  await cue('performance:rewind');
  await page.waitForFunction(before=>xrAssets.host.renderer.motions.values().next().value.playbackPosition<before,frozen);
  await page.waitForFunction(()=>!xrAssets.report().scene.performance.rewinding);
  assert.equal(await page.evaluate(()=>fakeXR.playbackRate),0,'Rewind returns to the chosen forward mode');
  assert.equal((await read()).performance.size,'palm','The show defaults to palm dancer');
  assert.equal(await page.evaluate(()=>fakeXR.performer.height),actor.height);
  const palm=(...args)=>drive(page,'palm',...args);
  const settle=onPalm=>page.waitForFunction(onPalm=>xrAssets.report().scene.performance.palm===onPalm&&
   !xrAssets.host.renderer.motionFrames[0]?.animation.fx,onPalm);
  const transfer=async(onPalm,...args)=>{
   await page.evaluate(()=>{fakeXR.palmFrames=[];});
   await palm(...args);await settle(onPalm);
   return page.evaluate(()=>{const frames=fakeXR.palmFrames;delete fakeXR.palmFrames;return frames;});
  };
  const assertScan=(frames,source,destination,origin)=>{
   const leaving=frames.filter(frame=>frame.height===source&&frame.fx);
   const arriving=frames.filter(frame=>frame.height===destination&&frame.fx);
   assert.ok(leaving.length>=2,'The dancer scans out before moving');
   assert.ok(leaving.every(frame=>frame.fx.mode===1&&frame.anchor.x===origin.x&&frame.anchor.y===origin.y&&frame.anchor.z===origin.z));
   assert.ok(leaving[0].fx.progress>leaving.at(-1).fx.progress,'The exit plays the scan in reverse');
   assert.equal(arriving[0]?.fx.progress,0,'The dancer changes location at zero visibility');
   assert.ok(arriving.at(-1).fx.progress>0&&arriving.every(frame=>frame.fx.mode===1),'The dancer prints into the new location');
  };
  const assertOnStage=async message=>{
   await settle(false);
   assert.equal((await read()).performance.palm,false,message);
   assert.deepEqual(await page.evaluate(()=>fakeXR.performer.anchor),actor.position);
  };
  await palm('left',[.3,1.2,-.6]);
  await assertOnStage('One open palm leaves the dancer on stage');
  assertScan(await transfer(true,'right',[.384,1.2,-.6]),actor.height,.15,actor.position);
  assert.equal((await read()).performance.palm,true,'Both open palms held together support the dancer');
  const miniature=await page.evaluate(()=>fakeXR.performer);
  assert.equal(miniature.height,.15);
  assert.ok(Math.abs(miniature.anchor.x-.342)<.006,'The dancer stands between the two palms');
  assertScan(await transfer(false,'right',[.53,1.2,-.6]),.15,actor.height,miniature.anchor);
  await assertOnStage('Separating the palms returns the dancer to the stage');
  await palm('right',[.384,1.2,-.6]);
  await settle(true);
  assert.equal((await read()).performance.palm,true);
  await palm('right',[.384,1.2,-.6],false);
  await assertOnStage('Turning one palm over returns the dancer to the stage');
  await palm('right',[.384,1.2,-.6]);
  await settle(true);
  assert.equal((await read()).performance.palm,true);
  await palm('left',null);
  await assertOnStage('Losing tracking of either hand returns the dancer to the stage');
  await cue('performance:giant');
  assert.equal(await page.evaluate(()=>fakeXR.performer.height),actor.height*1.8);
  assert.deepEqual(await page.evaluate(()=>fakeXR.performer.anchor),actor.position,'Giant mode keeps the saved foot position');
  await cue('performance:stage');await cue('performance:normal');
  await shootHud(page,'show-performance');
  await cue('presentation');
  assert.deepEqual(await page.evaluate(()=>fakeXR.rays),[],'Returning to the show hides the ray again');
  const position=(await read()).objects[0].position;
  const contact=[position.x,position.y,position.z-1.5]; // The physical floor anchor in mockXR is at z=-1.5.
  await page.evaluate(()=>fakeXR.aimAt([-1,1,-1]));
  await pose(page,contact,false);await pose(page,contact,true);
  assert.equal((await read()).held,'touch','Audience pinch must pick up the visible Gaussian prop');
  const raised=[contact[0]+.1,contact[1]+.28,contact[2]];
  await pose(page,raised,true);
  await page.waitForFunction(y=>xrAssets.report().scene.objects[0].position.y>y+.16,contact[1]);
  await pose(page,raised,false);
  assert.equal((await read()).held,null);
  await page.waitForFunction(y=>{
   const prop=xrAssets.report().scene.objects[0];
   return prop.position.y<y+.04&&Math.hypot(...Object.values(prop.velocity))<.05;
  },contact[1]);
  await page.evaluate(()=>{
   const {x,y,z}=xrAssets.report().scene.objects[0].position;
   fakeXR.aimAt([x,y,z-1.5]);
  });
  await pose(page,[-.26,1.16,-.23],false);await pose(page,[-.26,1.16,-.23],true);
  assert.equal((await read()).held,'ray','Audience pinch on a distant visible prop uses its ray hit');
  assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('4dgs-xr-anchored-room')).objects[0].pose.slice(12,15)),savedProp);
  assert.ok((await read()).motions[0].time>0);
  await page.evaluate(()=>fakeXR.snap('charge-gentle'));
  const outro=await read();
  assert.equal(outro.displayPhase,'hiding');
  assert.equal(outro.display.transition.id,saved.effects.exit);
  assert.equal(outro.held,null,'Starting the outro drops the held prop');
  assert.equal(outro.motions[0].playing,false);
  await page.waitForFunction(()=>xrAssets.report().scene?.opening&&xrAssets.report().scene.displayPhase==='hidden');
  const replay=await read();
  assert.equal(replay.performance.size,'palm','Returning to the opening re-enables palm dancer for the next show');
  assert.equal(await page.evaluate(()=>xrAssets.host.phase==='running'&&!fakeXR.session.ended),true,'The outro keeps the room session open');
  assert.deepEqual(replay.objects[0].position,prop.position,'Replay restores the saved prop placement');
  assert.equal(replay.motions[0].time,0,'Replay restarts the actor at frame zero');
  await page.evaluate(()=>fakeXR.snap('charge-gentle'));
  assert.equal((await read()).display.transition?.direction,'entrance','A third snap starts the next performance');
  await page.click('#stop');
  await page.locator('#start-vr:enabled').waitFor();
  await enter('#start-room');
  await page.waitForFunction(()=>xrAssets.report().scene.menu==='home',null,{timeout:90000});
  const editor=await read();
  assert.equal(editor.show,false);assert.equal(editor.displayPhase,'visible');assert.equal(editor.count,2);
  assert.equal(editor.openingConfig.scale,configured.scale,'Reopening the editor restores the plaque settings');
  assert.equal(editor.effects.entrance,'scan','Reopening the preset restores the saved effect');
  assert.equal(await page.evaluate(()=>xrAssets.host.gl.getError()),0);
  await page.click('#stop');
  await page.evaluate(()=>{
   const {anchorHandle}=JSON.parse(localStorage.getItem('4dgs-xr-anchored-room'));
   localStorage.removeItem('mock-anchor-'+anchorHandle);
  });
  await page.click('#start-show');
  await page.waitForFunction(()=>xrAssets.host.phase==='idle'&&document.getElementById('status').textContent.includes('无法恢复房间锚点'));
  assert.ok(await page.locator('#start-new').isEnabled(),'A lost anchor can be replaced by explicitly editing a new room');
  await page.close();
  console.log('PASS: plaque editing and status, room persistence, live effects, prop grips, snap outro and in-session replay');
 }

 async function checkHand(){
  const page=await open('ar');
  await page.click('#start-ar');
  await page.waitForFunction(()=>xrAssets.report().session.current.frames>1);
  const read=()=>page.evaluate(()=>{
   const {scene}=xrAssets.report(),hands=xrAssets.host.renderer.virtualHands;
   return {enabled:scene.virtualHand,status:hands.status,active:hands.active.length};
  });
  assert.deepEqual(await read(),{enabled:false,status:'idle',active:0},'New sessions have no hand mesh or mask');
  assert.equal(await page.evaluate(()=>performance.getEntriesByType('resource').some(entry=>entry.name.endsWith('.glb'))),false);
  await click(page,'gestures');await click(page,'virtual-hand','显示虚拟手');
  await page.waitForFunction(()=>xrAssets.report().scene.virtualHandStatus==='ready');
  await page.evaluate(async()=>{
   const {XR_HAND_JOINTS}=await import('../spatial/hand-joints.js');
   fakeXR.setHand(Object.fromEntries(XR_HAND_JOINTS.map((name,i)=>[name,[-.28+i*.002,1.2+i*.002,-.47]])));
  });
  await page.waitForFunction(()=>xrAssets.host.renderer.virtualHands.active.length===1);
  await page.evaluate(()=>fakeXR.setHand(null));
  await page.waitForFunction(()=>xrAssets.host.renderer.virtualHands.active.length===0);
  await click(page,'virtual-hand','隐藏虚拟手');
  await page.waitForFunction(()=>!xrAssets.report().scene.virtualHand);
  assert.deepEqual(await read(),{enabled:false,status:'ready',active:0});
  await page.close();
  console.log('PASS: virtual hands are opt-in, load on demand, track the hand, and disappear on tracking loss or toggle off');
 }

 async function checkTable(){
  const display=await open('ar');
  const requests=[];
  display.on('request',request=>requests.push(request.url()));
  await display.evaluate(()=>{
   fakeXR.noPlaneApi=true;fakeXR.scaleFramebuffer=true;
   let time=0;fakeXR.beforeFrame=()=>time+=50;
  });
  await display.selectOption('#quality','0.5');
  await display.evaluate(async ()=>{
   await document.getElementById('start-ar').onclick();
   const renderer=xrAssets.host.renderer,render=renderer.renderContent;
   // The software GPU only needs the pair of frames read back below.
   renderer.renderContent=function(view,frame,scene,target){
    fakeXR.previewTable=scene.tablePreview?Array.from(scene.tablePreview.fixedPose):null;
    if(!fakeXR.tablePixels||fakeXR.tablePixels.length===2)return;
    // The table is off-centre and the centre ray may cross an empty part of the
    // mesh. Compare actual coverage against the pre-draw buffer in each eye.
    const gl=this.gl,{x,y,width,height}=target.viewport;
    const before=new Uint8Array(4*width*height),after=new Uint8Array(before.length);
    gl.readPixels(x,y,width,height,gl.RGBA,gl.UNSIGNED_BYTE,before);
    render.call(this,view,frame,scene,target);
    gl.readPixels(x,y,width,height,gl.RGBA,gl.UNSIGNED_BYTE,after);
    let covered=0,row=0;
    for(let i=0;i<width*height;i++)if(after[i*4+3]>before[i*4+3]){
     covered++;
     if(Math.floor(i/width)===Math.floor(height*.1))row++;
    }
    const {instanceCount,points}=this.objects.lastDrawStats;
    fakeXR.tablePixels.push({eye:view.eye,covered,row,error:gl.getError(),instanceCount,points});
   };
  });
  await display.waitForFunction(()=>xrAssets.report().session.current.frames>1);
  assert.deepEqual(await display.evaluate(()=>xrAssets.report().scene.tables),[],'A new session starts without a table');
  const resources=await display.evaluate(()=>performance.getEntriesByType('resource').map(entry=>entry.name));
  assert.ok(![...requests,...resources].some(url=>url.includes('display-table.ply')),'Nothing downloads the table before selection');
  await click(display,'add');await click(display,'asset:table:display-table','展示桌');
  await display.waitForFunction(()=>xrAssets.report().scene.pending==='展示桌 + 5 件物品');
  await display.evaluate(()=>fakeXR.aimAt([-.3,0,-1.75]));
  await display.waitForFunction(()=>fakeXR.previewTable);
  assert.deepEqual(await display.evaluate(()=>xrAssets.report().scene.objects),[],'Aiming only previews the table');
  await display.evaluate(()=>fakeXR.aimAt([-.13,0,-1.75]));
  await display.waitForFunction(()=>Math.abs(fakeXR.previewTable?.[12]+.13)<.005);
  await pose(display,[-.26,1.16,-.23],false);await pose(display,[-.26,1.16,-.23],true);
  await display.waitForFunction(()=>xrAssets.report().scene?.objects.length===5);
  const [entry]=await display.evaluate(()=>xrAssets.report().scene.tables);
  const table=entry.matrix;
  assert.ok(entry.splats<15000&&Math.abs(table[12]+.13)<.005&&Math.abs(table[14]+1.75)<.005);
  assert.equal(table[13],.75);
  const afterPlacement=await display.evaluate(()=>xrAssets.report().session.current.frames);
  await display.waitForFunction(frame=>xrAssets.report().session.current.frames>=frame+12,afterPlacement);
  await display.waitForFunction(()=>xrAssets.report().scene.objects.every(({position,velocity})=>
   position.y>.75&&Math.hypot(velocity.x,velocity.y,velocity.z)<.05),null,{timeout:5000});
  const arranged=await display.evaluate(()=>xrAssets.report().scene);
  assert.equal(arranged.display.phase,'visible');
  assert.deepEqual(arranged.objects.map(item=>item.name).sort(),['Jake','Kunkun','Shiba','Squirtle','yes_hand']);
  for(const {name,position,velocity} of arranged.objects){
   assert.ok(Math.abs(position.x-table[12])<.32&&Math.abs(position.z-table[14])<.25&&position.y>table[13],`${name} rests on the tabletop`);
   assert.ok(Math.hypot(velocity.x,velocity.y,velocity.z)<.05,`${name} settles on the fixed collider`);
  }
  await display.evaluate(()=>{fakeXR.viewerX=.22;fakeXR.viewerYaw=.15;});
  await display.waitForFunction(()=>xrAssets.report().session.current.viewerPosition[0]===.22);
  assert.deepEqual(await display.evaluate(()=>xrAssets.report().scene.tables[0].matrix),table,'Moving the head preserves the table pose');
  await display.evaluate(()=>{fakeXR.viewerX=0;fakeXR.viewerYaw=0;});
  await mode(display,'ray');
  await display.waitForFunction(()=>xrAssets.report().scene.menu==='home');
  const squirtle=arranged.objects.find(item=>item.name==='Squirtle').position;
  await display.evaluate(p=>fakeXR.aimAt([p.x,p.y,p.z]),squirtle);
  await pose(display,[-.26,1.16,-.23],false);await pose(display,[-.26,1.16,-.23],true);
  await display.waitForFunction(()=>xrAssets.report().scene.held==='ray');
  assert.equal(await display.evaluate(()=>xrAssets.report().scene.selected),'Squirtle');
  await display.evaluate(p=>fakeXR.aimAt([p.x,p.y+.15,p.z]),squirtle);
  await display.waitForFunction(p=>xrAssets.report().scene.objects.find(item=>item.name==='Squirtle').position.y>p.y+.07,squirtle,{timeout:5000});
  await pose(display,[-.26,1.16,-.23],false);
  await click(display,'floor');await click(display,'raise-floor');await click(display,'back');
  await click(display,'preview-exit');
  await display.waitForFunction(()=>xrAssets.report().scene.display.phase==='hidden');
  assert.deepEqual(await display.evaluate(()=>xrAssets.report().scene.tables[0].matrix),table,'Floor adjustment and exit effects leave the table fixed');
  await display.evaluate(()=>{fakeXR.tablePixels=[];});
  await display.waitForFunction(()=>fakeXR.tablePixels.length===2);
  const visibleTable=await display.evaluate(()=>fakeXR.tablePixels);
  assert.deepEqual(visibleTable.map(t=>t.eye),['left','right']);
  for(const eye of visibleTable){
   assert.equal(eye.error,0);
   assert.equal(eye.instanceCount,1);
   assert.equal(eye.points,entry.splats,'Only the table is submitted');
   assert.ok(eye.covered>1000&&eye.row>50,'Visible PLY coverage with props hidden '+JSON.stringify(eye));
  }
  await click(display,'add');await click(display,'asset:object:cup','测试杯');
  await display.waitForFunction(()=>xrAssets.report().scene.pending==='测试杯');
  await display.evaluate(()=>fakeXR.aimAt([-.52,.01,-1.15]));
  await display.waitForFunction(()=>xrAssets.report().scene.aimedSurface==='参考地面');
  await pose(display,[-.26,1.16,-.23],false);await pose(display,[-.26,1.16,-.23],true);
  await display.waitForFunction(()=>xrAssets.report().scene.objects.length===6);
  await click(display,'scene');await click(display,'focus:table:1','展示桌');
  await click(display,'remove','移除整套');await click(display,'confirm-remove','移除');
  const final=await display.evaluate(()=>xrAssets.report().scene);
  assert.deepEqual(final.tables,[]);
  assert.deepEqual(final.objects.map(item=>item.name),['测试杯'],'Removing a preset leaves independent props');
  await display.close();
  console.log('PASS: lazy loading, manual preset placement, fixed collider, visible table after hide, and independent prop placement');
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
