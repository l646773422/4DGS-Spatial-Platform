'use strict';
const {run}=require('../studio-test.cjs'),assert=require('node:assert/strict'),fs=require('node:fs');
const {mockXR}=require('../../tests/test-xr-check-ui.cjs');
run('v2-xr-input',async({page,origin,save,file,requests})=>{
 await page.addInitScript(mockXR);
 await page.goto(origin+'/ar/xr/premiere.html?profile=v2');
 await page.waitForSelector('#desktop:visible');
 assert.ok(!requests.some(u=>/\.glb|\/three\/|\.wasm/.test(u)));
 await page.evaluate(()=>{
  const xr=navigator.xr,request=xr.requestSession.bind(xr);
  xr.requestSession=(...args)=>{
   window.unlockedOnRequest=!!premiere.audio.ctx&&navigator.userActivation.isActive;
   return request(...args);
  };
 });
 await page.click('#enter');
 try{
  await page.waitForFunction(()=>premiere.scene?.snapshot?.clock.time>.08,null,{timeout:50000});
  const request=await page.evaluate(()=>({unlock:unlockedOnRequest,...fakeXR.requests[0]}));
  assert.ok(request.unlock&&request.activated);assert.deepEqual(request.required,['local-floor']);
  const log=[];
  const check=async(work)=>{
   const result=await page.evaluate(async work=>{
    const {keyCenter}=await import('/ar/xr/premiere/dock.js');
    const f=fakeXR,source=f.session.inputSources[0];
    source.gripSpace=undefined;
    const scene=premiere.scene,d=scene.director;
    const step=async(n=2)=>{
     const target=premiere.diagnostics.current.frames+n;
     for(let i=0;i<300;i++){
      if(f.session.ended||premiere.diagnostics.current.frames>=target)return;
      await new Promise(r=>setTimeout(r,8));
     }
     throw Error('No XR frames');
    };
    const set=down=>{
     if(work.kind==='hand'){
      const sign=work.side==='left'?-1:1;
      f.setHand({'wrist':[.2*sign,1.28,-.42],'thumb-tip':[.21*sign,1.27,-.43],
       'index-finger-tip':[(down?.219:.28)*sign,1.27,-.43],'middle-finger-tip':[.33*sign,1.24,-.45]});
     }else{
      f.setHand(null);source.gamepad.buttons[0]={pressed:down,value:+down};
     }
    };
    source.handedness=work.side;set(false);
    const items=[];
    for(const action of work.actions){
     const at=action==='ignite'?scene.core:keyCenter(d.pill.pose,action);
     if(!at)throw Error('Unavailable '+action);
     f.aimAt(at);await step();
     const aim=scene.snapshot.pill?.focus;
     if(action!=='ignite'&&aim!==action)throw Error('Expected '+action+' but aimed at '+aim);
     if(scene.snapshot.rays.length)throw Error('Unexpected guide ray');
     set(true);await step();set(false);await step();
     items.push({action,playing:d.playing,menu:d.pill.expanded,muted:scene.audio.muted,lens:d.viewerLens,
      reduced:scene.intro.reducedMotion,palm:!!scene.palmMode,sandbox:!!scene.sandbox,target:d.target,lit:scene.ignitedAt!=null});
    }
    return items;
   },work);
   log.push({work,result});return result;
  };
  const c={kind:'controller',side:'right'};
  const [ignite]=await check({...c,actions:['ignite']});
  assert.ok(ignite.lit);
  const playback=await page.evaluate(()=>{
   const s=premiere.scene,d=s.director;
   const modes=()=>{
    for(const action of ['play','lens','palm','sandbox'])s.command({action});
    return [d.playing,d.viewerLens,!!s.palmMode,!!s.sandbox,s.snapshot.pill];
   };
   return [modes(),modes()];
  });
  assert.deepEqual(playback,[[false,true,true,true,null],[true,false,false,false,null]]);
  const standby=async()=>{
   await page.evaluate(async()=>{
    const s=premiere.scene;
    if(s.wantsStandby())s.replay();
    else await s.applyBlueprint({...s.blueprint,opening:{enabled:true,variant:'antigravity',startMode:'interactive'}},{restart:true});
   });
   await page.waitForFunction(()=>premiere.scene.snapshot.pill?.opacity===1);
  };
  await standby();
  const [expanded]=await check({...c,actions:['more']});
  assert.ok(expanded.menu&&!expanded.playing);
  const capture=async name=>{
   const data=await page.evaluate(()=>{
    const {gl,framebuffer,framebufferWidth:w,framebufferHeight:h}=fakeXR.layer;
    gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
    const bytes=new Uint8Array(w*h*4);gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
    const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;
    const ctx=canvas.getContext('2d'),img=ctx.createImageData(w,h);
    for(let i=0;i<h;i++)img.data.set(bytes.subarray(i*w*4,(i+1)*w*4),(h-1-i)*w*4);
    ctx.putImageData(img,0,0);
    return {png:canvas.toDataURL().split(',')[1],err:gl.getError()};
   });
   assert.equal(data.err,0);fs.writeFileSync(file(name+'.png'),Buffer.from(data.png,'base64'));
  };
  await capture('panel');
  const pose=await page.evaluate(()=>premiere.scene.director.pill.pose.matrix);
  await page.evaluate(()=>{fakeXR.viewerYaw=.53;});await page.waitForTimeout(140);
  assert.deepEqual(await page.evaluate(()=>premiere.scene.director.pill.pose.matrix),pose);
  await page.evaluate(()=>{fakeXR.viewerYaw=0;});
  for(const [side,kind] of [['left','hand'],['right','hand'],['left','controller'],['right','controller']]){
   const result=await check({side,kind,actions:['mute','comfort','reality']});
   const active=side==='left';
   assert.equal(result[0].muted,active,side+' mute');
   assert.equal(result[1].reduced,active,side+' comfort');
   assert.equal(result[2].target,+!active);
   assert.ok(result.every(state=>!state.playing));
  }
  await check({...c,actions:['venue']});
  await page.waitForFunction(()=>!premiere.scene.venueChange&&premiere.scene.stageConfig.id==='prism-nova'&&premiere.scene.snapshot.clock.time>.15);
  await capture('switched');
  const steps=await page.evaluate(async()=>{
   const scene=premiere.scene,f=fakeXR;
   await scene.applyBlueprint({...scene.blueprint,opening:{enabled:true,variant:'antigravity',startMode:'interactive'}},{restart:true});
   const step=async n=>{
    const target=premiere.diagnostics.current.frames+n;
    const deadline=performance.now()+5000;
    while(premiere.diagnostics.current.frames<target){
     if(performance.now()>deadline)throw Error('No XR frames for snap');
     await new Promise(requestAnimationFrame);
    }
    if(scene.snapshot.rays.length)throw Error('Unexpected standby ray');
   };
   // Four mock XR samples at 20 ms cover the minimum contact interval.
   const fingers=async(mode,n=mode==='snap'?4:3,low=false)=>{
    const sign=f.session.inputSources[0].handedness==='left'?-1:1;
    const joints={wrist:[.2*sign,1.28,-.42],'thumb-tip':[.21*sign,1.27,-.43],
     'index-finger-tip':[(mode==='pinch'?.22:.28)*sign,1.27,-.43],
     'middle-finger-tip':[(mode==='snap'?.219:.31)*sign,1.27,-.43]};
    if(mode==='pad'){
     joints['index-finger-tip']=[.234*sign,1.27,-.43];
     joints['middle-finger-phalanx-distal']=[.21*sign,1.287,-.412];
     joints['middle-finger-tip']=[.21*sign,1.252,-.412];
    }
    if(low)for(const joint of Object.values(joints))joint[1]-=.55;
    f.setHand(joints);
    await step(n);
   };
   const record=()=>[scene.standby,scene.snapshot.clock.playing];
   f.aimAt([0,1.46,-2.42]);
   await step(5);
   f.session.press();await step(3);f.session.release();await step(3);
   const states=[record()];
   await fingers('open');await fingers('pinch');await fingers('open');
   states.push(record());
   for(const delay of [0,1250,850]){
    if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
    if(delay===1250){
     await fingers('snap',4,true);await fingers('open',3,true);
     states.push(record());
     await fingers('snap');await fingers('open',3,true);
     states.push(record());
    }
    if(delay===850){
     f.session.inputSources[0].handedness='left';
     await fingers('pad',2);
     await new Promise(resolve=>setTimeout(resolve,1050));
     if(scene.snapshot.snapFeedback?.phase!=='ready')throw Error('Left middle pad did not charge on entry');
    }else await fingers('snap');
    await fingers('open');
    states.push(record());
   }
   f.setHand(null);await step(3);
   return states;
  });
  assert.deepEqual(steps,[[true,false],[true,false],[false,true],[false,true],[false,true],[true,false],[false,true]]);
  const metrics=await page.evaluate(()=>({views:premiere.diagnostics.current.viewCount,errors:premiere.diagnostics.current.errors,
   counts:premiere.host.renderer.diagnosticsSnapshot().ledger}));
  assert.equal(metrics.views,2);assert.deepEqual(metrics.errors,[]);
  await standby();
  await check({...c,actions:['exit']});
  await page.waitForFunction(()=>premiere.host.phase==='idle'&&!premiere.scene);
  const [download]=await Promise.all([page.waitForEvent('download'),page.click('#receipt')]);
  const measurement=JSON.parse(fs.readFileSync(await download.path(),'utf8'));
  assert.ok(measurement.frames>100&&measurement.stereo>50&&measurement.full.count>50);
  assert.ok(measurement.peakPcm>10e6&&measurement.peakGpu>20e6);
  assert.ok(!/viewerPosition|planeId|joints|inputSources|viewMatrix/.test(JSON.stringify(measurement)));
  save('input-xr',{request,log,steps,metrics,measurement});console.log('PASS',request,steps,metrics);
 }catch(e){
  console.log(await page.evaluate(()=>[premiere.host.phase,premiere.diagnostics.current?.errors.slice(-1),premiere.scene?.stageStatus,premiere.scene?.snapshot?.clock.time]));
  throw e;
 }
}).catch(e=>{console.error(e);process.exitCode=1});
